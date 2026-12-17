import { SITES, USER_AGENT } from '../config.mjs';
import { escRe, HOSTS } from '../endpoints.mjs';
import { settleFast } from '../http.mjs';
import { absUrl, cleanTitle, epNumFromText, hasUncensored, htmlText, matchesQuery, metaTag, normKey, seriesTitleFromEp } from '../text.mjs';

const BASE = SITES.m6.baseUrl;
const OH = HOSTS.m6Host;
const RE_BASE = escRe(BASE);
const RE_CARD = new RegExp(`<a[^>]+href="((?:${RE_BASE})?/watch/[^"]+)"[^>]*class="[^"]*cell card[^"]*"[^>]*>([\\s\\S]*?)</a>`, 'gi');
const RE_EP = new RegExp(`href="((?:${RE_BASE})?/watch/[^"]+)"`, 'gi');
const RE_PLAY = new RegExp(`https://(w\\d+)\\.${escRe(OH)}/play\\?vid=([^&"]+)`, 'i');

export function createM6Adapter(http) {
  let homeCache = null;
  let exploreCache = null;
  let exploreInflight = null;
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
      const epUrl = absUrl(m[1], BASE);
      const block = m[2];
      const tM = block.match(/<p[^>]*class="[^"]*subtitle[^"]*"[^>]*>([\s\S]*?)<\/p>/i) || block.match(/alt="([^"]+)"/i);
      const title = seriesTitleFromEp(tM ? htmlText(tM[1]) : '');
      const key = normKey(title);
      if (!title || seen.has(key)) continue;
      seen.add(key);
      const imgM = block.match(/<img[^>]+src="([^"]+)"/i);
      out.push({
        source: 'm6',
        id: key,
        title,
        cover: imgM ? absUrl(imgM[1], BASE) : null,
        uncensored: uncSet.has(key) || /\buncensored\b/i.test(title),
        url: epUrl
      });
    }
    return out;
  }

  async function ensureExplore() {
    if (exploreCache) return exploreCache;
    if (!exploreInflight) {
      exploreInflight = http.get(`${BASE}/explore`, `${BASE}/`, null, 15000)
        .then((h) => {
          const cards = parseCards(h);
          if (cards.length) exploreCache = cards;
          exploreInflight = null;
          return cards;
        })
        .catch(() => {
          exploreInflight = null;
          return homeCache || [];
        });
    }
    const [res] = await settleFast([exploreInflight], 5000);
    return res?.ok && res.value?.length ? res.value : (homeCache || []);
  }

  return {
    key: 'm6',
    hasUnc: (id) => uncSet.has(id),
    getCachedExplore: () => applyUnc(exploreCache || homeCache || []),
    async home() {
      const cards = parseCards(await http.get(`${BASE}/`, `${BASE}/`, null, 10000));
      if (cards.length) homeCache = cards;
      return applyUnc(cards);
    },
    async popular(page = 1) {
      const cards = await ensureExplore();
      const start = (page - 1) * 24;
      return applyUnc(cards.slice(start, start + 24));
    },
    async uncensored(page = 1) {
      const u = page > 1 ? `${BASE}/genre/uncensored?page=${page}` : `${BASE}/genre/uncensored`;
      return http.get(u, `${BASE}/`, null, 10000).then((h) => markUnc(parseCards(h)));
    },
    async search(query, page = 1) {
      const cards = await ensureExplore();
      const hits = cards.filter((c) => matchesQuery(c.title, query));
      const start = (page - 1) * 24;
      return applyUnc(hits.slice(start, start + 24));
    },
    async detail(url) {
      const html = await http.get(url, `${BASE}/`, null, 10000, 1);
      const title = seriesTitleFromEp(metaTag(html, 'og:title') || '');
      const cover = metaTag(html, 'og:image');
      const desc = metaTag(html, 'og:description');
      const slugBase = (url.split('/watch/')[1] || '').replace(/-\d+$/, '');
      const eps = [];
      const seen = new Set();

      for (const m of html.matchAll(RE_EP)) {
        const eu = absUrl(m[1], BASE);
        const epSlug = eu.split('/watch/')[1] || '';
        if (slugBase && epSlug.replace(/-\d+$/, '') !== slugBase) continue;
        if (seen.has(eu)) continue;
        seen.add(eu);
        const num = epNumFromText(epSlug, eps.length + 1);
        eps.push({ number: num, title: `Episode ${num}`, url: eu });
      }
      if (!eps.length) {
        const n = epNumFromText(url, 1);
        eps.push({ number: n, title: `Episode ${n}`, url });
      }
      eps.sort((a, b) => a.number - b.number);

      const genres = [], seenG = new Set();
      for (const gm of html.matchAll(/"genre"\s*:\s*"([^"]+)"/gi)) {
        const g = cleanTitle(gm[1]);
        if (g && !seenG.has(g.toLowerCase())) { seenG.add(g.toLowerCase()); genres.push(g); }
      }
      const isUnc = uncSet.has(normKey(title)) || hasUncensored(genres) || /\buncensored\b/i.test(title);
      if (isUnc && !seenG.has('uncensored')) genres.unshift('Uncensored');
      return { title, cover, description: desc, genres, studios: [], uncensored: isUnc, episodes: eps };
    },
    async video(epUrl) {
      const html = await http.get(epUrl.replace(/\/watch\//i, '/embed/'), `${BASE}/`, null, 10000, 1);
      const out = [];
      const seen = new Set();
      for (const m of html.matchAll(/mirrorurl"\s*:\s*"([^"]+)"/gi)) {
        const playM = m[1].replace(/\\\//g, '/').match(RE_PLAY);
        if (!playM) continue;
        const direct = `https://${playM[1]}.${OH}/video/${encodeURIComponent(decodeURIComponent(playM[2]))}`;
        if (seen.has(direct)) continue;
        seen.add(direct);
        out.push({
          url: direct,
          quality: '720p',
          label: 'Mirror 6 · 720p AV1',
          container: 'mp4',
          headers: { Referer: `https://${playM[1]}.${OH}/`, 'User-Agent': USER_AGENT },
          subtitles: []
        });
      }
      return out;
    },
    resetCache() { homeCache = null; exploreCache = null; }
  };
}
