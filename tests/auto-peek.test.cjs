const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../content.js'), 'utf8');
const start = source.indexOf('  function modifierPressed(e)');
const end = source.indexOf('  // Stop Shift+mousedown', start);
assert.ok(start >= 0 && end > start);
const code = source.slice(start, end) + '\nthis.rules = { modifierPressed, shouldAutoPeek };';
const plain = { shiftKey: false, altKey: false, metaKey: false, ctrlKey: false };
function rules(modifier = 'click', autoPeekSites = [], hostname = 'example.com', baseTarget = '') {
  const context = { settings: { modifier, autoPeekSites }, location: { hostname },
    document: { querySelector: () => baseTarget ? { getAttribute: () => baseTarget } : null } };
  vm.runInNewContext(code, context);
  return context.rules;
}
const link = (href, target = null) => ({ url: new URL(href), el: { getAttribute: () => target } });

test('plain click peeks same-host and external target=_blank links', () => {
  const r = rules();
  assert.equal(r.shouldAutoPeek(plain, link('https://example.com/a', '_blank')), true);
  assert.equal(r.shouldAutoPeek(plain, link('https://other.com/a', '_BLANK')), true);
});
test('normal same-tab navigation and fragments are not intercepted by default', () => {
  const r = rules();
  for (const href of ['https://example.com/a', 'https://example.com/#section', 'https://other.com/a']) {
    assert.equal(r.shouldAutoPeek(plain, link(href)), false);
  }
  assert.equal(r.shouldAutoPeek(plain, link('https://example.com', '_self')), false);
});
test('base target is honored, and explicit target overrides it', () => {
  const r = rules('click', [], 'example.com', '_blank');
  assert.equal(r.shouldAutoPeek(plain, link('https://example.com/a')), true);
  assert.equal(r.shouldAutoPeek(plain, link('https://example.com/a', '_self')), false);
});
test('all modifier combinations are excluded from automatic Peek', () => {
  const r = rules('click', ['*']);
  for (const key of Object.keys(plain)) {
    assert.equal(r.shouldAutoPeek({ ...plain, [key]: true }, link('https://other.com', '_blank')), false);
  }
});
test('Shift is still a manual shortcut in click mode; Alt is opt-in', () => {
  const r = rules();
  assert.equal(r.modifierPressed(plain), false);
  assert.equal(r.modifierPressed({ ...plain, shiftKey: true }), true);
  assert.equal(r.modifierPressed({ ...plain, shiftKey: true, metaKey: true }), false);
  assert.equal(rules('alt').modifierPressed({ ...plain, altKey: true }), true);
  assert.equal(rules('alt').modifierPressed({ ...plain, shiftKey: true }), false);
});
test('legacy modes do not auto-peek new-tab links without site configuration', () => {
  for (const mode of ['shift', 'alt']) {
    assert.equal(rules(mode).shouldAutoPeek(plain, link('https://other.com', '_blank')), false);
  }
});
test('wildcard peeks different hostnames, including distinct Korean domains', () => {
  const r = rules('shift', ['*'], 'a.co.kr');
  assert.equal(r.shouldAutoPeek(plain, link('https://b.co.kr')), true);
  assert.equal(r.shouldAutoPeek(plain, link('https://www.a.co.kr/a')), false);
  assert.equal(r.shouldAutoPeek(plain, link('https://a.co.kr/a')), false);
});
test('existing site list still distinguishes external and internal links', () => {
  const r = rules('shift', ['example.com'], 'mail.example.com');
  assert.equal(r.shouldAutoPeek(plain, link('https://other.com')), true);
  assert.equal(r.shouldAutoPeek(plain, link('https://example.com/a')), false);
  assert.equal(rules('shift', ['other.com']).shouldAutoPeek(plain, link('https://other.com')), false);
});
