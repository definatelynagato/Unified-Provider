import { SITE_ENDPOINTS } from './endpoints.mjs';

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const SITES = {
  m1:      { key: 'm1',      name: SITE_ENDPOINTS.m1?.name ?? 'Mirror 1',      baseUrl: SITE_ENDPOINTS.m1?.baseUrl ?? '',      maxQuality: '4K',    tier: 2 },
  m2:    { key: 'm2',    name: SITE_ENDPOINTS.m2?.name ?? 'Mirror 2',    baseUrl: SITE_ENDPOINTS.m2?.baseUrl ?? '',    maxQuality: '4K',    tier: 3 },
  m3:     { key: 'm3',     name: SITE_ENDPOINTS.m3?.name ?? 'Mirror 3',     baseUrl: SITE_ENDPOINTS.m3?.baseUrl ?? '',     maxQuality: '1080p', tier: 3 },
  m4:       { key: 'm4',       name: SITE_ENDPOINTS.m4?.name ?? 'Mirror 4',       baseUrl: SITE_ENDPOINTS.m4?.baseUrl ?? '',       maxQuality: '1080p', tier: 3 },
  m5: { key: 'm5', name: SITE_ENDPOINTS.m5?.name ?? 'Mirror 5', baseUrl: SITE_ENDPOINTS.m5?.baseUrl ?? '', maxQuality: '1080p', tier: 1 },
  m6:      { key: 'm6',      name: SITE_ENDPOINTS.m6?.name ?? 'Mirror 6',      baseUrl: SITE_ENDPOINTS.m6?.baseUrl ?? '',      maxQuality: '720p',  tier: 2 },
  m7:       { key: 'm7',       name: SITE_ENDPOINTS.m7?.name ?? 'Mirror 7',       baseUrl: SITE_ENDPOINTS.m7?.baseUrl ?? '',       maxQuality: '720p',  tier: 2 },
  m8:       { key: 'm8',       name: SITE_ENDPOINTS.m8?.name ?? 'Mirror 8',       baseUrl: SITE_ENDPOINTS.m8?.baseUrl ?? '',       maxQuality: '720p',  tier: 1 },
  m9:       { key: 'm9',       name: SITE_ENDPOINTS.m9?.name ?? 'Mirror 9',       baseUrl: SITE_ENDPOINTS.m9?.baseUrl ?? '',       maxQuality: '1080p', tier: 1 },
  m10:      { key: 'm10',      name: SITE_ENDPOINTS.m10?.name ?? 'Mirror 10',     baseUrl: SITE_ENDPOINTS.m10?.baseUrl ?? '',      maxQuality: '1080p', tier: 1 },
  m11:      { key: 'm11',      name: SITE_ENDPOINTS.m11?.name ?? 'Mirror 11',     baseUrl: SITE_ENDPOINTS.m11?.baseUrl ?? '',      maxQuality: '1080p', tier: 2 },
  m12:      { key: 'm12',      name: SITE_ENDPOINTS.m12?.name ?? 'Mirror 12',     baseUrl: SITE_ENDPOINTS.m12?.baseUrl ?? '',      maxQuality: '1080p', tier: 2 },
  m13:      { key: 'm13',      name: SITE_ENDPOINTS.m13?.name ?? 'Mirror 13',     baseUrl: SITE_ENDPOINTS.m13?.baseUrl ?? '',      maxQuality: '720p',  tier: 1 }
};

export const SOURCE_KEYS = Object.keys(SITES);

export function createDefaultConfig(overrides = {}) {
  const base = {
    enabledSources: [...SOURCE_KEYS],
    sourcePriority: [...SOURCE_KEYS],
    uncensoredOnly: false,
    tagUncensoredInTitle: true,
    fastPlayback: false,
    proxyUrl: '',
    fetchImpl: null,
    cacheTtlMs: 120000,
    cooldownMs: 15000
  };
  return { ...base, ...overrides };
}
