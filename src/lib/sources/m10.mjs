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

const BASE = SITES.m10.baseUrl;
const RE_CARD = /<a[^>]+href="(\/anime\/[^"?#]+)"[^>]*>([\s\S]*?)<\/a>/gi;
const RE_WATCH = /href="(\/watch\/[^"?#]+)"/gi;
const RE_GENRE = /href="\/genre\/([^"?#]+)"/gi;

export function createM10Adapter(http) {
  function parseCards(html, filterQuery = null, uncensoredHint = false) {
    const out = [];
    const seen = new Set();
    for (const m of html.matchAll(RE_CARD)) {
      const url = absUrl(m[1], BASE);
      if (seen.has(url)) continue;
      const body = m[2] || '';
      const altM = body.match(/alt="([^"]+)"/i);
      const imgM = body.match(/<img[^>]+src="([^"]+)"/i);
      const rawTitle = altM ? decodeEntities(altM[1]) : htmlText(body);
      const title = cleanTitle(rawTitle);
      if (!title || (filterQuery && !matchesQuery(title, filterQuery))) continue;
      seen.add(url);
      out.push({
        source: 'm10',
        id: normKey(title),
        title,
        cover: imgM ? absUrl(decodeEntities(imgM[1]), BASE) : null,
        uncensored: uncensoredHint || /\buncensored\b/i.test(title),
        url
      });
    }
    return out;
  }

  return {
    key: 'm10',
    home: () => http.get(`${BASE}/`, `${BASE}/`, null, 11000).then((h) => parseCards(h)),
    async search(query) {
      const [hHome, hUnc] = await Promise.all([
        http.get(`${BASE}/`, `${BASE}/`, null, 10000).catch(() => ''),
        http.get(`${BASE}/genre/uncensored`, `${BASE}/`, null, 10000).catch(() => '')
      ]);
      const combined = [
        ...parseCards(hHome, query),
        ...parseCards(hUnc, query, true)
      ];
      const out = [];
      const seen = new Set();
      for (const c of combined) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        out.push(c);
      }
      return out;
    },
    popular: () => http.get(`${BASE}/genre/hentai`, `${BASE}/`, null, 11000).then((h) => parseCards(h)),
    uncensored: () =>
      http.get(`${BASE}/genre/uncensored`, `${BASE}/`, null, 11000).then((h) => parseCards(h, null, true)),
    async detail(url) {
      const html = await http.get(url, `${BASE}/`, null, 12000, 1);
      const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const title = cleanTitle(h1M ? htmlText(h1M[1]) : (metaTag(html, 'og:title') || ''));
      const coverM = html.match(/\/cover\/[^"'\s<>]+\.(?:webp|jpg|jpeg|png)/i);
      const cover = coverM ? absUrl(coverM[0], BASE) : metaTag(html, 'og:image');
      const desc = metaTag(html, 'og:description');

      const genres = [], seenG = new Set();
      for (const gm of html.matchAll(RE_GENRE)) {
        const g = prettyTag(gm[1]);
        if (g && !seenG.has(g.toLowerCase())) { seenG.add(g.toLowerCase()); genres.push(g); }
      }

      const eps = [];
      const seenEp = new Set();
      for (const em of html.matchAll(RE_WATCH)) {
        const epUrl = absUrl(em[1], BASE);
        if (seenEp.has(epUrl)) continue;
        seenEp.add(epUrl);
        const num = epNumFromText(epUrl, eps.length + 1);
        eps.push({ number: num, title: `Episode ${num}`, url: epUrl });
      }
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
      const urls = [...new Set(html.match(/https?:\/\/[^"'\s<>\\]+\.(?:m3u8|mp4)(?:\?[^"'\s<>\\]*)?/gi) || [])]
        .filter((u) => !/preview\.mp4/i.test(u));

      const out = urls.map((raw) => {
        const url = decodeEntities(raw);
        const isHls = /\.m3u8/i.test(url);
        const quality = /1080/i.test(url) || isHls ? '1080p' : '720p';
        return {
          url,
          quality,
          label: `Mirror 10 · ${quality}`,
          container: isHls ? 'hls' : 'mp4',
          headers: { Referer: `${BASE}/`, 'User-Agent': USER_AGENT },
          subtitles: []
        };
      });
      return out.sort((a, b) => parseInt(b.quality, 10) - parseInt(a.quality, 10));
    }
  };
}
