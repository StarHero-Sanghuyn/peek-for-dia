# Peek

Two Arc features for Dia, Chrome, Brave, Edge or any Chromium browser:

- **Peek:** Click a new-tab link (target=_blank), or Shift+click a link, to open a floating card over the page. Esc or a click outside closes it.
- **Blank Window:** a light window with its own tabs and none of the profile sidebar, pinned tabs or favorites. Press Ctrl+Option+N (Ctrl+Alt+N on Windows), or right-click the toolbar icon → New Blank Window.

## Install (Dia)

1. Get the code: `git clone https://github.com/StarHero-Sanghuyn/peek-for-dia.git`, or click **Code → Download ZIP** on GitHub and unzip it. Put it somewhere permanent (the browser loads the extension from that folder, so don't delete it).
2. Open `chrome://extensions` in Dia.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the `peek-for-dia` folder (the one containing `manifest.json`).
5. Reload any tabs that were already open.

To update, pull the latest code (or download the ZIP again), then click the reload icon on Peek in `chrome://extensions`.

## Using it

| Action | How |
| --- | --- |
| Peek a link | Click a new-tab link, Shift + click, or right-click → **Peek link** |
| Close | Esc, click outside, or the × button |
| Open the peek as a real tab | ⌘/Ctrl + Enter, or the expand button |
| Move it to a Blank Window | Window button in the card header |
| Back inside the peek | Back arrow in the header |
| Reload the peek (not the page behind) | ⌘/Ctrl + R, F5, or the reload button in the header |
| Copy the peeked page's URL | Ctrl/⌘ + Shift + C, or the copy button in the header |
| Copy it as a Markdown link | Ctrl/⌘ + Shift + Alt + C |

Shift + click inside a peek navigates the card instead of stacking another one. The header shows the peeked page's title and full URL (you can select it).

While a peek is open, ⌘/Ctrl + R and F5 reload the peeked page wherever focus is (in the page, the card header, or the page behind). The browser's own toolbar reload button still reloads the whole tab; extensions can't change that, so use the card's reload button.

## External links (experimental)

1. Make Dia your default browser in macOS System Settings.
2. Open Peek settings → **External links** → **Open in small popup window** (off by default).
3. With Dia already running and at least one existing tab, click a link in a desktop app such as Slack, KakaoTalk or Teams. Dia opens a new tab as usual; Peek reopens the link in a native popup window (the same `chrome.windows.create({ url, type: 'popup' })` as the Small popup window Peek mode, so you stay logged in) and closes that tab.

- **⌘/Ctrl + Enter**, or right-click the page → **Peek** → **Open Peek in Dia tab**, returns the current page to the normal tab strip. An optional browser-level shortcut can be assigned in `chrome://extensions/shortcuts` (Open the current Peek popup in a Dia tab). Peek first moves the tab itself (`tabs.move`, no reload; this works in Dia 1.60.1). If that fails it opens the current URL in a normal tab and closes the popup only after that succeeds; the fallback reloads the page.
- Dia's address bar in a popup window shows only the domain and can't be selected, and an extension can't change it or tell when the mouse is over it. Move the mouse up out of the page onto that bar and a card with the full URL drops down just below it: a click selects the whole address, and the button copies it. The card hides when the mouse goes back to the page or the window loses focus, follows in-page navigation, and isn't used once the page moves to a Dia tab. Popups from the Small popup window Peek mode get the same card.
- Right-click a page → **Peek** → **Move this tab to Peek popup** sends a normal tab to an external-link popup. Both items are on the menu of the page itself; Dia's menu for a tab in the sidebar does not take extension items.
- One external-link popup at a time: the next link replaces it. Escape and closing on return to a main Dia window can be toggled independently. Switching to another application alone does not close the popup. Initial dimensions default to 1100 × 800; optionally remember size/position locally.
- **Open on the display you clicked from (optional helper).** An extension cannot see other apps' windows or the mouse pointer, so by default the popup opens over the Dia window. The helper in `native/` is a small Swift program that, when Peek asks, returns the work area of the display under the mouse pointer; right after a click in another app, that is the app's display. Install it once from the project folder (needs the Xcode Command Line Tools for `swiftc`; the extension ID is shown in Peek settings), then press **Use the helper** in Peek settings to grant the optional `nativeMessaging` permission. A remembered popup position is kept when it is on the pointer's display. If the helper is missing or does not answer within 0.5 s, the popup opens over the Dia window as before.

  ```bash
  native/install.sh <extension-id>
  native/install.sh --uninstall
  ```

  Dia 1.60.1 reads native messaging hosts from Google Chrome's folder (`~/Library/Application Support/Google/Chrome/NativeMessagingHosts`), not from its own user data folder, so that is where the script writes the host manifest. `allowed_origins` limits the host to Peek.

### How external links are detected

No extension API says that another app opened a tab, so Peek looks at when the tab appeared and when it started loading. Measured in Dia 1.60.1 (macOS) with **External link diagnostics**:

| | Link from another app | ⌘T, then type a URL | Link in a page (⌘-click, `target=_blank`) |
|---|---|---|---|
| Dia window focus | `WINDOW_ID_NONE` → window 45–600 ms before the tab is created | Dia already in front | Dia already in front |
| First request (`onBeforeNavigate`) | 9–28 ms before `tabs.onCreated` | about 6 s after the tab is created, when Enter is pressed | before `tabs.onCreated` |
| `onCreatedNavigationTarget` | no | no | yes, before the request |
| First commit | `typed` + `from_address_bar` | `typed` + `from_address_bar` | `link` |
| `openerTabId` | set (previously active tab) | set | set |

Chromium itself reports external links as `start_page`; Dia's own URL handler reports them like address-bar input, which is why v1.8.0 (which required `start_page` and excluded `from_address_bar`) never opened a popup in Dia. Peek now decides as soon as both the new tab and its first HTTP(S) request are known, without waiting for the server to answer: the tab must have appeared while Dia was in the background or within 2 seconds of Dia coming to the front, and its first request must start within 1 second of the tab appearing. Tabs opened by pages, tabs that started on a browser page, prerendering, the first 8 seconds after browser start, pinned tabs, incognito and the last tab of a window are left alone; restored tabs load later than that and are left alone too. The last focus change and the browser start time are kept in `chrome.storage.session`, so a service worker that was stopped while idle still has them. A new tab and its first request arrive within a second of each other and are matched in memory.

Limits:

- Dia brings its main window to the front before the extension sees the tab, so the main window shows briefly before the popup appears (Dia's new tab stayed visible for 0.04–0.2 s in measurements, down from about 0.5 s in v1.8.0), and closing the popup returns to Dia rather than to the app you came from. Extensions cannot activate another application.
- The page loads twice: Dia's tab starts loading it, and the popup loads the link again. Peek closes Dia's tab as soon as the popup exists, which often stops the first load, but single-use links (some sign-in or confirmation links) may still be used up by it. Use **Open in main browser** if that matters to you.
- Moving the tab itself into a popup (`windows.create({ tabId, type: 'popup' })`) crashed Dia 1.60.1 in 3 of 4 attempts (an AppKit layout exception), so Peek does not do that.
- A link from a launcher that does not take focus from Dia (Dia stays in front) is not detected and opens as a normal tab. If Dia is not running, the link opens normally.
- A bookmark or another new tab that starts loading at once, opened within 2 seconds of switching to Dia, is treated as an external link. Typing a URL into a new tab is not: its first request starts only when you press Enter.
- After Peek is reloaded or updated, tabs that were already open lose Shift+click, plain-click Peek and the other in-page shortcuts until they are reloaded. Browsers do not reconnect an extension's page scripts in open tabs. Since 1.9.1 such a tab leaves clicks to Dia, so links still open normally; before 1.9.1 a plain click on a link that opens a new tab did nothing there. Tabs opened before updating to 1.9.1 still have the old script and need one reload.

### External link diagnostics

Peek settings → **External link diagnostics** → **Start diagnostics** records tab, navigation and focus events for 10 minutes on this device: event names, tab and window IDs, navigation types, focus timing and the routing decision with its reason (for example `browser-already-active` or `first-request-late`). URLs are reduced to their scheme; titles and page content are never recorded. **Refresh log**, **Copy log** and **Clear log** are on the same page.

- The `webNavigation` permission observes, locally, when navigations start. The address of a page that starts loading is held in the service worker's memory for at most a second, to match it with a new tab, and is never stored. No URL log is created, no external service is contacted, and no additional frame-header bypass is used for external popups.

## Blank Window

Open one with **Ctrl+Option+N** (Ctrl+Alt+N on Windows), right-click the toolbar icon → **New Blank Window**, right-click a link → **Open link in Blank Window**, or the window button on a peek card.

**Changing the shortcut:** Settings → Blank Window → **Change**, then press the keys you want. This shortcut is handled by the extension, so it works whenever a web page or a Blank Window has focus (not on Dia's new tab page or settings pages). Browsers don't let extensions register Ctrl+Option combos as browser-level shortcuts, which is why it works this way. If you also want one that works everywhere, even when Dia isn't in front, set it on the browser's shortcuts page (link in Settings).

| Action | How |
| --- | --- |
| New tab | Ctrl/⌘ + T, or New Tab in the sidebar |
| Edit the address | Ctrl/⌘ + L, or click the URL bar |
| Close tab | Ctrl/⌘ + W, × on hover, or middle-click the tab |
| Switch tabs | Click, Ctrl + Tab / Ctrl + Shift + Tab, Ctrl/⌘ + 1 to 9 |
| Back / forward | Ctrl/⌘ + [ and ], Alt + ← / →, or the sidebar arrows |
| Reload | Ctrl/⌘ + R or F5 |
| Hide the sidebar | Ctrl/⌘ + S |
| Copy URL / as Markdown | Ctrl/⌘ + Shift + C / Ctrl/⌘ + Shift + Alt + C (the address reads "Copied Current URL", like Dia) |
| Send the tab to your Dia window | Ctrl/⌘ + Shift + O, or the arrow icon in the URL bar |
| Send every tab to Dia and close | Bottom-left icon in the sidebar |

New tabs appear at the top, like Arc. Drag tabs to reorder. Links that would open a new tab (target=_blank, Ctrl/⌘+click, middle-click, Shift+click) open as tabs in the same Blank Window. The address box suggests from your history; anything that isn't a URL goes to Google.

The tabs are frames inside one extension page. Because that page is the top of the window and the extension has access to every site, sites get your normal cookies: you're logged in just like in Dia.

The window's own strip at the very top shows the extension's address (chrome-extension://…/blank.html). Dia draws that strip for every popup window and extensions can't hide it or change it, so the real address is shown in the bar above the page.

Limits: no per-tab DevTools beyond the window's, browser extensions' toolbar buttons act on the window rather than the tab, popups a site opens with JavaScript (sign-in popups, for example) open as normal Dia windows, and a few sites that refuse frames show an "Open in Dia" button. Closing the window discards its tabs, the same as Arc.

## Settings

Click the toolbar icon:

- **Trigger:** Click (new-tab links) is the fresh-install default. Plain clicks on HTTP(S) links with an effective `target=_blank` open a Peek; Shift + click remains available. Choose Shift + click or Option/Alt + click for the original behavior. Existing saved trigger preferences are retained, so select Click manually after updating if needed.
- **Show peeks as:** floating card (default) or a small popup window that closes when you click back to the main window.
- **Always peek on these sites:** Arc's pinned-tab behavior. On listed domains, a plain click on a link that leaves the site opens a peek. Good for mail.google.com, Slack, Linear. Enter `*` to apply on every site (different hostname, ignoring `www.`).

Plain-click Peek does not replace JavaScript-only `window.open()` calls. Cmd/Ctrl+click, middle-click, and download links keep their browser behavior; Blank Window behavior is unchanged.

## ⌘⇧C and Dia's own Copy URL

Dia grabs ⌘⇧C before any page sees it and copies the tab's address: the page behind a peek, or `chrome-extension://…/blank.html` in a Blank Window. While a peek or Blank Window is open, the extension watches the clipboard (locally, nothing leaves your machine) and when exactly that address appears, swaps in the URL you're looking at and shows "Copied Current URL". It does the same for Dia's Markdown copy. When no peek or Blank Window is open, the clipboard isn't watched. This is why the extension asks to read the clipboard.

### Getting rid of Dia's own message

Dia's ⌘⇧C also flashes "Copied Current URL" in its toolbar (and copies the wrong address until the extension fixes it). To have only the extension handle it:

1. Dia → Settings → Shortcuts: clear **Copy URL** (and **Copy URL as Markdown**).
2. `chrome://extensions/shortcuts` (link in Settings): set Peek's **Copy current URL** to ⌘⇧C and **Copy current URL as Markdown** to ⌥⇧⌘C.

The extension then copies the peeked page when a peek is open, the current tab in a Blank Window, and the normal tab otherwise, with a single "Copied Current URL" pill.

## Tests

Run the regression tests with Node.js 18 or newer: `node --test tests/*.test.cjs`. External-link tests use mocked Chromium APIs, not a real Dia browser.

## How it works

- `content.js` catches the click in the capture phase, before the site or the browser sees it, and asks the background worker to open a peek.
- The card is an extension page (`peek.html`) layered over the site in a full-screen transparent frame. Being an extension page, the site's CSP can't block it and its CSS can't leak in either direction.
- Many sites forbid being framed (`X-Frame-Options`, CSP `frame-ancestors`). While a peek is open, a session rule removes those two headers for sub-frames **in that one tab only**. The rule is deleted when the peek closes, the tab navigates or the tab closes.
- The page itself starts the navigation inside the card, because Chromium doesn't apply header rules to requests an extension starts.
- **Same-site peeks keep your login.** If the card's extension frame sat between the page and the peeked page, Chrome would treat the peeked page as embedded cross-site and hold back its `SameSite=Lax/Strict` cookies, which is how most sites keep you signed in. So for a link on the same site as the page you're on, the peeked page gets its own frame directly in the page, laid exactly over the card's viewport. Links to other sites load inside the card as before, where the page's CSP can't block them.
- If the page's CSP (`frame-src`) refuses a page you open from inside a same-site peek, the peek switches to loading inside the card. That page will then behave like a cross-site peek.

## Known limits

- **Logged-out views when peeking another site.** A peek of a different site is embedded in the page you're on, so that site's `SameSite=Lax/Strict` cookies aren't sent. Peeking a GitHub link from Gmail, for example, may show GitHub logged out. Peeking a link to the same site you're on keeps your session. Use the window button or ⌘/Ctrl+Enter, or switch to popup-window mode, which always has your sessions.
- **Signing in inside a peek** can fail on sites that use single sign-on, especially intranets on a local network: the browser blocks a public sign-in page (Microsoft, Google) from sending you back to a local-network address inside a frame. Sign in in the tab, then peek.
- **A few sites refuse to render in frames** (Google sign-in, some banks). If nothing shows after load, a small "Page not showing?" bar offers window or tab.
- **History:** navigating inside a card adds entries to the tab's back history. After a long browse inside a peek, the main page's Back button may need a few extra presses.
- Doesn't run on browser pages (`chrome://`, the Web Store). Peeks from there fall back to a popup window.

## Files

```
manifest.json   MV3 manifest
background.js   framing rule, nonce check, tab/window actions, context menu
content.js      click capture, overlay host, reporting from inside the card
peek.html/css/js  the card UI
blank.html/css/js the Blank Window
options.html/js   settings page
offscreen.html/js clipboard writer used by the background
icons/          toolbar icons
```
