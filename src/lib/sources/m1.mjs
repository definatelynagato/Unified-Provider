import { SITES, USER_AGENT } from '../config.mjs';
import { escRe, HOSTS } from '../endpoints.mjs';
import { cleanTitle, epNumFromText, hasUncensored, htmlText, metaTag, normKey, parseHtmlTracks, seriesTitleFromEp } from '../text.mjs';

const BASE = SITES.m1.baseUrl;
const RE_WATCH = new RegExp(`<a[^>]+href="(${escRe(BASE)}/watch/[^"]+)"[^>]*>([\\s\\S]*?)</a>`, 'gi');
const RE_IMG = new RegExp(`src="(https://[^"]*${escRe(HOSTS.m1Host)}[^"]+)"`, 'i');

function seriesUrlFromWatch(watchUrl) {
  const m = String(watchUrl).match(/\/watch\/([^/?#]+)/i);
  if (!m) return watchUrl;
  return `${BASE}/series/${encodeURIComponent(decodeURIComponent(m[1]).replace(/-\d+$/, ''))}`;
}

export function createM1Adapter(http) {
  let uncLoaded = false;
  let uncInflight = null;
  const uncSet = new Set();

  function parseCards(html) {
    const out = [];
    const seen = new Set();
    for (const m of html.matchAll(RE_WATCH)) {
      const watchUrl = m[1].replace(/\/from\/[^/?#]+$/, '');
      const block = m[2];
      const tM = block.match(/alt="([^"]*?)\s+thumbnail"/i)
              || block.match(/class="[^"]*title[^"]*"[^>]*>([\s\S]*?)<\/font>/i)
              || block.match(/class="[^"]*ep-title[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
      const rawTitle = tM ? tM[1] : decodeURIComponent(watchUrl.split('/watch/')[1] || '').replace(/-\d+$/, '');
      const title = seriesTitleFromEp(rawTitle);
      if (!title) continue;
      const sUrl = seriesUrlFromWatch(watchUrl);
      if (seen.has(sUrl)) continue;
      seen.add(sUrl);
      const imgM = block.match(/data-src="([^"]+)"/i) || block.match(RE_IMG);
      const id = normKey(title);
      out.push({
        source: 'm1',
        id,
        title,
        cover: imgM ? imgM[1] : null,
        uncensored: /\buncensored\b/i.test(rawTitle) || /\/category\/uncensored\b/i.test(block) || uncSet.has(id),
        url: sUrl
      });
    }
    return out;
  }

  async function ensureUncSet() {
    if (uncLoaded) return uncSet;
    if (!uncInflight) {
      uncInflight = Promise.allSettled([
        http.get(`${BASE}/category/uncensored`, `${BASE}/`, null, 4500),
        http.post(`${BASE}/api/search.php`, `${BASE}/search`, { 'Content-Type': 'application/x-www-form-urlencoded' }, 'text=&order=views&genres=uncensored&limit=36&page=1', 4500).then((r) => (r.ok ? r.body : ''))
      ]).then((res) => {
        for (const r of res) {
          if (r.status === 'fulfilled' && r.value) {
            for (const c of parseCards(r.value)) uncSet.add(c.id);
          }
        }
        uncLoaded = true;
        uncInflight = null;
        return uncSet;
      });
    }
    return uncInflight;
  }

  function applyUnc(cards) {
    return cards.map((c) => (uncSet.has(c.id) ? { ...c, uncensored: true } : c));
  }

  async function postSearch(query, page = 1, extra = 'order=recent&limit=36') {
    const [res] = await Promise.allSettled([
      http.post(
        `${BASE}/api/search.php`,
        `${BASE}/search`,
        { 'Content-Type': 'application/x-www-form-urlencoded' },
        `text=${encodeURIComponent(query)}&${extra}&page=${page}`,
        9000
      ),
      ensureUncSet()
    ]);
    const body = res.status === 'fulfilled' && res.value.ok ? res.value.body : '';
    return applyUnc(parseCards(body));
  }

  return {
    key: 'm1',
    async home() {
      const [htmlRes] = await Promise.allSettled([http.get(`${BASE}/`, `${BASE}/`, null, 10000), ensureUncSet()]);
      return applyUnc(parseCards(htmlRes.status === 'fulfilled' ? htmlRes.value : ''));
    },
    search: (query, page = 1) => postSearch(query, page),
    popular: (page = 1) => postSearch('', page, 'order=views&limit=24'),
    async uncensored() {
      const [catRes, popRes] = await Promise.allSettled([
        http.get(`${BASE}/category/uncensored`, `${BASE}/`, null, 6000).then(parseCards),
        postSearch('', 1, 'order=views&genres=uncensored&limit=24')
      ]);
      const all = [
        ...(catRes.status === 'fulfilled' ? catRes.value : []),
        ...(popRes.status === 'fulfilled' ? popRes.value : [])
      ];
      return all.map((c) => ({ ...c, uncensored: true }));
    },
    async detail(url) {
      const sUrl = url.includes('/watch/') ? seriesUrlFromWatch(url) : url;
      const html = await http.get(sUrl, `${BASE}/`, null, 10000, 1);
      const title = cleanTitle(metaTag(html, 'og:title') || '');
      const cover = metaTag(html, 'og:image');
      let desc = metaTag(html, 'og:description');
      const eps = [];
      const seen = new Set();

      for (const m of html.matchAll(RE_WATCH)) {
        const epUrl = m[1].replace(/\/from\/[^/?#]+$/, '');
        if (seen.has(epUrl)) continue;
        seen.add(epUrl);
        const epidM = m[0].match(/epid="(\d+)"/i);
        const num = epidM ? parseFloat(epidM[1]) : epNumFromText(decodeURIComponent(epUrl), eps.length + 1);
        const imgM = m[2].match(/data-src="([^"]+)"/i) || m[2].match(RE_IMG);
        eps.push({ number: num, title: `Episode ${num}`, url: epUrl, thumbnail: imgM ? imgM[1] : null });
      }
      if (!eps.length && url.includes('/watch/')) {
        const n = epNumFromText(decodeURIComponent(url), 1);
        eps.push({ number: n, title: `Episode ${n}`, url: url.replace(/\/from\/[^/?#]+$/, '') });
      }
      eps.sort((a, b) => a.number - b.number);

      const parseGenresFromHtml = (srcHtml) => {
        const gs = [], sts = [], sg = new Set();
        const blk = srcHtml.match(/<div class="wrap-genres[\s\S]*?<\/div>\s*<\/div>/i) || srcHtml.match(/<div class="wrap-genres[\s\S]{0,4000}/i);
        if (blk) {
          for (const sm of blk[0].matchAll(/\/studio\/[^"]+">[\s\S]*?<p[^>]*>([^<]+)<\/p>/gi)) {
            const sName = htmlText(sm[1]);
            if (sName && !sts.includes(sName)) sts.push(sName);
          }
          for (const gm of blk[0].matchAll(/\/category\/([^"?#]+)[^>]*>[\s\S]*?<p[^>]*>([^<]+)<\/p>/gi)) {
            const g = htmlText(gm[2]);
            if (g && !sg.has(g.toLowerCase())) { sg.add(g.toLowerCase()); gs.push(g); }
          }
        }
        return { gs, sts, sg };
      };

      let { gs: genres, sts: studios, sg: seenG } = parseGenresFromHtml(html);
      let watchHtml = '';
      if (!genres.length && eps[0]?.url && !url.includes('/watch/')) {
        try {
          watchHtml = await http.get(eps[0].url, sUrl, null, 7000, 0);
          const extra = parseGenresFromHtml(watchHtml);
          if (extra.gs.length) {
            genres = extra.gs;
            seenG = extra.sg;
          }
          if (extra.sts.length) studios = extra.sts;
          const wDesc = watchHtml.match(/<p[^>]+class="[^"]*desc[^"]*"[^>]*>([\s\S]*?)<\/p>/i)?.[1];
          if (wDesc && (!desc || htmlText(wDesc).length > desc.length)) desc = htmlText(wDesc);
        } catch {}
      }

      const fullHtml = `${html}\n${watchHtml}`;
      const isUnc = uncSet.has(normKey(title))
        || hasUncensored(genres)
        || /\buncensored\b/i.test(title)
        || /\/category\/uncensored\b/i.test(fullHtml)
        || Boolean(desc && /\buncensored\b/i.test(desc.split('.')[0]));
      if (isUnc && !seenG.has('uncensored')) genres.unshift('Uncensored');
      return { title, cover, description: desc, genres, studios, uncensored: isUnc, episodes: eps };
    },
    async video(epUrl) {
      const html = await http.get(epUrl, `${BASE}/`, null, 10000, 1);
      const folderM = html.match(/var\s+folder\s*=\s*"([^"]+)"/);
      const epM = html.match(/var\s+ep\s*=\s*"([^"]+)"/);
      if (!folderM || !epM) return [];

      const baseM = html.match(/var\s+storageBase\s*=\s*"([^"]+)"/);
      const layM = html.match(/var\s+layout\s*=\s*(\d+)/);
      const resVarM = html.match(/var\s+res\s*=\s*"([^"]+)"/);
      const resM = html.match(/var\s+resList\s*=\s*(\[[^\]]+\])/);

      const folder = folderM[1].replace(/\\\//g, '/');
      const base = (baseM ? baseM[1].replace(/\\\//g, '/') : HOSTS.m1Cdn).replace(/\/$/, '');
      const epNum = parseInt(epM[1], 10);
      const padEp = `${epNum < 10 ? '0' : ''}${epNum}`;
      const layout = layM ? parseInt(layM[1], 10) : 2;
      let resList = ['4k', '1080', '720'];
      if (resM) try { resList = JSON.parse(resM[1]); } catch {}

      const epBase = `${base}/${folder.split('/').map(encodeURIComponent).join('/')}`;
      const hdrs = { Referer: `${BASE}/`, Origin: BASE, 'User-Agent': USER_AGENT };
      const htmlSubs = parseHtmlTracks(html, BASE);

      if (layout !== 2) {
        const ext = (resVarM && /-2\b/.test(resVarM[1])) ? 'webm' : 'mp4';
        const directUrl = `${epBase}/ep.${ext}`;
        const dashUrl = `${epBase}/dash/manifest.mpd`;
        const [dOk, mOk] = await Promise.all([http.headOk(directUrl, `${BASE}/`), http.headOk(dashUrl, `${BASE}/`)]);
        const out = [];
        if (dOk) out.push({ url: directUrl, quality: '720p', label: `Mirror 1 · ${ext.toUpperCase()}`, container: ext === 'mp4' ? 'mp4' : 'unknown', headers: hdrs, subtitles: htmlSubs });
        if (mOk) out.push({ url: dashUrl, quality: '720p', label: 'Mirror 1 · DASH', container: 'unknown', headers: hdrs, subtitles: htmlSubs });
        return out;
      }

      const candidates = [];
      for (const rawR of resList) {
        const r = String(rawR).toLowerCase();
        const rf = r === '4k' ? '4K' : `${r}p`;
        const q = r === '4k' ? '2160p' : `${r}p`;
        if (r !== '4k') candidates.push({ url: `${epBase}/${rf}/dash${padEp}/master.m3u8`, quality: q, label: `Mirror 1 · ${q} HLS`, container: 'hls' });
        if (r === '4k' || r === '1080') candidates.push({ url: `${epBase}/${rf}/dash${padEp}/manifest.mpd`, quality: q, label: `Mirror 1 · ${r === '4k' ? '4K' : q} DASH`, container: 'unknown' });
      }
      const assUrl = `${epBase}/en_${padEp}.ass`;
      const checks = await Promise.all([...candidates.map((c) => http.headOk(c.url, `${BASE}/`)), http.headOk(assUrl, `${BASE}/`)]);
      const assOk = checks[checks.length - 1];
      const subs = assOk ? [{ url: assUrl, lang: 'en', label: 'English (ASS)', format: 'ass', default: true }, ...htmlSubs] : htmlSubs;

      const out = [];
      candidates.forEach((c, i) => {
        if (checks[i]) out.push({ ...c, headers: hdrs, subtitles: subs });
      });
      if (!out.length) {
        out.push({ url: `${epBase}/1080p/dash${padEp}/master.m3u8`, quality: '1080p', label: 'Mirror 1 · 1080p HLS', container: 'hls', headers: hdrs, subtitles: subs });
      }
      return out.sort((a, b) => parseInt(b.quality, 10) - parseInt(a.quality, 10));
    },
    resetCache() { uncLoaded = false; uncSet.clear(); }
  };
}
