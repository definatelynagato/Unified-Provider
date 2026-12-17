import { SOURCE_KEYS, SITES } from './config.mjs';

const ENTITY_MAP = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };

export function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)))
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, k) => ENTITY_MAP[k] ?? _);
}

export function htmlText(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  ).replace(/\s+/g, ' ').trim();
}

export function absUrl(u, base) {
  const raw = String(u || '').trim();
  if (!raw) return raw;
  if (/^https?:\/\//i.test(raw)) return raw;
  try { return new URL(raw, base).href; } catch { return raw; }
}

export function metaTag(html, prop) {
  const fwd = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']*)["']`, 'i');
  const rev = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${prop}["']`, 'i');
  const m = html.match(fwd) || html.match(rev);
  return m ? decodeEntities(m[1]) : null;
}

export function cleanTitle(s) {
  return htmlText(s)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    
    .replace(/^Watch\s+/i, '')
    .replace(/\s+Hentai\s+(?:Online\s+Free|Episode\s+\d+).*$/i, '')
    .replace(/\s+Hentai\s*-\s*All\s+\d+\s+Episodes.*$/i, '')
    .trim();
}

export function seriesTitleFromEp(title) {
  return cleanTitle(title)
    .replace(/\s*(?:-|\u2013)?\s*(?:Episode|Ep\.?|Part|Vol\.?)\s*\d+.*$/i, '')
    .replace(/\s*-\s*\d+\s*$/, '')
    .replace(/\s+\d+\s*$/, '')
    .trim();
}

export function epNumFromText(text, fallback = 1) {
  const m = String(text || '').match(/(?:episode|ep\.?|\s-)(\d+(?:\.\d+)?)\b/i)
         || String(text || '').match(/(\d+(?:\.\d+)?)\s*$/);
  return m ? parseFloat(m[1]) : fallback;
}

export function stripUncensoredTag(title) {
  return String(title || '').replace(/\s*[\[\(]uncensored[\]\)]/gi, '').trim();
}

export function tagTitle(title, uncensored) {
  const t = String(title || '').trim();
  if (!t || !uncensored || /\buncensored\b/i.test(t)) return t;
  return `${t} [Uncensored]`;
}

export function isUncensoredTag(g) {
  return /^uncensored\w*$/i.test(String(g || '').trim()) || /\buncensored\b/i.test(String(g || ''));
}

export function hasUncensored(genres = []) {
  return genres.some((g) => isUncensoredTag(g));
}

export function normalizeGenresList(genres = [], forceUnc = false) {
  const seen = new Set();
  const out = [];
  let hasUnc = Boolean(forceUnc);
  for (const raw of genres || []) {
    const g = String(raw || '').trim();
    if (!g) continue;
    if (isUncensoredTag(g)) {
      hasUnc = true;
      continue;
    }
    const low = g.toLowerCase();
    if (hasUnc && low === 'censored') continue;
    if (!seen.has(low)) {
      seen.add(low);
      out.push(g);
    }
  }
  if (hasUnc) {
    return ['Uncensored', ...out.filter((g) => g.toLowerCase() !== 'censored')];
  }
  return out;
}

export function prettyTag(s) {
  return String(s || '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .trim();
}

export function normKey(title) {
  return seriesTitleFromEp(stripUncensoredTag(title))
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[\(\[]\s*(?:19|20)\d\d\s*[\)\]]/g, '')
    .replace(/\bthe animation\b/g, '')
    .replace(/\b(?:ova|ona|batch|uncensored|censored|special edition|complete|edition|fixed sub|fixed|raw|subbed|sub|dub|japanese dub|4k|1080p|720p|hd)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-');
}

export function romajiNorm(s) {
  return normKey(s)
    .replace(/ou/g, 'o').replace(/oo/g, 'o').replace(/uu/g, 'u').replace(/ei/g, 'e')
    .replace(/shi/g, 'si').replace(/chi/g, 'ti').replace(/tsu/g, 'tu');
}

export function tokens(str) {
  return String(str || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
}

export function matchesQuery(title, query) {
  const qToks = tokens(query);
  if (!qToks.length) return true;
  const hay = tokens(title).join(' ');
  return qToks.every((t) => hay.includes(t));
}

export function matchesWholeWords(text, query) {
  const qToks = tokens(query);
  if (!qToks.length) return true;
  const padded = ` ${tokens(text).join(' ')} `;
  return qToks.every((t) => padded.includes(` ${t} `));
}

export function fuzzyDice(a, b) {
  const sa = String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const sb = String(b || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!sa || !sb) return 0;
  if (sa === sb) return 1;
  if (sa.length < 2 || sb.length < 2) return 0;
  const bg = new Map();
  for (let i = 0; i < sa.length - 1; i++) {
    const bi = sa.slice(i, i + 2);
    bg.set(bi, (bg.get(bi) || 0) + 1);
  }
  let hits = 0;
  for (let j = 0; j < sb.length - 1; j++) {
    const bi = sb.slice(j, j + 2);
    const left = bg.get(bi) || 0;
    if (left > 0) { hits++; bg.set(bi, left - 1); }
  }
  return (2 * hits) / ((sa.length - 1) + (sb.length - 1));
}

export function fuzzyTitleScore(title, engTitle, query) {
  let best = Math.max(fuzzyDice(title, query), engTitle ? fuzzyDice(engTitle, query) : 0);
  const qToks = tokens(query).filter((t) => t.length >= 3);
  const candToks = [...tokens(title), ...(engTitle ? tokens(engTitle) : [])].filter((t) => t.length >= 3);
  if (!qToks.length || !candToks.length) return best;
  let sum = 0;
  for (const qt of qToks) {
    let tokBest = 0;
    for (const ct of candToks) tokBest = Math.max(tokBest, fuzzyDice(ct, qt));
    sum += tokBest;
  }
  return Math.max(best, sum / qToks.length);
}

export function matchScore(title, englishTitle, query) {
  const nt = tokens(seriesTitleFromEp(stripUncensoredTag(title))).join(' ');
  const ne = englishTitle ? tokens(seriesTitleFromEp(englishTitle)).join(' ') : '';
  const nq = tokens(query).join(' ');
  if (!nq) return 0;
  if (nt === nq || (ne && ne === nq)) return 240;
  if (romajiNorm(nt) === romajiNorm(nq)) return 210;
  if (nt.startsWith(nq) || (ne && ne.startsWith(nq))) return 140;
  if (matchesWholeWords(nt, nq) || (ne && matchesWholeWords(ne, nq))) return 90;
  if (nt.includes(nq) || (ne && ne.includes(nq))) return 55;
  const dice = fuzzyTitleScore(nt, ne, nq);
  if (dice >= 0.62) return Math.round(dice * 85);
  return (matchesQuery(title, query) || (englishTitle && matchesWholeWords(englishTitle, query))) ? 20 : 0;
}

export function parseSearchQuery(rawQuery) {
  const parts = String(rawQuery || '').trim().split(/\s+/).filter(Boolean);
  const sites = [];
  const genres = [];
  const textParts = [];
  let year = null, quality = null, wantUnc = false;

  for (const tk of parts) {
    const mSite = tk.match(/^(?:site|source|src):(.+)$/i);
    if (mSite) {
      for (const s of mSite[1].toLowerCase().split(',')) {
        if (SITES[s] && !sites.includes(s)) sites.push(s);
      }
      continue;
    }
    const mGen = tk.match(/^(?:genre|tag):(.+)$/i);
    if (mGen) {
      const g = mGen[1].replace(/[-_]+/g, ' ').trim();
      if (/^uncensored$/i.test(g)) wantUnc = true;
      else if (g) genres.push(g);
      continue;
    }
    const mYear = tk.match(/^year:(\d{4})$/i);
    if (mYear) { year = mYear[1]; continue; }
    if (/^(?:19|20)\d\d$/.test(tk) && parts.length > 1 && !year) { year = tk; continue; }
    if (/^(?:4k|2160p)$/i.test(tk)) { quality = '4K'; continue; }
    if (/^av1$/i.test(tk)) { quality = 'AV1'; continue; }
    if (/^1080p$/i.test(tk)) { quality = '1080p'; continue; }
    if (/^uncensored$/i.test(tk)) { wantUnc = true; continue; }
    textParts.push(tk);
  }

  return {
    text: stripUncensoredTag(textParts.join(' ')).trim(),
    sites: sites.filter((k) => SOURCE_KEYS.includes(k)),
    genres,
    year,
    quality,
    wantUnc
  };
}

export function parseHtmlTracks(html, baseUrl) {
  const subs = [];
  const seen = new Set();
  for (const m of html.matchAll(/<track\b[^>]*>/gi)) {
    const tag = m[0];
    const srcM = tag.match(/src=["']([^"']+)["']/i);
    if (!srcM) continue;
    const url = absUrl(decodeEntities(srcM[1]), baseUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const langM = tag.match(/srclang=["']([^"']+)["']/i);
    const lblM = tag.match(/label=["']([^"']+)["']/i);
    const lang = langM ? langM[1] : 'en';
    const format = /\.ass(?:\?|$)/i.test(url) ? 'ass' : (/\.srt(?:\?|$)/i.test(url) ? 'srt' : 'vtt');
    subs.push({
      url,
      lang,
      label: lblM ? lblM[1] : lang.toUpperCase(),
      format,
      default: /\bdefault\b/i.test(tag) || lang === 'en'
    });
  }
  return subs;
}
