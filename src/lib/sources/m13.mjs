import { SITES, USER_AGENT } from '../config.mjs';
import { escRe } from '../endpoints.mjs';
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
  prettyTag,
  seriesTitleFromEp
} from '../text.mjs';

const BASE = SITES.m13.baseUrl;
const RE_BASE = escRe(BASE);
const RE_CARD = new RegExp(`<a[^>]+href="(?:${RE_BASE})?(/video/(\\d+)/[^"?#]+)"[^>]*>([\\s\\S]*?)</a>`, 'gi');
const RE_GENRE = /href="\/videos\/([a-z0-9-]+)"/gi;

export function createM13Adapter(http) {
  function parseCards(html, filterQuery = null, uncensoredHint = false) {
    const out = [];
    const seen = new Set();
    for (const m of html.matchAll(RE_CARD)) {
      const url = absUrl(m[1], BASE);
      const body = m[3] || '';
      const tM = body.match(/title="([^"]+)"/i) || body.match(/alt="([^"]+)"/i) || body.match(/<h[34][^>]*>([\s\S]*?)<\/h[34]>/i);
      const rawTitle = tM ? decodeEntities(htmlText(tM[1])) : prettyTag(m[1].split('/')[3] || '');
      const title = seriesTitleFromEp(cleanTitle(rawTitle));
      if (!title || (filterQuery && !matchesQuery(title, filterQuery))) continue;
      const key = normKey(title);
      if (!key || seen.has(key)) continue;
      seen.add(key);

      const imgM = body.match(/<img[^>]+src="([^"]+)"/i) || body.match(/data-original="([^"]+)"/i);
      out.push({
        source: 'm13',
        id: key,
        title,
        cover: imgM ? absUrl(decodeEntities(imgM[1]), BASE) : null,
        uncensored: uncensoredHint || /\buncensored\b/i.test(rawTitle),
        url
      });
    }
    return out;
  }

  return {
    key: 'm13',
    home: () => http.get(`${BASE}/videos?o=mr`, `${BASE}/`, null, 11000).then((h) => parseCards(h)),
    search: (query, page = 1) => {
      const q = encodeURIComponent(query);
      const u = `${BASE}/search?search_type=videos&search_query=${q}&page=${page}`;
      return http.get(u, `${BASE}/`, null, 11000).then((h) => parseCards(h, query));
    },
    popular: (page = 1) =>
      http.get(`${BASE}/videos?o=mv&page=${page}`, `${BASE}/`, null, 11000).then((h) => parseCards(h)),
    uncensored: () =>
      http.get(`${BASE}/videos/uncensored-hentai`, `${BASE}/`, null, 11000).then((h) => parseCards(h, null, true)),
    async detail(url) {
      const html = await http.get(url, `${BASE}/`, null, 12000, 1);
      const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const rawTitle = h1M ? htmlText(h1M[1]) : (metaTag(html, 'og:title') || '');
      const title = seriesTitleFromEp(cleanTitle(rawTitle));
      const cover = metaTag(html, 'og:image');
      const desc = metaTag(html, 'og:description');

      const genres = [], seenG = new Set();
      for (const gm of html.matchAll(RE_GENRE)) {
        const g = prettyTag(gm[1]);
        if (g && !seenG.has(g.toLowerCase())) { seenG.add(g.toLowerCase()); genres.push(g); }
      }

      const n = epNumFromText(url, 1);
      const eps = [{ number: n, title: `Episode ${n}`, url }];
      const seenEp = new Set([url]);
      const baseSlug = normKey(title);
      if (baseSlug) {
        for (const m of html.matchAll(RE_CARD)) {
          const epUrl = absUrl(m[1], BASE);
          if (seenEp.has(epUrl)) continue;
          const body = m[3] || '';
          const tM = body.match(/title="([^"]+)"/i) || body.match(/alt="([^"]+)"/i);
          const epSlug = normKey(seriesTitleFromEp(tM ? tM[1] : (m[1].split('/')[3] || '')));
          if (!epSlug.startsWith(baseSlug.slice(0, 10))) continue;
          seenEp.add(epUrl);
          const num = epNumFromText(epUrl, eps.length + 1);
          eps.push({ number: num, title: `Episode ${num}`, url: epUrl });
        }
      }
      eps.sort((a, b) => a.number - b.number);

      return {
        title,
        cover,
        description: desc,
        genres,
        studios: [],
        uncensored: hasUncensored(genres) || /\buncensored\b/i.test(rawTitle),
        episodes: eps
      };
    },
    async video(epUrl) {
      const html = await http.get(epUrl, `${BASE}/`, null, 12000, 1);
      const media = [...new Set(html.match(/https?:\/\/[^"'\s<>\\]+\.(?:mp4|m3u8)(?:\?[^"'\s<>\\]*)?/gi) || [])]
        .filter((u) => !/preview\.mp4/i.test(u));

      if (!media.length) {
        const mobM = html.match(/https?:\/\/[^"'\s<>\\]+\/mobile_src\.php\?id=(\d+)/i) || epUrl.match(/\/video\/(\d+)\//);
        if (mobM) {
          const vid = mobM[1];
          media.push(`${BASE}/media/videos/iphone/${vid}.mp4`);
        }
      }

      const out = media.map((raw) => {
        const url = decodeEntities(raw);
        const isHd = /\/hd\/|720|1080/i.test(url);
        const quality = isHd ? '720p' : '480p';
        return {
          url,
          quality,
          label: `Mirror 13 · ${quality}`,
          container: /\.m3u8/i.test(url) ? 'hls' : 'mp4',
          headers: { Referer: `${BASE}/`, 'User-Agent': USER_AGENT },
          subtitles: []
        };
      });
      return out.sort((a, b) => parseInt(b.quality, 10) - parseInt(a.quality, 10));
    }
  };
}
