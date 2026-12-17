import { SITES } from './config.mjs';
import { hasUncensored, matchScore, normKey, romajiNorm, seriesTitleFromEp, stripUncensoredTag, tagTitle } from './text.mjs';

export function uniqueStrings(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const low = s.toLowerCase();
    if (!seen.has(low)) { seen.add(low); out.push(s); }
  }
  return out;
}

export function sortSources(refs, sourcePriority, overrideSource = null) {
  const rank = (k) => {
    if (overrideSource && k === overrideSource) return -1;
    const idx = sourcePriority.indexOf(k);
    return idx === -1 ? 99 : idx;
  };
  return [...refs].sort((a, b) => rank(a.source) - rank(b.source));
}

export function bestQuality(refs) {
  if (refs.some((r) => SITES[r.source]?.maxQuality === '4K')) return '4K';
  if (refs.some((r) => SITES[r.source]?.maxQuality === '1080p')) return '1080p';
  return '720p';
}

export function roundRobinMix(groups) {
  const out = [];
  const maxLen = Math.max(0, ...groups.map((g) => g?.length || 0));
  for (let i = 0; i < maxLen; i++) {
    for (const g of groups) {
      if (g?.[i]) out.push(g[i]);
    }
  }
  return out;
}

export function lookupMeta(metaIndex, key, rk = '', englishTitle = '') {
  if (!metaIndex?.size) return null;
  const tryKey = (raw) => {
    if (!raw) return null;
    if (metaIndex.has(raw)) return metaIndex.get(raw);
    const stripped = raw.replace(/-(?:series|ova|the-animation|special|uncensored)$/g, '');
    return stripped && stripped !== raw ? metaIndex.get(stripped) || null : null;
  };
  return tryKey(key) || tryKey(rk) || tryKey(normKey(englishTitle || '')) || null;
}

export function mergeCatalogGroups(groups, metaIndex = new Map()) {
  const byKey = new Map();
  const romajiAlias = new Map();

  for (const list of groups) {
    for (const it of list || []) {
      if (!it?.title || !it?.source || !it?.url) continue;
      const baseTitle = stripUncensoredTag(seriesTitleFromEp(it.title) || it.title);
      let k = normKey(baseTitle) || it.id;
      const rk = romajiNorm(baseTitle);
      if (!byKey.has(k) && rk && romajiAlias.has(rk)) k = romajiAlias.get(rk);
      if (!byKey.has(k) && it.englishTitle) {
        const ek = normKey(it.englishTitle);
        if (ek && byKey.has(ek)) k = ek;
      }

      const hm = lookupMeta(metaIndex, k, rk, it.englishTitle);
      const uncensored = !!(it.uncensored || hm?.uncensored || /\buncensored\b/i.test(it.title));

      let rec = byKey.get(k);
      if (!rec) {
        const covers = uniqueStrings([it.cover, hm?.cover]);
        rec = {
          id: k,
          title: baseTitle,
          englishTitle: it.englishTitle || hm?.englishTitle || null,
          year: it.year || hm?.year || null,
          cover: covers[0] || null,
          covers,
          uncensored,
          genres: uniqueStrings([...(it.genres || []), ...(hm?.genres || [])]),
          views: Math.max(it.views || 0, hm?.views || 0),
          refs: [{ source: it.source, url: it.url }]
        };
        byKey.set(k, rec);
        if (rk) romajiAlias.set(rk, k);
        if (hm?.englishTitle) romajiAlias.set(romajiNorm(hm.englishTitle), k);
      } else {
        rec.covers = uniqueStrings([...(rec.covers || []), rec.cover, it.cover, hm?.cover]);
        if (!rec.cover && rec.covers.length) rec.cover = rec.covers[0];
        if (!rec.englishTitle && it.englishTitle) rec.englishTitle = it.englishTitle;
        if (!rec.year && it.year) rec.year = it.year;
        if (uncensored) rec.uncensored = true;
        if ((it.views || 0) > rec.views) rec.views = it.views;
        rec.genres = uniqueStrings([...rec.genres, ...(it.genres || [])]);
        if (!rec.refs.some((r) => r.source === it.source && r.url === it.url)) {
          rec.refs.push({ source: it.source, url: it.url });
        }
      }
      if (rec.uncensored && !hasUncensored(rec.genres)) rec.genres.unshift('Uncensored');
    }
  }
  return byKey;
}

export function buildCardItem(rec, cfg, overrides = {}) {
  const ov = overrides[rec.id];
  const ordered = sortSources(rec.refs, cfg.sourcePriority, ov?.source);
  const genres = rec.genres.slice(0, 10);
  if (rec.uncensored && !hasUncensored(genres)) genres.unshift('Uncensored');

  const sourceRefs = ordered.map((r) => ({
    source: r.source,
    name: SITES[r.source]?.name || r.source,
    url: r.url,
    maxQuality: SITES[r.source]?.maxQuality || '720p'
  }));
  const sources = [...new Set(ordered.map((r) => r.source))];
  const covers = uniqueStrings([rec.cover, ...(rec.covers || [])]);

  return {
    id: rec.id,
    title: tagTitle(rec.title, cfg.tagUncensoredInTitle !== false && rec.uncensored),
    ...(rec.englishTitle ? { englishTitle: rec.englishTitle } : {}),
    ...(rec.year ? { year: rec.year } : {}),
    cover: covers[0] || null,
    ...(covers.length > 1 ? { coverFallbacks: covers.slice(1) } : {}),
    uncensored: rec.uncensored,
    activeSource: sources[0] || null,
    sources,
    sourceRefs,
    maxQuality: bestQuality(ordered),
    genres
  };
}

export function finalizeItems(byKey, cfg, overrides, { query = '', wantUncOnly = false, filters = {} } = {}) {
  const items = [];
  const uncFilter = Boolean(wantUncOnly || cfg.uncensoredOnly);

  for (const rec of byKey.values()) {
    if (uncFilter && !rec.uncensored) continue;
    if (filters.year && String(rec.year || '') !== String(filters.year)) continue;
    if (filters.genres?.length) {
      const hay = ` ${rec.genres.join(' ').toLowerCase()} `;
      if (!filters.genres.every((g) => hay.includes(g.toLowerCase()))) continue;
    }
    if (filters.quality === '4K' && bestQuality(rec.refs) !== '4K') continue;
    if (filters.quality === 'AV1' && !rec.refs.some((r) => r.source === 'm2' || r.source === 'm6' || r.source === 'm1')) continue;

    const item = buildCardItem(rec, cfg, overrides);
    item._score = query
      ? matchScore(rec.title, rec.englishTitle, query) + rec.refs.length * 8 + (rec.uncensored ? 4 : 0)
      : rec.refs.length * 10 + (rec.views ? Math.min(5, rec.views / 500000) : 0);
    items.push(item);
  }

  if (query) items.sort((a, b) => b._score - a._score);
  for (const it of items) delete it._score;
  return items;
}

export function normalizeStream(s, sourceKey) {
  let resolution = parseInt(s.quality, 10);
  if (!resolution && /4k|2160/i.test(String(s.quality || s.label || ''))) resolution = 2160;
  const codec = /av1/i.test(s.label || '') || (sourceKey === 'm2' && s.container !== 'mp4') || sourceKey === 'm6'
    ? 'AV1'
    : (/hevc|h\.?265/i.test(s.label || '') ? 'HEVC' : 'H.264');

  return {
    source: sourceKey,
    provider: SITES[sourceKey]?.name || sourceKey,
    url: s.url,
    quality: s.quality || (resolution ? `${resolution}p` : '720p'),
    resolution: resolution || 720,
    codec,
    container: s.container || 'unknown',
    label: s.label,
    headers: s.headers || {},
    subtitles: s.subtitles || []
  };
}
