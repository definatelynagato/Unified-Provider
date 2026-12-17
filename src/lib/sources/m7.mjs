import { SITES, USER_AGENT } from '../config.mjs';
import { escRe } from '../endpoints.mjs';
import { absUrl, cleanTitle, decodeEntities, hasUncensored, htmlText, matchesQuery, metaTag, normKey, parseHtmlTracks } from '../text.mjs';

const BASE = SITES.m7.baseUrl;
const RE_BASE = escRe(BASE);
const RE_CARD = new RegExp(`<a[^>]+href="(${RE_BASE}/anime/[a-z0-9]+)"[^>]*>([\\s\\S]*?)</a>`, 'gi');
const RE_EP = new RegExp(`href="(${RE_BASE}/anime/[a-z0-9]+/(\\d+))"`, 'gi');
const RE_GENRE = new RegExp(`href="${RE_BASE}/(?:genre|tag)/[^"]+"[^>]*>([\\s\\S]*?)</a>`, 'gi');
const RE_CENS = new RegExp(`href="${RE_BASE}/censorship/([^"/?#]+)"`, 'i');

export function createM7Adapter(http) {
  const uncSet = new Set();

  function markUnc(cards) {
    for (const c of cards) uncSet.add(c.id);
    return cards.map((c) => ({ ...c, uncensored: true }));
  }

  function applyUnc(cards) {
    return cards.map((c) => (c.uncensored || uncSet.has(c.id) ? { ...c, uncensored: true } : c));
  }

  function parseCards(html) {
    const out = [];
    const seen = new Set();
    for (const m of html.matchAll(RE_CARD)) {
      const url = m[1];
      if (seen.has(url)) continue;
      const tM = m[0].match(/title="([^"]+)"/i)
              || m[2].match(/class="thumb-title"[^>]*>([\s\S]*?)<\/span>/i)
              || m[2].match(/alt="([^"]+)"/i);
      const title = cleanTitle(tM ? tM[1] : '');
      if (!title) continue;
      seen.add(url);
      const id = normKey(title);
      const imgM = m[2].match(/<img[^>]+src="([^"]+)"/i);
      out.push({
        source: 'm7',
        id,
        title,
        cover: imgM ? absUrl(imgM[1], BASE) : null,
        uncensored: uncSet.has(id) || /\buncensored\b/i.test(title),
        url
      });
    }
    return out;
  }

  return {
    key: 'm7',
    hasUnc: (id) => uncSet.has(id),
    home: () => http.get(`${BASE}/`, `${BASE}/`, null, 15000).then((h) => applyUnc(parseCards(h))),
    search: (query, page = 1) =>
      http.get(`${BASE}/anime?q=${encodeURIComponent(query)}&page=${page}`, `${BASE}/`, null, 15000)
        .then((h) => applyUnc(parseCards(h).filter((c) => matchesQuery(c.title, query)))),
    popular: (page = 1) => http.get(`${BASE}/anime?s=vtt-d&page=${page}`, `${BASE}/`, null, 12000).then((h) => applyUnc(parseCards(h))),
    uncensored: (page = 1) => http.get(`${BASE}/anime?q=censorship%3Aunc&s=vtt-d&page=${page}`, `${BASE}/`, null, 12000)
      .then((h) => markUnc(parseCards(h))),
    async detail(url) {
      const html = await http.get(url.replace(/\/\d+\/?$/, ''), `${BASE}/`, null, 15000, 1);
      const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const title = cleanTitle(h1M ? h1M[1] : (metaTag(html, 'og:title') || ''));
      const coverM = html.match(/<img[^>]+class="[^"]*cover-image[^"]*"[^>]+src="([^"]+)"/i);
      const cover = coverM ? absUrl(coverM[1], BASE) : metaTag(html, 'og:image');
      const descM = html.match(/<div[^>]+class="[^"]*card-body[^"]*"[^>]*>\s*<p>([\s\S]*?)<\/p>/i);
      const desc = descM ? htmlText(descM[1]) : metaTag(html, 'og:description');

      const eps = [];
      const seen = new Set();
      for (const m of html.matchAll(RE_EP)) {
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        const num = parseFloat(m[2]);
        eps.push({ number: num, title: `Episode ${num}`, url: m[1] });
      }
      eps.sort((a, b) => a.number - b.number);

      const genres = [], seenG = new Set();
      for (const gm of html.matchAll(RE_GENRE)) {
        const g = htmlText(gm[1]);
        if (g && !seenG.has(g.toLowerCase())) { seenG.add(g.toLowerCase()); genres.push(g); }
      }
      const censM = html.match(RE_CENS);
      const isUnc = Boolean(censM && /uncensored/i.test(censM[1])) || hasUncensored(genres) || /\buncensored\b/i.test(title);
      if (isUnc && !seenG.has('uncensored')) genres.unshift('Uncensored');

      const statM = html.match(/<li class="status meta-data"[\s\S]{0,200}?<span class="value"[^>]*>([\s\S]*?)<\/span>/i);
      const statTxt = statM ? htmlText(statM[1]).toLowerCase() : '';
      const status = statTxt.includes('ongoing') || statTxt.includes('airing') ? 'ongoing'
        : (statTxt.includes('complete') || statTxt.includes('finished') ? 'completed' : 'unknown');
      const yrM = html.match(/<li class="release-date meta-data"[\s\S]{0,200}?((?:19|20)\d\d)/i);

      return { title, cover, description: desc, status, year: yrM ? yrM[1] : null, genres, studios: [], uncensored: isUnc, episodes: eps };
    },
    async video(epUrl) {
      const html = await http.get(epUrl, `${BASE}/`, null, 15000, 1);
      const embM = html.match(/<iframe[^>]+src="([^"]*\/embed\?[^"]+)"/i);
      if (!embM) return [];
      const eHtml = await http.get(absUrl(decodeEntities(embM[1]), BASE), epUrl, null, 12000, 1);
      const subs = parseHtmlTracks(eHtml, BASE);
      const out = [];
      for (const m of eHtml.matchAll(/<source[^>]+>/gi)) {
        const srcM = m[0].match(/src="([^"]+)"/i);
        if (!srcM) continue;
        const sUrl = decodeEntities(srcM[1]);
        if (sUrl.includes('/watch/')) continue;
        const q = m[0].match(/title="([^"]+)"/i)?.[1] || '720p';
        out.push({ url: sUrl, quality: q, label: `Mirror 7 · ${q}`, container: 'mp4', headers: { Referer: `${BASE}/`, 'User-Agent': USER_AGENT }, subtitles: subs });
      }
      return out.sort((a, b) => parseInt(b.quality, 10) - parseInt(a.quality, 10));
    }
  };
}
