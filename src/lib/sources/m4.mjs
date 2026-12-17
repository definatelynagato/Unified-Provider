import { SITES, USER_AGENT } from '../config.mjs';
import { escRe, HOSTS } from '../endpoints.mjs';
import { settleFast } from '../http.mjs';
import { decodeEntities, epNumFromText, hasUncensored, htmlText, matchesQuery, metaTag, normKey, parseHtmlTracks, seriesTitleFromEp } from '../text.mjs';

const BASE = SITES.m4.baseUrl;
const RE_BASE = escRe(BASE);
const RE_CARD = new RegExp(`href="(${RE_BASE}/(?:tvshows|episodes)/[^"]+)"`, 'i');
const RE_EP = new RegExp(`href="(${RE_BASE}/episodes/[^"]+)"`, 'gi');
const RE_GENRE = new RegExp(`href="${RE_BASE}/genre/[^"]+"\\s+rel="tag"[^>]*>([^<]+)</a>`, 'gi');
const RE_FB = new RegExp(`https?://${escRe(HOSTS.m4Fb)}/[^\\s"'<>\\\\]+\\.(?:mp4|m3u8)[^\\s"'<>\\\\]*`, 'i');

export function createM4Adapter(http) {
  const uncSet = new Set();

  function markUnc(cards) {
    for (const c of cards) uncSet.add(c.id);
    return cards.map((c) => ({ ...c, uncensored: true }));
  }

  function applyUnc(cards) {
    return cards.map((c) => (c.uncensored || uncSet.has(c.id) ? { ...c, uncensored: true } : c));
  }

  function parseCards(html, filterQuery = null) {
    const out = [];
    const seen = new Set();

    for (const m of html.matchAll(/<article[^>]*>([\s\S]*?)<\/article>/gi)) {
      const art = m[0];
      const linkM = art.match(RE_CARD);
      if (!linkM) continue;
      const altM = art.match(/alt="([^"]+)"/i) || art.match(/<h3[^>]*class="[^"]*title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
      const rawTitle = altM ? htmlText(altM[1]) : '';
      const title = seriesTitleFromEp(rawTitle);
      if (!title || (filterQuery && !matchesQuery(title, filterQuery))) continue;
      const key = normKey(title);
      if (seen.has(key)) continue;
      seen.add(key);
      const imgM = art.match(/<img[^>]+src="([^"]+)"/i);
      const isUnc = /\/genre\/uncensored\//i.test(art) || /\buncensored\b/i.test(rawTitle) || uncSet.has(key);
      if (isUnc) uncSet.add(key);
      out.push({
        source: 'm4',
        id: key,
        title,
        cover: imgM ? imgM[1] : null,
        uncensored: isUnc,
        url: linkM[1]
      });
    }
    return out;
  }

  return {
    key: 'm4',
    hasUnc: (id) => uncSet.has(id),
    home: () => http.get(`${BASE}/`, `${BASE}/`, null, 10000).then((h) => applyUnc(parseCards(h))),
    popular: (page = 1) => {
      const path = page > 1 ? `/tvshows/page/${page}/` : '/tvshows/';
      return http.get(`${BASE}${path}`, `${BASE}/`, null, 10000).then((h) => applyUnc(parseCards(h)));
    },
    search: (query, page = 1) => {
      const path = page > 1 ? `/page/${page}/?s=${encodeURIComponent(query)}` : `/?s=${encodeURIComponent(query)}`;
      return http.get(`${BASE}${path}`, `${BASE}/`, null, 10000).then((h) => applyUnc(parseCards(h, query)));
    },
    uncensored: (page = 1) => {
      const path = page > 1 ? `/genre/uncensored/page/${page}/` : '/genre/uncensored/';
      return http.get(`${BASE}${path}`, `${BASE}/`, null, 10000).then((h) => markUnc(parseCards(h)));
    },
    async detail(url) {
      const html = await http.get(url, `${BASE}/`, null, 10000, 1);
      const title = seriesTitleFromEp(metaTag(html, 'og:title') || '');
      const cover = metaTag(html, 'og:image');
      const desc = metaTag(html, 'og:description');
      const eps = [];
      const seen = new Set();

      if (url.includes('/episodes/')) {
        const n = epNumFromText(url.replace(/\/$/, ''), 1);
        eps.push({ number: n, title: `Episode ${n}`, url });
        seen.add(url);
      }
      for (const m of html.matchAll(RE_EP)) {
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        const num = epNumFromText(m[1].replace(/\/$/, ''), eps.length + 1);
        eps.push({ number: num, title: `Episode ${num}`, url: m[1] });
      }
      eps.sort((a, b) => a.number - b.number);

      const genres = [], seenG = new Set();
      for (const gm of html.matchAll(RE_GENRE)) {
        const g = htmlText(gm[1]);
        if (g && !seenG.has(g.toLowerCase())) { seenG.add(g.toLowerCase()); genres.push(g); }
      }
      return { title, cover, description: desc, genres, studios: [], uncensored: hasUncensored(genres) || /\buncensored\b/i.test(title), episodes: eps };
    },
    async video(epUrl) {
      const html = await http.get(epUrl, `${BASE}/`, null, 10000, 1);
      const pidM = html.match(/name="idpost"\s+value="(\d+)"/i)
                || html.match(/action:\s*'get_player_contents',\s*a:\s*'(\d+)'/i)
                || html.match(/data-post="(\d+)"/i);
      if (!pidM) return [];

      const ajaxRes = await http.post(
        `${BASE}/wp-admin/admin-ajax.php`,
        epUrl,
        { Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
        `action=get_player_contents&a=${encodeURIComponent(pidM[1])}&i=5`,
        10000
      );
      if (!ajaxRes.ok) return [];

      let arr;
      try { arr = JSON.parse(ajaxRes.body || '[]'); } catch { return []; }
      const embedUrls = arr
        .map((x) => String(x || '').match(/src=["']([^"']+)["']/i)?.[1])
        .filter(Boolean)
        .map(decodeEntities);
      if (!embedUrls.length) return [];

      const results = await settleFast(embedUrls.map(async (eu) => {
        const clean = (await http.get(eu, epUrl, null, 10000)).replace(/\\\//g, '/');
        const subs = parseHtmlTracks(clean, BASE);
        for (const cm of clean.matchAll(/\{\s*"?file"?\s*:\s*"(https?:\/\/[^"]+\.(?:vtt|ass|srt)[^"]*)"\s*,\s*"?label"?\s*:\s*"([^"]+)"[^}]*"?kind"?\s*:\s*"(?:captions|subtitles)"/gi)) {
          subs.push({ url: cm[1], lang: 'en', label: cm[2], format: /\.ass/i.test(cm[1]) ? 'ass' : 'vtt', default: subs.length === 0 });
        }

        const out = [];
        const seen = new Set();
        for (const m of clean.matchAll(/\{\s*"file"\s*:\s*"(https?:\/\/[^"]+\.(?:mp4|m3u8)[^"]*)"\s*,\s*"label"\s*:\s*"([^"]+)"/gi)) {
          if (seen.has(m[1])) continue;
          seen.add(m[1]);
          out.push({
            url: m[1],
            quality: m[2],
            label: `Mirror 4 · ${m[2]}`,
            container: /\.m3u8/i.test(m[1]) ? 'hls' : 'mp4',
            headers: { Referer: `${BASE}/`, Origin: BASE, 'User-Agent': USER_AGENT },
            subtitles: subs
          });
        }
        if (!out.length) {
          const fb = clean.match(RE_FB);
          if (fb) {
            out.push({
              url: fb[0],
              quality: '1080p',
              label: 'Mirror 4 · 1080p',
              container: /\.m3u8/i.test(fb[0]) ? 'hls' : 'mp4',
              headers: { Referer: `${BASE}/`, Origin: BASE, 'User-Agent': USER_AGENT },
              subtitles: subs
            });
          }
        }
        return out;
      }), 8000);

      return results.flatMap((r) => (r?.ok && Array.isArray(r.value) ? r.value : []));
    }
  };
}
