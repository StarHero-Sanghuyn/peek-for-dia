const DEFAULTS = { modifier: 'click', mode: 'overlay', autoPeekSites: [], externalLinks: 'tab', externalEscape: true, externalCloseOnBlur: true, externalRememberBounds: true, externalWidth: 1100, externalHeight: 800 };

const flash = (text, target = 'saved') => {
  const el = document.getElementById(target);
  el.textContent = text;
  flash.timers ||= {};
  clearTimeout(flash.timers[target]);
  flash.timers[target] = setTimeout(() => { el.textContent = ''; }, 1500);
};

const cleanSites = (text) =>
  text.split(/[\s,]+/)
    .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, ''))
    .filter(Boolean);

chrome.storage.sync.get(DEFAULTS).then((s) => {
  document.querySelector(`input[name=modifier][value=${s.modifier}]`).checked = true;
  document.querySelector(`input[name=mode][value=${s.mode}]`).checked = true;
  document.querySelector(`input[name=externalLinks][value=${s.externalLinks}]`).checked = true;
  for (const key of ['externalEscape', 'externalCloseOnBlur', 'externalRememberBounds']) document.getElementById(key).checked = s[key];
  for (const key of ['externalWidth', 'externalHeight']) document.getElementById(key).value = s[key];
  document.getElementById('sites').value = (s.autoPeekSites || []).join('\n');
});

for (const input of document.querySelectorAll('input[type=radio]')) {
  input.addEventListener('change', () => {
    chrome.storage.sync.set({ [input.name]: input.value }).then(() => flash('Saved', input.name === 'externalLinks' ? 'externalSaved' : 'saved'));
  });
}

for (const key of ['externalEscape', 'externalCloseOnBlur', 'externalRememberBounds']) {
  const input = document.getElementById(key);
  input.addEventListener('change', () => {
    chrome.storage.sync.set({ [key]: input.checked }).then(() => flash('Saved', 'externalSaved'));
  });
}
for (const key of ['externalWidth', 'externalHeight']) {
  const input = document.getElementById(key);
  input.addEventListener('change', async () => {
    if (input.value === '' || !input.checkValidity()) {
      input.value = (await chrome.storage.sync.get(DEFAULTS))[key];
      return;
    }
    await chrome.storage.sync.set({ [key]: Number(input.value) });
    await chrome.storage.local.remove('externalPopupBounds');
    flash('Saved', 'externalSaved');
  });
}
document.getElementById('resetExternalBounds').addEventListener('click', async () => {
  await chrome.storage.local.remove('externalPopupBounds');
  flash('Saved size reset', 'externalSaved');
});

// ---------- display helper (optional native messaging host) ----------

const HELPER = 'com.peekfordia.pointer';
const helperStatus = document.getElementById('helperStatus');
const helperToggle = document.getElementById('helperToggle');
const helperCmd = document.getElementById('helperCmd');
const NATIVE = { permissions: ['nativeMessaging'] };
async function renderHelper() {
  const allowed = await chrome.permissions.contains(NATIVE).catch(() => false);
  helperToggle.textContent = allowed ? 'Stop using the helper' : 'Use the helper';
  helperCmd.hidden = true;
  if (!allowed) { helperStatus.textContent = 'Off.'; return; }
  if (typeof chrome.runtime.sendNativeMessage !== 'function') {
    helperStatus.textContent = 'On. Reload this page to check the helper.';
    return;
  }
  let error = '';
  const reply = await chrome.runtime.sendNativeMessage(HELPER, { type: 'ping' })
    .catch((e) => { error = String((e && e.message) || e); return null; });
  if (reply && reply.ok) { helperStatus.textContent = 'Helper connected.'; return; }
  helperStatus.textContent = `On, but Peek cannot reach the helper (${error || 'no reply'}). ` +
    'If it is not installed, run this in Terminal from the project folder, then press Check again:';
  helperCmd.textContent = `native/install.sh ${chrome.runtime.id}`;
  helperCmd.hidden = false;
}
helperToggle.addEventListener('click', async () => {
  const allowed = await chrome.permissions.contains(NATIVE).catch(() => false);
  const changed = await (allowed ? chrome.permissions.remove(NATIVE) : chrome.permissions.request(NATIVE)).catch(() => false);
  // An open page does not get runtime.sendNativeMessage when the permission is
  // granted later (seen in Dia 1.60.1), so reload to pick it up.
  if (changed && !allowed) { location.reload(); return; }
  renderHelper();
});
document.getElementById('helperCheck').addEventListener('click', renderHelper);
renderHelper();

// ---------- external link diagnostics ----------

const DIAG_KEY = 'externalDiagnostics';
const diagLog = document.getElementById('diagLog');
const diagStatus = document.getElementById('diagStatus');
const pad = (n, w = 2) => String(n).padStart(w, '0');
const clock = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`; };

function diagLines(d) {
  let prev = null;
  return (d.entries || []).map(({ t, event, ...rest }) => {
    const delta = prev === null ? '' : `+${t - prev}ms`;
    prev = t;
    const fields = Object.entries(rest).map(([k, v]) => `${k}=${typeof v === 'object' && v !== null ? JSON.stringify(v) : v}`);
    return [clock(t), delta.padStart(9), event, ...fields].join(' ');
  });
}

async function renderDiag() {
  const d = (await chrome.storage.local.get(DIAG_KEY))[DIAG_KEY];
  const lines = d ? diagLines(d) : [];
  diagLog.hidden = !lines.length;
  diagLog.textContent = lines.join('\n');
  const version = `Peek ${chrome.runtime.getManifest().version} · `;
  if (!d) diagStatus.textContent = version + 'Not recording. No log saved.';
  else if (d.until > Date.now()) diagStatus.textContent = version + `Recording until ${clock(d.until).slice(0, 5)} · ${lines.length} events`;
  else diagStatus.textContent = version + `Stopped at ${clock(d.until).slice(0, 8)} · ${lines.length} events`;
  return { d, lines };
}

document.getElementById('diagStart').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'diag:start' });
  renderDiag();
});
document.getElementById('diagRefresh').addEventListener('click', renderDiag);
document.getElementById('diagClear').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'diag:clear' });
  renderDiag();
});
document.getElementById('diagCopy').addEventListener('click', async () => {
  const { d, lines } = await renderDiag();
  const browser = (/(Chrome|Chromium)\/[\d.]+/.exec(navigator.userAgent) || [''])[0];
  const head = `Peek ${chrome.runtime.getManifest().version} external link diagnostics · ${browser} · ${navigator.platform}` +
    (d ? ` · started ${new Date(d.startedAt).toISOString()}` : '');
  try {
    await navigator.clipboard.writeText([head, ...lines].join('\n'));
    diagStatus.textContent = `Copied ${lines.length} events.`;
  } catch (_) { diagStatus.textContent = 'Copy failed. Select the log text and copy it manually.'; }
});
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes[DIAG_KEY]) renderDiag(); });
renderDiag();

let timer;
document.getElementById('sites').addEventListener('input', (e) => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    chrome.storage.sync.set({ autoPeekSites: cleanSites(e.target.value) }).then(() => flash('Saved'));
  }, 400);
});

// ---------- Blank Window shortcut ----------

const DEFAULT_BLANK_SHORTCUT = { code: 'KeyN', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false };
const isMac = /Mac/i.test(navigator.platform || navigator.userAgent);

function keyName(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  const map = { Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']',
    Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`', Space: 'Space', Enter: 'Enter',
    ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' };
  return map[code] || code;
}

function format(k) {
  if (!k || !k.code) return 'Not set';
  if (isMac) {
    return (k.ctrlKey ? '⌃' : '') + (k.altKey ? '⌥' : '') + (k.shiftKey ? '⇧' : '') + (k.metaKey ? '⌘' : '') + keyName(k.code);
  }
  return [k.ctrlKey && 'Ctrl', k.altKey && 'Alt', k.shiftKey && 'Shift', k.metaKey && 'Win', keyName(k.code)].filter(Boolean).join('+');
}

const shortcutEl = document.getElementById('shortcut');
const recordBtn = document.getElementById('record');

async function showShortcut() {
  const { blankShortcut } = await chrome.storage.sync.get({ blankShortcut: DEFAULT_BLANK_SHORTCUT });
  shortcutEl.textContent = format(blankShortcut);
  try {
    const cmd = (await chrome.commands.getAll()).find((c) => c.name === 'open-blank-window');
    document.getElementById('browser-shortcut').textContent = cmd && cmd.shortcut ? `(currently ${cmd.shortcut})` : '(none set)';
  } catch (_) {}
}
showShortcut();
document.addEventListener('visibilitychange', () => { if (!document.hidden) showShortcut(); });

let recording = false;
function stopRecording() {
  recording = false;
  shortcutEl.classList.remove('recording');
  recordBtn.textContent = 'Change';
  window.removeEventListener('keydown', onRecordKey, true);
  showShortcut();
}

function onRecordKey(e) {
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape') return stopRecording();
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn'].includes(e.key)) return; // wait for the real key
  if (!e.ctrlKey && !e.altKey && !e.metaKey) {
    shortcutEl.textContent = 'Add Ctrl, Option or ⌘';
    return;
  }
  const blankShortcut = { code: e.code, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey };
  chrome.storage.sync.set({ blankShortcut }).then(() => { flash('Saved'); stopRecording(); });
}

recordBtn.addEventListener('click', () => {
  if (recording) return stopRecording();
  recording = true;
  shortcutEl.textContent = 'Press keys…';
  shortcutEl.classList.add('recording');
  recordBtn.textContent = 'Cancel';
  window.addEventListener('keydown', onRecordKey, true);
});

document.getElementById('reset').addEventListener('click', () => {
  chrome.storage.sync.set({ blankShortcut: DEFAULT_BLANK_SHORTCUT }).then(() => { flash('Saved'); showShortcut(); });
});

async function openShortcutsPage(e) {
  e.preventDefault();
  try {
    await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  } catch (_) {
    // Dia uses its own scheme for internal pages
    try { await chrome.tabs.create({ url: 'dia://extensions/shortcuts' }); } catch (_) {}
  }
}
document.getElementById('browser-shortcuts').addEventListener('click', openShortcutsPage);
document.getElementById('copy-shortcuts').addEventListener('click', openShortcutsPage);
