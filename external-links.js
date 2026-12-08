// External-link popup routing (local, opt-in; no browsing log).
function isExternalCommit(d) {
  return d.frameId === 0 && d.transitionType === 'start_page' &&
    /^https?:\/\//i.test(d.url) &&
    (!d.documentLifecycle || d.documentLifecycle === 'active') &&
    !(d.transitionQualifiers || []).some(q => ['forward_back', 'from_address_bar', 'client_redirect'].includes(q));
}

function externalBounds(settings, source, saved) {
  const size = (n, fallback, min, max) => Number.isFinite(Number(n)) ? Math.min(max, Math.max(min, Math.round(Number(n)))) : fallback;
  const remembered = settings.externalRememberBounds && saved;
  const width = size(remembered ? saved.width : settings.externalWidth, 1100, 320, 3840);
  const height = size(remembered ? saved.height : settings.externalHeight, 800, 240, 2160);
  // Do not reuse a remembered position when the source window moved to a
  // different display/space. The browser/OS has final control over placement.
  const sameDisplay = remembered && source && saved.sourceLeft === source.left && saved.sourceTop === source.top;
  const bounds = { width, height };
  if (sameDisplay && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
    bounds.left = saved.left; bounds.top = saved.top;
  } else if (source && [source.left, source.top, source.width, source.height].every(Number.isFinite)) {
    bounds.left = source.left + Math.round((source.width - width) / 2);
    bounds.top = source.top + Math.round((source.height - height) / 2);
  }
  return bounds;
}

async function promotePopupTab(api, tab, preferredWindowId) {
  // tabs.move is documented for normal windows only. Some Chromium builds
  // accept a popup source; if not, reopen its current URL without risking loss.
  let normal = Number.isInteger(preferredWindowId) ?
    await api.windows.get(preferredWindowId).catch(() => null) : null;
  if (!normal || normal.type !== 'normal' || !!normal.incognito !== !!tab.incognito) {
    normal = await api.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
    if (normal && (normal.type !== 'normal' || !!normal.incognito !== !!tab.incognito)) normal = null;
  }
  if (normal) {
    try {
      await api.tabs.move(tab.id, { windowId: normal.id, index: -1 });
    } catch (_) {
      const current = await api.tabs.get(tab.id).catch(() => null);
      if (!current) return { ok: false };
      if (current.windowId === normal.id) {
        await api.tabs.update(tab.id, { active: true }).catch(() => {});
        await api.windows.update(normal.id, { focused: true }).catch(() => {});
        return { ok: true, reloaded: false };
      }
      if (current.windowId !== tab.windowId) return { ok: false };
      const url = current.pendingUrl || current.url;
      if (!/^https?:\/\//i.test(url || '')) return { ok: false };
      const opened = await api.tabs.create({ windowId: normal.id, url, active: true }).catch(() => null);
      if (!opened) return { ok: false };
      await api.windows.update(normal.id, { focused: true }).catch(() => {});
      await api.tabs.remove(tab.id).catch(() => {});
      return { ok: true, reloaded: true };
    }
    await api.tabs.update(tab.id, { active: true }).catch(() => {});
    await api.windows.update(normal.id, { focused: true }).catch(() => {});
    return { ok: true, reloaded: false };
  }
  try {
    const created = await api.windows.create({ tabId: tab.id, type: 'normal', focused: true });
    if (created) return { ok: true, reloaded: false };
  } catch (_) {}
  const current = await api.tabs.get(tab.id).catch(() => null);
  if (!current || current.windowId !== tab.windowId) return { ok: false };
  const url = current.pendingUrl || current.url;
  if (!/^https?:\/\//i.test(url || '')) return { ok: false };
  const created = await api.windows.create({ url, type: 'normal', focused: true, incognito: !!tab.incognito }).catch(() => null);
  if (!created) return { ok: false };
  await api.tabs.remove(tab.id).catch(() => {});
  return { ok: true, reloaded: true };
}

function createExternalLinkController(api, getSettings, now = Date.now) {
  const candidates = new Map();
  const busy = new Set();
  const PREFIX = 'externalPopup:';
  const STARTUP = 'externalStartupAt';
  const BOUNDS = 'externalPopupBounds';
  const key = id => PREFIX + id;
  const get = async id => (await api.storage.session.get(key(id)))[key(id)] || null;
  const forget = id => api.storage.session.remove(key(id));
  const notify = (tabId, status) => api.tabs.sendMessage(tabId, { type: 'peek:window-status', ...status }, { frameId: 0 }).catch(() => {});
  function onCreated(tab) {
    // No URLs are retained. Only freshly created tab IDs are candidates.
    const t = now();
    for (const [id, at] of candidates) if (t - at > 120000) candidates.delete(id);
    if (Number.isInteger(tab.id) && tab.id >= 0 && !tab.incognito) candidates.set(tab.id, t);
  }
  async function onStartup() {
    candidates.clear();
    await api.storage.session.set({ [STARTUP]: now() });
  }
  async function onCommitted(d) {
    if (d.frameId !== 0 || !/^https?:\/\//i.test(d.url)) return false;
    const at = candidates.get(d.tabId);
    candidates.delete(d.tabId); // only the first HTTP(S) commit in a new tab
    if (at === undefined || now() - at > 120000 || !isExternalCommit(d)) return false;
    const settings = await getSettings();
    if (settings.externalLinks !== 'popup') return false;
    const startup = (await api.storage.session.get(STARTUP))[STARTUP];
    if (Number.isFinite(startup) && now() - startup < 8000) return false;
    const tab = await api.tabs.get(d.tabId).catch(() => null);
    if (!tab || !tab.active || tab.pinned || tab.incognito) return false;
    const source = await api.windows.get(tab.windowId).catch(() => null);
    if (!source || source.type !== 'normal') return false;
    const tabs = await api.tabs.query({ windowId: source.id }).catch(() => []);
    if (tabs.length < 2) return false; // leave startup/last-tab windows intact
    const saved = (await api.storage.local.get(BOUNDS))[BOUNDS];
    const bounds = externalBounds(settings, source, saved);
    const params = { tabId: tab.id, type: 'popup', focused: false };
    let created;
    try {
      created = await api.windows.create({ ...params, ...bounds });
    } catch (_) {
      const current = await api.tabs.get(tab.id).catch(() => null);
      if (!current || current.windowId !== source.id) return false;
      try { created = await api.windows.create(params); } catch (_) { return false; }
    }
    if (!created || !Number.isInteger(created.id)) return false;
    busy.add(created.id);
    try {
      await api.storage.session.set({ [key(created.id)]: {
        originWindowId: source.id, sourceLeft: source.left, sourceTop: source.top, tabId: tab.id
      } });
      await notify(tab.id, { isPeekWindow: true, closeOnEscape: !!settings.externalEscape });
      await api.windows.update(created.id, { focused: true }).catch(() => {});
    } finally { busy.delete(created.id); }
    return true;
  }
  async function close(tab) {
    if (!tab || busy.has(tab.windowId) || !await get(tab.windowId)) return false;
    const id = tab.windowId;
    if (busy.has(id)) return false;
    busy.add(id);
    try {
      await api.windows.remove(id);
      await forget(id);
      return true;
    } catch (_) { return false; }
    finally { busy.delete(id); }
  }
  async function promote(tab) {
    if (!tab || busy.has(tab.windowId)) return { ok: false };
    const id = tab.windowId;
    const data = await get(id);
    if (!data || busy.has(id)) return { ok: false };
    busy.add(id);
    try {
      const result = await promotePopupTab(api, tab, data.originWindowId);
      if (result.ok) {
        await forget(id);
        await notify(tab.id, { isPeekWindow: false, closeOnEscape: false });
      }
      return result;
    } finally { busy.delete(id); }
  }
  async function onFocusChanged(id) {
    // NONE can be a transient macOS/Chromium focus event; do not close on
    // switching to other applications. Only close on returning to a Dia window.
    if (id === api.windows.WINDOW_ID_NONE) return;
    const settings = await getSettings();
    if (!settings.externalCloseOnBlur) return;
    const win = await api.windows.get(id).catch(() => null);
    if (!win || win.type !== 'normal' || !win.focused) return;
    const state = await api.storage.session.get(null);
    for (const k of Object.keys(state)) {
      if (!k.startsWith(PREFIX)) continue;
      const popupId = Number(k.slice(PREFIX.length));
      if (!Number.isInteger(popupId) || busy.has(popupId)) continue;
      const focused = await api.windows.get(id).catch(() => null);
      if (!focused || !focused.focused || busy.has(popupId)) continue;
      busy.add(popupId);
      try { await api.windows.remove(popupId); await forget(popupId); }
      catch (_) {}
      finally { busy.delete(popupId); }
    }
  }
  async function onBoundsChanged(win) {
    if (!win || win.state !== 'normal' || busy.has(win.id)) return;
    const data = await get(win.id);
    if (!data || !(await getSettings()).externalRememberBounds) return;
    if (![win.left, win.top, win.width, win.height].every(Number.isFinite)) return;
    await api.storage.local.set({ [BOUNDS]: {
      left: win.left, top: win.top, width: win.width, height: win.height,
      sourceLeft: data.sourceLeft, sourceTop: data.sourceTop
    } });
  }
  function onTabRemoved(id) { candidates.delete(id); }
  return { get, onCreated, onCommitted, onStartup, onTabRemoved, onFocusChanged,
    onBoundsChanged, onWindowRemoved: forget, close, promote };
}

if (typeof module !== 'undefined') module.exports = { isExternalCommit, externalBounds, promotePopupTab, createExternalLinkController };
