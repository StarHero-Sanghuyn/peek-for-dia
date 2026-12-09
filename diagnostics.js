// External-link diagnostics: opt-in, time-limited and stored on this device only.
// Entries hold event names, tab/window IDs, navigation types and routing
// decisions. URLs are reduced to their scheme; titles, page content, cookies and
// credentials are never read or recorded.
const DIAG_KEY = 'externalDiagnostics';
const DIAG_MAX = 500;
const DIAG_MINUTES = 10;

function urlScheme(url) {
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(url || '');
  return m ? m[1].toLowerCase() : (url ? 'other' : '');
}

function scrubError(err) {
  return String((err && err.message) || err || '')
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s'"]*/gi, '<url>').slice(0, 160);
}

function createDiagnostics(api, now = Date.now) {
  let until = null; // cached end time, loaded lazily after a worker restart
  let queue = Promise.resolve();
  const read = async () => (await api.storage.local.get(DIAG_KEY))[DIAG_KEY] || null;
  const run = (fn) => (queue = queue.then(fn).catch(() => {}));
  async function active() {
    if (until === null) until = ((await read()) || {}).until || 0;
    return until > now();
  }
  function log(event, data = {}) {
    if (until !== null && until <= now()) return queue;
    return run(async () => {
      const d = await read();
      if (!d || !(d.until > now())) { until = d ? d.until || 0 : 0; return; }
      const entries = d.entries || [];
      entries.push({ t: now(), event, ...data });
      if (entries.length > DIAG_MAX) entries.splice(0, entries.length - DIAG_MAX);
      await api.storage.local.set({ [DIAG_KEY]: { ...d, entries } });
    });
  }
  function start(minutes = DIAG_MINUTES) {
    return run(async () => {
      const t = now();
      until = t + minutes * 60000;
      await api.storage.local.set({ [DIAG_KEY]: { startedAt: t, until, entries: [] } });
    });
  }
  function clear() {
    return run(async () => { until = 0; await api.storage.local.remove(DIAG_KEY); });
  }
  return { active, log, start, clear, read };
}

if (typeof module !== 'undefined') module.exports = { urlScheme, scrubError, createDiagnostics, DIAG_KEY };
