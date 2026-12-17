import { SITES, USER_AGENT } from '../config.mjs';
import {
  absUrl,
  cleanTitle,
  decodeEntities,
  epNumFromText,
  hasUncensored,
  htmlText,
  metaTag,
  normalizeGenresList,
  normKey,
  prettyTag
} from '../text.mjs';

const BASE = SITES.m10.baseUrl;
const RE_WATCH = /href="(\/watch\/[^"?#]+)"/gi;
const RE_GENRE = /href="\/genre\/([^"?#]+)"/gi;

export function createM10Adapter(http) {
  const uncSet = new Set();

  function mapApiItems(body, uncensoredHint = false) {
    let items = [];
    try {
      const parsed = JSON.parse(body || '{}');
      items = parsed.items || parsed.results || (Array.isArray(parsed) ? parsed : []);
    } catch {
      return [];
    }
    const out = [];
    const seen = new Set();
    for (const it of items) {
      const rawTitle = cleanTitle(it.title || it.slug || '');
      const href = it.href || (it.slug ? `/anime/${it.slug}` : '');
      if (!rawTitle || !href) continue;
      const key = normKey(rawTitle);
      if (!key || seen.has(key)) continue;
      seen.add(key);

      const isUnc = uncensoredHint || uncSet.has(key) || /\buncensored\b/i.test(rawTitle);
      if (isUnc) uncSet.add(key);
      const yrM = String(it.yearLabel || it.subtitle || '').match(/\b(19\d\d|20\d\d)\b/);
      out.push({
        source: 'm10',
        id: key,
        title: rawTitle,
        year: yrM ? yrM[1] : null,
        cover: absUrl(it.posterPath || it.thumbnailPath || '', BASE) || null,
        uncensored: isUnc,
        url: absUrl(href, BASE)
      });
    }
    return out;
  }

  return {
    key: 'm10',
    hasUnc: (id) => uncSet.has(id),
    home: () =>
      http.get(`${BASE}/api/home-videos?sort=latest&page=1`, `${BASE}/`, null, 11000)
        .then((h) => mapApiItems(h, false)),
    search: (query, page = 1) =>
      http.get(`${BASE}/api/discover?q=${encodeURIComponent(query)}&limit=36&page=${page}`, `${BASE}/`, null, 11000)
        .then((h) => mapApiItems(h, false)),
    popular: (page = 1) =>
      http.get(`${BASE}/api/home-videos?sort=popular&page=${page}`, `${BASE}/`, null, 11000)
        .then((h) => mapApiItems(h, false)),
    uncensored: (page = 1) =>
      http.get(`${BASE}/api/discover?genre=uncensored&limit=24&page=${page}`, `${BASE}/`, null, 11000)
        .then((h) => mapApiItems(h, true)),
    async detail(url) {
      const html = await http.get(url, `${BASE}/`, null, 12000, 1);
      const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const title = cleanTitle(h1M ? htmlText(h1M[1]) : (metaTag(html, 'og:title') || ''));
      const coverM = html.match(/\/cover\/[^"'\s<>]+\.(?:webp|jpg|jpeg|png)/i);
      const cover = coverM ? absUrl(coverM[0], BASE) : metaTag(html, 'og:image');
      const desc = metaTag(html, 'og:description');

      const rawGenres = [];
      for (const gm of html.matchAll(RE_GENRE)) rawGenres.push(prettyTag(gm[1]));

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

      const isUnc = uncSet.has(normKey(title)) || hasUncensored(rawGenres) || /\buncensored\b/i.test(title);
      return {
        title,
        cover,
        description: desc,
        genres: normalizeGenresList(rawGenres, isUnc),
        studios: [],
        uncensored: isUnc,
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
    },
    resetCache() { uncSet.clear(); }
  };
}
