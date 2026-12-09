// External-link popup routing (local, opt-in; no browsing log).
//
// No extension API says "another app opened this tab". Measured in Dia 1.60.1:
// - Dia's own URL handler opens such links in a new tab of the main window and
//   commits them as `typed` + `from_address_bar`, like typing in the address
//   bar, with openerTabId set to the previously active tab. (Chromium uses
//   `start_page`.)
// - The window gains focus from WINDOW_ID_NONE 45-600 ms before the tab is
//   created, and the tab's first request starts 9-28 ms before tabs.onCreated.
// - A tab opened with Cmd+T is created when the shortcut is pressed; its first
//   request starts once the address is typed, seconds later.
// So the decision is made as soon as both the new tab and its first request are
// known, without waiting for the server to answer: the tab must appear while
// the browser is in the background or within ACTIVATION_WINDOW of it coming to
// the front, and its first request must start within START_WINDOW of it.
const ACTIVATION_WINDOW = 2000;
const START_WINDOW = 1000;

// The tab must have appeared while the browser was in the background or
// within ACTIVATION_WINDOW of it coming to the front.
function activationSkipReason(c, noneId = -1) {
  if (c.focusWindowId === noneId) return null;
  if (Number.isFinite(c.activatedAgo) && c.activatedAgo >= 0 && c.activatedAgo <= ACTIVATION_WINDOW) return null;
  return 'browser-already-active';
}

// `area` is the work area of the display with the mouse pointer, when the
// native helper is installed (see native/). Otherwise the popup is placed
// relative to the Dia window the link was opened in.
function externalBounds(settings, source, saved, area) {
  const size = (n, fallback, min, max) => Number.isFinite(Number(n)) ? Math.min(max, Math.max(min, Math.round(Number(n)))) : fallback;
  const remembered = settings.externalRememberBounds && saved;
  const width = size(remembered ? saved.width : settings.externalWidth, 1100, 320, 3840);
  const height = size(remembered ? saved.height : settings.externalHeight, 800, 240, 2160);
  if (area) {
    const w = Math.min(width, area.width), h = Math.min(height, area.height);
    const fits = remembered && Number.isFinite(saved.left) && Number.isFinite(saved.top) &&
      saved.left >= area.left && saved.top >= area.top &&
      saved.left + w <= area.left + area.width && saved.top + h <= area.top + area.height;
    if (fits) return { width: w, height: h, left: saved.left, top: saved.top };
    return { width: w, height: h, left: area.left + Math.round((area.width - w) / 2),
      top: area.top + Math.round((area.height - h) / 2) };
  }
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

function createExternalLinkController(api, getSettings, opts = {}) {
  const now = opts.now || Date.now;
  const diag = opts.diag || { log() {} };
  const scheme = typeof urlScheme === 'function' ? urlScheme : (u) => (/^([a-z][a-z0-9+.-]*):/i.exec(u || '') || [, ''])[1];
  const errText = typeof scrubError === 'function' ? scrubError : (e) => String(e);
  const session = api.storage.session;
  const PREFIX = 'externalPopup:';
  const FOCUS = 'externalFocus';
  const STARTUP = 'externalStartupAt';
  const BOUNDS = 'externalPopupBounds';
  const HELPER = 'com.peekfordia.pointer';
  // New tabs and first requests are matched in memory: the two events arrive
  // within START_WINDOW of each other and keep the worker awake in between.
  // Focus, startup and popup state live in session storage instead, because
  // they must survive the worker being stopped while idle.
  const created = new Map(); // tabId -> creation record, until its first web request
  // A request seen before its tab (Dia's order). The URL is kept in memory only,
  // until the tab shows up or START_WINDOW passes.
  const starts = new Map();
  const navTargets = new Set(); // tabs a page opened (target=_blank, Cmd+click)
  const busy = new Set();
  const OPENING_GRACE = 1500;
  let focus = null;
  let lastCreatedAt = -Infinity;
  const key = id => PREFIX + id;
  const get = async id => (await session.get(key(id)))[key(id)] || null;
  const forget = id => session.remove(key(id));
  const notify = (tabId, status) => api.tabs.sendMessage(tabId, { type: 'peek:window-status', ...status }, { frameId: 0 }).catch(() => {});
  let focusChain = Promise.resolve();
  const readFocus = async () => focus || (await session.get(FOCUS))[FOCUS] || null;
  const lastFocus = async () => { await focusChain; return readFocus(); };

  function onCreated(tab) {
    // No URLs are retained. Only freshly created tab IDs are candidates.
    if (!Number.isInteger(tab.id) || tab.id < 0 || tab.incognito) return Promise.resolve(false);
    const at = now();
    lastCreatedAt = at;
    const record = (async () => {
      const f = await lastFocus();
      const c = { at, initialScheme: scheme(tab.pendingUrl || tab.url),
        focusWindowId: f ? f.windowId : null, focusAge: f ? at - f.at : null,
        activatedAgo: f && Number.isFinite(f.activatedAt) ? at - f.activatedAt : null };
      const entry = { tabId: tab.id, windowId: tab.windowId, index: tab.index, active: !!tab.active,
        pinned: !!tab.pinned, opener: Number.isInteger(tab.openerTabId), status: tab.status || '',
        urlScheme: scheme(tab.url), pendingScheme: scheme(tab.pendingUrl),
        lastFocusEvent: f ? { windowId: f.windowId, msAgo: c.focusAge } : null, activatedMsAgo: c.activatedAgo };
      if (diag.active && await diag.active()) {
        const w = await api.windows.getLastFocused().catch(() => null);
        entry.lastFocusedWindow = w ? { windowId: w.id, focused: !!w.focused, type: w.type } : null;
      }
      diag.log('tabs.onCreated', entry);
      return c;
    })();
    created.set(tab.id, record);
    // Dia reports the first request before the tab: decide once both are known.
    return record.then(() => {
      const start = starts.get(tab.id);
      if (!start) return false;
      starts.delete(tab.id);
      return decide(tab.id, start);
    });
  }

  function onBeforeNavigate(d) {
    if (d.frameId !== 0 || !/^https?:\/\//i.test(d.url || '')) return Promise.resolve(false);
    const start = { url: d.url, at: now(), lifecycle: d.documentLifecycle || '' };
    const tabKnown = created.has(d.tabId);
    diag.log('webNavigation.onBeforeNavigate', { tabId: d.tabId, frameType: d.frameType || '',
      documentLifecycle: start.lifecycle, urlScheme: scheme(d.url), tabKnown });
    if (tabKnown) return decide(d.tabId, start);
    if (!starts.has(d.tabId)) {
      starts.set(d.tabId, start);
      setTimeout(() => { if (starts.get(d.tabId) === start) starts.delete(d.tabId); }, START_WINDOW);
    }
    return Promise.resolve(false);
  }

  function onCreatedNavigationTarget(d) {
    diag.log('webNavigation.onCreatedNavigationTarget', { tabId: d.tabId, sourceTabId: d.sourceTabId,
      sourceFrameId: d.sourceFrameId, urlScheme: scheme(d.url) });
    if (Number.isInteger(d.tabId)) navTargets.add(d.tabId);
  }

  async function onStartup() {
    created.clear(); starts.clear(); navTargets.clear();
    diag.log('runtime.onStartup');
    await session.set({ [STARTUP]: now() });
  }

  // Runs once per new tab, at its first web request.
  async function decide(tabId, start) {
    const record = created.get(tabId);
    created.delete(tabId);
    const c = record && await record.catch(() => null);
    if (!c) return false;
    const settings = await getSettings();
    const verdict = await skipReason(tabId, start, c, settings);
    navTargets.delete(tabId);
    const requestMsAfterCreated = start.at - c.at;
    if (typeof verdict === 'string') {
      diag.log('external.decision', { tabId, routed: false, reason: verdict, requestMsAfterCreated });
      return false;
    }
    diag.log('external.decision', { tabId, routed: true, requestMsAfterCreated });
    return routeTab(verdict.tab, verdict.source, settings, 'external-link', start.url);
  }

  async function skipReason(tabId, start, c, settings) {
    if (start.lifecycle && start.lifecycle !== 'active') return 'lifecycle:' + start.lifecycle;
    // A tab opened with Cmd+T starts loading only after the address is typed.
    if (Math.abs(start.at - c.at) > START_WINDOW) return 'first-request-late';
    // openerTabId is not used: Dia sets it on tabs opened by other apps too.
    if (navTargets.has(tabId)) return 'opened-by-page';
    if (c.initialScheme && !/^https?$/.test(c.initialScheme)) return 'started-as-' + c.initialScheme;
    const why = activationSkipReason(c, api.windows.WINDOW_ID_NONE);
    if (why) return why;
    const startup = (await session.get(STARTUP))[STARTUP];
    if (Number.isFinite(startup) && now() - startup < 8000) return 'browser-startup';
    const tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab) return 'tab-gone';
    // Not checked: tab.active. Dia creates the tab inactive and activates it
    // 5-100 ms later, after its first request has started.
    if (tab.pinned) return 'tab-pinned';
    if (tab.incognito) return 'incognito';
    const source = await api.windows.get(tab.windowId).catch(() => null);
    if (!source || source.type !== 'normal') return 'window-not-normal:' + (source ? source.type : 'gone');
    const tabs = await api.tabs.query({ windowId: source.id }).catch(() => []);
    if (tabs.length < 2) return 'last-tab-in-window'; // leave startup/last-tab windows intact
    if (settings.externalLinks !== 'popup') return 'setting-off(would-route)';
    return { tab, source };
  }

  async function closeAll(why) {
    const state = await session.get(null);
    for (const k of Object.keys(state)) {
      if (!k.startsWith(PREFIX)) continue;
      const popupId = Number(k.slice(PREFIX.length));
      if (!Number.isInteger(popupId) || busy.has(popupId)) continue;
      busy.add(popupId);
      try { await api.windows.remove(popupId); diag.log('external.close', { popupId, why }); }
      catch (_) {}
      finally { await forget(popupId); busy.delete(popupId); }
    }
  }

  // Opens the tab's page in a managed popup window, then closes the tab. Used
  // for detected external links and the "Move this tab to Peek popup" menu.
  // Dia 1.60.1 crashed (AppKit layout exception in -[NSWindow
  // _postWindowNeedsLayout]) in 3 of 4 attempts to move the tab itself with
  // windows.create({ tabId }), so the URL is reopened with the call the Small
  // popup window Peek mode uses. The page loads a second time. Only one
  // external popup is kept open. A detected link passes the URL of its first
  // request, which is known before Dia has filled in the tab's URL.
  // Asks the optional native helper for the work area of the display with the
  // mouse pointer. Right after a click in another app, that is the app's display.
  async function pointerArea() {
    if (!api.runtime || typeof api.runtime.sendNativeMessage !== 'function') { // permission not granted
      diag.log('external.pointer', { ok: false, error: 'not-enabled' });
      return null;
    }
    let timer;
    const reply = await Promise.race([
      api.runtime.sendNativeMessage(HELPER, { type: 'pointer-display' }).catch((e) => ({ ok: false, error: errText(e) })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, error: 'timeout' }), 500); })
    ]);
    clearTimeout(timer);
    const a = reply && reply.workArea;
    const ok = !!(reply && reply.ok && a && ['left', 'top', 'width', 'height'].every((k) => Number.isFinite(a[k])));
    diag.log('external.pointer', { ok, displays: reply && reply.displays, error: ok ? '' : (reply && reply.error) || 'bad-reply' });
    return ok ? a : null;
  }

  async function routeTab(tab, source, settings, origin, linkUrl) {
    await closeAll('replaced');
    const current = await api.tabs.get(tab.id).catch(() => null);
    const url = linkUrl || (current && (current.url || current.pendingUrl));
    if (!/^https?:\/\//i.test(url || '')) {
      diag.log('external.popup', { tabId: tab.id, origin, ok: false, error: 'no-web-url' });
      return false;
    }
    const [saved, area] = await Promise.all([
      api.storage.local.get(BOUNDS).then((r) => r[BOUNDS]), pointerArea()]);
    const bounds = externalBounds(settings, source, saved, area);
    const params = { url, type: 'popup', focused: true };
    let created, error = '';
    try {
      created = await api.windows.create({ ...params, ...bounds });
    } catch (e) {
      error = errText(e);
      try { created = await api.windows.create(params); } catch (e2) { error += ' | ' + errText(e2); }
    }
    const ok = !!created && Number.isInteger(created.id);
    const popupTab = ok && created.tabs && created.tabs[0];
    diag.log('external.popup', { tabId: tab.id, origin, ok, popupId: ok ? created.id : null,
      popupType: ok ? created.type || '' : '', method: 'reopen', placement: area ? 'pointer-display' : 'dia-window', error });
    if (!ok) return false;
    busy.add(created.id);
    try {
      await session.set({ [key(created.id)]: {
        originWindowId: source.id, sourceLeft: source.left, sourceTop: source.top,
        tabId: popupTab ? popupTab.id : null, createdAt: now()
      } });
      if (popupTab) await notify(popupTab.id, { isPeekWindow: true, closeOnEscape: !!settings.externalEscape });
      // The original tab is closed only after the popup exists.
      await api.tabs.remove(tab.id).catch(() => {});
    } finally { busy.delete(created.id); }
    return true;
  }

  async function moveToPopup(tab) {
    const skip = (error) => {
      diag.log('external.popup', { tabId: tab ? tab.id : null, origin: 'menu', ok: false, error });
      return false;
    };
    if (!tab || !Number.isInteger(tab.id)) return skip('no-tab');
    if (tab.incognito) return skip('incognito');
    if (tab.pinned) return skip('tab-pinned');
    if (!/^https?:\/\//i.test(tab.url || tab.pendingUrl || '')) return skip('not-http');
    const source = await api.windows.get(tab.windowId).catch(() => null);
    if (!source || source.type !== 'normal') return skip('window-not-normal');
    return routeTab(tab, source, await getSettings(), 'menu');
  }

  async function close(tab, why = 'escape') {
    if (!tab || busy.has(tab.windowId) || !await get(tab.windowId)) return false;
    const id = tab.windowId;
    if (busy.has(id)) return false;
    busy.add(id);
    try {
      await api.windows.remove(id);
      await forget(id);
      diag.log('external.close', { popupId: id, why });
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
      diag.log('external.promote', { tabId: tab.id, popupId: id, ok: !!result.ok, reloaded: !!result.reloaded });
      if (result.ok) {
        await forget(id);
        await notify(tab.id, { isPeekWindow: false, closeOnEscape: false });
      }
      return result;
    } finally { busy.delete(id); }
  }

  async function onFocusChanged(id) {
    const at = now();
    const none = api.windows.WINDOW_ID_NONE;
    // Focus updates are applied in event order, and onCreated waits for them:
    // a worker woken by the focus event otherwise reads the previous value.
    const update = focusChain.then(async () => {
      const prev = await readFocus();
      // Remember when the browser last came to the front from another app.
      const activatedAt = id === none ? null :
        prev && prev.windowId === none ? at : (prev ? prev.activatedAt : null);
      focus = { windowId: id, at, activatedAt };
      await session.set({ [FOCUS]: focus });
    });
    focusChain = update.catch(() => {});
    await update;
    // NONE can be a transient macOS/Chromium focus event; do not close on
    // switching to other applications. Only close on returning to a Dia window.
    if (id === api.windows.WINDOW_ID_NONE) { diag.log('windows.onFocusChanged', { windowId: id }); return; }
    const win = await api.windows.get(id).catch(() => null);
    diag.log('windows.onFocusChanged', { windowId: id, type: win ? win.type : 'gone' });
    const settings = await getSettings();
    if (!settings.externalCloseOnBlur) return;
    if (!win || win.type !== 'normal' || !win.focused) return;
    // When another app opens a link, Dia focuses the popup and then the main
    // window it adds the new tab to. That is not the user returning to it.
    if (at - lastCreatedAt < OPENING_GRACE) return;
    const focused = await api.windows.get(id).catch(() => null);
    if (focused && focused.focused) await closeAll('returned-to-main');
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

  function onTabRemoved(id) {
    created.delete(id); starts.delete(id); navTargets.delete(id);
  }

  return { get, onCreated, onBeforeNavigate, onCreatedNavigationTarget, onStartup, onTabRemoved, onFocusChanged,
    onBoundsChanged, onWindowRemoved: forget, close, promote, moveToPopup };
}

if (typeof module !== 'undefined') module.exports = { ACTIVATION_WINDOW, START_WINDOW, activationSkipReason, externalBounds, promotePopupTab, createExternalLinkController };
