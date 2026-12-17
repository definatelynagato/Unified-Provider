import { SITES, USER_AGENT } from '../config.mjs';
import {
  absUrl,
  cleanTitle,
  decodeEntities,
  epNumFromText,
  hasUncensored,
  htmlText,
  matchesQuery,
  metaTag,
  normKey,
  prettyTag
} from '../text.mjs';

const BASE = SITES.m12.baseUrl;
const RE_CARD = /<a[^>]+href="(\/catalogue\/([^"/?#]+)(?:\/[^"?#]+)?)"[^>]*>([\s\S]*?)<\/a>/gi;
const RE_GENRE = /href="\/genres\/([^"?#]+)"/gi;

export function createM12Adapter(http) {
  function parseCards(html, filterQuery = null, uncensoredHint = false) {
    const out = [];
    const seen = new Set();
    for (const m of html.matchAll(RE_CARD)) {
      const slug = m[2];
      const seriesUrl = `${BASE}/catalogue/${slug}`;
      if (seen.has(seriesUrl)) continue;
      const body = m[3] || '';
      const altM = body.match(/alt="([^"]+)"/i);
      let rawTitle = altM ? decodeEntities(altM[1]).replace(/\s+Poster$/i, '') : htmlText(body);
      if (!rawTitle) rawTitle = prettyTag(slug);
      const title = cleanTitle(rawTitle);
      if (!title || (filterQuery && !matchesQuery(title, filterQuery))) continue;
      seen.add(seriesUrl);

      const imgM = body.match(/<img[^>]+src="([^"]+)"/i);
      out.push({
        source: 'm12',
        id: normKey(title),
        title,
        cover: imgM ? absUrl(decodeEntities(imgM[1]), BASE) : null,
        uncensored: uncensoredHint || /\buncensored\b/i.test(title),
        url: seriesUrl
      });
    }
    return out;
  }

  return {
    key: 'm12',
    home: () => http.get(`${BASE}/catalogue`, `${BASE}/`, null, 11000).then((h) => parseCards(h)),
    async search(query) {
      const [hCat, hHome, hUnc] = await Promise.all([
        http.get(`${BASE}/catalogue`, `${BASE}/`, null, 10000).catch(() => ''),
        http.get(`${BASE}/`, `${BASE}/`, null, 10000).catch(() => ''),
        http.get(`${BASE}/genres/uncensored`, `${BASE}/`, null, 10000).catch(() => '')
      ]);
      const combined = [...parseCards(hCat, query), ...parseCards(hHome, query), ...parseCards(hUnc, query, true)];
      const out = [], seen = new Set();
      for (const c of combined) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        out.push(c);
      }
      return out;
    },
    popular: (page = 1) =>
      http.get(`${BASE}/catalogue?page=${page}`, `${BASE}/`, null, 11000).then((h) => parseCards(h)),
    uncensored: () =>
      http.get(`${BASE}/genres/uncensored`, `${BASE}/`, null, 11000).then((h) => parseCards(h, null, true)),
    async detail(url) {
      const parts = url.replace(BASE, '').split('/').filter(Boolean);
      const slug = parts[1] || parts[0];
      const seriesUrl = `${BASE}/catalogue/${slug}`;
      const html = await http.get(seriesUrl, `${BASE}/`, null, 12000, 1);

      const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const title = cleanTitle(h1M ? htmlText(h1M[1]) : (metaTag(html, 'og:title') || prettyTag(slug)));
      const posterM = html.match(/https?:\/\/[^"'\s<>\\]+\/posters\/[^"'\s<>\\]+/i);
      const cover = posterM ? decodeEntities(posterM[0]) : metaTag(html, 'og:image');
      const desc = metaTag(html, 'og:description');

      const genres = [], seenG = new Set();
      for (const gm of html.matchAll(RE_GENRE)) {
        const g = prettyTag(gm[1]);
        if (g && !seenG.has(g.toLowerCase())) { seenG.add(g.toLowerCase()); genres.push(g); }
      }

      const epRe = new RegExp(`href="(/catalogue/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^"?#]+)"`, 'gi');
      const eps = [], seenEp = new Set();
      for (const em of html.matchAll(epRe)) {
        const epUrl = absUrl(em[1], BASE);
        if (seenEp.has(epUrl)) continue;
        seenEp.add(epUrl);
        const num = epNumFromText(epUrl, eps.length + 1);
        eps.push({ number: num, title: `Episode ${num}`, url: epUrl });
      }
      if (!eps.length) eps.push({ number: 1, title: 'Episode 1', url: seriesUrl });
      eps.sort((a, b) => a.number - b.number);

      return {
        title,
        cover,
        description: desc,
        genres,
        studios: [],
        uncensored: hasUncensored(genres) || /\buncensored\b/i.test(title),
        episodes: eps
      };
    },
    async video(epUrl) {
      const html = await http.get(epUrl, `${BASE}/`, null, 12000, 1);
      const urls = [...new Set(html.match(/https?:\/\/[^"'\s<>\\]+\.m3u8(?:\?[^"'\s<>\\]*)?/gi) || [])];
      return urls.map((raw) => ({
        url: decodeEntities(raw),
        quality: '1080p',
        label: 'Mirror 12 · 1080p',
        container: 'hls',
        headers: { Referer: `${BASE}/`, Origin: BASE, 'User-Agent': USER_AGENT },
        subtitles: []
      }));
    }
  };
}
