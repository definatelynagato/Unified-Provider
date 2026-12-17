import { SITES, USER_AGENT } from '../config.mjs';
import { escRe } from '../endpoints.mjs';
import { decodeEntities, epNumFromText, hasUncensored, htmlText, matchesQuery, metaTag, normKey, seriesTitleFromEp } from '../text.mjs';

const BASE = SITES.m8.baseUrl;
const RE_BASE = escRe(BASE);
const RE_CARD_TITLE = new RegExp(`<a[^>]+href="(${RE_BASE}/[^"]+)"[^>]*title="([^"]+)"`, 'i');
const RE_CARD_HREF = new RegExp(`<a[^>]+href="(${RE_BASE}/[^"]+)"`, 'i');
const RE_EP_LINK = new RegExp(`href="(${RE_BASE}/[a-z0-9-]+-episode-(\\d+)/?)"`, 'gi');
const RE_GENRE_LINK = new RegExp(`href="${RE_BASE}/(?:genres|tag)/[^"]+"[^>]*>([^<]+)</a>`, 'gi');

export function createM8Adapter(http) {
  const uncSet = new Set();

  function markUnc(cards) {
    for (const c of cards) uncSet.add(c.id);
    return cards.map((c) => ({ ...c, uncensored: true }));
  }

  function applyUnc(cards) {
    return cards.map((c) => (c.uncensored || uncSet.has(c.id) ? { ...c, uncensored: true } : c));
  }

  function parseCards(html, filterQuery = null) {
    const slice = html.split('<aside')[0] || html;
    const out = [];
    const seen = new Set();

    for (const m of slice.matchAll(/<article[^>]*>([\s\S]*?)<\/article>/gi)) {
      const art = m[0];
      const linkM = art.match(RE_CARD_TITLE) || art.match(RE_CARD_HREF);
      if (!linkM) continue;
      const url = linkM[1];
      if (url.includes('/anime/') || url.includes('/tag/')) continue;
      const rawTitle = linkM[2] || art.match(/alt="([^"]+)"/i)?.[1] || '';
      const title = seriesTitleFromEp(rawTitle);
      if (!title || (filterQuery && !matchesQuery(title, filterQuery))) continue;
      const key = normKey(title);
      if (seen.has(key)) continue;
      seen.add(key);
      const thumbM = art.match(/data-main-thumb="([^"]+)"/i) || art.match(/<img[^>]+src="([^"]+)"/i);
      const isUnc = /\btag-uncensored\b/i.test(art) || /\buncensored\b/i.test(rawTitle) || uncSet.has(key);
      if (isUnc) uncSet.add(key);
      out.push({
        source: 'm8',
        id: key,
        title,
        cover: thumbM ? thumbM[1] : null,
        uncensored: isUnc,
        url
      });
    }
    return out;
  }

  return {
    key: 'm8',
    hasUnc: (id) => uncSet.has(id),
    home: () => http.get(`${BASE}/`, `${BASE}/`, null, 10000).then((h) => applyUnc(parseCards(h))),
    search: (query, page = 1) => {
      const path = page > 1 ? `/page/${page}/?s=${encodeURIComponent(query)}` : `/?s=${encodeURIComponent(query)}`;
      return http.get(`${BASE}${path}`, `${BASE}/`, null, 9000).then((h) => applyUnc(parseCards(h, query)));
    },
    popular: (page = 1) => {
      const path = page > 1 ? `/page/${page}/?filter=popular` : '/?filter=popular';
      return http.get(`${BASE}${path}`, `${BASE}/`, null, 10000).then((h) => applyUnc(parseCards(h)));
    },
    uncensored: (page = 1) => {
      const path = page > 1 ? `/genres/uncensored/page/${page}/` : '/genres/uncensored/';
      return http.get(`${BASE}${path}`, `${BASE}/`, null, 10000).then((h) => markUnc(parseCards(h)));
    },
    async detail(url) {
      const html = await http.get(url, `${BASE}/`, null, 10000, 1);
      const title = seriesTitleFromEp(metaTag(html, 'og:title') || '');
      const cover = metaTag(html, 'og:image');
      const desc = metaTag(html, 'og:description');
      const n = epNumFromText(url.replace(/\/$/, ''), 1);
      const eps = [{ number: n, title: `Episode ${n}`, url }];
      const seen = new Set([url]);
      const baseSlug = normKey(title);

      for (const m of html.matchAll(RE_EP_LINK)) {
        if (seen.has(m[1])) continue;
        if (baseSlug && !m[1].includes(baseSlug.slice(0, 12))) continue;
        seen.add(m[1]);
        const num = parseFloat(m[2]);
        eps.push({ number: num, title: `Episode ${num}`, url: m[1] });
      }
      eps.sort((a, b) => a.number - b.number);

      const mainHtml = html.split('<aside')[0] || html;
      const artSlice = mainHtml.includes('<article') ? mainHtml.slice(mainHtml.indexOf('<article')) : mainHtml;
      const genres = [], seenG = new Set();
      for (const gm of artSlice.matchAll(RE_GENRE_LINK)) {
        const g = htmlText(gm[1]);
        if (g && !seenG.has(g.toLowerCase())) { seenG.add(g.toLowerCase()); genres.push(g); }
      }
      return { title, cover, description: desc, genres, studios: [], uncensored: /\btag-uncensored\b/i.test(artSlice) || hasUncensored(genres) || /\buncensored\b/i.test(title), episodes: eps };
    },
    async video(epUrl) {
      const html = await http.get(epUrl, `${BASE}/`, null, 10000, 1);
      const itemM = html.match(/data-item="([^"]+)"/i);
      if (!itemM) return [];
      let item;
      try { item = JSON.parse(decodeEntities(itemM[1])); } catch { return []; }
      return (item.sources || [])
        .map((s) => s?.src?.replace(/\\\//g, '/'))
        .filter(Boolean)
        .map((url) => ({
          url,
          quality: '720p',
          label: 'Mirror 8 · 720p',
          container: /\.m3u8/i.test(url) ? 'hls' : 'mp4',
          headers: { Referer: `${BASE}/`, 'User-Agent': USER_AGENT },
          subtitles: []
        }));
    }
  };
}
