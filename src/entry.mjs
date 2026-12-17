import { createScraper, SITES, SOURCE_KEYS } from './scraper.mjs';
import { SITE_ENDPOINTS } from './lib/endpoints.mjs';

const DIRECT_VIDEO_SITES = new Set(['m2', 'm4', 'm5', 'm7', 'm8', 'm9', 'm10', 'm13']);

const CHANNEL_MAP = {
  m1: { code: 'm1', name: 'Mirror 1', shelf: 'Collection 1' },
  m2: { code: 'm2', name: 'Mirror 2', shelf: 'Collection 2' },
  m3: { code: 'm3', name: 'Mirror 3', shelf: 'Collection 3' },
  m4: { code: 'm4', name: 'Mirror 4', shelf: 'Collection 4' },
  m5: { code: 'm5', name: 'Mirror 5', shelf: 'Collection 5' },
  m6: { code: 'm6', name: 'Mirror 6', shelf: 'Collection 6' },
  m7: { code: 'm7', name: 'Mirror 7', shelf: 'Collection 7' },
  m8: { code: 'm8', name: 'Mirror 8', shelf: 'Collection 8' },
  m9: { code: 'm9', name: 'Mirror 9', shelf: 'Collection 9' },
  m10: { code: 'm10', name: 'Mirror 10', shelf: 'Collection 10' },
  m11: { code: 'm11', name: 'Mirror 11', shelf: 'Collection 11' },
  m12: { code: 'm12', name: 'Mirror 12', shelf: 'Collection 12' },
  m13: { code: 'm13', name: 'Mirror 13', shelf: 'Collection 13' }
};

const toAliasCode = (k) => CHANNEL_MAP[k]?.code || k;
const toAliasName = (k) => CHANNEL_MAP[k]?.name || 'Mirror';

function encodeRef(rawUrl) {
  if (!rawUrl || String(rawUrl).startsWith('ref_')) return rawUrl;
  const bytes = new TextEncoder().encode(String(rawUrl));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return 'ref_' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeRef(token) {
  if (!token || !String(token).startsWith('ref_')) return token;
  const b64 = String(token).slice(4).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

const maskRef = (r) => ({
  ...r,
  source: toAliasCode(r.source),
  name: toAliasName(r.source),
  url: encodeRef(r.url)
});

const unmaskRef = (r) => ({
  ...r,
  source: r.source,
  url: decodeRef(r.url)
});

function maskCard(it) {
  return {
    ...it,
    activeSource: it.activeSource ? toAliasCode(String(it.activeSource)) : null,
    sources: Array.isArray(it.sources) ? it.sources.map((s) => toAliasCode(String(s))) : [],
    sourceRefs: Array.isArray(it.sourceRefs) ? it.sourceRefs.map(maskRef) : []
  };
}

function maskDetail(det) {
  return {
    ...maskCard(det),
    availableSources: Array.isArray(det.availableSources) ? det.availableSources.map(maskRef) : [],
    episodes: Array.isArray(det.episodes)
      ? det.episodes.map((ep) => ({
          ...ep,
          activeSource: ep.activeSource ? toAliasCode(ep.activeSource) : null,
          url: encodeRef(ep.url),
          sourceRefs: (ep.sourceRefs || []).map((r) => ({
            ...r,
            source: toAliasCode(r.source),
            name: toAliasName(r.source),
            url: encodeRef(r.url)
          }))
        }))
      : []
  };
}

function unmaskTarget(target) {
  return {
    ...target,
    url: typeof target.url === 'string' ? decodeRef(target.url) : target.url,
    sourceRefs: Array.isArray(target.sourceRefs) ? target.sourceRefs.map(unmaskRef) : target.sourceRefs,
    availableSources: Array.isArray(target.availableSources) ? target.availableSources.map(unmaskRef) : target.availableSources
  };
}

function collectOrigins() {
  const origins = {};
  for (const key of SOURCE_KEYS) {
    if (key === 'm6') {
      origins[key] = 'self';
      continue;
    }
    const baseUrl = SITE_ENDPOINTS[key]?.baseUrl || SITES[key]?.baseUrl || '';
    if (!baseUrl) continue;
    try {
      origins[key] = new URL(baseUrl).origin;
    } catch {}
  }
  return origins;
}

export default function createUnifiedExtension({ fetchImpl } = {}) {
  const scraper = createScraper({ fetchImpl });

  return {
    getMeta() {
      return {
        id: 'unified-repo',
        name: 'Unified Repo',
        version: '1.1.0',
        sourcesCount: SOURCE_KEYS.length,
        origins: collectOrigins(),
        labels: Object.fromEntries(Object.entries(CHANNEL_MAP).map(([k, v]) => [k, v.name])),
        directVideoSources: [...DIRECT_VIDEO_SITES]
      };
    },

    async getHome() {
      const data = await scraper.getHome();
      const friendly = {
        recommended: 'Recommended For You',
        uncensored: 'Uncensored Favorites',
        top4k: 'Ultra HD Picks',
        latest: 'Latest Releases'
      };
      const rawSecs = data.sections || [];
      return {
        sections: rawSecs.map((sec) => ({
          id: CHANNEL_MAP[sec.id]?.code || sec.id,
          title: CHANNEL_MAP[sec.id]?.shelf || friendly[sec.id] || sec.title,
          items: (sec.items || []).map(maskCard)
        })),
        recommended: (data.recommended || []).map(maskCard),
        uncensoredRecommended: (data.uncensoredRecommended || []).map(maskCard),
        top4k: (data.top4k || []).map(maskCard),
        latest: (data.latest || []).map(maskCard)
      };
    },

    async search({ q = '', page = 1, source } = {}) {
      const res = await scraper.searchDetailed(String(q || ''), { page, source: source || null });
      const rawFacets = res.facets || {};
      const maskedSources = {};
      for (const [k, v] of Object.entries(rawFacets.sources || {})) {
        const code = toAliasCode(k);
        maskedSources[code] = (maskedSources[code] || 0) + v;
      }
      return {
        items: (res.items || []).map(maskCard),
        page: Number(res.page || page),
        query: q,
        facets: {
          sources: maskedSources,
          genres: rawFacets.genres || {},
          years: rawFacets.years || {},
          uncensoredCount: rawFacets.uncensoredCount || 0
        }
      };
    },

    async getDetail({ target, source, forceRefresh = false } = {}) {
      const det = await scraper.getDetail(unmaskTarget(target), {
        source: source || undefined,
        forceRefresh
      });
      return maskDetail(det);
    },

    async switchSource({ target, source, customUrl } = {}) {
      const base = unmaskTarget(target);
      if (customUrl) {
        const refs = Array.isArray(base.sourceRefs) ? [...base.sourceRefs] : [];
        if (!refs.some((r) => r.source === source)) {
          refs.unshift({ source, name: toAliasName(source), url: customUrl });
        }
        base.sourceRefs = refs;
      }
      const det = await scraper.getDetail(base, { source });
      return maskDetail(det);
    },

    async findMirrors({ target } = {}) {
      const mirrors = await scraper.findAllMirrors(unmaskTarget(target));
      return { availableSources: mirrors.map(maskRef) };
    },

    async getSimilar({ target, limit = 14 } = {}) {
      const items = await scraper.similarTo(unmaskTarget(target), { limit });
      return { items: items.map(maskCard) };
    },

    async getVideoSources({ episode, source, fast = false } = {}) {
      const epUnmasked = {
        ...episode,
        url: decodeRef(episode.url),
        sourceRefs: (episode.sourceRefs || []).map((r) => ({
          ...r,
          url: decodeRef(r.url)
        }))
      };
      const streams = await scraper.getVideoSources(epUnmasked, source || undefined, { fast });
      return {
        streams: streams.map((s) => {
          const code = toAliasCode(s.source || '');
          const name = toAliasName(s.source || '');
          const needsProxy = !DIRECT_VIDEO_SITES.has(s.source);
          return {
            ...s,
            source: code,
            provider: name,
            label: `${s.quality} · ${name}`,
            needsProxy
          };
        })
      };
    },

    async browse({ section = 'latest', page = 2 } = {}) {
      const s = String(section || '').toLowerCase();
      let items = [];
      if (SITES[s]) {
        const res = await scraper.searchDetailed('', { page, source: s });
        items = res.items || [];
      } else if (s === 'uncensored') {
        items = await scraper.popular({ page, category: 'uncensored' });
      } else if (s === 'top4k' || s === '4k') {
        items = await scraper.popular({ page, category: '4k' });
      } else {
        items = await scraper.popular({ page });
      }
      return { section, page, items: items.map(maskCard) };
    }
  };
}
