import { SITES, USER_AGENT } from '../config.mjs';
import { escRe } from '../endpoints.mjs';
import { absUrl, epNumFromText, htmlText, matchesQuery, metaTag, normKey, prettyTag, seriesTitleFromEp } from '../text.mjs';

const BASE = SITES.m2.baseUrl;
const RE_BASE = escRe(BASE);
const RE_CARD = new RegExp(`<a[^>]+href="(${RE_BASE}/hentai/[^"]+)"[^>]*>([\\s\\S]*?)</a>`, 'gi');
const RE_EP = new RegExp(`href="(${RE_BASE}/hentai/([^"]+))"`, 'gi');
const RE_TAGS = new RegExp(`href="${RE_BASE}/search\\?tags[^=]*=([^"&]+)[^"]*"[^>]*>([\\s\\S]{0,120}?)</a>`, 'gi');
const RE_STUDIOS = new RegExp(`href="${RE_BASE}/search\\?studios[^"]*"[^>]*>([\\s\\S]{0,120}?)</a>`, 'gi');

function parseCookies(setCookieStr = '') {
  const cookies = [];
  const seen = new Set();
  let xsrf = '';
  for (const m of String(setCookieStr).matchAll(/(?:^|,\s*|;\s*)(XSRF-TOKEN|[a-z0-9_]+_session)=([^;\s,]+)/g)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    cookies.push(`${m[1]}=${m[2]}`);
    if (m[1] === 'XSRF-TOKEN') {
      try { xsrf = decodeURIComponent(m[2]); } catch { xsrf = m[2]; }
    }
  }
  return { cookie: cookies.join('; '), xsrf };
}

export function createM2Adapter(http) {
  function parseCards(html, filterQuery = null) {
    const out = [];
    const seen = new Set();

    for (const m of html.matchAll(RE_CARD)) {
      const epUrl = m[1];
      const block = m[2];
      const imgM = block.match(/<img[^>]+src="([^"]+)"[^>]*alt="([^"]+)"/i)
                || block.match(/<img[^>]+alt="([^"]+)"[^>]*src="([^"]+)"/i);
      if (!imgM) continue;
      const srcFirst = /<img[^>]+src=/i.test(imgM[0].slice(0, 30));
      const rawImg = srcFirst ? imgM[1] : imgM[2];
      const title = seriesTitleFromEp(srcFirst ? imgM[2] : imgM[1]);
      if (!title || (filterQuery && !matchesQuery(title, filterQuery))) continue;
      const key = normKey(title);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        source: 'm2',
        id: key,
        title,
        cover: absUrl(rawImg, BASE),
        uncensored: /alt="Uncensored"|\buncensored\b/i.test(block),
        url: epUrl
      });
    }
    return out;
  }

  return {
    key: 'm2',
    home: () => http.get(`${BASE}/`, `${BASE}/`, null, 12000).then((h) => parseCards(h)),
    search: (q, page = 1) => http.get(`${BASE}/search?search=${encodeURIComponent(q)}&page=${page}`, `${BASE}/`, null, 12000).then((h) => parseCards(h, q)),
    popular: (page = 1) => http.get(`${BASE}/search?order=view-count&page=${page}`, `${BASE}/`, null, 12000).then((h) => parseCards(h)),
    uncensored: (page = 1) =>
      http.get(`${BASE}/search?order=view-count&tags%5B0%5D=uncensored&page=${page}`, `${BASE}/`, null, 12000)
        .then((h) => parseCards(h).map((c) => ({ ...c, uncensored: true }))),
    async detail(url) {
      const html = await http.get(url, `${BASE}/`, null, 12000, 1);
      const title = seriesTitleFromEp(metaTag(html, 'og:title') || '');
      const cover = metaTag(html, 'og:image');
      const desc = metaTag(html, 'og:description');
      const slugBase = (url.split('/hentai/')[1] || '').replace(/-\d+$/, '');
      const eps = [];
      const seen = new Set();

      for (const m of html.matchAll(RE_EP)) {
        const epSlug = m[2];
        if (!/-\d+$/.test(epSlug)) continue;
        if (slugBase && epSlug.replace(/-\d+$/, '') !== slugBase) continue;
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        const num = epNumFromText(epSlug, eps.length + 1);
        eps.push({ number: num, title: `Episode ${num}`, url: m[1] });
      }
      if (!eps.length) {
        const n = epNumFromText(url, 1);
        eps.push({ number: n, title: `Episode ${n}`, url });
      }
      eps.sort((a, b) => a.number - b.number);

      const mainBody = html.split('</nav>').slice(1).join('</nav>') || html;
      const genres = [], studios = [], seenG = new Set();
      for (const gm of mainBody.matchAll(RE_TAGS)) {
        const tag = prettyTag(htmlText(gm[2]) || decodeURIComponent(gm[1]));
        if (tag && !seenG.has(tag.toLowerCase())) { seenG.add(tag.toLowerCase()); genres.push(tag); }
      }
      for (const sm of mainBody.matchAll(RE_STUDIOS)) {
        const st = htmlText(sm[1]);
        if (st && !studios.includes(st)) studios.push(st);
      }
      const yrM = mainBody.match(/(?:Released|Air Date|Date)\s*[:<][^>]*>\s*([^<\n]*\b(19\d\d|20\d\d)\b)/i) || mainBody.match(/\b(20\d\d)\b/);
      const isUnc = /tags%5B\d*%5D=uncensored/i.test(mainBody) || /alt="Uncensored"/i.test(mainBody) || /\buncensored\b/i.test(title) || seenG.has('uncensored');
      if (isUnc && !seenG.has('uncensored')) genres.unshift('Uncensored');
      return {
        title,
        cover,
        description: desc,
        year: yrM ? (yrM[2] || yrM[1]) : null,
        genres,
        studios,
        uncensored: isUnc,
        episodes: eps
      };
    },
    async video(epUrl) {
      const r = await http.getFull(epUrl, `${BASE}/`, null, 14000, 1);
      const html = r.body || '';
      const eid = html.match(/id="e_id"[^>]+value="(\d+)"/i)?.[1] || html.match(/value="(\d+)"[^>]+id="e_id"/i)?.[1];
      if (!eid) return [];

      const ck = parseCookies(r.headers['set-cookie']);
      const hdrs = {
        Origin: BASE,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest'
      };
      if (ck.cookie) hdrs.Cookie = ck.cookie;
      if (ck.xsrf) hdrs['X-XSRF-TOKEN'] = ck.xsrf;
      const csrf = html.match(/<meta name="csrf-token" content="([^"]+)"/i)?.[1];
      if (csrf) hdrs['X-CSRF-TOKEN'] = csrf;

      const apiRes = await http.post(`${BASE}/player/api`, epUrl, hdrs, JSON.stringify({ episode_id: eid }), 12000);
      if (!apiRes.ok) return [];
      let d;
      try { d = JSON.parse(apiRes.body || '{}'); } catch { return []; }
      if (!d.stream_domains?.length || !d.stream_url) return [];

      const base = `${String(d.stream_domains[0]).replace(/\/$/, '')}/${d.stream_url}`;
      const playHdrs = { Referer: `${BASE}/`, Origin: BASE, 'User-Agent': USER_AGENT };
      const subs = [{ url: `${base}/eng.ass`, lang: 'en', label: 'English', format: 'ass', default: true }];
      if (d.extra_subtitles && typeof d.extra_subtitles === 'object') {
        for (const [lang, label] of Object.entries(d.extra_subtitles)) {
          subs.push({ url: `${base}/autotrans/${lang}.ass`, lang, label: `${label} (Auto)`, format: 'ass', default: false });
        }
      }

      return [
        { url: `${base}/2160/manifest.mpd`, quality: '2160p', label: 'Mirror 2 · 4K AV1 DASH', container: 'unknown', headers: playHdrs, subtitles: subs },
        { url: `${base}/1080/manifest.mpd`, quality: '1080p', label: 'Mirror 2 · 1080p AV1 DASH', container: 'unknown', headers: playHdrs, subtitles: subs },
        { url: `${base}/x264.720p.mp4`,   quality: '720p',  label: 'Mirror 2 · 720p MP4',       container: 'mp4',     headers: playHdrs, subtitles: subs }
      ];
    }
  };
}
