import { SITES, USER_AGENT } from '../config.mjs';
import { escRe } from '../endpoints.mjs';
import { settleFast } from '../http.mjs';
import { cleanTitle, epNumFromText, hasUncensored, htmlText, matchScore, matchesQuery, matchesWholeWords, metaTag, normKey, prettyTag, romajiNorm, seriesTitleFromEp } from '../text.mjs';

const BASE = SITES.m3.baseUrl;
const RE_STREAM = new RegExp(`${escRe(BASE)}/stream/([^/]+)/`, 'i');

function extractCatalogPaths(html) {
  return [...new Set([...html.matchAll(/src="(\/assets\/hea-catalog-\d+-[^"]+\.js)"/gi)].map((m) => m[1]))];
}

export function createM3Adapter(http) {
  let catPaths = null;
  let catCache = null;
  let catInflight = null;
  const uncSet = new Set();
  const metaIndex = new Map();

  function parseHome(html) {
    const paths = extractCatalogPaths(html);
    if (paths.length) catPaths = paths;
    const out = [];
    const seen = new Set();
    for (const m of html.matchAll(/<a[^>]+href="(\/hentai\/([^"]+))"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const epSlug = m[2];
      const title = seriesTitleFromEp(htmlText(m[3]));
      const sSlug = epSlug.replace(/-\d+$/, '');
      if (!title || seen.has(sSlug)) continue;
      seen.add(sSlug);
      out.push({
        source: 'm3',
        id: normKey(title),
        title,
        cover: `${BASE}/stream/${epSlug}/media/cover.jpg`,
        uncensored: uncSet.has(sSlug) || /\buncensored\b/i.test(title),
        url: `${BASE}/series/${sSlug}`
      });
    }
    return out;
  }

  function parseCatalogChunks(scripts) {
    const list = [];
    const bySlug = new Map();
    const re = /\{\s*slug:"([^"]+)",title:"([^"]+)"(?:,titles:\{([^}]*)\})?,series:\{slug:"([^"]+)",name:"([^"]+)"/g;

    for (const js of scripts) {
      if (!js) continue;
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(js)) !== null) {
        const sSlug = m[4];
        const nextIdx = js.indexOf(',[', re.lastIndex);
        const tail = js.slice(re.lastIndex, nextIdx !== -1 ? Math.min(nextIdx, re.lastIndex + 900) : re.lastIndex + 900);
        const isUnc = /censored:false/i.test(tail) || /credits:\{[^}]*uncensored/i.test(tail) || /\buncensored\b/i.test(`${m[2]} ${m[5]}`);
        if (isUnc) uncSet.add(sSlug);
        const views = parseInt(tail.match(/views:(\d+)/)?.[1] || '0', 10);

        if (bySlug.has(sSlug)) {
          const prev = bySlug.get(sSlug);
          if (isUnc) prev.uncensored = true;
          if (views > prev.views) prev.views = views;
          continue;
        }

        const eng = m[3]?.match(/english:"([^"]*)"/)?.[1] || '';
        const nat = m[3]?.match(/native:"([^"]*)"/)?.[1] || '';
        const studio = tail.match(/studio:"([^"]+)"/)?.[1] || '';
        const year = tail.match(/released:"(\d{4})/)?.[1] || null;
        const dur = tail.match(/duration:(\d+)/)?.[1];
        const tagsStr = tail.match(/tags:\[([^\]]*)\]/)?.[1] || '';
        const genres = [...tagsStr.matchAll(/"([^"]+)"/g)].slice(0, 10).map((t) => prettyTag(t[1]));
        if (isUnc && !hasUncensored(genres)) genres.unshift('Uncensored');

        const idKey = normKey(m[5] || sSlug);
        const entry = {
          source: 'm3',
          id: idKey,
          slug: sSlug,
          title: m[5] || seriesTitleFromEp(m[2]),
          englishTitle: eng,
          nativeTitle: nat,
          studio,
          year,
          durationMins: dur ? Math.max(1, Math.round(parseInt(dur, 10) / 60)) : null,
          views,
          genres,
          uncensored: isUnc,
          cover: `${BASE}/stream/${m[1]}/media/cover.jpg`,
          url: `${BASE}/series/${sSlug}`
        };
        bySlug.set(sSlug, entry);
        list.push(entry);
        metaIndex.set(idKey, entry);
        const rk = romajiNorm(entry.title);
        if (rk && !metaIndex.has(rk)) metaIndex.set(rk, entry);
        if (eng) {
          const ek = normKey(eng);
          if (ek && !metaIndex.has(ek)) metaIndex.set(ek, entry);
        }
      }
    }
    return list;
  }

  async function loadCatalog() {
    if (catCache) return catCache;
    if (catInflight) return catInflight;

    catInflight = (async () => {
      try {
        if (!catPaths?.length) {
          catPaths = extractCatalogPaths(await http.get(`${BASE}/`, `${BASE}/`, null, 10000));
        }
        if (!catPaths?.length) return [];
        const res = await settleFast(catPaths.map((p) => http.get(`${BASE}${p}`, `${BASE}/`, null, 15000)), 12000);
        const list = parseCatalogChunks(res.map((r) => (r?.ok ? r.value : '')));
        if (list.length) catCache = list;
        return list;
      } catch {
        return [];
      } finally {
        catInflight = null;
      }
    })();
    return catInflight;
  }

  return {
    key: 'm3',
    getMetaIndex: () => metaIndex,
    getCachedCatalog: () => catCache || [],
    loadCatalog,
    async home() {
      const html = await http.get(`${BASE}/`, `${BASE}/`, null, 10000);
      const items = parseHome(html);
      if (!catCache) await settleFast([loadCatalog()], 3500);
      return items.map((it) => {
        const sSlug = it.url.split('/series/')[1];
        return sSlug && uncSet.has(sSlug) ? { ...it, uncensored: true } : it;
      });
    },
    async popular(page = 1, uncOnly = false) {
      const list = await loadCatalog();
      const pool = uncOnly ? list.filter((it) => it.uncensored) : [...list];
      pool.sort((a, b) => (b.views || 0) - (a.views || 0));
      const start = (page - 1) * 24;
      return pool.slice(start, start + 24);
    },
    uncensored: () => loadCatalog().then((list) =>
      list.filter((it) => it.uncensored).sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 24)
    ),
    async search(query, page = 1) {
      const qSlug = normKey(query);
      const directP = page === 1 && qSlug
        ? http.get(`${BASE}/series/${encodeURIComponent(qSlug)}`, `${BASE}/`, null, 5000).then((h) => {
            if (!h.includes('href="/hentai/')) return null;
            const title = cleanTitle(metaTag(h, 'og:title') || query);
            const cov = metaTag(h, 'og:image')?.replace('/media/still.jpg', '/media/cover.jpg') || null;
            const hm = metaIndex.get(normKey(title) || qSlug);
            return {
              source: 'm3',
              id: qSlug,
              title: title || query,
              englishTitle: hm?.englishTitle || null,
              genres: hm?.genres || [],
              views: hm?.views || 0,
              uncensored: uncSet.has(qSlug) || Boolean(hm?.uncensored) || /\buncensored\b/i.test(title),
              cover: cov,
              url: `${BASE}/series/${qSlug}`
            };
          }).catch(() => null)
        : Promise.resolve(null);

      const [list, directHit] = await Promise.all([loadCatalog(), directP]);
      const seen = new Set(directHit ? [directHit.id] : []);
      const matches = [];

      for (const it of list) {
        if (seen.has(it.id)) continue;
        const tagStr = (it.genres || []).join(' ');
        if (matchesQuery(it.title, query)
         || (it.englishTitle && matchesWholeWords(it.englishTitle, query))
         || (it.slug && matchesWholeWords(it.slug, query))
         || (tagStr && matchesWholeWords(tagStr, query))) {
          seen.add(it.id);
          matches.push(it);
        }
      }
      matches.sort((a, b) =>
        (matchScore(b.title, b.englishTitle, query) - matchScore(a.title, a.englishTitle, query))
        || ((b.views || 0) - (a.views || 0))
      );

      const out = page === 1 && directHit ? [directHit, ...matches] : matches;
      const start = (page - 1) * 24;
      return out.slice(start, start + 24);
    },
    async detail(url) {
      const sUrl = url.includes('/hentai/') ? `${BASE}/series/${url.split('/hentai/')[1].replace(/-\d+$/, '')}` : url;
      const html = await http.get(sUrl, `${BASE}/`, null, 10000, 1);
      const title = cleanTitle(metaTag(html, 'og:title') || '');
      const cover = metaTag(html, 'og:image')?.replace('/media/still.jpg', '/media/cover.jpg') || null;
      const desc = metaTag(html, 'og:description');

      const eps = [];
      const seen = new Set();
      for (const m of html.matchAll(/href="(\/hentai\/([^"]+))"/gi)) {
        const eu = `${BASE}${m[1]}`;
        if (seen.has(eu)) continue;
        seen.add(eu);
        const num = epNumFromText(m[2], eps.length + 1);
        eps.push({ number: num, title: `Episode ${num}`, url: eu, thumbnail: `${BASE}/stream/${m[2]}/media/still.jpg` });
      }
      if (!eps.length && url.includes('/hentai/')) {
        const n = epNumFromText(url, 1);
        const slugOnly = url.split('/hentai/')[1].split(/[?#]/)[0];
        eps.push({ number: n, title: `Episode ${n}`, url, thumbnail: slugOnly ? `${BASE}/stream/${slugOnly}/media/still.jpg` : null });
      }
      eps.sort((a, b) => a.number - b.number);

      const sSlug = sUrl.split('/series/')[1]?.split('?')[0] || '';
      const hm = metaIndex.get(normKey(title)) || metaIndex.get(sSlug);
      const isUnc = (sSlug && uncSet.has(sSlug)) || Boolean(hm?.uncensored) || /\buncensored\b/i.test(title);
      const genres = [...(hm?.genres || [])];
      if (isUnc && !hasUncensored(genres)) genres.unshift('Uncensored');

      return {
        title,
        englishTitle: hm?.englishTitle || null,
        nativeTitle: hm?.nativeTitle || null,
        year: hm?.year || null,
        durationMins: hm?.durationMins || null,
        cover,
        description: desc,
        genres,
        studios: hm?.studio ? [hm.studio] : [],
        uncensored: isUnc,
        episodes: eps
      };
    },
    async video(epUrl) {
      const html = await http.get(epUrl, `${BASE}/`, null, 10000, 1);
      const img = metaTag(html, 'og:image') || '';
      const streamId = img.match(RE_STREAM)?.[1]
                    || html.match(/\/stream\/([a-z0-9-]+)\//i)?.[1];
      if (!streamId) return [];
      return [{
        url: `${BASE}/stream/${streamId}/master.m3u8`,
        quality: '1080p',
        label: 'Mirror 3 · 1080p HLS',
        container: 'hls',
        headers: { Referer: `${BASE}/`, Origin: BASE, 'User-Agent': USER_AGENT },
        subtitles: []
      }];
    },
    resetCache() { catCache = null; uncSet.clear(); metaIndex.clear(); }
  };
}
