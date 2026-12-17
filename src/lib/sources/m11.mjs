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

const BASE = SITES.m11.baseUrl;
const RE_BASE = escRe(BASE);
const RE_CARD = new RegExp(`<a[^>]+href="(${RE_BASE}/videos/\\d+/[^"?#]+)"[^>]*title="([^"]+)"[^>]*>([\\s\\S]*?)</a>`, 'gi');
const RE_TAG = new RegExp(`href="${RE_BASE}/(?:tags|categories)/([^"/]+)/"`, 'gi');

export function createM11Adapter(http) {
  function parseCards(html, filterQuery = null, uncensoredHint = false) {
    const out = [];
    const seen = new Set();
    for (const m of html.matchAll(RE_CARD)) {
      const url = m[1];
      const rawTitle = decodeEntities(m[2]);
      const title = seriesTitleFromEp(rawTitle);
      if (!title || (filterQuery && !matchesQuery(title, filterQuery))) continue;
      const key = normKey(title);
      if (!key || seen.has(key)) continue;
      seen.add(key);

      const body = m[3] || '';
      const imgM = body.match(/srcset="([^\s,"]+)/i) || body.match(/data-original="([^"]+)"/i) || body.match(/<img[^>]+src="([^"]+)"/i);
      const cover = imgM && !imgM[1].startsWith('data:') ? absUrl(decodeEntities(imgM[1]), BASE) : null;
      out.push({
        source: 'm11',
        id: key,
        title,
        cover,
        uncensored: uncensoredHint || /\buncensored\b/i.test(rawTitle),
        url
      });
    }
    return out;
  }

  return {
    key: 'm11',
    home: () => http.get(`${BASE}/latest-updates/`, `${BASE}/`, null, 11000).then((h) => parseCards(h)),
    search: (query, page = 1) => {
      const q = encodeURIComponent(query);
      const u = page > 1 ? `${BASE}/search/${q}/${page}/` : `${BASE}/search/${q}/`;
      return http.get(u, `${BASE}/`, null, 11000).then((h) => parseCards(h, query));
    },
    popular: (page = 1) =>
      http.get(page > 1 ? `${BASE}/most-populars/${page}/` : `${BASE}/most-populars/`, `${BASE}/`, null, 11000).then((h) => parseCards(h)),
    uncensored: () =>
      http.get(`${BASE}/categories/uncensoredable-hentai-d3/`, `${BASE}/`, null, 11000).then((h) => parseCards(h, null, true)),
    async detail(url) {
      const html = await http.get(url, `${BASE}/`, null, 12000, 1);
      const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const rawTitle = h1M ? htmlText(h1M[1]) : (metaTag(html, 'og:title') || '');
      const title = seriesTitleFromEp(cleanTitle(rawTitle));
      const cover = metaTag(html, 'og:image');
      const desc = metaTag(html, 'og:description');

      const genres = [], seenG = new Set();
      for (const tm of html.matchAll(RE_TAG)) {
        const g = prettyTag(tm[1].replace(/-d\d+$|-vids$/i, ''));
        if (g && !seenG.has(g.toLowerCase())) { seenG.add(g.toLowerCase()); genres.push(g); }
      }

      const n = epNumFromText(url, 1);
      const eps = [{ number: n, title: `Episode ${n}`, url }];
      const seenEp = new Set([url]);
      const baseSlug = normKey(title);
      if (baseSlug) {
        for (const m of html.matchAll(RE_CARD)) {
          if (seenEp.has(m[1])) continue;
          if (!normKey(seriesTitleFromEp(decodeEntities(m[2]))).startsWith(baseSlug.slice(0, 12))) continue;
          seenEp.add(m[1]);
          const num = epNumFromText(m[1], eps.length + 1);
          eps.push({ number: num, title: `Episode ${num}`, url: m[1] });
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
      const out = [];
      const specs = [
        ['video_alt_url2', 'video_alt_url2_text', '1080p'],
        ['video_alt_url', 'video_alt_url_text', '720p'],
        ['video_url', 'video_url_text', '480p']
      ];
      const seen = new Set();
      for (const [uKey, tKey, defQ] of specs) {
        const uM = html.match(new RegExp(`${uKey}:\\s*'([^']+)'`));
        if (!uM || !/^https?:\/\//i.test(uM[1])) continue;
        const rawUrl = decodeEntities(uM[1]);
        if (seen.has(rawUrl)) continue;
        seen.add(rawUrl);
        const qM = html.match(new RegExp(`${tKey}:\\s*'([^']+)'`));
        const quality = qM?.[1] || defQ;
        out.push({
          url: rawUrl,
          quality,
          label: `Mirror 11 · ${quality}`,
          container: /\.m3u8/i.test(rawUrl) ? 'hls' : 'mp4',
          headers: { Referer: `${BASE}/`, 'User-Agent': USER_AGENT },
          subtitles: []
        });
      }
      return out;
    }
  };
}
