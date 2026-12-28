// ==UserScript==
// @name         AliExpress - Hide Choice & Combo Deals (Fixed)
// @namespace    http://tampermonkey.net/
// @version      2.0
// @description  Hides AliExpress Choice, Combo, Bundle deals, and picks listings with a separate floating toggles for Choice and Combo, and an automatic GitHub update badge.
// @match        *://*.aliexpress.com/*
// @match        *://*.aliexpress.ru/*
// @match        *://*.aliexpress.us/*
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

    // Single on/off setting of v1.x, used as the default for both new toggles.
    const LEGACY_KEY = 'ae_hide_choice_combo_enabled';
    const TYPES = {
        choice: { label: 'Choice', key: 'ae_hide_choice_enabled', btnId: 'ae-filter-choice-btn' },
        combo: { label: 'Combo', key: 'ae_hide_combo_enabled', btnId: 'ae-filter-combo-btn' }
    };
    const TYPE_NAMES = Object.keys(TYPES);
    const hiddenClass = type => `ae-${type}-hidden`;
    const rootClass = type => `ae-hiding-${type}`;
    const MATCHED_CLASS = 'ae-filter-matched';
    const UPDATE_BTN_ID = 'ae-filter-update-btn';
    const CONTROLS_ID = 'ae-filter-controls';
    const SCAN_INTERVAL_MS = 1500;

    const SHARED_COOKIE_MAX_AGE = 31536000; // 1 year
    const SCRIPT_VERSION = typeof GM_info !== 'undefined' && GM_info.script ? GM_info.script.version : '';
    const UPDATE_STATE_KEY = 'ae_filter_update_state';
    const REJECT_RETRY_MS = 5000;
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

    // Keywords are matched as whole words, and only in short badge-like labels
    // (never in product titles). "choice of ..." is ignored.
    const MAX_BADGE_LENGTH = 30;
    const CHOICE_TEXT_RE = /(?:^|[^\p{L}\p{N}])choice(?=$|[^\p{L}\p{N}])/iu;
    const COMBO_TEXT_RE = /(?:^|[^\p{L}\p{N}])(?:combos?|bundles?|kombo|комбо|קומבו)(?=$|[^\p{L}\p{N}])|^3\s+from(?=$|[^\p{L}\p{N}])/iu;
    // "מארז" is an ordinary word for a pack, so it only counts as the whole label.
    const BLOCKED_EXACT_RE = /^מארז(?:ים)?$/u;
    // alt / title often repeat the product title, so they must be a badge name exactly.
    const CHOICE_LABEL_RE = /^choice\+?$/iu;
    const COMBO_LABEL_RE = /^(?:(?:combo|bundle)s?(?:\s+deals?)?|kombo|комбо|קומבו|מארז(?:ים)?)$/iu;
    const TITLE_SELECTOR = 'h1, h2, h3, h4, h5, h6, [class*="title" i]';

    // Removed "aff_fcid": affiliate links add it to ordinary product URLs, which hid everything.
    // sourceType=570: "Essential Picks" / recommendation cards.
    const BLOCKED_PATH_RE = /bundle|\/ssr\/300000/i;
    const BLOCKED_SOURCE_TYPES = ['560', '620', '570'];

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
        return host === 'aliexpress.us' || host.endsWith('.aliexpress.us') ? '.aliexpress.us' : '';
    }

    function cookiesSupported() {
        return location.protocol === 'https:' || location.protocol === 'http:';
    }

    function readSharedCookie(key) {
        if (!cookiesSupported()) return null;
        try {
            const match = document.cookie.match(
                new RegExp('(?:^|;\\s*)' + key + '=(true|false)(?:;|$)')
            );
            return match ? match[1] : null;
        } catch (e) {
            return null;
        }
    }

    function writeSharedCookie(key, value) {
        if (!cookiesSupported()) return;
        try {
            const domain = getSharedCookieDomain();
            let cookie = `${key}=${value}; path=/; max-age=${SHARED_COOKIE_MAX_AGE}; SameSite=Lax`;
            if (domain) cookie += `; domain=${domain}`;
            if (location.protocol === 'https:') cookie += '; Secure';
            document.cookie = cookie;
        } catch (e) { /* cookies unavailable */ }
    }

    function readLocalPreference(key) {
        try {
            const value = localStorage.getItem(key);
            return value === 'true' || value === 'false' ? value : null;
        } catch (e) {
            return null;
        }
    }

    function saveState(type, hiding) {
        const { key } = TYPES[type];
        writeSharedCookie(key, String(hiding));
        try { localStorage.setItem(key, String(hiding)); } catch (e) { /* ignore */ }
    }

    function loadState(type) {
        const { key } = TYPES[type];
        const value = readSharedCookie(key) ?? readLocalPreference(key)
            ?? readSharedCookie(LEGACY_KEY) ?? readLocalPreference(LEGACY_KEY) ?? 'true';
        saveState(type, value !== 'false');
        return value !== 'false';
    }

    const hiding = {};
    for (const type of TYPE_NAMES) hiding[type] = loadState(type);

    const matchedWrappers = new Map(); // wrapper -> Set of types
    const linkToWrapper = new WeakMap();
    const rejectedUntil = new WeakMap();
    const checkedThisScan = new Set();

    // Hide via a class + root-level stylesheet rule instead of inline style.display:
    // React re-renders can overwrite inline styles, and restoring them to '' breaks site styles.
    const style = document.createElement('style');
    style.textContent = TYPE_NAMES
        .map(type => `html.${rootClass(type)} .${hiddenClass(type)}{display:none !important;}`)
        .join('');
    (document.head || document.documentElement).appendChild(style);
    for (const type of TYPE_NAMES) document.documentElement.classList.toggle(rootClass(type), hiding[type]);

    // --- Floating Controls (hide toggle + update checker) ---
    for (const id of [CONTROLS_ID, UPDATE_BTN_ID]) {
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
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        maxWidth: 'calc(100vw - 40px)',
        alignItems: 'center',
        gap: '8px',
        fontFamily: 'system-ui, -apple-system, sans-serif'
    });

    const buttons = {};
    for (const type of TYPE_NAMES) {
        const button = document.createElement('button');
        button.id = TYPES[type].btnId;
        button.type = 'button';
        Object.assign(button.style, {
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
        buttons[type] = button;
        controls.appendChild(button);
    }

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

    controls.appendChild(updateBtn);

    function updateButtonUI() {
        for (const type of TYPE_NAMES) {
            let count = 0;
            for (const types of matchedWrappers.values()) if (types.has(type)) count++;
            const button = buttons[type];
            const label = `${TYPES[type].label}: ${hiding[type] ? 'Hidden' : 'Shown'} (${count})`;
            // Writing unchanged text would still trigger the MutationObserver and loop.
            if (button.textContent !== label) button.textContent = label;
            button.style.backgroundColor = hiding[type] ? '#d93025' : '#1e8e3e';
            button.title = `Toggle hiding of AliExpress ${TYPES[type].label} listings`;
            button.setAttribute('aria-pressed', String(hiding[type]));
        }
    }

    function applyHidingState(type, value) {
        if (hiding[type] === value) return;
        hiding[type] = value;
        try { localStorage.setItem(TYPES[type].key, String(value)); } catch (e) { /* ignore */ }
        document.documentElement.classList.toggle(rootClass(type), value);
        updateButtonUI();
    }

    for (const type of TYPE_NAMES) {
        buttons[type].addEventListener('click', () => {
            const value = !hiding[type];
            saveState(type, value);
            applyHidingState(type, value);
        });
    }

    function syncWithSharedCookie() {
        for (const type of TYPE_NAMES) {
            const value = readSharedCookie(TYPES[type].key);
            if (value !== null) applyHidingState(type, value !== 'false');
        }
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

    function readUpdateState() {
        try {
            return JSON.parse(localStorage.getItem(UPDATE_STATE_KEY)) || {};
        } catch (e) {
            return {};
        }
    }

    function applyRemoteVersion(version) {
        if (version && isVersionNewer(version, SCRIPT_VERSION)) showUpdateButton(version);
        else hideUpdateButton();
    }

    function checkForUpdates() {
        if (!SCRIPT_VERSION) return Promise.resolve();
        if (updateCheckPromise) return updateCheckPromise;

        const state = readUpdateState();
        applyRemoteVersion(state.version);
        const last = Math.max(lastUpdateCheck, Number(state.time) || 0);
        if (Date.now() - last < UPDATE_CHECK_MIN_INTERVAL_MS) return Promise.resolve();
        lastUpdateCheck = Date.now();

        updateCheckPromise = (async () => {
            let version = state.version;
            try {
                version = await fetchLatestVersion();
                applyRemoteVersion(version);
            } catch (err) {
                // Offline / GitHub unavailable: retry later.
                console.warn('[AE Choice/Combo filter] Update check failed:', err);
            } finally {
                try {
                    localStorage.setItem(UPDATE_STATE_KEY, JSON.stringify({ time: lastUpdateCheck, version }));
                } catch (e) { /* ignore */ }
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

    function hrefTypes(href) {
        const types = [];
        let url;
        try {
            url = new URL(href, location.href);
        } catch (e) {
            return types;
        }
        if (BLOCKED_PATH_RE.test(url.pathname)) types.push('combo');
        for (const [key, value] of url.searchParams) {
            const name = key.toLowerCase();
            if (name === 'sourcetype' && BLOCKED_SOURCE_TYPES.includes(value)) types.push('combo');
            if (name === 'channel' && value.toLowerCase() === 'choice') types.push('choice');
        }
        return types;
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

    function normalizeLabel(raw) {
        return String(raw || '').replace(/\s+/g, ' ').trim();
    }

    function textTypes(raw) {
        const text = normalizeLabel(raw);
        const types = [];
        if (!text || text.length > MAX_BADGE_LENGTH) return types;
        if (CHOICE_TEXT_RE.test(text.replace(/\bchoice\s+of\b/giu, ' '))) types.push('choice');
        if (BLOCKED_EXACT_RE.test(text) || COMBO_TEXT_RE.test(text)) types.push('combo');
        return types;
    }

    function labelTypes(raw) {
        const text = normalizeLabel(raw);
        const types = [];
        if (CHOICE_LABEL_RE.test(text)) types.push('choice');
        if (COMBO_LABEL_RE.test(text)) types.push('combo');
        return types;
    }

    function imageTypes(img) {
        const src = img.getAttribute('src') || '';
        const cls = typeof img.className === 'string' ? img.className : '';
        const meta = `${src.startsWith('data:') ? '' : src} ${cls}`;
        const types = [...labelTypes(img.getAttribute('alt')), ...labelTypes(img.getAttribute('title'))];

        if (/choice/i.test(meta) || src.includes(CHOICE_BADGE_ASSET)) types.push('choice');
        // "combo(?![a-z])" skips words such as "combobox".
        if (/bundle|combo(?![a-z])/i.test(meta)) types.push('combo');
        // Choice / Choice+ title badge slot. Asset hashes change, so trust the class,
        // unless the image already identified itself as something else.
        if (!types.length && /titleIcon/i.test(cls)) types.push('choice');
        return types;
    }

    function classify(card) {
        const found = new Set();
        const add = types => types.forEach(type => found.add(type));

        const links = card.matches('a[href]') ? [card] : card.querySelectorAll('a[href]');
        for (const a of links) add(hrefTypes(a.getAttribute('href') || ''));

        for (const img of card.querySelectorAll('img')) add(imageTypes(img));

        for (const el of card.querySelectorAll('[aria-label], [title]')) {
            add(labelTypes(el.getAttribute('aria-label')));
            add(labelTypes(el.getAttribute('title')));
        }

        // Short badge text, skipping product titles and anything that contains one.
        for (const el of [card, ...card.querySelectorAll('*')]) {
            if (el.closest(TITLE_SELECTOR) || el.querySelector(TITLE_SELECTOR)) continue;
            add(textTypes(el.textContent));
        }

        return found;
    }

    function tagWrapper(wrapper, types) {
        for (const type of TYPE_NAMES) wrapper.classList.toggle(hiddenClass(type), types.has(type));
        wrapper.classList.toggle(MATCHED_CLASS, types.size > 0);
        if (types.size) matchedWrappers.set(wrapper, types);
        else matchedWrappers.delete(wrapper);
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
                if (href.includes('/ssr/') || hrefTypes(href).length) {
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
        if (known && !known.contains(controls) && countDistinctItemIds(known) <= 1) {
            return known;
        }

        // Generic fallback for other modules (home rows, recommendations, etc.).
        let cur = link;
        for (let i = 0; i < MAX_UP_LEVELS; i++) {
            const parent = cur.parentElement;
            if (!parent || parent === document.body || parent === document.documentElement || parent.id === 'root') break;
            if (parent.contains(controls)) break;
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
        for (const wrapper of Array.from(matchedWrappers.keys())) {
            if (!wrapper.isConnected) matchedWrappers.delete(wrapper);
            // Recycled containers can change type or stop matching.
            else tagWrapper(wrapper, classify(wrapper));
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
            if (link.closest('.' + MATCHED_CLASS)) continue;

            let wrapper = linkToWrapper.get(link);
            if (wrapper && (!wrapper.isConnected || !wrapper.contains(link))) {
                linkToWrapper.delete(link);
                wrapper = undefined;
            }

            if (wrapper === undefined) {
                if (Date.now() < (rejectedUntil.get(link) || 0)) continue;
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
                    resolved.contains(controls) ||
                    countDistinctItemIds(resolved) > 1
                ) {
                    rejectedUntil.set(link, Date.now() + REJECT_RETRY_MS);
                    continue;
                }

                wrapper = resolved;
                linkToWrapper.set(link, wrapper);
            }

            if (matchedWrappers.has(wrapper) || checkedThisScan.has(wrapper)) continue;
            checkedThisScan.add(wrapper);

            const types = classify(wrapper);
            if (types.size) tagWrapper(wrapper, types);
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
            const type = TYPE_NAMES.find(name => TYPES[name].key === event.key);
            if (!type || (event.newValue !== 'true' && event.newValue !== 'false')) return;
            writeSharedCookie(event.key, event.newValue);
            applyHidingState(type, event.newValue !== 'false');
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
