const { test } = require('node:test');
const assert = require('node:assert/strict');
const diagnostics = require('../diagnostics.js');
// external-links.js uses these helpers as globals in the service worker.
global.urlScheme = diagnostics.urlScheme;
global.scrubError = diagnostics.scrubError;
const {
  ACTIVATION_WINDOW, START_WINDOW, externalBounds, createExternalLinkController
} = require('../external-links.js');

const NONE = -1;
const MAIN = 1;
const defaults = { externalLinks: 'tab', externalEscape: true, externalCloseOnBlur: true,
  externalRememberBounds: true, externalWidth: 1100, externalHeight: 800 };
const popupOn = { ...defaults, externalLinks: 'popup' };

// Dia 1.60.1, link opened by another app (recorded with External link diagnostics):
// the first request is reported 9-28 ms before the tab, whose URL is still empty.
const diaRequest = { frameId: 0, tabId: 5, url: 'https://example.com/link', documentLifecycle: 'active',
  frameType: 'outermost_frame' };
const diaTab = { id: 5, windowId: MAIN, index: 31, active: false, pinned: false, incognito: false,
  openerTabId: 4, status: 'complete', url: '', pendingUrl: '' };

function storageArea(data) {
  return {
    async get(k) {
      if (k === null) return { ...data };
      const keys = Array.isArray(k) ? k : [k];
      return Object.fromEntries(keys.filter((x) => x in data).map((x) => [x, data[x]]));
    },
    async set(v) { Object.assign(data, v); },
    async remove(k) { for (const x of [].concat(k)) delete data[x]; }
  };
}

function fakeBrowser({ oneTab = false, moveFails = false, createFails = false, popupFails = false, inactive = false, helper = null } = {}) {
  let clock = 1_000_000;
  const session = {}, local = {}, calls = [];
  const tab = { ...diaTab, active: !inactive, url: 'https://example.com/' };
  const tabs = { [tab.id]: tab, 6: { id: 6, windowId: MAIN, url: 'https://other.example/' } };
  const windows = { [MAIN]: { id: MAIN, type: 'normal', focused: true, left: 0, top: 0, width: 1440, height: 900, state: 'normal' } };
  let nextWindow = 10, nextTab = 30;
  const focusOnly = (id) => { for (const w of Object.values(windows)) w.focused = w.id === id; };
  const api = {
    // runtime.sendNativeMessage exists only once the optional permission is granted.
    runtime: helper ? { sendNativeMessage: (name, msg) => helper(name, msg) } : {},
    storage: { session: storageArea(session), local: storageArea(local) },
    tabs: {
      async get(id) { if (!tabs[id]) throw Error('No tab'); return { ...tabs[id] }; },
      async query({ windowId }) {
        const list = Object.values(tabs).filter((t) => t.windowId === windowId);
        return oneTab ? list.slice(0, 1) : list;
      },
      async sendMessage(id, msg) { calls.push(['notify', id, msg]); },
      async move(id, p) {
        calls.push(['move', id, p]);
        if (moveFails) throw Error('Tabs can only be moved to and from normal windows.');
        tabs[id].windowId = p.windowId; return { ...tabs[id] };
      },
      async create(p) {
        calls.push(['newtab', p]);
        if (createFails) throw Error('failed');
        const t = { id: nextTab++, ...p }; tabs[t.id] = t; return { ...t };
      },
      async update(id, p) { calls.push(['tabupdate', id, p]); return { ...tabs[id] }; },
      async remove(id) { calls.push(['removetab', id]); delete tabs[id]; }
    },
    windows: {
      WINDOW_ID_NONE: NONE,
      async get(id) { if (!windows[id]) throw Error('No window'); return { ...windows[id] }; },
      async getLastFocused() { return { ...windows[MAIN] }; },
      async create(p) {
        calls.push(['window', p]);
        if (popupFails && p.type === 'popup') throw Error('Invalid value for bounds at https://intranet.example/secret');
        const w = { ...p, id: nextWindow++, state: 'normal', focused: !!p.focused };
        windows[w.id] = w;
        if (p.focused) focusOnly(w.id);
        let t;
        if (p.tabId) { t = tabs[p.tabId]; t.windowId = w.id; }
        else { t = { id: nextTab++, windowId: w.id, url: p.url, active: true, incognito: !!p.incognito }; tabs[t.id] = t; }
        return { ...w, tabs: [{ ...t }] };
      },
      async update(id, p) {
        calls.push(['focus', id, p]);
        Object.assign(windows[id], p);
        if (p.focused) focusOnly(id);
        return { ...windows[id] };
      },
      async remove(id) {
        calls.push(['removeWindow', id]);
        delete windows[id];
        for (const t of Object.values(tabs)) if (t.windowId === id) delete tabs[t.id];
      }
    }
  };
  const popupTab = () => Object.values(tabs).filter((t) => windows[t.windowId] && windows[t.windowId].type === 'popup').pop();
  return { api, tab, tabs, calls, session, local, windows, popupTab,
    now: () => clock, advance: (ms) => { clock += ms; } };
}

function controller(f, settings = popupOn, diag) {
  return createExternalLinkController(f.api, async () => settings, { now: f.now, diag });
}

// Replays what Dia did for `open https://…` while Finder was in front.
async function diaExternalLink(f, c, { request = diaRequest, tab = diaTab, activatedMsBefore = 70 } = {}) {
  await c.onFocusChanged(NONE);
  f.advance(1500);
  await c.onFocusChanged(MAIN);
  f.advance(activatedMsBefore);
  await c.onBeforeNavigate(request);
  f.advance(10);
  return c.onCreated(tab);
}

function lastDecision(entries) {
  return entries.filter((e) => e.event === 'external.decision').pop();
}

function memoryDiag() {
  const entries = [];
  return { entries, log: (event, data) => { entries.push({ event, ...data }); }, active: async () => true };
}

test('Dia external link reopens the link in a popup, then closes the tab', async () => {
  const f = fakeBrowser(), diag = memoryDiag(), c = controller(f, popupOn, diag);
  assert.equal(await diaExternalLink(f, c), true);
  const p = f.calls.find((x) => x[0] === 'window')[1];
  assert.equal(p.tabId, undefined, 'no tab move: Dia 1.60.1 crashed on windows.create({ tabId })');
  assert.equal(p.url, 'https://example.com/link', 'the URL of the first request, not the tab URL');
  assert.equal(p.type, 'popup');
  assert.equal(p.focused, true);
  assert.equal(p.width, 1100);
  const pt = f.popupTab();
  assert.ok(await c.get(pt.windowId), 'popup is managed');
  const created = f.calls.findIndex((x) => x[0] === 'window');
  const closed = f.calls.findIndex((x) => x[0] === 'removetab' && x[1] === 5);
  assert.ok(created >= 0 && created < closed, 'original tab closed only after the popup exists');
  assert.ok(f.calls.some((x) => x[0] === 'notify' && x[1] === pt.id && x[2].isPeekWindow), 'Escape enabled in the popup');
  const d = lastDecision(diag.entries);
  assert.equal(d.routed, true);
  assert.equal(d.requestMsAfterCreated, -10, 'decided when the tab appeared, without waiting for a response');
});

test('Chromium order: the tab is reported before its first request', async () => {
  const f = fakeBrowser(), c = controller(f);
  await c.onFocusChanged(NONE);
  await c.onFocusChanged(MAIN);
  f.advance(70);
  assert.equal(await c.onCreated({ ...diaTab, pendingUrl: 'https://example.com/link' }), false, 'no request yet');
  f.advance(5);
  assert.equal(await c.onBeforeNavigate(diaRequest), true);
  assert.equal(await c.onBeforeNavigate({ ...diaRequest, tabId: 6 }), false, 'later requests in other tabs');
});

test('typing a URL into a new tab stays a normal tab', async () => {
  // Dia 1.60.1: Cmd+T created the tab at once; its first request started 5.9 s later.
  const cases = [['Dia already in front', ACTIVATION_WINDOW + 1], ['Cmd+T right after switching to Dia', 70]];
  for (const [name, afterActivation] of cases) {
    const f = fakeBrowser(), diag = memoryDiag(), c = controller(f, popupOn, diag);
    await c.onFocusChanged(NONE);
    await c.onFocusChanged(MAIN);
    f.advance(afterActivation);
    await c.onCreated(diaTab);
    f.advance(5900);
    assert.equal(await c.onBeforeNavigate(diaRequest), false, name);
    assert.equal(lastDecision(diag.entries).reason, 'first-request-late', name);
    assert.ok(!f.calls.some((x) => x[0] === 'window'), name);
  }
});

test('a tab that loads at once while Dia is already in front stays a normal tab', async () => {
  const f = fakeBrowser(), diag = memoryDiag(), c = controller(f, popupOn, diag);
  await c.onFocusChanged(NONE);
  await c.onFocusChanged(MAIN);
  f.advance(ACTIVATION_WINDOW + 1);
  await c.onBeforeNavigate(diaRequest);
  assert.equal(await c.onCreated(diaTab), false);
  assert.equal(lastDecision(diag.entries).reason, 'browser-already-active');
});

test('a tab created while Dia is in the background is routed', async () => {
  const f = fakeBrowser(), c = controller(f);
  await c.onFocusChanged(NONE);
  await c.onBeforeNavigate(diaRequest);
  assert.equal(await c.onCreated(diaTab), true);
});

test('ordinary new tabs are left alone', async () => {
  const cases = [
    ['tab that started on a browser page', { tab: { ...diaTab, pendingUrl: 'chrome://newtab/' } }, 'started-as-chrome'],
    ['prerendered page', { request: { ...diaRequest, documentLifecycle: 'prerender' } }, 'lifecycle:prerender']
  ];
  for (const [name, opts, reason] of cases) {
    const f = fakeBrowser(), diag = memoryDiag(), c = controller(f, popupOn, diag);
    assert.equal(await diaExternalLink(f, c, opts), false, name);
    assert.equal(lastDecision(diag.entries).reason, reason, name);
    assert.ok(!f.calls.some((x) => x[0] === 'window'), name);
  }
});

test('tabs opened by a page are excluded even right after activation', async () => {
  // Dia 1.60.1 (Cmd+click): onCreatedNavigationTarget, then the request, then the tab.
  const f = fakeBrowser(), diag = memoryDiag(), c = controller(f, popupOn, diag);
  await c.onFocusChanged(NONE);
  await c.onFocusChanged(MAIN);
  await c.onCreatedNavigationTarget({ tabId: 5, sourceTabId: 4, sourceFrameId: 0, url: 'https://example.com/' });
  await c.onBeforeNavigate(diaRequest);
  assert.equal(await c.onCreated(diaTab), false);
  assert.equal(lastDecision(diag.entries).reason, 'opened-by-page');
});

test('setting off, startup, single tab and existing tabs', async () => {
  const cases = [
    ['setting off', {}, defaults, 'setting-off(would-route)'],
    ['last tab', { oneTab: true }, popupOn, 'last-tab-in-window']
  ];
  for (const [name, opts, settings, reason] of cases) {
    const f = fakeBrowser(opts), diag = memoryDiag(), c = controller(f, settings, diag);
    assert.equal(await diaExternalLink(f, c), false, name);
    assert.equal(lastDecision(diag.entries).reason, reason, name);
    assert.ok(!f.calls.some((x) => x[0] === 'window'), name);
  }
  {
    const f = fakeBrowser(), diag = memoryDiag(), c = controller(f, popupOn, diag);
    await c.onStartup();
    assert.equal(await diaExternalLink(f, c), false, 'startup');
    assert.equal(lastDecision(diag.entries).reason, 'browser-startup');
  }
  {
    const f = fakeBrowser(), diag = memoryDiag(), c = controller(f, popupOn, diag);
    await c.onFocusChanged(NONE);
    await c.onFocusChanged(MAIN);
    assert.equal(await c.onBeforeNavigate({ ...diaRequest, tabId: 6 }), false, 'navigation in an existing tab');
    assert.equal(await c.onBeforeNavigate({ ...diaRequest, frameId: 3 }), false, 'subframe');
    assert.equal(await c.onCreated(diaTab), false, 'a subframe request does not count as the first request');
    assert.equal(diag.entries.filter((e) => e.event === 'external.decision').length, 0);
  }
});

test('the activation survives a service worker restart', async () => {
  const f = fakeBrowser();
  const asleep = controller(f);
  await asleep.onFocusChanged(NONE);
  await asleep.onFocusChanged(MAIN);
  const woken = controller(f); // new worker, same session storage
  f.advance(70);
  await woken.onBeforeNavigate(diaRequest);
  assert.equal(await woken.onCreated(diaTab), true, 'activation read back from session storage');
});

test('a worker woken by the focus event still sees the activation', async () => {
  // Dia 1.60.1: the worker started, then onFocusChanged and tabs.onCreated
  // arrived 10 ms apart, before the focus update had been stored.
  const f = fakeBrowser();
  await controller(f).onFocusChanged(NONE); // the worker that went to sleep
  const diag = memoryDiag(), c = controller(f, popupOn, diag);
  const focusing = c.onFocusChanged(MAIN); // not awaited, like events in a row
  await c.onBeforeNavigate(diaRequest);
  f.advance(10);
  const routing = c.onCreated(diaTab);
  await focusing;
  assert.equal(await routing, true);
  const created = diag.entries.find((e) => e.event === 'tabs.onCreated');
  assert.equal(created.lastFocusEvent.windowId, MAIN);
  assert.equal(created.activatedMsAgo, 10);
});

test('two links in quick succession: the second replaces the first popup', async () => {
  const f = fakeBrowser(), c = controller(f);
  assert.equal(await diaExternalLink(f, c), true);
  const first = f.popupTab().windowId;
  f.tabs[7] = { ...f.tab, id: 7, windowId: MAIN };
  f.advance(500);
  await c.onBeforeNavigate({ ...diaRequest, tabId: 7 });
  assert.equal(await c.onCreated({ ...diaTab, id: 7 }), true, 'still within the activation window');
  assert.equal(f.calls.filter((x) => x[0] === 'window').length, 2);
  assert.equal(await c.get(first), null);
});

test('popup creation failure is logged without the URL and leaves the tab', async () => {
  const f = fakeBrowser({ popupFails: true }), diag = memoryDiag(), c = controller(f, popupOn, diag);
  assert.equal(await diaExternalLink(f, c), false);
  const entry = diag.entries.find((e) => e.event === 'external.popup');
  assert.equal(entry.ok, false);
  assert.ok(!/intranet|secret/.test(entry.error), entry.error);
  assert.ok(f.tabs[5] && f.tabs[5].windowId === MAIN, 'the tab stays in the main window');
});

test('"Move this tab to Peek popup" uses the same popup path', async () => {
  const f = fakeBrowser(), diag = memoryDiag(), c = controller(f, undefined, diag);
  assert.equal(await c.moveToPopup({ ...f.tab, url: 'chrome://settings/' }), false, 'non-web page');
  assert.equal(await c.moveToPopup({ ...f.tab, pinned: true }), false, 'pinned tab');
  assert.equal(await c.moveToPopup({ ...f.tab }), true);
  assert.ok(await c.get(f.popupTab().windowId));
  assert.equal(f.tabs[5], undefined, 'original tab closed');
  assert.equal(await c.moveToPopup({ ...f.popupTab() }), false, 'already in a popup');
  const refused = diag.entries.filter((e) => e.event === 'external.popup' && !e.ok).map((e) => e.error);
  assert.deepEqual(refused, ['not-http', 'tab-pinned', 'window-not-normal'], 'each refusal says why');
});

test('promotion keeps the tab when the move works', async () => {
  const f = fakeBrowser(), c = controller(f);
  await diaExternalLink(f, c);
  const pt = f.popupTab(), popup = pt.windowId;
  const r = await c.promote({ ...pt });
  assert.deepEqual(r, { ok: true, reloaded: false });
  assert.equal(f.tabs[pt.id].windowId, MAIN);
  assert.equal(await c.get(popup), null);
  assert.ok(f.calls.some((x) => x[0] === 'notify' && x[2].isPeekWindow === false));
});

test('promotion reopens the URL when moving a popup tab is rejected', async () => {
  const f = fakeBrowser({ moveFails: true }), c = controller(f);
  await diaExternalLink(f, c);
  const pt = f.popupTab(), calls = () => f.calls.slice(before);
  const before = f.calls.length;
  const r = await c.promote({ ...pt });
  assert.deepEqual(r, { ok: true, reloaded: true });
  const opened = calls().findIndex((x) => x[0] === 'newtab');
  const closed = calls().findIndex((x) => x[0] === 'removetab' && x[1] === pt.id);
  assert.ok(opened >= 0 && opened < closed, 'open before close');
});

test('failed promotion keeps the popup and its state', async () => {
  const f = fakeBrowser({ moveFails: true, createFails: true }), c = controller(f);
  await diaExternalLink(f, c);
  const pt = f.popupTab(), before = f.calls.length;
  const r = await c.promote({ ...pt });
  assert.equal(r.ok, false);
  assert.ok(await c.get(pt.windowId));
  assert.ok(!f.calls.slice(before).some((x) => x[0] === 'removetab' || x[0] === 'removeWindow'));
});

test('switching apps keeps the popup; returning to the main window closes it', async () => {
  const f = fakeBrowser(), c = controller(f);
  await diaExternalLink(f, c);
  const popup = f.popupTab().windowId;
  f.advance(2000);
  await c.onFocusChanged(NONE);
  assert.ok(await c.get(popup), 'kept across app switch');
  await f.api.windows.update(MAIN, { focused: true });
  await c.onFocusChanged(MAIN);
  assert.equal(await c.get(popup), null, 'closed on return');

  const g = fakeBrowser(), off = controller(g, { ...popupOn, externalCloseOnBlur: false });
  await diaExternalLink(g, off);
  g.advance(2000);
  await g.api.windows.update(MAIN, { focused: true });
  await off.onFocusChanged(MAIN);
  assert.ok(await off.get(g.popupTab().windowId), 'option off keeps it open');
});

test('a new external link replaces the open popup instead of adding a second one', async () => {
  const f = fakeBrowser(), diag = memoryDiag(), c = controller(f, popupOn, diag);
  await diaExternalLink(f, c);
  const first = f.popupTab().windowId;
  f.tabs[5] = { ...f.tab, windowId: MAIN }; // the next link's tab, opened by Dia in the main window
  f.advance(5000);
  assert.equal(await diaExternalLink(f, c), true);
  const closeAt = f.calls.findIndex((x) => x[0] === 'removeWindow' && x[1] === first);
  const createAt = f.calls.map((x) => x[0]).lastIndexOf('window');
  assert.ok(closeAt >= 0 && closeAt < createAt, 'old popup closed before the new one is created');
  assert.equal(await c.get(first), null);
  assert.ok(await c.get(f.popupTab().windowId));
  assert.ok(diag.entries.some((e) => e.event === 'external.close' && e.why === 'replaced'));
});

test("Dia's own focus moves while opening a link do not close the popup", async () => {
  // Recorded: activation focused the popup, then Dia focused the main window
  // 20 ms after creating the new tab there.
  const f = fakeBrowser(), c = controller(f);
  await diaExternalLink(f, c);
  const popup = f.popupTab().windowId;
  f.advance(5000);
  await c.onFocusChanged(NONE);
  await c.onFocusChanged(popup);
  await c.onCreated({ ...diaTab, id: 9 });
  f.advance(20);
  await f.api.windows.update(MAIN, { focused: true });
  await c.onFocusChanged(MAIN);
  assert.ok(await c.get(popup), 'still open');
});

test('bounds and remembered state', () => {
  const source = { left: 0, top: 0, width: 1440, height: 900 };
  const b = externalBounds(popupOn, source, null);
  assert.equal(b.width, 1100);
  assert.equal(b.left, 170, 'centred on the source window');
  const saved = { width: 800, height: 650, left: 80, top: 70, sourceLeft: 0, sourceTop: 0 };
  const r = externalBounds(popupOn, source, saved);
  assert.equal(r.width, 800);
  assert.equal(r.left, 80);
  const moved = externalBounds(popupOn, { ...source, left: 1440 }, saved);
  assert.equal(moved.left, 1440 + 320, 'other display: centre instead of the remembered position');
  assert.equal(externalBounds({ ...popupOn, externalRememberBounds: false }, source, saved).width, 1100);

  const display = { left: 1440, top: 25, width: 1920, height: 1055 };
  assert.deepEqual(externalBounds(popupOn, source, null, { left: 1440, top: 25, width: 1000, height: 700 }),
    { width: 1000, height: 700, left: 1440, top: 25 }, 'clamped to a small display');
  assert.equal(externalBounds(popupOn, source, { ...saved, left: 1500, top: 60 }, display).left, 1500,
    'a remembered position on the pointer display is kept');
  const other = externalBounds(popupOn, source, saved, display);
  assert.deepEqual([other.left, other.top], [2000, 228], 'a remembered position elsewhere is replaced by the centre');
});

test('the helper puts the popup on the display with the mouse pointer', async () => {
  const workArea = { left: 1440, top: 25, width: 1920, height: 1055 };
  const f = fakeBrowser({ helper: async (name, msg) => {
    assert.equal(name, 'com.peekfordia.pointer');
    assert.deepEqual(msg, { type: 'pointer-display' });
    return { ok: true, displays: 3, workArea };
  } });
  const diag = memoryDiag(), c = controller(f, popupOn, diag);
  assert.equal(await diaExternalLink(f, c), true);
  const p = f.calls.find((x) => x[0] === 'window')[1];
  assert.deepEqual([p.left, p.top, p.width, p.height], [1850, 153, 1100, 800]);
  assert.equal(diag.entries.find((e) => e.event === 'external.popup').placement, 'pointer-display');
});

test('without a working helper the popup is placed over the Dia window', async () => {
  const cases = [
    ['permission not granted', null, 'not-enabled'],
    ['helper not installed', async () => { throw Error('Specified native messaging host not found.'); },
      'Specified native messaging host not found.'],
    ['pointer outside every display', async () => ({ ok: false, error: 'pointer-off-screen' }), 'pointer-off-screen'],
    ['helper hangs', () => new Promise(() => {}), 'timeout']
  ];
  for (const [name, helper, error] of cases) {
    const f = fakeBrowser({ helper }), diag = memoryDiag(), c = controller(f, popupOn, diag);
    assert.equal(await diaExternalLink(f, c), true, name);
    assert.equal(f.calls.find((x) => x[0] === 'window')[1].left, 170, name + ': centred on the Dia window');
    assert.equal(diag.entries.find((e) => e.event === 'external.pointer').error, error, name);
    assert.equal(diag.entries.find((e) => e.event === 'external.popup').placement, 'dia-window', name);
  }
});

test('diagnostics: opt-in, time-limited, capped and URL-free', async () => {
  let t = 0;
  const local = {};
  const diag = diagnostics.createDiagnostics({ storage: { local: storageArea(local) } }, () => t);
  await diag.log('ignored');
  assert.equal(local[diagnostics.DIAG_KEY], undefined, 'nothing recorded before Start');
  await diag.start(10);
  for (let i = 0; i < 520; i++) await diag.log('tick', { i });
  const d = local[diagnostics.DIAG_KEY];
  assert.equal(d.entries.length, 500, 'capped');
  assert.equal(d.entries[0].i, 20, 'oldest dropped first');
  t = 10 * 60000 + 1;
  await diag.log('late');
  assert.ok(!local[diagnostics.DIAG_KEY].entries.some((e) => e.event === 'late'), 'stops after 10 minutes');
  await diag.clear();
  assert.equal(local[diagnostics.DIAG_KEY], undefined);
  assert.equal(diagnostics.urlScheme('https://intranet.example/path?token=1'), 'https');
  assert.equal(diagnostics.urlScheme(''), '');
});

test('controller diagnostics never contain URLs', async () => {
  const f = fakeBrowser(), diag = memoryDiag(), c = controller(f, popupOn, diag);
  await diaExternalLink(f, c, { request: { ...diaRequest, url: 'https://intranet.example/doc?id=1' } });
  await c.onBeforeNavigate({ ...diaRequest, tabId: 6, url: 'https://intranet.example/other' });
  await c.onCreatedNavigationTarget({ tabId: 8, sourceTabId: 5, sourceFrameId: 0, url: 'https://intranet.example/x' });
  const text = JSON.stringify(diag.entries);
  assert.ok(!text.includes('://'), text);
  assert.ok(!text.includes('intranet'), text);
});
