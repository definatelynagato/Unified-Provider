import { SITES, USER_AGENT } from '../config.mjs';
import { escRe, HOSTS } from '../endpoints.mjs';
import { epNumFromText, hasUncensored, seriesTitleFromEp } from '../text.mjs';

const BASE = SITES.m5.baseUrl;
const API = HOSTS.m5Api;
const CDN = HOSTS.m5Cdn;
const RE_CDN = escRe(CDN);
const RE_VTT = new RegExp(`(?:${RE_CDN})?(uploads/videos/[^"'\\s<>\\\\]+\\.vtt)`, 'gi');
const RE_MP4 = new RegExp(`${RE_CDN}uploads/videos/[0-9a-f-]+/[^"'\\s<>]+\\.mp4`, 'gi');

function asAltList(raw) {
  if (Array.isArray(raw)) return raw.filter((x) => typeof x === 'string' && x.trim());
  if (typeof raw === 'string' && raw.trim()) return raw.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  return [];
}

function mapSeriesList(body) {
  let j = {};
  try { j = JSON.parse(body || '{}'); } catch { return []; }
  return (j?.data?.items || []).filter((it) => it?.slug).map((it) => {
    const genres = (it.categories || []).map((c) => c?.name).filter(Boolean);
    const alts = asAltList(it.alternativeNames);
    return {
      source: 'm5',
      id: it.slug,
      title: it.name || it.slug,
      englishTitle: alts[0] || null,
      year: it.year ? String(it.year) : null,
      cover: it.image ? `${CDN}${it.image}` : null,
      genres,
      uncensored: hasUncensored(genres) || /\buncensored\b/i.test(it.name || ''),
      url: `${BASE}/hentai/${it.slug}`
    };
  });
}

function mapStatus(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('ongoing') || s.includes('airing')) return 'ongoing';
  if (s.includes('complete') || s.includes('finish')) return 'completed';
  return 'unknown';
}

export function createM5Adapter(http) {
  const apiHdr = { Origin: BASE };

  async function search(query, page = 1, skipFilter = false) {
    const body = await http.get(`${API}/search?q=${encodeURIComponent(query)}&page=${page}`, `${BASE}/`, apiHdr, 9000);
    let res = {};
    try { res = JSON.parse(body || '{}')?.data?.results || {}; } catch { return []; }
    const out = [];
    const seen = new Set();

    for (const s of res.series || []) {
      if (!s?.slug || seen.has(s.slug)) continue;
      seen.add(s.slug);
      const alts = asAltList(s.alternativeNames);
      const hay = `${s.name || ''} ${alts.join(' ')}`;
      if (!skipFilter && !hay.toLowerCase().includes(query.toLowerCase().split(' ')[0])) continue;
      out.push({
        source: 'm5',
        id: s.slug,
        title: s.name || s.slug,
        englishTitle: alts[0] || null,
        cover: s.image ? `${CDN}${s.image}` : null,
        uncensored: /\buncensored\b/i.test(hay) || /<mark>uncensored<\/mark>/i.test(JSON.stringify(s.highlights || '')),
        url: `${BASE}/hentai/${s.slug}`
      });
    }
    for (const v of res.videos || []) {
      if (!v?.slug) continue;
      const vTitle = seriesTitleFromEp(v.title || v.slug);
      const sSlug = v.slug.replace(/-episode-\d+.*$/i, '');
      if (seen.has(sSlug)) continue;
      seen.add(sSlug);
      out.push({
        source: 'm5',
        id: sSlug,
        title: vTitle,
        cover: v.thumbnail ? `${CDN}${v.thumbnail}` : null,
        uncensored: /\buncensored\b/i.test(vTitle) || /<mark>uncensored<\/mark>/i.test(JSON.stringify(v.highlights || '')),
        url: `${BASE}/video/${v.slug}`
      });
    }
    return out;
  }

  async function detail(url) {
    const isVideo = url.includes('/video/');
    const slug = url.split('/').pop().split('?')[0];
    if (isVideo) {
      const body = await http.get(`${API}/videos/${encodeURIComponent(slug)}`, `${BASE}/`, apiHdr, 10000);
      const v = JSON.parse(body || '{}')?.data || {};
      if (v.series?.slug) return detail(`${BASE}/hentai/${v.series.slug}`);
      const n = v.episode || epNumFromText(slug, 1);
      return {
        title: seriesTitleFromEp(v.title || slug),
        cover: v.thumbnail ? `${CDN}${v.thumbnail}` : null,
        description: v.description || null,
        genres: [],
        studios: [],
        episodes: [{ number: n, title: v.title || `Episode ${n}`, url: `${BASE}/video/${slug}` }]
      };
    }

    const body = await http.get(`${API}/series/${encodeURIComponent(slug)}`, `${BASE}/`, apiHdr, 10000);
    const d = JSON.parse(body || '{}')?.data || {};
    const eps = (d.videos || []).map((v, i) => ({
      number: v.episode || i + 1,
      title: v.title || `Episode ${v.episode || i + 1}`,
      url: `${BASE}/video/${v.slug}`,
      date: v.createdAt ? String(v.createdAt).slice(0, 10) : null,
      thumbnail: v.thumbnail ? `${CDN}${v.thumbnail}` : null
    })).sort((a, b) => a.number - b.number);

    const genres = (d.categories || []).map((c) => c?.name).filter(Boolean);
    const studios = (d.studios || []).map((s) => s?.name).filter(Boolean);
    const alts = asAltList(d.alternativeNames);
    return {
      title: d.name || slug,
      englishTitle: alts[0] || null,
      synonyms: alts,
      cover: d.image ? `${CDN}${d.image}` : null,
      description: d.description || null,
      status: mapStatus(d.status),
      year: d.year ? String(d.year) : null,
      genres,
      studios,
      uncensored: hasUncensored(genres) || /\buncensored\b/i.test(d.name || ''),
      episodes: eps
    };
  }

  return {
    key: 'm5',
    home: () => http.get(`${API}/series?page=1`, `${BASE}/`, apiHdr, 10000).then(mapSeriesList),
    popular: (page = 1) => http.get(`${API}/series?page=${page}&sort=popular`, `${BASE}/`, apiHdr, 10000).then(mapSeriesList),
    uncensored: (page = 1) => search('uncensored', page, true).then((list) => list.map((c) => ({ ...c, uncensored: true }))),
    search: (q, page = 1) => search(q, page, false),
    detail,
    async video(epUrl) {
      const slug = epUrl.split('/video/')[1]?.split(/[?#]/)[0];
      const fetchHtml = slug
        ? Promise.all([
            http.get(`${API}/videos/${encodeURIComponent(slug)}`, `${BASE}/`, apiHdr, 10000).catch(() => '{}'),
            http.get(epUrl, `${BASE}/`, null, 10000)
          ])
        : Promise.all([Promise.resolve('{}'), http.get(epUrl, `${BASE}/`, null, 10000)]);

      const [apiBody, html] = await fetchHtml;
      const vData = JSON.parse(apiBody || '{}')?.data || {};
      const subs = [];
      const seenS = new Set();
      for (const s of vData.subtitles || []) {
        if (s?.isDeleted || !s?.filePath) continue;
        const sUrl = `${CDN}${String(s.filePath).replace(/^\//, '')}`;
        if (seenS.has(sUrl)) continue;
        seenS.add(sUrl);
        const lang = s.language || 'en';
        subs.push({
          url: sUrl,
          lang,
          label: `${lang.toUpperCase()}${s.isAIGenerated ? ' (Auto)' : ''}`,
          format: 'vtt',
          default: lang === 'en'
        });
      }
      if (!subs.length) {
        for (const m of html.matchAll(RE_VTT)) {
          if (m[1].includes('thumbnail')) continue;
          const sUrl = `${CDN}${m[1]}`;
          if (seenS.has(sUrl)) continue;
          seenS.add(sUrl);
          subs.push({ url: sUrl, lang: 'en', label: 'EN', format: 'vtt', default: subs.length === 0 });
        }
      }

      const out = [];
      const seen = new Set();
      const pushStream = (rawPath, q = '1080p') => {
        if (!rawPath) return;
        const u = rawPath.startsWith('http') ? rawPath : `${CDN}${String(rawPath).replace(/^\//, '')}`;
        if (seen.has(u)) return;
        seen.add(u);
        const isHls = /\.m3u8/i.test(u);
        out.push({
          url: u,
          quality: q,
          label: `Mirror 5 · ${q}${isHls ? ' HLS' : ''}`,
          container: isHls ? 'hls' : 'mp4',
          headers: { Referer: `${BASE}/`, 'User-Agent': USER_AGENT },
          subtitles: subs
        });
      };
      pushStream(vData.mp4Path, vData.quality || '1080p');
      pushStream(vData.videoPath, vData.quality || '1080p');
      for (const m of html.matchAll(RE_MP4)) {
        pushStream(m[0], m[0].includes('720') ? '720p' : '1080p');
      }
      return out;
    }
  };
}
