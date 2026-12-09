// After Peek is reloaded or updated, content scripts already running in open
// tabs lose their extension: chrome.runtime.id becomes undefined and
// chrome.runtime.sendMessage throws. Such a script must leave clicks and keys
// to the page instead of swallowing them.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../content.js'), 'utf8');
const start = source.indexOf('  const send = (msg)');
const end = source.indexOf('  // ---------- copy-link shortcut', start);
assert.ok(start >= 0 && end > start);
const code = source.slice(start, end);

function page({ orphaned = false } = {}) {
  const listeners = {};
  const sent = [];
  const runtime = orphaned
    ? { id: undefined, sendMessage() { throw new Error('Extension context invalidated.'); } }
    : { id: 'niicjfpkjopcgjniibnccclglanjhifc', sendMessage(msg) { sent.push(msg); return Promise.resolve(); } };
  class Element {}
  const context = {
    URL, Element, chrome: { runtime },
    settings: { modifier: 'click', mode: 'window', autoPeekSites: [],
      blankShortcut: { code: 'KeyN', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false } },
    isTop: true, inPeek: false, inBlank: false,
    location: { hostname: 'jira.example.com' },
    document: { baseURI: 'https://jira.example.com/', querySelector: () => null },
    window: { addEventListener: (type, fn, capture) => { (listeners[type] ||= []).push({ fn, capture: !!capture }); } }
  };
  vm.runInNewContext(code, context);
  const link = Object.assign(new Element(), {
    localName: 'a', href: 'https://jira.example.com/browse/ABC-1',
    getAttribute: (name) => (name === 'target' ? '_blank' : null), hasAttribute: () => false
  });
  // Window capture listeners, then the page's own handler, then window bubble
  // listeners, the order a real click is dispatched in.
  const fire = (type, init, pageHandler = () => {}) => {
    const e = { button: 0, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false,
      clientX: 10, clientY: 20, repeat: false, defaultPrevented: false, stopped: false,
      composedPath: () => [link],
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; },
      ...init };
    const run = (capture) => {
      for (const l of listeners[type] || []) if (l.capture === capture && !e.stopped) l.fn(e);
    };
    run(true);
    if (!e.stopped) pageHandler(e);
    run(false);
    return e;
  };
  return { fire, sent };
}

test('a live script peeks a plain click on a new-tab link', () => {
  const p = page();
  const e = p.fire('click', {});
  assert.equal(e.defaultPrevented, true);
  assert.deepEqual(p.sent.map((m) => m.type), ['peek:open']);
});

test('the page still sees a peeked click, so click analytics fire', () => {
  const p = page();
  let pageSawClick = false;
  const e = p.fire('click', {}, () => { pageSawClick = true; });
  assert.equal(pageSawClick, true);
  assert.equal(e.stopped, false);
  assert.deepEqual(p.sent.map((m) => m.type), ['peek:open']);
});

test('a click the page opens itself (preventDefault) is left to the page', () => {
  const p = page();
  p.fire('click', {}, (e) => e.preventDefault());
  assert.deepEqual(p.sent, []);
});

test('a click the page stops from bubbling opens normally', () => {
  const p = page();
  const e = p.fire('click', {}, (ev) => ev.stopPropagation());
  assert.equal(e.defaultPrevented, false);
  assert.deepEqual(p.sent, []);
});

test('an orphaned script lets a plain click on a new-tab link open normally', () => {
  const e = page({ orphaned: true }).fire('click', {});
  assert.equal(e.defaultPrevented, false);
  assert.equal(e.stopped, false);
});

test('an orphaned script leaves Shift+click and Shift+mousedown to the page', () => {
  const p = page({ orphaned: true });
  assert.equal(p.fire('mousedown', { shiftKey: true }).defaultPrevented, false);
  assert.equal(p.fire('click', { shiftKey: true }).defaultPrevented, false);
});

test('an orphaned script does not swallow the Blank Window shortcut', () => {
  const keys = { code: 'KeyN', ctrlKey: true, altKey: true };
  assert.equal(page().fire('keydown', keys).defaultPrevented, true);
  assert.equal(page({ orphaned: true }).fire('keydown', keys).defaultPrevented, false);
});
