# AliExpress — Hide Choice & Combo Deals

A Tampermonkey / Violentmonkey userscript that hides AliExpress **Choice**, **Combo**, **Bundle**, and **picks** listings so search results and deal pages stay focused on regular products.

## Features

- Hides **Choice / Choice+** listings — detected via the Choice title-badge image slot (`titleIcon`), keywords in short badge labels, and URL patterns.
- Hides **Combo / Bundle** deal cards, including cards whose "link" is a `ssr/300000.../BundleDeals2` page rather than a normal `/item/` URL.
- Hides **picks / recommendation** cards (`sourceType=570`), such as the "Essential Picks" grid on Bundle Deals pages.
- Supports English, Russian, and Hebrew keywords (`choice`, `combo`, `bundle`, `kombo`, `комбо`, `קומבו`, `מארז`). Product titles are not matched against keywords.
- Floating controls in the bottom-right corner:
  - Separate **Choice** and **Combo** toggles, each with its own card counter (`Choice: Hidden (N)`, `Combo: Shown (N)`).
  - **Automatic update badge** — the script silently checks GitHub and only shows a blue `↑ Update vX.Y` button when a newer version exists. Clicking it opens the Tampermonkey update page; when you're up to date the button is not shown at all.
- Automatic update checks through Tampermonkey's `@updateURL` / `@downloadURL` metadata.
- Uses a CSS class with `!important` so site re-renders cannot overwrite the hidden state.
- Safe wrapper detection: never hides whole grids, rows, `body`, or the toggle controls itself.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) in Firefox, Chrome, or another supported browser.
2. Open the raw userscript URL — Tampermonkey will show an install/update page:

   **https://raw.githubusercontent.com/antoxa78/aliexpress-hide-choice-combo/main/aliexpress-hide-choice-combo.user.js**

   Or open the repo file directly: [aliexpress-hide-choice-combo.user.js](./aliexpress-hide-choice-combo.user.js).
3. Reload any open AliExpress tabs.

## Usage

After reloading AliExpress, the following floating controls appear in the bottom-right corner:

- **Choice: Hidden / Shown (N)** — Choice and Choice+ listings (badge, `titleIcon` image, `channel=choice`).
- **Combo: Hidden / Shown (N)** — Combo, Bundle, `מארז`, "3 from" and pick listings (including `sourceType=560` / `620` / `570`).

Each toggle works on its own. A card that is both Choice and Combo stays hidden while either matching toggle is on. Settings are stored in cookies (`ae_hide_choice_enabled`, `ae_hide_combo_enabled`) scoped to `.aliexpress.com` / `.aliexpress.ru` / `.aliexpress.us`, so they are shared across subdomains, with `localStorage` as a fallback. The single setting from v1.x is carried over to both.
- **↑ Update vX.Y** — appears only when the GitHub raw script has a newer `@version` than the installed one. Clicking it opens the GitHub/Tampermonkey update prompt in a new tab. When no update is available, the button stays hidden (`display: none`). The check runs silently on page load, every 6 hours, and when returning to the tab (throttled to once per 30 minutes per subdomain, across page loads).

## How detection works

| Target | Signal |
| --- | --- |
| Choice / Choice+ cards | Choice title badge `<img>` (class `titleIcon`, known asset hash, badge-name alt/title, keyworded class/src) |
| Combo / Bundle / Choice text | Whole-word keywords (EN / RU / HE) in labels up to 30 characters, outside titles; `מארז` only as the whole label |
| "3 from …" deals | Short label starting with `3 from` |
| Bundle deal cards | Path containing `bundle` or `/ssr/300000`; `sourceType=560` / `620`; `channel=choice` |
| Picks / recommendations | URL parameter `sourceType=570` |
| Bundle cards without `/item/` link | Promo-card check (image + card container + text) before hiding |

The script rescans on DOM mutations and every 1.5 seconds to catch lazy-loaded cards. Matched wrappers are revalidated so recycled containers can be shown again if they stop matching.

## Files

- `aliexpress-hide-choice-combo.user.js` — the userscript.
- `README.md` — this file.

## Notes

- The script is `@grant none`; it runs in page context and uses plain `fetch()` against `raw.githubusercontent.com` for the background update check. If GitHub is unreachable, the check fails silently and the update button stays hidden.
- The on/off preferences are shared across AliExpress subdomains via a first-party cookie (`.aliexpress.com` / `.aliexpress.ru` / `.aliexpress.us`). On first run after upgrading from an older version, an existing v1.x setting is copied to both new preferences; the shared cookies take precedence afterwards. On non-AliExpress domains (local test fixtures), `localStorage` is used alone.
- The Choice badge is detected via the `titleIcon` class (covers localized `Choice` / `Choice+` assets even when AliExpress changes the hash or dimensions), plus known asset matching and badge-name alt/title or keyworded class/src as fallbacks.
- The script intentionally leaves non-Choice sponsored/ad cards visible unless they match one of the rules above.
