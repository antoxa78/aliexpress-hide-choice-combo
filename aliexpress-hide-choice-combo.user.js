// ==UserScript==
// @name         AliExpress - Hide Choice & Combo Deals (Fixed)
// @namespace    http://tampermonkey.net/
// @version      1.8
// @description  Hides AliExpress Choice, Combo, Bundle deals, and picks listings with a floating toggle button, automatic GitHub update badge, and live debug.
// @match        *://*.aliexpress.com/*
// @match        *://*.aliexpress.ru/*
// @grant        none
// @run-at       document-idle
// @homepageURL  https://github.com/antoxa78/aliexpress-hide-choice-combo
// @supportURL   https://github.com/antoxa78/aliexpress-hide-choice-combo/issues
// @updateURL    https://raw.githubusercontent.com/antoxa78/aliexpress-hide-choice-combo/main/aliexpress-hide-choice-combo.user.js
// @downloadURL  https://raw.githubusercontent.com/antoxa78/aliexpress-hide-choice-combo/main/aliexpress-hide-choice-combo.user.js
// ==/UserScript==

(function () {
    'use strict';

    if (window.__aeChoiceComboFilterLoaded) return;
    window.__aeChoiceComboFilterLoaded = true;

    const STORAGE_KEY = 'ae_hide_choice_combo_enabled';
    const HIDDEN_CLASS = 'ae-choice-combo-hidden';
    const ROOT_CLASS = 'ae-choice-combo-hiding';
    const BTN_ID = 'ae-filter-toggle-btn';
    const UPDATE_BTN_ID = 'ae-filter-update-btn';
    const CONTROLS_ID = 'ae-filter-controls';
    const SCAN_INTERVAL_MS = 1500;

    const SHARED_COOKIE_MAX_AGE = 31536000; // 1 year
    const SCRIPT_VERSION = '1.8';
    const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
    const UPDATE_CHECK_MIN_INTERVAL_MS = 30 * 60 * 1000;
    const RAW_SCRIPT_URL = 'https://raw.githubusercontent.com/antoxa78/aliexpress-hide-choice-combo/main/aliexpress-hide-choice-combo.user.js';

    // AliExpress renders the Choice / Choice+ badge as a title icon with an empty alt
    // and a hash-only URL, e.g. .../kf/S135d2af.../110x42.png or .../kf/Sae0c0600....png
    // (asset hash, format and dimensions vary by locale/campaign). The DOM text and
    // URL never contain the word "Choice"; the titleIcon class is the reliable signal.
    const CHOICE_BADGE_ASSET = 'S135d2af8d57840b28092ceba069bdb6c4';

    // Limits for the generic card-wrapper walk (used outside the main search grid).
    const MAX_UP_LEVELS = 8;
    const MAX_CARD_WIDTH = 760;
    const MAX_CARD_HEIGHT = 1100;

    // Keywords are matched as whole words/phrases (Unicode-aware) in card text and labels.
    // "choice of ..." is explicitly ignored below to avoid hiding cards that just mention it in copy.
    const BLOCKED_TEXT_RE = new RegExp(
        '(?:^|[^\\p{L}\\p{N}])' +
        '(?:choice|combos?|bundles?|kombo|комбо|קומבו|מארז(?:ים)?)' +
        '(?=$|[^\\p{L}\\p{N}])' +
        '|(?:^|[^\\p{L}\\p{N}.])3\\s+from(?=$|[^\\p{L}\\p{N}])',
        'iu'
    );

    // Removed "aff_fcid": affiliate links add it to ordinary product URLs, which hid everything.
    // sourceType=570: "Essential Picks" / recommendation cards (e.g. the picks grid on Bundle Deals pages).
    const BLOCKED_URL_PARTS = [
        'bundle',
        'ssr/300000',
        'sourcetype=560',
        'sourcetype=620',
        'sourcetype=570',
        'channel=choice'
    ];

    // Regular product cards link to /item/, but "Bundle deals" cards link to
    // /ssr/300000512/BundleDeals2?... and contain no /item/ link at all, and promo
    // cards can use arbitrary /ssr/<id>/... links. So every anchor is considered,
    // and non-/item/ links must pass isPromoCardLink() below.
    const CANDIDATE_LINK_SELECTOR = 'a[href]';

    // --- Shared on/off state across subdomains (*.aliexpress.com, *.aliexpress.ru) ---
    // localStorage is per-origin, so a preference toggled on www.aliexpress.com was lost
    // when navigating to he.aliexpress.com (or vice versa). A cookie scoped to the
    // registrable domain is shared by all subdomains; localStorage remains as fallback.

    function getSharedCookieDomain() {
        const host = location.hostname.toLowerCase();
        if (host === 'aliexpress.com' || host.endsWith('.aliexpress.com')) return '.aliexpress.com';
        if (host === 'aliexpress.ru' || host.endsWith('.aliexpress.ru')) return '.aliexpress.ru';
        return '';
    }

    function cookiesSupported() {
        return location.protocol === 'https:' || location.protocol === 'http:';
    }

    function readSharedCookie() {
        if (!cookiesSupported()) return null;
        try {
            const match = document.cookie.match(
                new RegExp('(?:^|;\\s*)' + STORAGE_KEY + '=(true|false)(?:;|$)')
            );
            return match ? match[1] : null;
        } catch (e) {
            return null;
        }
    }

    function writeSharedCookie(value) {
        if (!cookiesSupported()) return;
        try {
            const domain = getSharedCookieDomain();
            let cookie = `${STORAGE_KEY}=${value}; path=/; max-age=${SHARED_COOKIE_MAX_AGE}; SameSite=Lax`;
            if (domain) cookie += `; domain=${domain}`;
            if (location.protocol === 'https:') cookie += '; Secure';
            document.cookie = cookie;
        } catch (e) { /* cookies unavailable */ }
    }

    function readLocalPreference() {
        try {
            const value = localStorage.getItem(STORAGE_KEY);
            return value === 'true' || value === 'false' ? value : null;
        } catch (e) {
            return null;
        }
    }

    function loadEnabledState() {
        const cookieValue = readSharedCookie();
        const localValue = readLocalPreference();

        if (cookieValue !== null) {
            // Shared cookie wins; keep this origin's localStorage in sync.
            if (localValue !== cookieValue) {
                try { localStorage.setItem(STORAGE_KEY, cookieValue); } catch (e) { /* ignore */ }
            }
            return cookieValue !== 'false';
        }
        if (localValue !== null) {
            // Migrate an existing per-subdomain preference into the shared cookie.
            writeSharedCookie(localValue);
            return localValue !== 'false';
        }
        return true;
    }

    function saveEnabledState(hiding) {
        const value = String(hiding);
        writeSharedCookie(value);
        try { localStorage.setItem(STORAGE_KEY, value); } catch (e) { /* ignore */ }
    }

    let isHiding = loadEnabledState();

    const matchedWrappers = new Set();
    const linkToWrapper = new WeakMap();
    const checkedThisScan = new Set();

    // Hide via a class + root-level stylesheet rule instead of inline style.display:
    // React re-renders can overwrite inline styles, and restoring them to '' breaks site styles.
    const style = document.createElement('style');
    style.textContent = `html.${ROOT_CLASS} .${HIDDEN_CLASS}{display:none !important;}`;
    (document.head || document.documentElement).appendChild(style);
    document.documentElement.classList.toggle(ROOT_CLASS, isHiding);

    // --- Floating Controls (hide toggle + update checker) ---
    for (const id of [CONTROLS_ID, BTN_ID, UPDATE_BTN_ID]) {
        const oldEl = document.getElementById(id);
        if (oldEl) oldEl.remove();
    }

    const controls = document.createElement('div');
    controls.id = CONTROLS_ID;
    Object.assign(controls.style, {
        position: 'fixed',
        bottom: '20px',
        right: '20px',
        zIndex: '999999',
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        fontFamily: 'system-ui, -apple-system, sans-serif'
    });

    const btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.type = 'button';
    Object.assign(btn.style, {
        padding: '10px 14px',
        borderRadius: '8px',
        border: '1px solid rgba(255,255,255,0.2)',
        color: '#fff',
        fontFamily: 'inherit',
        fontSize: '13px',
        fontWeight: '600',
        cursor: 'pointer',
        boxShadow: '0 4px 12px rgba(0,0,0,0.25)',
        whiteSpace: 'nowrap'
    });

    const updateBtn = document.createElement('button');
    updateBtn.id = UPDATE_BTN_ID;
    updateBtn.type = 'button';
    updateBtn.hidden = true;
    updateBtn.setAttribute('aria-live', 'polite');
    Object.assign(updateBtn.style, {
        display: 'none',
        padding: '10px 12px',
        borderRadius: '8px',
        border: '1px solid rgba(255,255,255,0.2)',
        color: '#fff',
        backgroundColor: '#1a73e8',
        fontFamily: 'inherit',
        fontSize: '13px',
        fontWeight: '600',
        cursor: 'pointer',
        boxShadow: '0 4px 12px rgba(0,0,0,0.25)',
        whiteSpace: 'nowrap'
    });

    controls.appendChild(btn);
    controls.appendChild(updateBtn);

    function updateButtonUI() {
        const count = matchedWrappers.size;
        btn.textContent = isHiding
            ? `Choice/Combo: Hidden (${count})`
            : `Choice/Combo: Shown (${count})`;
        btn.style.backgroundColor = isHiding ? '#d93025' : '#1e8e3e';
        btn.title = 'Toggle hiding of AliExpress Choice / Combo / Bundle listings';
        btn.setAttribute('aria-pressed', String(isHiding));
    }

    btn.addEventListener('click', () => {
        isHiding = !isHiding;
        saveEnabledState(isHiding);
        document.documentElement.classList.toggle(ROOT_CLASS, isHiding);
        updateButtonUI();
    });

    function applySharedHidingState(hiding) {
        if (isHiding === hiding) return;
        isHiding = hiding;
        try { localStorage.setItem(STORAGE_KEY, String(isHiding)); } catch (e) { /* ignore */ }
        document.documentElement.classList.toggle(ROOT_CLASS, isHiding);
        updateButtonUI();
    }

    function syncWithSharedCookie() {
        const cookieValue = readSharedCookie();
        if (cookieValue === null) return;
        applySharedHidingState(cookieValue !== 'false');
    }

    // --- Silent update check (the update button only appears when GitHub has a newer version) ---

    let availableUpdate = null;
    let lastUpdateCheck = 0;
    let updateCheckPromise = null;

    function setUpdateButtonVisible(visible) {
        updateBtn.hidden = !visible;
        updateBtn.style.display = visible ? '' : 'none';
    }

    function showUpdateButton(version) {
        availableUpdate = version;
        updateBtn.textContent = `↑ Update v${version}`;
        updateBtn.title = `Update available: v${version} (installed: v${SCRIPT_VERSION}) — click to open the GitHub update page`;
        setUpdateButtonVisible(true);
    }

    function hideUpdateButton() {
        availableUpdate = null;
        setUpdateButtonVisible(false);
    }

    function parseVersionParts(version) {
        return String(version || '')
            .split(/[^0-9]+/)
            .filter(Boolean)
            .map(Number);
    }

    function isVersionNewer(remote, current) {
        const a = parseVersionParts(remote);
        const b = parseVersionParts(current);
        const len = Math.max(a.length, b.length);
        for (let i = 0; i < len; i++) {
            const x = a[i] || 0;
            const y = b[i] || 0;
            if (x !== y) return x > y;
        }
        return false;
    }

    async function fetchLatestVersion() {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        try {
            const response = await fetch(`${RAW_SCRIPT_URL}?t=${Date.now()}`, {
                cache: 'no-store',
                signal: controller.signal
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const source = await response.text();
            const match = source.match(/^\/\/\s*@version\s+([^\s]+)/m);
            if (!match) throw new Error('No @version found in remote script');
            return match[1].trim();
        } finally {
            clearTimeout(timeoutId);
        }
    }

    function checkForUpdates() {
        if (updateCheckPromise) return updateCheckPromise;
        if (Date.now() - lastUpdateCheck < UPDATE_CHECK_MIN_INTERVAL_MS) return Promise.resolve();
        lastUpdateCheck = Date.now();

        updateCheckPromise = (async () => {
            try {
                const remoteVersion = await fetchLatestVersion();
                if (isVersionNewer(remoteVersion, SCRIPT_VERSION)) {
                    showUpdateButton(remoteVersion);
                } else {
                    hideUpdateButton();
                }
            } catch (err) {
                // Offline / GitHub unavailable: keep the UI clean and retry later.
                console.warn('[AE Choice/Combo filter] Update check failed:', err);
            } finally {
                updateCheckPromise = null;
            }
        })();
        return updateCheckPromise;
    }

    updateBtn.addEventListener('click', () => {
        if (!availableUpdate) return;
        window.open(`${RAW_SCRIPT_URL}?t=${Date.now()}`, '_blank', 'noopener');
    });

    hideUpdateButton();

    // --- Detection helpers ---

    function isBlockedHref(href) {
        return BLOCKED_URL_PARTS.some(part => href.includes(part));
    }

    function getItemId(href) {
        const m = /\/item\/(\d+)\.html/.exec(href);
        return m ? m[1] : null;
    }

    function countDistinctItemIds(el) {
        const ids = new Set();
        const links = el.querySelectorAll('a[href*="/item/"]');
        for (const a of links) {
            const href = (a.getAttribute('href') || '').toLowerCase();
            const id = getItemId(href);
            if (id) {
                ids.add(id);
                if (ids.size > 1) return ids.size;
            }
        }
        return ids.size;
    }

    function hasBlockedText(raw) {
        const text = String(raw || '').replace(/\bchoice\s+of\b/giu, ' ');
        return BLOCKED_TEXT_RE.test(text);
    }

    function isChoiceBadgeImage(img) {
        const src = img.getAttribute('src') || '';
        const alt = img.getAttribute('alt') || '';
        const title = img.getAttribute('title') || '';
        const cls = typeof img.className === 'string' ? img.className : '';
        const meta = `${src} ${alt} ${title} ${cls}`;

        if (/(?:choice|combo|bundle)/i.test(meta)) return true;
        if (src.includes(CHOICE_BADGE_ASSET)) return true;
        // Choice / Choice+ title badge slot: <img class="...titleIcon..." alt="" aria-hidden="true">.
        // Asset hashes/dimensions change (e.g. localized Choice+ badge), so trust the class.
        if (/titleIcon/i.test(cls)) return true;
        return false;
    }

    function shouldHide(card) {
        // 1. Links inside/around the card
        const links = card.matches('a[href]') ? [card] : Array.from(card.querySelectorAll('a[href]'));
        for (const a of links) {
            const href = (a.getAttribute('href') || '').toLowerCase();
            if (isBlockedHref(href)) return true;
        }

        // 2. Image badges (Choice logo, keyworded alt/title/src)
        const images = card.querySelectorAll('img');
        for (const img of images) {
            if (isChoiceBadgeImage(img)) return true;
        }

        // 3. aria-label / title attributes
        const labeled = card.querySelectorAll('[aria-label], [title]');
        for (const el of labeled) {
            const attrText = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`;
            if (attrText.trim() && hasBlockedText(attrText)) return true;
        }

        // 4. Card text (textContent works for hidden/lazy cards too)
        if (hasBlockedText(card.textContent || '')) return true;

        return false;
    }

    // --- Card wrapper resolution ---

    function parentLooksLikeList(parent) {
        const keys = new Set();
        let promoIndex = 0;

        for (const child of parent.children) {
            if (!child || child.nodeType !== 1) continue;
            const anchors = child.matches('a[href]')
                ? [child]
                : Array.from(child.querySelectorAll('a[href]'));

            let key = null;
            for (const a of anchors) {
                const href = (a.getAttribute('href') || '').toLowerCase();
                const id = getItemId(href);
                if (id) {
                    key = 'item:' + id;
                    break;
                }
                if (href.includes('/ssr/') || isBlockedHref(href)) {
                    // Each promo-card child gets its own key; bundle grids repeat the same URL.
                    key = 'promo:' + (promoIndex++);
                    break;
                }
            }
            if (key) keys.add(key);
            if (keys.size > 1) return true;
        }
        return false;
    }

    function looksLikeListContainer(el) {
        if (!el || el.nodeType !== 1) return false;
        try {
            if (el.matches('[role="list"], [role="grid"], [role="feed"]')) return true;
            const cs = getComputedStyle(el);
            if (cs.display === 'grid' || cs.display === 'inline-grid') return true;
            const cls = typeof el.className === 'string' ? el.className : '';
            if (/(?:^|[-_])list(?:$|[-_])|gallery|results?/i.test(`${el.id || ''} ${cls}`)) return true;
        } catch (e) { /* ignore */ }
        return false;
    }

    function getCardWrapper(link) {
        // Main search grid: the cell wrapper has a stable semantic class.
        const known = link.closest('[class*="search-item-card-wrapper"]');
        if (known && !known.contains(btn) && countDistinctItemIds(known) <= 1) {
            return known;
        }

        // Generic fallback for other modules (home rows, recommendations, etc.).
        let cur = link;
        for (let i = 0; i < MAX_UP_LEVELS; i++) {
            const parent = cur.parentElement;
            if (!parent || parent === document.body || parent === document.documentElement || parent.id === 'root') break;
            if (parent.contains(btn)) break;
            if (countDistinctItemIds(parent) > 1) break;
            if (parentLooksLikeList(parent)) break;
            if (looksLikeListContainer(parent)) break;

            // A wrapper with only one element child is just a pass-through container
            // (card shell around the link), so its pixel size is not a reason to stop.
            if (parent.children.length !== 1) {
                const rect = parent.getBoundingClientRect();
                if (rect.width > MAX_CARD_WIDTH || rect.height > MAX_CARD_HEIGHT) break;
            }

            cur = parent;
        }
        return cur;
    }

    // Non-/item/ links (bundle cards, promo cards) must really look like a product card,
    // not a nav link, banner, or footer policy link.
    function isPromoCardLink(link) {
        if (link.closest('header, nav, footer, [role="navigation"], [role="banner"], [role="contentinfo"]')) {
            return false;
        }
        if (!link.querySelector('img')) return false;
        if (!link.closest('[class*="card" i], [class*="product" i], [data-tticheck]')) return false;
        return (link.textContent || '').trim().length >= 8;
    }

    // --- Scanning ---

    function pruneAndRevalidate() {
        for (const wrapper of Array.from(matchedWrappers)) {
            if (!wrapper.isConnected) {
                matchedWrappers.delete(wrapper);
                continue;
            }
            // Virtually recycled/updated containers can stop matching; unhide them.
            if (!shouldHide(wrapper)) {
                matchedWrappers.delete(wrapper);
                wrapper.classList.remove(HIDDEN_CLASS);
            }
        }
    }

    function scanAndTag() {
        if (!document.body || document.hidden) return;

        // Pick up preference changes made in another tab or on another subdomain.
        syncWithSharedCookie();
        pruneAndRevalidate();
        checkedThisScan.clear();

        let links;
        try {
            links = document.querySelectorAll(CANDIDATE_LINK_SELECTOR);
        } catch (e) {
            // Extremely old engine fallback; selector is a plain 'a[href]' today.
            links = document.getElementsByTagName('a');
        }

        for (const link of links) {
            if (!link.isConnected) continue;
            if (link.closest('.' + HIDDEN_CLASS)) continue;

            let wrapper = linkToWrapper.get(link);
            if (wrapper === null) continue;
            if (wrapper && (!wrapper.isConnected || !wrapper.contains(link))) {
                linkToWrapper.delete(link);
                wrapper = undefined;
            }

            if (wrapper === undefined) {
                const href = (link.getAttribute('href') || '').toLowerCase();
                // Don't cache this rejection: a skeleton link may become card-like later.
                if (!href.includes('/item/') && !isPromoCardLink(link)) continue;

                // Not laid out yet (skeleton / hidden tab): try again on a later scan.
                if (link.getClientRects().length === 0) continue;

                const resolved = getCardWrapper(link);
                if (
                    !resolved ||
                    resolved === document.body ||
                    resolved === document.documentElement ||
                    resolved.contains(btn) ||
                    countDistinctItemIds(resolved) > 1
                ) {
                    linkToWrapper.set(link, null);
                    continue;
                }

                wrapper = resolved;
                linkToWrapper.set(link, wrapper);
            }

            if (matchedWrappers.has(wrapper) || checkedThisScan.has(wrapper)) continue;
            checkedThisScan.add(wrapper);

            if (shouldHide(wrapper)) {
                matchedWrappers.add(wrapper);
                wrapper.classList.add(HIDDEN_CLASS);
            }
        }

        updateButtonUI();
    }

    let scanTimer = 0;
    function scheduleScan(delay) {
        if (scanTimer) clearTimeout(scanTimer);
        scanTimer = setTimeout(() => {
            scanTimer = 0;
            scanAndTag();
        }, delay);
    }

    function start() {
        if (!document.body) return;
        document.body.appendChild(controls);
        updateButtonUI();
        scanAndTag();
        checkForUpdates();

        document.addEventListener('visibilitychange', () => {
            if (document.hidden) return;
            syncWithSharedCookie();
            scheduleScan(0);
            checkForUpdates();
        });

        // Same-origin tabs: mirror the toggle immediately through localStorage.
        window.addEventListener('storage', (event) => {
            if (event.key !== STORAGE_KEY) return;
            if (event.newValue !== 'true' && event.newValue !== 'false') return;
            writeSharedCookie(event.newValue);
            applySharedHidingState(event.newValue !== 'false');
        });

        const observer = new MutationObserver(() => scheduleScan(250));
        observer.observe(document.documentElement, { childList: true, subtree: true });

        setInterval(() => {
            if (!document.hidden) scanAndTag();
        }, SCAN_INTERVAL_MS);

        setInterval(checkForUpdates, UPDATE_CHECK_INTERVAL_MS);
    }

    if (document.body) start();
    else window.addEventListener('DOMContentLoaded', start, { once: true });
})();
