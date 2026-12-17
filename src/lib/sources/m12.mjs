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
  normalizeGenresList,
  normKey,
  prettyTag
} from '../text.mjs';

const BASE = SITES.m12.baseUrl;
const RE_CARD = /<a[^>]+href="(\/catalogue\/([^"/?#]+)(?:\/[^"?#]+)?)"[^>]*>([\s\S]*?)<\/a>/gi;
const RE_GENRE = /href="\/genres\/([^"?#]+)"/gi;

function extractAllSeriesJson(html) {
  const idx = html.indexOf('\\"allSeries\\":[{');
  if (idx === -1) return [];
  const arrStart = html.indexOf('[', idx);
  if (arrStart === -1) return [];
  let depth = 0, inStr = false, esc = false, arrEnd = -1;
  for (let i = arrStart; i < html.length; i++) {
    const ch = html[i];
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (!inStr) {
      if (ch === '[') depth++;
      else if (ch === ']') {
        if (--depth === 0) { arrEnd = i + 1; break; }
      }
    }
  }
  if (arrEnd <= arrStart) return [];
  try {
    const rawEsc = html.slice(arrStart, arrEnd).replace(/\r/g, '\\r').replace(/\n/g, '\\n');
    const jsonStr = JSON.parse(`"${rawEsc}"`);
    const parsed = JSON.parse(jsonStr);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function createM12Adapter(http) {
  let catCache = null;
  let catInflight = null;
  const bySlug = new Map();
  const uncSet = new Set();

  function parseHtmlCards(html, filterQuery = null, uncensoredHint = false) {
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
      const id = normKey(title);
      const isUnc = uncensoredHint || uncSet.has(id) || /\buncensored\b/i.test(title);
      if (isUnc) uncSet.add(id);
      out.push({
        source: 'm12',
        id,
        title,
        cover: imgM ? absUrl(decodeEntities(imgM[1]), BASE) : null,
        uncensored: isUnc,
        url: seriesUrl
      });
    }
    return out;
  }

  function mapSeriesRecord(s) {
    const eps = Array.isArray(s.episodes) ? s.episodes : [];
    const firstEp = eps[0] || {};
    const title = cleanTitle(s.title || prettyTag(s.slug));
    const id = normKey(title);
    const rawTags = [];
    let yr = null, cover = null, desc = null, studio = null;
    const altTitles = [];
    for (const ep of eps) {
      if (!cover && ep.poster) cover = ep.poster;
      if (!yr && ep.releaseDate) yr = String(ep.releaseDate).slice(0, 4);
      if (!studio && ep.producer) studio = ep.producer;
      if (!desc && ep.description && ep.description !== '$undefined') desc = ep.description;
      if (!desc && ep.synopsis && ep.synopsis !== '$undefined') desc = ep.synopsis;
      for (const t of ep.tags || []) rawTags.push(prettyTag(t));
      for (const at of ep.alternativeTitles || []) if (at) altTitles.push(at);
    }
    if (!desc && s.description && s.description !== '$undefined') desc = s.description;
    const isUnc = hasUncensored(rawTags) || /\buncensored\b/i.test(title);
    if (isUnc) uncSet.add(id);
    const genres = normalizeGenresList(rawTags, isUnc);
    const card = {
      source: 'm12',
      id,
      slug: s.slug,
      title,
      englishTitle: altTitles[0] || null,
      year: yr && /^\d{4}$/.test(yr) ? yr : null,
      cover: cover || null,
      genres,
      studios: studio ? [studio] : [],
      description: desc || null,
      uncensored: isUnc,
      url: `${BASE}/catalogue/${s.slug}`,
      _episodes: eps
    };
    bySlug.set(s.slug, card);
    return card;
  }

  async function ensureCatalog() {
    if (catCache) return catCache;
    if (catInflight) return catInflight;
    catInflight = http.get(`${BASE}/catalogue`, `${BASE}/`, null, 14000)
      .then((html) => {
        const list = extractAllSeriesJson(html);
        if (list.length) {
          catCache = list.filter((s) => s?.slug && s?.title).map(mapSeriesRecord);
          return catCache;
        }
        return parseHtmlCards(html);
      })
      .catch(() => [])
      .finally(() => { catInflight = null; });
    return catInflight;
  }

  return {
    key: 'm12',
    hasUnc: (id) => uncSet.has(id),
    getCachedCatalog: () => catCache || [],
    async home() {
      const cat = await ensureCatalog();
      return cat.slice(0, 24);
    },
    async search(query, page = 1) {
      const cat = await ensureCatalog();
      const hits = cat.filter((c) => {
        const hay = `${c.title} ${c.englishTitle || ''} ${c.slug || ''} ${(c.genres || []).join(' ')} ${(c.studios || []).join(' ')}`;
        return matchesQuery(hay, query);
      });
      const start = (page - 1) * 24;
      return hits.slice(start, start + 24);
    },
    async popular(page = 1) {
      const cat = await ensureCatalog();
      const start = (page - 1) * 24;
      return cat.slice(start, start + 24);
    },
    async uncensored(page = 1) {
      const cat = await ensureCatalog();
      const uncs = cat.filter((c) => c.uncensored);
      if (uncs.length) {
        const start = (page - 1) * 24;
        return uncs.slice(start, start + 24);
      }
      return http.get(`${BASE}/genres/uncensored?page=${page}`, `${BASE}/`, null, 11000)
        .then((h) => parseHtmlCards(h, null, true));
    },
    async detail(url) {
      const parts = url.replace(BASE, '').split('/').filter(Boolean);
      const slug = parts[1] || parts[0];
      await ensureCatalog();
      const cached = bySlug.get(slug);
      if (cached?._episodes?.length) {
        const eps = cached._episodes.map((ep, i) => ({
          number: epNumFromText(ep.slug || ep.title || '', i + 1),
          title: ep.title || `Episode ${i + 1}`,
          url: `${BASE}/catalogue/${slug}/${ep.slug}`,
          thumbnail: ep.poster || cached.cover || null,
          date: ep.releaseDate ? String(ep.releaseDate).slice(0, 10) : null
        })).sort((a, b) => a.number - b.number);
        return {
          title: cached.title,
          englishTitle: cached.englishTitle,
          year: cached.year,
          cover: cached.cover,
          description: cached.description,
          genres: cached.genres,
          studios: cached.studios,
          uncensored: cached.uncensored,
          episodes: eps
        };
      }

      const seriesUrl = `${BASE}/catalogue/${slug}`;
      const html = await http.get(seriesUrl, `${BASE}/`, null, 12000, 1);
      const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const title = cleanTitle(h1M ? htmlText(h1M[1]) : (metaTag(html, 'og:title') || prettyTag(slug)));
      const posterM = html.match(/https?:\/\/[^"'\s<>\\]+\/posters\/[^"'\s<>\\]+/i);
      const cover = posterM ? decodeEntities(posterM[0]) : metaTag(html, 'og:image');
      const desc = metaTag(html, 'og:description');

      const rawGenres = [];
      for (const gm of html.matchAll(RE_GENRE)) rawGenres.push(prettyTag(gm[1]));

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
      const urls = [...new Set(html.match(/https?:\/\/[^"'\s<>\\]+\.m3u8(?:\?[^"'\s<>\\]*)?/gi) || [])];
      return urls.map((raw) => ({
        url: decodeEntities(raw),
        quality: '1080p',
        label: 'Mirror 12 · 1080p',
        container: 'hls',
        headers: { Referer: `${BASE}/`, Origin: BASE, 'User-Agent': USER_AGENT },
        subtitles: []
      }));
    },
    resetCache() { catCache = null; bySlug.clear(); uncSet.clear(); }
  };
}
