import { SITES, SOURCE_KEYS, USER_AGENT } from './config.mjs';

export function detectSiteKey(url) {
  const u = String(url || '').toLowerCase();
  for (const key of SOURCE_KEYS) {
    const host = SITES[key].baseUrl.replace(/^https?:\/\//, '');
    if (u.includes(host)) return key;
  }
  return null;
}

export function settleFast(jobs, overallMs, afterFirstMs = 0) {
  return new Promise((resolve) => {
    const out = new Array(jobs.length);
    let left = jobs.length;
    let done = false;
    let mainTimer = null;
    let graceTimer = null;

    const finish = () => {
      if (done) return;
      done = true;
      if (mainTimer) clearTimeout(mainTimer);
      if (graceTimer) clearTimeout(graceTimer);
      resolve(out);
    };

    if (!left) return resolve(out);

    jobs.forEach((job, idx) => {
      Promise.resolve(job)
        .then((value) => {
          out[idx] = { ok: true, value };
          if (afterFirstMs > 0 && Array.isArray(value) && value.length && !graceTimer && !done) {
            graceTimer = setTimeout(finish, afterFirstMs);
          }
        })
        .catch((err) => {
          out[idx] = { ok: false, error: String(err) };
        })
        .finally(() => {
          if (--left === 0) finish();
        });
    });

    if (overallMs > 0) mainTimer = setTimeout(finish, overallMs);
  });
}

function normalizeHeaders(hdrs) {
  const out = {};
  if (!hdrs) return out;
  if (typeof hdrs.getSetCookie === 'function') {
    const sc = hdrs.getSetCookie();
    if (sc?.length) out['set-cookie'] = sc.join(', ');
  }
  if (typeof hdrs.forEach === 'function') {
    hdrs.forEach((v, k) => {
      const lk = String(k).toLowerCase();
      if (lk === 'set-cookie' && out['set-cookie']) return;
      out[lk] = out[lk] ? `${out[lk]}, ${v}` : v;
    });
    return out;
  }
  for (const [k, v] of Object.entries(hdrs)) out[String(k).toLowerCase()] = v;
  return out;
}

/** HTTP client with per-site cooldown circuit breaker, timeout, proxy, and retry. */
export class HttpClient {
  constructor(getConfig) {
    this.getConfig = getConfig;
    this.health = Object.fromEntries(SOURCE_KEYS.map((k) => [k, this._blankStat()]));
  }

  _blankStat() {
    return { okCount: 0, failCount: 0, streakFail: 0, lastMs: 0, cooldownUntil: 0, lastError: null };
  }

  resetHealth() {
    for (const k of SOURCE_KEYS) this.health[k] = this._blankStat();
  }

  getHealth() {
    return Object.fromEntries(SOURCE_KEYS.map((k) => [k, { ...this.health[k] }]));
  }

  _record(sKey, ok, ms, err) {
    if (!sKey || !this.health[sKey]) return;
    const st = this.health[sKey];
    st.lastMs = ms;
    if (ok) {
      st.okCount += 1;
      st.streakFail = 0;
      st.cooldownUntil = 0;
      st.lastError = null;
    } else {
      st.failCount += 1;
      st.streakFail += 1;
      st.lastError = err ? String(err) : 'error';
      if (st.streakFail >= 2) st.cooldownUntil = Date.now() + (this.getConfig().cooldownMs || 15000);
    }
  }

  headers(ref, extra) {
    const h = { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9', ...extra };
    if (ref) h.Referer = ref;
    return h;
  }

  async request(url, opts = {}) {
    const cfg = this.getConfig();
    const fn = cfg.fetchImpl || globalThis.fetch;
    if (!fn) throw new Error('No fetch implementation available');

    const sKey = detectSiteKey(url);
    const st = sKey && this.health[sKey];
    if (st && !opts.ignoreCircuit && st.cooldownUntil && Date.now() < st.cooldownUntil) {
      throw new Error(`Circuit cooldown for ${sKey}`);
    }

    const targetUrl = cfg.proxyUrl ? `${cfg.proxyUrl}${encodeURIComponent(url)}` : url;
    const timeoutMs = opts.timeoutMs || 15000;
    const t0 = Date.now();
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;

    try {
      const res = await fn(targetUrl, {
        method: opts.method || 'GET',
        headers: opts.headers || this.headers(null),
        body: opts.body,
        signal: ctrl?.signal
      });
      const body = await res.text();
      if (timer) clearTimeout(timer);
      this._record(sKey, res.ok && res.status < 500, Date.now() - t0, res.status >= 500 ? `HTTP ${res.status}` : null);
      return { ok: res.ok, status: res.status, headers: normalizeHeaders(res.headers), url: res.url || url, body };
    } catch (err) {
      if (timer) clearTimeout(timer);
      this._record(sKey, false, Date.now() - t0, err);
      if ((opts.retries || 0) > 0) {
        return this.request(url, { ...opts, retries: opts.retries - 1, ignoreCircuit: true });
      }
      throw err;
    }
  }

  async getFull(url, ref, extra, timeoutMs = 15000, retries = 0) {
    const r = await this.request(url, { method: 'GET', headers: this.headers(ref, extra), timeoutMs, retries });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
    return r;
  }

  async get(url, ref, extra, timeoutMs = 15000, retries = 0) {
    return (await this.getFull(url, ref, extra, timeoutMs, retries)).body;
  }

  async post(url, ref, extra, body, timeoutMs = 12000) {
    return this.request(url, { method: 'POST', headers: this.headers(ref, extra), body, timeoutMs });
  }

  async headOk(url, ref) {
    try {
      const r = await this.request(url, { method: 'HEAD', headers: this.headers(ref), timeoutMs: 4000, ignoreCircuit: true });
      return r.status === 200 || r.status === 206;
    } catch {
      return false;
    }
  }
}
