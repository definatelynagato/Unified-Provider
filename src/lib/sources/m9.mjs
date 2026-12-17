import { SITES, USER_AGENT } from '../config.mjs';
import { escRe } from '../endpoints.mjs';
import {
  absUrl,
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

const BASE = SITES.m9.baseUrl;
const RE_BASE = escRe(BASE);
const RE_ANCHOR = new RegExp(`<a[^>]+href="(?:${RE_BASE})?(/videos/[^"?#]+)"[^>]*>([\\s\\S]*?)</a>`, 'gi');
const RE_SERIES = /href="(\/series\/[^"?#]+)"/i;
const RE_TAG = /href="\/tags\/([^"?#]+)"/gi;
const RE_BRAND = /href="\/brands\/([^"?#]+)"/gi;

export function createM9Adapter(http) {
  function parseCards(html, filterQuery = null) {
    const byUrl = new Map();
    for (const m of html.matchAll(RE_ANCHOR)) {
      const url = absUrl(m[1], BASE);
      const inner = m[2] || '';
      let entry = byUrl.get(url);
      if (!entry) {
        entry = { url, cover: null, rawTitle: '' };
        byUrl.set(url, entry);
      }
      if (!entry.cover) {
        const imgM = inner.match(/<img[^>]+src="([^"]+)"/i) || inner.match(/srcSet="([^\s,"]+\.(?:webp|jpg|jpeg|png))/i);
        if (imgM) entry.cover = absUrl(decodeEntities(imgM[1]), BASE);
      }
      if (!entry.rawTitle) {
        const txt = htmlText(inner);
        if (txt && txt.length > 2 && !/^\d+:\d+$/.test(txt)) entry.rawTitle = txt;
        else {
          const altM = inner.match(/alt="([^"]+)"/i);
          if (altM) entry.rawTitle = decodeEntities(altM[1]);
        }
      }
    }

    const out = [];
    const seenKeys = new Set();
    for (const entry of byUrl.values()) {
      const title = seriesTitleFromEp((entry.rawTitle || prettyTag(entry.url.split('/').pop() || '')).replace(/^\d{1,2}:\d{2}\s+/, ''));
      if (!title || (filterQuery && !matchesQuery(title, filterQuery))) continue;
      const key = normKey(title);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      out.push({
        source: 'm9',
        id: key,
        title,
        cover: entry.cover,
        uncensored: /\buncensored\b/i.test(entry.rawTitle || ''),
        url: entry.url
      });
    }
    return out;
  }

  return {
    key: 'm9',
    home: () => http.get(`${BASE}/videos`, `${BASE}/`, null, 11000).then((h) => parseCards(h)),
    search: (query, page = 1) => {
      const q = encodeURIComponent(query);
      const u = page > 1 ? `${BASE}/search?q=${q}&page=${page}` : `${BASE}/search?q=${q}`;
      return http.get(u, `${BASE}/`, null, 10000).then((h) => parseCards(h, query));
    },
    popular: (page = 1) =>
      http.get(page > 1 ? `${BASE}/videos?page=${page}` : `${BASE}/videos`, `${BASE}/`, null, 11000).then((h) => parseCards(h)),
    uncensored: () =>
      http.get(`${BASE}/uncensored`, `${BASE}/`, null, 11000).then((h) => parseCards(h).map((c) => ({ ...c, uncensored: true }))),
    async detail(url) {
      const html = await http.get(url, `${BASE}/`, null, 12000, 1);
      const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const title = seriesTitleFromEp(h1M ? htmlText(h1M[1]) : (metaTag(html, 'og:title') || ''));
      const cover = metaTag(html, 'og:image');
      const desc = metaTag(html, 'og:description');

      const genres = [], seenG = new Set();
      for (const tm of html.matchAll(RE_TAG)) {
        const g = prettyTag(tm[1]);
        if (g && !seenG.has(g.toLowerCase())) { seenG.add(g.toLowerCase()); genres.push(g); }
      }
      const studios = [], seenS = new Set();
      for (const bm of html.matchAll(RE_BRAND)) {
        const s = prettyTag(bm[1]);
        if (s && !seenS.has(s.toLowerCase())) { seenS.add(s.toLowerCase()); studios.push(s); }
      }

      const eps = [];
      const seenEp = new Set();
      const addEp = (epUrl, label) => {
        const abs = absUrl(epUrl, BASE);
        if (seenEp.has(abs)) return;
        seenEp.add(abs);
        const num = epNumFromText(abs.replace(/\/$/, ''), eps.length + 1);
        eps.push({ number: num, title: `Episode ${num}`, url: abs, _label: label });
      };
      addEp(url, title);

      const serM = html.match(RE_SERIES);
      if (serM) {
        try {
          const sHtml = await http.get(absUrl(serM[1], BASE), url, null, 10000);
          for (const em of sHtml.matchAll(RE_ANCHOR)) {
            addEp(em[1], htmlText(em[2] || ''));
          }
        } catch {}
      }
      eps.sort((a, b) => a.number - b.number);

      return {
        title,
        cover,
        description: desc,
        genres,
        studios,
        uncensored: hasUncensored(genres) || /\buncensored\b/i.test(title) || /\/uncensored/i.test(html),
        episodes: eps.map(({ _label, ...e }) => e)
      };
    },
    async video(epUrl) {
      const html = await http.get(epUrl, `${BASE}/`, null, 12000, 1);
      const subs = [];
      const seenSub = new Set();
      for (const sm of html.matchAll(/https?:\/\/[^"'\s<>\\]+\.vtt(?:\?[^"'\s<>\\]*)?/gi)) {
        const su = decodeEntities(sm[0]);
        if (seenSub.has(su)) continue;
        seenSub.add(su);
        subs.push({ url: su, lang: 'en', label: 'English', format: 'vtt' });
      }

      const rawUrls = [...new Set(html.match(/https?:\/\/[^"'\s<>\\]+\.(?:m3u8|mp4)(?:\?[^"'\s<>\\]*)?/gi) || [])]
        .filter((u) => !/preview\.mp4/i.test(u));

      const streams = rawUrls.map((u) => {
        const isHls = /\.m3u8/i.test(u);
        return {
          url: decodeEntities(u),
          quality: '1080p',
          label: 'Mirror 9 · 1080p',
          container: isHls ? 'hls' : 'mp4',
          headers: { Referer: `${BASE}/`, 'User-Agent': USER_AGENT },
          subtitles: subs
        };
      });
      return streams.sort((a, b) => (a.container === 'hls' ? -1 : 1) - (b.container === 'hls' ? -1 : 1));
    }
  };
}
