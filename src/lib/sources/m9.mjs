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
  normalizeGenresList,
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
  const uncSet = new Set();

  function markUnc(cards) {
    for (const c of cards) uncSet.add(c.id);
    return cards.map((c) => ({ ...c, uncensored: true }));
  }

  function applyUnc(cards) {
    return cards.map((c) => (c.uncensored || uncSet.has(c.id) ? { ...c, uncensored: true } : c));
  }

  function parseCards(html, filterQuery = null) {
    const ldTitles = new Map();
    for (const lm of html.matchAll(/"url"\s*:\s*"(https?:\/\/[^"]+\/videos\/[^"]+)"\s*,\s*"name"\s*:\s*"([^"]+)"/gi)) {
      try { ldTitles.set(lm[1], JSON.parse(`"${lm[2]}"`)); } catch { ldTitles.set(lm[1], decodeEntities(lm[2])); }
    }

    const byUrl = new Map();
    for (const m of html.matchAll(RE_ANCHOR)) {
      const url = absUrl(m[1], BASE);
      const inner = m[2] || '';
      let entry = byUrl.get(url);
      if (!entry) {
        entry = { url, cover: null, rawTitle: ldTitles.get(url) || '', badgeUnc: false };
        byUrl.set(url, entry);
      }
      if (/\buncensored\b/i.test(inner)) entry.badgeUnc = true;
      if (!entry.cover) {
        const imgM = inner.match(/<img[^>]+src="([^"]+)"/i) || inner.match(/srcSet="([^\s,"]+\.(?:webp|jpg|jpeg|png))/i);
        if (imgM) entry.cover = absUrl(decodeEntities(imgM[1]), BASE);
      }
      if (!entry.rawTitle) {
        const altM = inner.match(/alt="([^"]+)"/i);
        if (altM && altM[1].length > 2) {
          entry.rawTitle = decodeEntities(altM[1]).replace(/\s+(?:cover|poster|thumbnail)$/i, '');
        } else {
          const txt = htmlText(inner).replace(/^(?:(?:Uncensored|Censored|HD|4K|FHD|SUB|DUB)\s+|\d{1,3}:\d{2}(?::\d{2})?\s+)+/gi, '').trim();
          if (txt && txt.length > 2 && !/^\d{1,3}:\d{2}(?::\d{2})?$/.test(txt)) entry.rawTitle = txt;
        }
      }
    }

    const out = [];
    const seenKeys = new Set();
    for (const entry of byUrl.values()) {
      const cleanedRaw = (entry.rawTitle || prettyTag(entry.url.split('/').pop() || ''))
        .replace(/^(?:(?:Uncensored|Censored|HD|4K|FHD|SUB|DUB)\s+|\d{1,3}:\d{2}(?::\d{2})?\s+)+/gi, '')
        .trim();
      const title = seriesTitleFromEp(cleanedRaw);
      if (!title || (filterQuery && !matchesQuery(title, filterQuery))) continue;
      const key = normKey(title);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      const isUnc = entry.badgeUnc || uncSet.has(key) || /\buncensored\b/i.test(cleanedRaw);
      if (isUnc) uncSet.add(key);
      out.push({
        source: 'm9',
        id: key,
        title,
        cover: entry.cover,
        uncensored: isUnc,
        url: entry.url
      });
    }
    return out;
  }

  return {
    key: 'm9',
    hasUnc: (id) => uncSet.has(id),
    home: () => http.get(`${BASE}/videos`, `${BASE}/`, null, 11000).then((h) => applyUnc(parseCards(h))),
    search: (query, page = 1) => {
      const q = encodeURIComponent(query);
      const u = page > 1 ? `${BASE}/search?q=${q}&page=${page}` : `${BASE}/search?q=${q}`;
      return http.get(u, `${BASE}/`, null, 10000).then((h) => applyUnc(parseCards(h, query)));
    },
    popular: (page = 1) =>
      http.get(page > 1 ? `${BASE}/videos?page=${page}` : `${BASE}/videos`, `${BASE}/`, null, 11000).then((h) => applyUnc(parseCards(h))),
    uncensored: (page = 1) =>
      http.get(page > 1 ? `${BASE}/uncensored?page=${page}` : `${BASE}/uncensored`, `${BASE}/`, null, 11000)
        .then((h) => markUnc(parseCards(h))),
    async detail(url) {
      const html = await http.get(url, `${BASE}/`, null, 12000, 1);
      const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const title = seriesTitleFromEp(h1M ? htmlText(h1M[1]) : (metaTag(html, 'og:title') || ''));
      const cover = metaTag(html, 'og:image');
      const desc = metaTag(html, 'og:description');

      const rawGenres = [];
      for (const tm of html.matchAll(RE_TAG)) rawGenres.push(prettyTag(tm[1]));
      const studios = [], seenS = new Set();
      for (const bm of html.matchAll(RE_BRAND)) {
        const s = prettyTag(bm[1]);
        if (s && !seenS.has(s.toLowerCase())) { seenS.add(s.toLowerCase()); studios.push(s); }
      }

      const eps = [];
      const seenEp = new Set();
      const addEp = (epUrl) => {
        const abs = absUrl(epUrl, BASE);
        if (seenEp.has(abs)) return;
        seenEp.add(abs);
        const num = epNumFromText(abs.replace(/\/$/, ''), eps.length + 1);
        eps.push({ number: num, title: `Episode ${num}`, url: abs });
      };
      addEp(url);

      const serM = html.match(RE_SERIES);
      if (serM) {
        try {
          const sHtml = await http.get(absUrl(serM[1], BASE), url, null, 10000);
          for (const em of sHtml.matchAll(RE_ANCHOR)) addEp(em[1]);
        } catch {}
      }
      eps.sort((a, b) => a.number - b.number);

      const isUnc = uncSet.has(normKey(title)) || hasUncensored(rawGenres) || /\buncensored\b/i.test(title) || /\/uncensored/i.test(html);
      return {
        title,
        cover,
        description: desc,
        genres: normalizeGenresList(rawGenres, isUnc),
        studios,
        uncensored: isUnc,
        episodes: eps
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
    },
    resetCache() { uncSet.clear(); }
  };
}
