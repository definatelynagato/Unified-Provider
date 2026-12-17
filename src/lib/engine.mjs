import { createDefaultConfig, SITES, SOURCE_KEYS } from './config.mjs';
import { HttpClient, settleFast } from './http.mjs';
import {
  buildCardItem,
  finalizeItems,
  lookupMeta,
  mergeCatalogGroups,
  normalizeStream,
  roundRobinMix,
  sortSources,
  uniqueStrings
} from './normalize.mjs';
import { createAdapters } from './sources/index.mjs';
import {
  fuzzyTitleScore,
  hasUncensored,
  normalizeGenresList,
  normKey,
  parseSearchQuery,
  romajiNorm,
  stripUncensoredTag,
  tagTitle
} from './text.mjs';

function buildFacets(items) {
  const sources = {}, genres = {}, years = {};
  let uncensoredCount = 0;
  for (const it of items) {
    if (it.uncensored) uncensoredCount++;
    if (it.year) years[it.year] = (years[it.year] || 0) + 1;
    for (const s of it.sources || []) sources[s] = (sources[s] || 0) + 1;
    for (const g of it.genres || []) genres[g] = (genres[g] || 0) + 1;
  }
  return { sources, genres, years, uncensoredCount };
}

/** Unified neutral multi-site hentai scraper with source switching and recommendations. */
export class HentaiScraper {
  constructor(initialConfig = {}) {
    this.config = createDefaultConfig(initialConfig);
    this.http = new HttpClient(() => this.config);
    this.adapters = createAdapters(this.http);
    this.overrides = {};
    this.homeCache = null;
    this.detailCache = new Map();
  }

  configure(opts = {}) {
    if (Array.isArray(opts.enabledSources) && opts.enabledSources.length) {
      this.config.enabledSources = opts.enabledSources.filter((k) => SITES[k]);
    }
    if (Array.isArray(opts.sourcePriority) && opts.sourcePriority.length) {
      this.config.sourcePriority = opts.sourcePriority.filter((k) => SITES[k]);
    }
    for (const flag of ['uncensoredOnly', 'tagUncensoredInTitle', 'fastPlayback']) {
      if (typeof opts[flag] === 'boolean') this.config[flag] = opts[flag];
    }
    if (typeof opts.proxyUrl === 'string') this.config.proxyUrl = opts.proxyUrl;
    if (typeof opts.fetchImpl === 'function' || opts.fetchImpl === null) this.config.fetchImpl = opts.fetchImpl;
    if (typeof opts.cacheTtlMs === 'number' && opts.cacheTtlMs >= 0) this.config.cacheTtlMs = opts.cacheTtlMs;
    this.homeCache = null;
    return this.getConfig();
  }

  getConfig() {
    return {
      enabledSources: [...this.config.enabledSources],
      sourcePriority: [...this.config.sourcePriority],
      uncensoredOnly: this.config.uncensoredOnly,
      tagUncensoredInTitle: this.config.tagUncensoredInTitle,
      fastPlayback: this.config.fastPlayback,
      proxyUrl: this.config.proxyUrl,
      cacheTtlMs: this.config.cacheTtlMs,
      sites: SOURCE_KEYS.map((k) => ({ ...SITES[k] }))
    };
  }

  getHealth() { return this.http.getHealth(); }

  clearCache() {
    this.homeCache = null;
    this.detailCache.clear();
    this.http.resetHealth();
    for (const a of this.adapters.list) a.resetCache?.();
  }

  _enabled(siteFilter = null) {
    return SOURCE_KEYS.filter((k) =>
      this.config.enabledSources.includes(k) && (!siteFilter?.length || siteFilter.includes(k))
    );
  }

  _extractRefs(target) {
    if (!target) return [];
    if (typeof target === 'string') {
      const s = this.adapters.resolveKey(target);
      return s ? [{ source: s, url: target }] : [];
    }
    if (Array.isArray(target.sourceRefs) && target.sourceRefs.length) {
      return target.sourceRefs.map((r) => ({ source: r.source, url: r.url }));
    }
    if (Array.isArray(target.availableSources) && target.availableSources.length) {
      return target.availableSources.map((r) => ({ source: r.source, url: r.url }));
    }
    if (target.url) {
      const s = target.source || this.adapters.resolveKey(target.url);
      return s ? [{ source: s, url: target.url }] : [];
    }
    return [];
  }

  _applySelection(refs, titleKey, preferredSource = null) {
    const out = refs.map((r) => ({ ...r }));
    const ov = titleKey && this.overrides[titleKey];
    const pref = preferredSource || ov?.source || null;
    if (ov?.url) {
      const idx = out.findIndex((r) => r.source === ov.source);
      if (idx !== -1) out[idx] = { source: ov.source, url: ov.url };
      else out.unshift({ source: ov.source, url: ov.url });
    }
    return sortSources(out, this.config.sourcePriority, pref);
  }

  _mixList(groups, byKey, uncOnly, limit = 30) {
    const out = [];
    const seen = new Set();
    for (const it of roundRobinMix(groups)) {
      const k = normKey(it.title) || it.id;
      if (!it.title || seen.has(k)) continue;
      const rec = byKey.get(k);
      const isUnc = Boolean(it.uncensored || rec?.uncensored);
      if (uncOnly && !isUnc) continue;
      seen.add(k);
      out.push(buildCardItem(rec || {
        id: k,
        title: stripUncensoredTag(it.title),
        englishTitle: it.englishTitle || null,
        year: it.year || null,
        cover: it.cover || null,
        uncensored: isUnc,
        genres: it.genres || [],
        views: it.views || 0,
        refs: [{ source: it.source, url: it.url }]
      }, this.config, this.overrides));
      if (out.length >= limit) break;
    }
    return out;
  }

  async _buildHomeBundle() {
    const sig = [
      this.config.enabledSources.join(','),
      this.config.sourcePriority.join(','),
      this.config.uncensoredOnly,
      this.config.tagUncensoredInTitle
    ].join('|');

    if (this.homeCache && this.homeCache.sig === sig && (Date.now() - this.homeCache.at) < this.config.cacheTtlMs) {
      return this.homeCache;
    }

    const enabled = new Set(this._enabled());
    const run = (key, fn) => (enabled.has(key) ? fn() : Promise.resolve([]));
    const keys = ['m1', 'm3', 'm4', 'm2', 'm6', 'm7', 'm8', 'm5', 'm9', 'm10', 'm11', 'm12', 'm13'];

    const latestJobs = keys.map((k) => run(k, () => this.adapters.byKey[k].home()));
    const popKeys = ['m1', 'm3', 'm2', 'm7', 'm8', 'm5', 'm9', 'm10', 'm11', 'm12', 'm13'];
    const popJobs = popKeys.map((k) => run(k, () => this.adapters.byKey[k].popular(1)));
    const uncKeys = ['m1', 'm3', 'm4', 'm2', 'm6', 'm7', 'm8', 'm5', 'm9', 'm10', 'm11', 'm12', 'm13'];
    const uncJobs = uncKeys.map((k) => run(k, () => {
      if (k === 'm3') return this.adapters.byKey.m3.popular(1, true);
      const ad = this.adapters.byKey[k];
      return ad.uncensored ? ad.uncensored(1) : Promise.resolve([]);
    }));

    const settled = await settleFast([
      ...latestJobs,
      ...popJobs,
      ...uncJobs,
      this.adapters.byKey.m3.loadCatalog()
    ], 5000, 2200);
    const val = (i) => (settled[i]?.ok && Array.isArray(settled[i].value) ? settled[i].value : []);

    const latestByKey = Object.fromEntries(keys.map((k, i) => [k, val(i)]));
    const popByKey = Object.fromEntries(popKeys.map((k, i) => [k, val(keys.length + i)]));
    const uncGroups = uncKeys.map((_, i) => val(keys.length + popKeys.length + i));

    const latestGroups = keys.map((k) => latestByKey[k]);
    const popGroups = keys.map((k) => (popByKey[k]?.length ? popByKey[k] : latestByKey[k]));

    const metaIdx = this.adapters.byKey.m3.getMetaIndex();
    const byAll = mergeCatalogGroups([...latestGroups, ...popGroups, ...uncGroups], metaIdx);
    this._propagateUnc(byAll);
    const byLatest = mergeCatalogGroups(latestGroups, metaIdx);
    this._propagateUnc(byLatest);

    // Parallel quick cover enrichment for at most 4 coverless entries without blocking slow searches
    const coverless = [...byAll.values()].filter((r) => !r.cover).slice(0, 4);
    if (coverless.length) {
      await settleFast(
        coverless.map(async (rec) => {
          const clean = rec.title.replace(/\s+(?:series|ova|the animation|special)$/i, '').trim();
          const hit = (await this.adapters.byKey.m3.search(clean, 1).catch(() => []))[0];
          if (hit?.cover) {
            rec.cover = hit.cover;
            rec.covers = uniqueStrings([...(rec.covers || []), hit.cover]);
            if (!rec.refs.some((r) => r.source === hit.source && r.url === hit.url)) {
              rec.refs.push({ source: hit.source, url: hit.url });
            }
          }
        }),
        1200
      );
    }

    const mixed = this._mixList(popGroups, byAll, this.config.uncensoredOnly, 30);
    const uncensored = this._mixList([...uncGroups, ...latestGroups], byAll, true, 30);
    const top4k = finalizeItems(mergeCatalogGroups([popGroups[0], popGroups[3]], metaIdx), this.config, this.overrides, {
      wantUncOnly: this.config.uncensoredOnly,
      filters: { quality: '4K' }
    }).slice(0, 24);
    const latest = finalizeItems(byLatest, this.config, this.overrides, { wantUncOnly: this.config.uncensoredOnly })
      .map((it) => buildCardItem(byAll.get(it.id) || it, this.config, this.overrides))
      .slice(0, 30);

    const bySite = {};
    for (const k of keys) {
      if (!latestByKey[k].length) continue;
      bySite[k] = latestByKey[k]
        .map((c) => {
          const rk = normKey(c.title);
          const merged = byAll.get(rk) || byAll.get(rk.replace(/-(?:series|ova|the-animation|special)$/g, '')) || byAll.get(c.id);
          return buildCardItem(merged || { ...c, genres: c.genres || [], refs: [{ source: c.source, url: c.url }] }, this.config, this.overrides);
        })
        .slice(0, 24);
    }

    const sections = [
      ...(mixed.length ? [{ id: 'recommended', title: 'Recommended (Mixed All 13)', items: mixed }] : []),
      ...(uncensored.length ? [{ id: 'uncensored', title: 'Uncensored Recommendations (All 13)', items: uncensored }] : []),
      ...(top4k.length ? [{ id: 'top4k', title: '4K Ultra HD Picks', items: top4k }] : []),
      ...(latest.length ? [{ id: 'latest', title: 'Latest Releases (All 13)', items: latest }] : []),
      ...Object.entries(bySite).map(([k, items]) => ({ id: k, title: SITES[k].name, items }))
    ];

    this.homeCache = { at: Date.now(), sig, sections, mixed, uncensored, top4k, latest, byAll };
    return this.homeCache;
  }

  async getHome() {
    const b = await this._buildHomeBundle();
    return {
      sections: b.sections,
      recommended: b.mixed,
      uncensoredRecommended: b.uncensored,
      top4k: b.top4k,
      latest: b.latest
    };
  }

  async getRecommendations() {
    const b = await this._buildHomeBundle();
    return { mixed: b.mixed, uncensored: b.uncensored, top4k: b.top4k, latest: b.latest };
  }

  async popular({ page = 1, category = '' } = {}) {
    const p = Math.max(1, parseInt(page, 10) || 1);
    const cat = String(category || '').toLowerCase();
    const isUnc = cat.includes('uncensored');
    const is4k = cat.includes('4k');

    if (isUnc) {
      if (p === 1) return (await this._buildHomeBundle()).uncensored;
      const popKeys = this._enabled(['m1', 'm3', 'm2', 'm7', 'm8', 'm5', 'm4', 'm6', 'm9', 'm10', 'm11', 'm12', 'm13']);
      const res = await settleFast(
        popKeys.map((k) => {
          if (k === 'm3') return this.adapters.byKey.m3.popular(p, true);
          const ad = this.adapters.byKey[k];
          if (ad.uncensored) return ad.uncensored(p).then((list) => (list || []).map((c) => ({ ...c, uncensored: true })));
          return ad.popular ? ad.popular(p) : Promise.resolve([]);
        }),
        10500
      );
      const groups = res.filter((r) => r?.ok && r.value?.length).map((r) => r.value);
      const byKey = mergeCatalogGroups(groups, this.adapters.byKey.m3.getMetaIndex());
      this._propagateUnc(byKey);
      return this._mixList(groups, byKey, true, 30);
    }
    if (is4k) {
      if (p === 1) return (await this._buildHomeBundle()).top4k;
      const keys4k = this._enabled(['m1', 'm2']);
      const res = await settleFast(keys4k.map((k) => this.adapters.byKey[k].popular(p)), 8500);
      const groups = res.filter((r) => r?.ok && r.value?.length).map((r) => r.value);
      const byKey = mergeCatalogGroups(groups, this.adapters.byKey.m3.getMetaIndex());
      return finalizeItems(byKey, this.config, this.overrides, {
        wantUncOnly: this.config.uncensoredOnly,
        filters: { quality: '4K' }
      });
    }
    if (p === 1) return (await this._buildHomeBundle()).mixed;

    const popKeys = this._enabled(['m1', 'm3', 'm2', 'm7', 'm8', 'm5', 'm4', 'm9', 'm10', 'm11', 'm12', 'm13']);
    const res = await settleFast(popKeys.map((k) => this.adapters.byKey[k].popular(p)), 8500);
    const groups = res.filter((r) => r?.ok && r.value?.length).map((r) => r.value);
    const byKey = mergeCatalogGroups(groups, this.adapters.byKey.m3.getMetaIndex());
    return this._mixList(groups, byKey, this.config.uncensoredOnly, 30);
  }

  async similarTo(target, { limit = 18 } = {}) {
    const base = target?.genres?.length ? target : await this.getDetail(target);
    if (!base) return [];
    const bundle = await this._buildHomeBundle();
    await this.adapters.byKey.m3.loadCatalog();

    const baseId = normKey(base.title || base.id || '');
    const bGenres = new Set((base.genres || []).map((g) => g.toLowerCase()).filter((g) => g !== 'uncensored'));
    const bStudios = new Set((base.studios || []).map((s) => s.toLowerCase()));
    const metaIdx = this.adapters.byKey.m3.getMetaIndex();

    const poolGroups = [
      this.adapters.byKey.m3.getCachedCatalog(),
      ...[...bundle.byAll.values()].map((r) => r.refs.map((rf) => ({ ...r, source: rf.source, url: rf.url }))).flat()
    ];
    const merged = mergeCatalogGroups(poolGroups.length ? [poolGroups[0], ...bundle.sections.map((s) => s.items.flatMap((it) => it.sourceRefs.map((sr) => ({ ...it, source: sr.source, url: sr.url }))))] : [], metaIdx);

    const scored = [];
    for (const rec of merged.values()) {
      if (rec.id === baseId || (this.config.uncensoredOnly && !rec.uncensored)) continue;
      let sc = 0;
      for (const g of rec.genres) if (bGenres.has(g.toLowerCase())) sc += 10;
      const hm = metaIdx.get(rec.id);
      if (hm?.studio && bStudios.has(hm.studio.toLowerCase())) sc += 8;
      if (base.uncensored && rec.uncensored) sc += 6;
      if (sc <= 0) continue;
      sc += Math.min(8, rec.refs.length * 2);
      const item = buildCardItem(rec, this.config, this.overrides);
      item._sim = sc;
      scored.push(item);
    }
    scored.sort((a, b) => b._sim - a._sim);
    return scored.slice(0, limit).map(({ _sim, ...rest }) => rest);
  }

  _propagateUnc(byKey) {
    if (!byKey?.size) return;
    for (const rec of byKey.values()) {
      if (rec.uncensored) {
        rec.genres = normalizeGenresList(rec.genres, true);
        continue;
      }
      const isUnc = this.adapters.list.some((ad) => ad.hasUnc?.(rec.id))
        || hasUncensored(rec.genres)
        || /\buncensored\b/i.test(rec.title || '');
      if (isUnc) {
        rec.uncensored = true;
        rec.genres = normalizeGenresList(rec.genres, true);
      }
    }
  }

  _fuzzyLocalHits(query) {
    if (!query || query.length < 3) return [];
    const pools = [
      this.adapters.byKey.m3.getCachedCatalog(),
      this.adapters.byKey.m12?.getCachedCatalog?.() || [],
      this.adapters.byKey.m6.getCachedExplore(),
      ...(this.homeCache?.sections?.map((s) => s.items) || [])
    ];
    const scored = [];
    const seen = new Set();
    for (const pool of pools) {
      for (const it of pool || []) {
        if (!it?.title) continue;
        const k = it.id || normKey(it.title);
        if (seen.has(k)) continue;
        const sc = fuzzyTitleScore(it.title, it.englishTitle, query);
        if (sc >= 0.68) {
          seen.add(k);
          const refs = this._extractRefs(it);
          if (refs[0]) scored.push({ sc, card: { ...it, source: refs[0].source, url: refs[0].url } });
        }
      }
    }
    scored.sort((a, b) => b.sc - a.sc);
    return scored.slice(0, 15).map((x) => x.card);
  }

  async searchDetailed(query, { page = 1, source = null, category = '' } = {}) {
    const p = Math.max(1, parseInt(page, 10) || 1);
    const rawQ = String(query || '').trim();
    if (!rawQ && !source) {
      const items = await this.popular({ page: p, category });
      return { items, page: p, query: '', parsed: parseSearchQuery(''), facets: buildFacets(items) };
    }

    const parsed = parseSearchQuery(rawQ);
    if (source && SITES[source] && !parsed.sites.includes(source)) parsed.sites.push(source);
    if (parsed.wantUnc && !parsed.text && !parsed.genres.length && !parsed.sites.length && !parsed.year && !parsed.quality) {
      const items = await this.popular({ page: p, category: 'uncensored' });
      return { items, page: p, query: rawQ, parsed, facets: buildFacets(items) };
    }

    const effQ = parsed.text || parsed.genres[0] || parsed.year || '';
    const keys = this._enabled(parsed.sites);
    const res = await settleFast(
      keys.map((k) => {
        const ad = this.adapters.byKey[k];
        if (!effQ) {
          if (parsed.wantUnc && ad.uncensored) return ad.uncensored(p);
          if (ad.popular) return ad.popular(p, parsed.wantUnc);
          return p === 1 && ad.home ? ad.home() : ad.search('', p);
        }
        return ad.search(effQ, p);
      }),
      10500
    );
    const lists = res.filter((r) => r?.ok && r.value?.length).map((r) => r.value);

    if (p === 1 && !parsed.sites.length && parsed.text) {
      const fuzzy = this._fuzzyLocalHits(parsed.text);
      if (fuzzy.length) lists.push(fuzzy);
    }
    if (parsed.genres.length && !parsed.sites.length) {
      const localPool = [
        ...this.adapters.byKey.m3.getCachedCatalog(),
        ...(this.adapters.byKey.m12?.getCachedCatalog?.() || []),
        ...((this.homeCache?.sections || []).flatMap((s) => s.items || []))
      ];
      const gHits = localPool.filter((it) => {
        const hay = ` ${(it.genres || []).join(' ').toLowerCase()} ${String(it.title || '').toLowerCase()} `;
        return parsed.genres.every((g) => hay.includes(g.toLowerCase()));
      }).map((it) => {
        const refs = this._extractRefs(it);
        return refs[0] ? { ...it, source: refs[0].source, url: refs[0].url } : null;
      }).filter(Boolean);
      if (gHits.length) lists.push(gHits);
    }

    if (parsed.wantUnc && !this.homeCache) {
      await settleFast(
        this._enabled().map((k) => this.adapters.byKey[k].uncensored?.(1) || Promise.resolve([])),
        3500
      );
    } else {
      await settleFast([this.adapters.byKey.m3.loadCatalog()], 2000);
    }
    const byKey = mergeCatalogGroups(lists, this.adapters.byKey.m3.getMetaIndex());
    this._propagateUnc(byKey);
    const effGenres = parsed.genres.filter((g) => {
      for (const rec of byKey.values()) {
        if ((rec.genres || []).some((rg) => rg.toLowerCase().includes(g.toLowerCase()))) return true;
      }
      return false;
    });
    const items = finalizeItems(byKey, this.config, this.overrides, {
      query: effQ,
      wantUncOnly: parsed.wantUnc,
      filters: { genres: effGenres, year: parsed.year, quality: parsed.quality }
    });
    return { items, page: p, query: rawQ, parsed, facets: buildFacets(items) };
  }

  async search(query, opts = {}) {
    return (await this.searchDetailed(query, opts)).items;
  }

  async _findMissingRefs(title, existingRefs) {
    const cleanQ = stripUncensoredTag(title);
    const key = normKey(cleanQ);
    const rKey = romajiNorm(cleanQ);
    if (!key) return [];
    const have = new Set(existingRefs.map((r) => r.source));
    const missing = this._enabled().filter((k) => !have.has(k));
    if (!missing.length) return [];

    const res = await settleFast(missing.map((k) => this.adapters.byKey[k].search(cleanQ, 1)), 4000);
    const extra = [];
    for (const r of res) {
      if (!r?.ok || !r.value?.length) continue;
      const match = r.value.find((it) => {
        const ik = normKey(it.title);
        return ik === key || (rKey && romajiNorm(it.title) === rKey) || fuzzyTitleScore(cleanQ, it.englishTitle, it.title) >= 0.85;
      });
      if (match) extra.push({ source: match.source, url: match.url });
    }
    return extra;
  }

  async findAllMirrors(target) {
    const existing = this._extractRefs(target);
    const titleHint = typeof target === 'object' ? (target.title || '') : '';
    const extra = titleHint ? await this._findMissingRefs(titleHint, existing) : [];
    const seen = new Set(existing.map((r) => r.source));
    const merged = [...existing];
    for (const r of extra) {
      if (!seen.has(r.source)) {
        seen.add(r.source);
        merged.push(r);
      }
    }
    const idKey = normKey(stripUncensoredTag(titleHint));
    const active = typeof target === 'object' ? target.activeSource : null;
    return this._applySelection(merged, idKey, active).map((r) => ({
      source: r.source,
      name: SITES[r.source]?.name || r.source,
      url: r.url,
      maxQuality: SITES[r.source]?.maxQuality || '720p',
      active: r.source === active
    }));
  }

  async getDetail(target, opts = {}) {
    const refs = this._extractRefs(target);
    if (!refs.length) return null;
    const reqSource = opts.source && SITES[opts.source] ? opts.source : null;
    const titleHint = typeof target === 'object' && target?.title ? stripUncensoredTag(target.title) : '';
    const cacheKey = `${refs.map((r) => `${r.source}:${r.url}`).join('|')}|src=${reqSource || ''}`;

    const cached = !opts.forceRefresh && this.detailCache.get(cacheKey);
    if (cached && (Date.now() - cached.at) < 60000) return cached.val;

    const orderedInit = this._applySelection(refs, normKey(titleHint), reqSource);
    const resByRef = new Map();
    let primaryTitle = titleHint;
    let extraRefs = [];

    // Fast path: fetch the active site first, or keep going if its cover is empty
    let primaryGotCover = false;
    for (const ref of orderedInit) {
      const [r] = await settleFast([this.adapters.byKey[ref.source].detail(ref.url)], 7000);
      resByRef.set(`${ref.source}|${ref.url}`, r);
      if (r?.ok && r.value) {
        primaryTitle = primaryTitle || r.value.title || '';
        const hasArt = Boolean(r.value.cover || r.value.episodes?.some((e) => e.thumbnail));
        if (!primaryGotCover && hasArt) primaryGotCover = true;
        if (primaryGotCover && (!reqSource || ref.source === reqSource)) break;
      }
    }

    const seedCover = typeof target === 'object' ? target?.cover : null;
    const seedFallbacks = typeof target === 'object' && Array.isArray(target?.coverFallbacks) ? target.coverFallbacks : [];

    if (reqSource && !orderedInit.some((r) => r.source === reqSource) && primaryTitle) {
      extraRefs = await this._findMissingRefs(primaryTitle, orderedInit);
      const match = extraRefs.find((r) => r.source === reqSource);
      if (match) {
        const [r] = await settleFast([this.adapters.byKey[match.source].detail(match.url)], 6000);
        resByRef.set(`${match.source}|${match.url}`, r);
      }
    }

    const allRefs = this._applySelection([...orderedInit, ...extraRefs], normKey(primaryTitle), reqSource);
    let title = '', cover = null, description = null, englishTitle = null, nativeTitle = null, year = null, durationMins = null, status = 'unknown';
    let genres = [], studios = [], synonyms = [], anyUnc = false, coverPool = [];
    const epMap = new Map();

    for (const ref of allRefs) {
      const r = resByRef.get(`${ref.source}|${ref.url}`);
      if (!r?.ok || !r.value) continue;
      const d = r.value;
      if (reqSource && ref.source === reqSource) {
        if (d.title) title = stripUncensoredTag(d.title);
        if (d.cover) cover = d.cover;
      }
      if (!title && d.title) title = stripUncensoredTag(d.title);
      if (!englishTitle && d.englishTitle) englishTitle = d.englishTitle;
      if (!nativeTitle && d.nativeTitle) nativeTitle = d.nativeTitle;
      if (!year && d.year) year = String(d.year);
      if (!durationMins && d.durationMins) durationMins = d.durationMins;
      if (status === 'unknown' && d.status && d.status !== 'unknown') status = d.status;
      if (d.cover) coverPool.push(d.cover);
      if (!cover && d.cover) cover = d.cover;
      if (d.description && (!description || d.description.length > description.length)) description = d.description;
      if (d.uncensored || hasUncensored(d.genres) || /\buncensored\b/i.test(d.title || '')) anyUnc = true;
      genres = uniqueStrings([...genres, ...(d.genres || [])]);
      studios = uniqueStrings([...studios, ...(d.studios || [])]);
      synonyms = uniqueStrings([...synonyms, ...(d.synonyms || [])]);

      for (const ep of d.episodes || []) {
        const numKey = String(ep.number);
        const cur = epMap.get(numKey) || { id: `ep-${numKey}`, title: ep.title || `Episode ${numKey}`, number: ep.number, date: null, thumbnail: null, refs: [] };
        if (!cur.thumbnail && ep.thumbnail) cur.thumbnail = ep.thumbnail;
        if (!cur.date && ep.date) cur.date = ep.date;
        if (!cur.refs.some((x) => x.source === ref.source && x.url === ep.url)) cur.refs.push({ source: ref.source, url: ep.url });
        epMap.set(numKey, cur);
      }
    }

    const idKey = normKey(title) || 'unknown';
    const rIdKey = romajiNorm(title);
    const metaIdx = this.adapters.byKey.m3.getMetaIndex();
    const hm = lookupMeta(metaIdx, idKey, rIdKey, englishTitle);
    if (hm) {
      englishTitle = englishTitle || hm.englishTitle || null;
      nativeTitle = nativeTitle || hm.nativeTitle || null;
      year = year || hm.year || null;
      durationMins = durationMins || hm.durationMins || null;
      if (hm.cover) coverPool.push(hm.cover);
      if (hm.studio) studios = uniqueStrings([...studios, hm.studio]);
      if (hm.genres) genres = uniqueStrings([...genres, ...hm.genres]);
      if (hm.uncensored) anyUnc = true;
    }
    if (seedCover) coverPool.push(seedCover);
    coverPool.push(...seedFallbacks);
    for (const ep of epMap.values()) {
      if (ep.thumbnail) coverPool.push(ep.thumbnail);
    }
    let covers = uniqueStrings([cover, ...coverPool]);
    if (!covers.length && title) {
      const altClean = title.replace(/\s+(?:series|ova|the animation|special)$/i, '').trim();
      const hits = await this.adapters.byKey.m3.search(altClean, 1).catch(() => []);
      if (hits[0]?.cover) covers.push(hits[0].cover);
      if (!covers.length) {
        const more = await this._findMissingRefs(altClean, allRefs);
        if (more.length) {
          const [r] = await settleFast([this.adapters.byKey[more[0].source].detail(more[0].url)], 4500);
          if (r?.ok && r.value?.cover) covers.push(r.value.cover);
          else if (r?.ok && r.value?.episodes?.[0]?.thumbnail) covers.push(r.value.episodes[0].thumbnail);
        }
      }
      covers = uniqueStrings(covers);
    }
    cover = covers[0] || null;
    if (!year && description) {
      const ym = description.match(/\b(199\d|20[0-2]\d)\b/);
      if (ym) year = ym[1];
    }
    if (this.adapters.list.some((ad) => ad.hasUnc?.(idKey))) anyUnc = true;
    genres = normalizeGenresList(genres, anyUnc);

    const activeSource = reqSource || this.overrides[idKey]?.source || allRefs[0]?.source || null;
    const episodes = [...epMap.values()].sort((a, b) => a.number - b.number).map((ep) => {
      const epRefs = this._applySelection(ep.refs, idKey, reqSource);
      return {
        id: ep.id,
        title: ep.title,
        number: ep.number,
        activeSource: epRefs[0]?.source || activeSource,
        sourceRefs: epRefs.map((r) => ({ source: r.source, name: SITES[r.source]?.name || r.source, url: r.url })),
        url: epRefs[0]?.url || '',
        date: ep.date,
        thumbnail: ep.thumbnail || cover || null
      };
    });

    const detail = {
      id: idKey,
      title: tagTitle(title || 'Unknown Title', this.config.tagUncensoredInTitle !== false && anyUnc),
      ...(englishTitle ? { englishTitle } : {}),
      ...(nativeTitle ? { nativeTitle } : {}),
      ...(synonyms.length ? { synonyms } : {}),
      ...(year ? { year } : {}),
      ...(durationMins ? { durationMins } : {}),
      uncensored: anyUnc,
      cover,
      ...(covers.length > 1 ? { coverFallbacks: covers.slice(1) } : {}),
      description,
      status,
      genres,
      studios,
      activeSource,
      sources: allRefs.map((r) => r.source),
      availableSources: allRefs.map((r) => ({
        source: r.source,
        name: SITES[r.source]?.name || r.source,
        url: r.url,
        maxQuality: SITES[r.source]?.maxQuality || '720p',
        active: r.source === activeSource
      })),
      episodes
    };

    this.detailCache.set(cacheKey, { at: Date.now(), val: detail });
    return detail;
  }

  async getEpisodes(target, opts = {}) {
    return (await this.getDetail(target, opts))?.episodes || [];
  }

  async getAvailableSources(target) {
    return (await this.getDetail(target))?.availableSources || [];
  }

  setSourceOverride(idOrTitle, sourceKey, customUrl = null) {
    if (!idOrTitle || !SITES[sourceKey]) return null;
    const key = normKey(idOrTitle) || String(idOrTitle).toLowerCase();
    this.overrides[key] = { source: sourceKey, url: customUrl, updatedAt: Date.now() };
    this.detailCache.clear();
    return this.overrides[key];
  }

  clearSourceOverride(idOrTitle) {
    delete this.overrides[normKey(idOrTitle) || String(idOrTitle || '').toLowerCase()];
    this.detailCache.clear();
  }

  getSourceOverrides() {
    return { ...this.overrides };
  }

  async switchSource(target, targetSource, { remember = true, customUrl = null } = {}) {
    if (!SITES[targetSource]) throw new Error(`Unknown source: ${targetSource}`);
    if (remember && typeof target === 'object' && (target.id || target.title)) {
      this.setSourceOverride(target.id || target.title, targetSource, customUrl);
    }
    const detail = await this.getDetail(target, { source: targetSource, forceRefresh: true });
    if (detail && remember) this.setSourceOverride(detail.id || detail.title, targetSource, customUrl);
    return detail;
  }

  async getVideoSources(episodeTarget, opts = {}) {
    let refs = this._extractRefs(episodeTarget);
    if (!refs.length) throw new Error('Unrecognized episode target');
    const reqSource = opts.source && SITES[opts.source] ? opts.source : null;
    if (reqSource && opts.strictSource) {
      refs = refs.filter((r) => r.source === reqSource);
      if (!refs.length) throw new Error(`Requested source "${reqSource}" is not on this episode`);
    }
    refs = sortSources(refs, this.config.sourcePriority, reqSource);

    const fast = Boolean(opts.fast ?? this.config.fastPlayback);
    const streams = [];

    if (fast) {
      // Try active source first (~400ms); fall back across remaining mirrors only if it returns empty
      for (const r of refs) {
        const [res] = await settleFast([this.adapters.byKey[r.source].video(r.url)], 8000);
        if (res?.ok && Array.isArray(res.value) && res.value.length) {
          for (const s of res.value) streams.push(normalizeStream(s, r.source));
          break;
        }
      }
    } else {
      const res = await settleFast(refs.map((r) => this.adapters.byKey[r.source].video(r.url)), 14000, 1500);
      res.forEach((r, i) => {
        if (r?.ok && Array.isArray(r.value)) {
          for (const s of r.value) streams.push(normalizeStream(s, refs[i].source));
        }
      });
    }

    if (!streams.length) throw new Error('No playable streams found');

    if (reqSource) {
      streams.sort((a, b) => {
        if (a.source === reqSource && b.source !== reqSource) return -1;
        if (b.source === reqSource && a.source !== reqSource) return 1;
        return b.resolution - a.resolution;
      });
    }
    return streams;
  }
}
