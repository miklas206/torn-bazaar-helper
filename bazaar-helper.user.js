// ==UserScript==
// @name         Questionably Legal Bazaar Helper PC & PDA
// @namespace    SlightlyLegal.Torn.Bazaar
// @version      8.4.0
// @description  Automatic Bazaar prices and remembered Add quantities / stock reserves.
// @author       Miklas
// @license      MIT
// @contributionURL https://www.torn.com/profiles.php?XID=4254205
// @supportURL   https://github.com/miklas206/torn-bazaar-helper/issues
// @match        https://www.torn.com/bazaar.php*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      api.torn.com
// @connect      weav3r.dev
// @run-at       document-idle
// ==/UserScript==

(() => {
'use strict';
/* Pure calculations shared by the userscript and its tests. */
const BazaarModel = (() => {
    const integer = value => {
        const text = String(value ?? '').replace(/[$,\s]/g, '');
        return /^\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : 0;
    };
    const cleanName = value => String(value || '').replace(/\s+[x×]\s*[\d,]+\s*$/i, '').trim().toLowerCase();
    function rule(value) {
        return {mode: ['all', 'reserve'].includes(value?.mode) ? value.mode : 'manual', keep: integer(value?.keep)};
    }
    function allocate(rows, policy) {
        const keep = policy.mode === 'reserve' ? policy.keep : 0;
        let budget = Math.max(0, rows.reduce((sum, row) => sum + row.available, 0) - keep);
        for (const row of rows) if (row.manual) budget = Math.max(0, budget - row.quantity);
        return rows.map(row => {
            if (row.manual || policy.mode === 'manual') return null;
            const quantity = Math.min(row.available, budget);
            budget -= quantity;
            return quantity;
        });
    }
    function price(data, item, ownId, {undercut = 1, floor = 0} = {}) {
        if (!ownId) throw Error('Could not verify your player ID. Check your API key.');
        if (!Array.isArray(data?.listings) || (data.item_id !== undefined && Number(data.item_id) !== Number(item.id)))
            throw Error('Weav3r returned an unexpected response. Your existing price was kept.');
        const candidates = data.listings.filter(listing => {
            const seller = listing.player_id ?? listing.playerId ?? listing.user_id ?? listing.userId ?? listing.seller_id ?? listing.sellerId ?? listing.seller?.id ?? listing.user?.id ?? listing.user?.player_id;
            return integer(seller) > 0 && String(seller) !== String(ownId) && Number.isSafeInteger(Number(listing.price)) && Number(listing.price) > 0 &&
                Number(listing.quantity ?? listing.amount ?? 1) > 0;
        });
        if (!candidates.length) throw Error('No listings from other sellers on Weav3r. Enter a price manually.');
        const market = integer(item.market_value);
        if (floor && !market) throw Error('Market value unavailable for loss protection. Enter a manual price.');
        return Math.max(1, integer(item.sell_price), Math.ceil(market * floor / 100),
            Math.min(...candidates.map(listing => Number(listing.price))) - undercut);
    }
    return {integer, cleanName, rule, allocate, price};
})();

/* Only these two public API services can be requested. No Torn page requests. */
function createBazaarApi({active, key, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))}) {
    const pending = new Map(), cached = new Map(), queues = new Map(), sent = new Map(), cooling = new Map(), rejected = new Set();
    function bridge(url) {
        if (typeof GM_xmlhttpRequest === 'function') return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({method: 'GET', url, timeout: 15000,
                onload: response => {
                    if (response.status < 200 || response.status >= 300) { const error = Error('API HTTP ' + response.status); error.status = response.status; reject(error); return; }
                    try { resolve(JSON.parse(response.responseText)); } catch { reject(Error('The API returned invalid JSON.')); }
                },
                onerror: () => reject(Error('API connection failed. Check the script’s network permissions.')),
                ontimeout: () => reject(Error('The API request timed out.'))
            });
        });
        if (typeof window.PDA_httpGet === 'function') return Promise.resolve(window.PDA_httpGet(url, {})).then(response => {
            const status = Number(response?.status || response?.statusCode || 200);
            if (status < 200 || status >= 300) { const error = Error('API HTTP ' + status); error.status = status; throw error; }
            const body = typeof response === 'string' ? response : response?.responseText ?? response?.body ?? response;
            return typeof body === 'string' ? JSON.parse(body) : body;
        });
        return browser(url);
    }
    async function browser(url) {
        const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
        try {
            const response = await fetch(url, {credentials: 'omit', redirect: 'error', signal: controller.signal});
            if (!response.ok) { const error = Error('API HTTP ' + response.status); error.status = response.status; throw error; }
            try { return await response.json(); } catch { const error = Error('The API returned invalid JSON.'); error.invalidJson = true; throw error; }
        } finally { clearTimeout(timer); }
    }
    async function transport(url, official) {
        if (official) return bridge(url);
        try { return await browser(url); }
        catch (error) {
            if (error.status || error.invalidJson || (typeof GM_xmlhttpRequest !== 'function' && typeof window.PDA_httpGet !== 'function')) throw error;
            return bridge(url);
        }
    }
    function request(url) {
        const parsed = new URL(url), official = parsed.hostname === 'api.torn.com';
        if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password ||
            !(official && /^\/(torn|user)\/$/.test(parsed.pathname) ||
              parsed.hostname === 'weav3r.dev' && /^\/api\/marketplace\/\d+$/.test(parsed.pathname) && !parsed.search))
            return Promise.reject(Error('This address is not a supported pricing API.'));
        const credential = official ? parsed.searchParams.get('key') : '';
        const budget = parsed.hostname + ':' + credential;
        if (rejected.has(credential)) return Promise.reject(Error('Torn rejected the API key. Save a new key in Settings.'));
        const hit = cached.get(url);
        if (hit && now() < hit.until) return Promise.resolve(hit.data);
        if (pending.has(url)) return pending.get(url);
        const task = (queues.get(budget) || Promise.resolve()).then(async () => {
            if (!active()) throw Error('Pricing is paused. Interact with the Bazaar page to resume.');
            if (rejected.has(credential)) throw Error('Torn rejected the API key. Save a new key.');
            if (now() < (cooling.get(budget) || 0)) throw Error('API rate limit reached. Wait one minute and select Refresh prices.');
            const wait = Math.max(0, (sent.get(budget) ?? -Infinity) + (official ? 2100 : 1100) - now());
            if (wait) await sleep(wait);
            if (!active()) throw Error('Pricing is paused. Interact with the Bazaar page to resume.');
            sent.set(budget, now());
            const data = await transport(url, official);
            if (data?.error) {
                const code = Number(data.error.code);
                if (official && [1, 2, 10, 13, 18].includes(code)) rejected.add(credential);
                if (code === 5) cooling.set(budget, now() + 60000);
                throw Error(official ? 'Torn API error ' + code + '. Check your key and its permissions.' : 'Weav3r rejected the request.');
            }
            cached.set(url, {data, until: now() + (official ? 300000 : 60000)});
            if (cached.size > 300) cached.delete(cached.keys().next().value);
            return data;
        }).catch(error => {
            if (error.status === 429) cooling.set(budget, now() + 60000);
            throw error;
        }).finally(() => pending.delete(url));
        pending.set(url, task);queues.set(budget, task.catch(() => {}));
        return task;
    }
    const torn = (section, selection) => request('https://api.torn.com/' + section + '/?selections=' + selection + '&key=' + encodeURIComponent(key()) + '&comment=BazaarAuto');
    return {items: () => torn('torn', 'items'), profile: () => torn('user', 'profile'),
        market: id => request('https://weav3r.dev/api/marketplace/' + BazaarModel.integer(id)),
        clear: () => cached.clear()};
}

// Inventory overview for the owner’s shop.
function createBazaarOverview(win, doc, preferences) {
    const format = new Intl.NumberFormat('en-US');
    let panel;
    function ownerShop(root) {
        if (!root || !/^#?\/?$/.test(win.location.hash) ||
            !root.querySelector('a[href="#/manage"]') || !root.querySelector('a[href="#/add"]')) return false;
        const params = new URLSearchParams(win.location.search);
        const profile = root.querySelector('a[href*="profiles.php?XID="]');
        const owner = profile && new URL(profile.href).searchParams.get('XID');
        return [...params].every(([name, value]) => !/^(?:userid|xid)$/i.test(name) || value === owner);
    }

    function loadedItems(root) {
        return Array.from(root.querySelectorAll('[data-testid="item"]'), row => {
            const price = row.querySelector('[data-testid="price"]');
            const rate = price?.querySelector('[class*="rates___"]');
            const percent = parseFloat(rate?.textContent);
            const direction = rate?.matches('[class*="high___"]') ? 1 : rate?.matches('[class*="low___"]') ? -1 : 0;
            const id = Number(row.querySelector('img[src*="/items/"]')?.getAttribute('src')?.match(/\/items\/(\d+)\//)?.[1]);
            return {id, row, price: BazaarModel.integer(price?.firstChild?.nodeValue),
                quantity: BazaarModel.integer(row.querySelector('[data-testid="amount-value"]')?.textContent),
                deviation: direction ? direction * percent : percent === 0 ? 0 : NaN};
        });
    }

    // Read only the rows passed to Torn's virtual list. Its DOM contains just
    // the viewport. If Torn changes its renderer, use the labelled subtotal.
    function gridItems(root) {
        const grid = root.querySelector('[data-testid="bazaar-items"]');
        if (!grid) return null;
        let fiber = grid[Object.keys(grid).find(name => name.startsWith('__reactFiber$'))];
        let tree = fiber;
        while (tree?.return) tree = tree.return;
        if (tree?.stateNode?.current && tree.stateNode.current !== tree) fiber = fiber.alternate;
        while (fiber) {
            const rows = fiber.memoizedProps?.rows;
            if (Array.isArray(rows) && rows.every(row => Array.isArray(row?.rowItems))) {
                const items = rows.flatMap(row => row.rowItems);
                if (items.every(item => item && 'price' in item && 'amount' in item)) {
                    return items.map(item => ({id: item.itemId, price: item.price, quantity: item.amount, market_price: item.averagePrice}));
                }
                return null;
            }
            fiber = fiber.return;
        }
        return null;
    }

    function deviation(price, market) {
        return market > 0 ? (price - market) * 100 / market : NaN;
    }

    function render(root) {
        const snapshot = gridItems(root);
        const {range, highlight} = preferences();
        const loaded = loadedItems(root);
        const items = snapshot || loaded;
        const references = new Map((snapshot || []).map(item => [item.id, item.market_price]));
        for (const item of loaded) {
            const reference = references.get(item.id);
            const delta = references.has(item.id) ? deviation(item.price, reference) : item.deviation;
            const label = delta > range ? 'Above market' : delta < -range ? 'Below market' : '';
            if (highlight && label) {
                if (item.row.dataset.tbaOutlier !== label) item.row.dataset.tbaOutlier = label;
            } else if (item.row.hasAttribute('data-tba-outlier')) delete item.row.dataset.tbaOutlier;
        }
        let value = 0n, over = 0, under = 0, compared = 0, missing = 0;
        for (const item of items) {
            if (!Number.isSafeInteger(item.price) || item.price <= 0 || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) { missing++; continue; }
            value += BigInt(item.price) * BigInt(item.quantity);
            const delta = snapshot ? deviation(item.price, item.market_price) : item.deviation;
            if (!Number.isFinite(delta)) continue;
            compared++;
            if (delta > range) over++;
            if (delta < -range) under++;
        }
        const total = snapshot && !missing;
        const filtered = root.querySelector('[data-testid="search-bar"] input[type="text"]')?.value.trim();
        const title = filtered && total ? 'Filtered stock at your prices' : total ? 'Bazaar value at your prices' : snapshot ? 'Subtotal for priced stock' : 'Loaded stock subtotal';
        const headline = title + ' · $' + format.format(value);
        let note = compared ? over > compared / 2 ? 'Most listings are above market.' : under > compared / 2 ? 'Most listings are below market.' :
            compared - under - over > compared / 2 ? 'Most listings are near market.' : 'Pricing is mixed.' : '';
        if (compared) note += ' ' + over + ' above · ' + under + ' below · ' + (compared - over - under) + ' within ' + range + '% of Torn market value.';
        else note = snapshot && !items.length ? (filtered ? 'No matching listings.' : 'Your bazaar is empty.') : 'No market comparisons available.';
        if (items.length > compared) note += ' ' + (items.length - compared) + ' unassessed.';
        if (!snapshot) note += ' Based on the rows currently loaded on screen.';
        for (const [el, str] of [[panel.querySelector('strong'), headline], [panel.querySelector('p'), note]]) {
            if (el.textContent !== str) el.textContent = str;
        }
    }

    return function overview(root) {
        if (!ownerShop(root)) {
            if (panel) doc.querySelectorAll('[data-tba-outlier]').forEach(row => delete row.dataset.tbaOutlier);
            panel?.remove(); panel = null;
            return;
        }
        if (!panel?.isConnected) {
            panel = doc.createElement('section'); panel.id = 'tba-overview';
            panel.innerHTML = '<strong></strong><p></p>';
            const search = root.querySelector('[data-testid="search-bar"]');
            if (search) search.before(panel); else root.prepend(panel);
        }
        render(root);
    };
}

function startBazaarAuto(win, doc) {
    'use strict';
    if (doc.getElementById('tba-installed')) return;
    const marker = doc.createElement('meta');marker.id = 'tba-installed';doc.head.appendChild(marker);
    const CONFIG = 'tba_settings_v1', RULES = 'tba_stock_rules_v1', CATALOG = 'tba_catalogue_v1';
    const {integer, cleanName, rule, allocate} = BazaarModel;
    const read = (key, fallback) => {try {return JSON.parse(win.localStorage.getItem(key)) ?? fallback;} catch {return fallback;}};
    let stored;
    try {stored = typeof GM_getValue === 'function' ? GM_getValue(CONFIG, null) : read(CONFIG, null);} catch {stored = null;}
    let settings = {key: typeof stored?.key === 'string' ? stored.key : '', enabled: stored?.enabled !== false, ownId: integer(stored?.ownId)};
    if (!stored) {
        const mobile = typeof win.PDA_httpGet === 'function' || /TornPDA|Android|iPhone|iPad|iPod/i.test(win.navigator.userAgent);
        const oldKey = mobile ? 'qlbh_pda_settings_v6' : 'qlbh_settings';
        const legacy = typeof GM_getValue === 'function' ? GM_getValue(oldKey, null) || read(oldKey, null) : read(oldKey, null);
        if (typeof legacy?.apiKey === 'string' && legacy.apiKey.trim()) {
            settings = {key: legacy.apiKey.trim(), enabled: false, ownId: 0};
            saveSettings();
        }
    }
    const numericPreferences = {undercut: [1, Number.MAX_SAFE_INTEGER], floor: [90, 100], range: [5, 100]};
    for (const [name, [fallback, max]] of Object.entries(numericPreferences)) {
        const value = stored?.[name];
        settings[name] = Number.isSafeInteger(value) && value >= 0 && value <= max ? value : fallback;
    }
    settings.highlight = stored?.highlight !== false;
    let rules = read(RULES, {});if (typeof rules !== 'object' || Array.isArray(rules)) rules = {};
    let catalogue = null, byName = new Map(), byId = new Map(), boot = null, bootToken = null, bootError = '';
    let route = '', generation = 0, submitted = false, lastInteraction = 0, scheduled = false, writing = 0;
    let rows = [], states = new WeakMap(), fieldItems = new WeakMap(), manualQty = new WeakSet(), manualPrice = new WeakSet();
    const prices = new Map(), errors = new Map(), running = new Map();let queued = new Map();
    const owned = '#tba-settings-button, #tba-settings, #tba-overview, #tba-panel, .tba-rule, .tba-quick';
    const mode = () => /^#\/?(add|manage)(?:[/?&]|$)/i.exec(win.location.hash)?.[1]?.toLowerCase() || '';
    const foreground = () => !doc.hidden && doc.visibilityState === 'visible' && doc.hasFocus();
    const active = () => settings.enabled && !submitted && !!mode() && foreground() && lastInteraction > 0 && Date.now() - lastInteraction < 60000;
    const api = createBazaarApi({active, key: () => settings.key});
    const overview = createBazaarOverview(win, doc, () => settings);
    const text = (el, value) => {if (el && el.textContent !== value) el.textContent = value;};
    const number = input => integer(input?.value);
    const quantityOf = row => row.quantity ? number(row.quantity) : row.choice?.checked ? 1 : 0;
    function saveSettings() {
        if (typeof GM_setValue === 'function') GM_setValue(CONFIG, settings);
        else win.localStorage.setItem(CONFIG, JSON.stringify(settings));
    }
    function announce(message) {text(doc.querySelector('#tba-panel [data-role=status]'), message);}
    function schedule() {
        if (scheduled) return;scheduled = true;
        win.setTimeout(() => {scheduled = false;void tick();}, 70);
    }
    function reset(clearManual = false) {
        generation++;submitted = false;queued.clear();prices.clear();errors.clear();states = new WeakMap();
        if (clearManual) {manualQty = new WeakSet();manualPrice = new WeakSet();}
    }
    let settingsUI;
    function placeSettings(trigger) {
        const anchor = ['notes_panel_button', 'people_panel_button'].map(id => doc.getElementById(id))
            .find(el => el && el.getBoundingClientRect().width && el.getBoundingClientRect().height);
        const parent = anchor?.parentElement || doc.body;
        const classes = anchor ? anchor.className + ' tba-docked' : 'tba-floating';
        if (trigger.className !== classes) trigger.className = classes;
        const rect = anchor?.getBoundingClientRect();
        const width = rect ? Math.max(24, Math.min(44, rect.width)) + 'px' : '';
        const height = rect ? Math.max(24, Math.min(44, rect.height)) + 'px' : '';
        if (trigger.style.width !== width) trigger.style.width = width;
        if (trigger.style.height !== height) trigger.style.height = height;
        if (trigger.parentElement !== parent) parent.appendChild(trigger);
    }
    function mountSettings(root) {
        if (settingsUI?.root === root && settingsUI.drawer.isConnected) {
            placeSettings(settingsUI.trigger); return;
        }
        settingsUI?.trigger.remove();
        settingsUI?.drawer.remove();
        const trigger = doc.createElement('button');
        trigger.type = 'button'; trigger.id = 'tba-settings-button'; trigger.dataset.action = 'settings';
        trigger.title = 'Bazaar settings';
        trigger.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path fill="#edbe80" d="M4 10h2v8h12v-8h2v11H4z"/>
            <path fill="#66c9ac" d="M7 14h4v3H7zm5-1h4v4h-4z"/>
            <path fill="#f17458" d="M4 3h16l2 5v2a2 2 0 0 1-4 0 2 2 0 0 1-4 0 2 2 0 0 1-4 0 2 2 0 0 1-4 0 2 2 0 0 1-4 0V8z"/>
            <path fill="#ffdfae" d="M7.2 3h3.2L10 8v2a2 2 0 0 1-4 0V8zm6.4 0h3.2L18 8v2a2 2 0 0 1-4 0V8z"/>
            <path stroke="#fff0cf" stroke-linecap="round" stroke-width="1.5" d="M4 18h16"/>
        </svg>`;
        trigger.setAttribute('aria-label', 'Bazaar settings');
        trigger.setAttribute('aria-expanded', 'false'); trigger.setAttribute('aria-controls', 'tba-settings');
        placeSettings(trigger);
        const template = doc.createElement('template');
        template.innerHTML = `<section id="tba-settings" popover="manual" hidden aria-labelledby="tba-settings-title">
                <header><h2 id="tba-settings-title" tabindex="-1">Bazaar settings</h2><button type="button" data-action="close-settings" aria-label="Close settings">×</button></header>
                <div class="tba-settings-body"><span role="status" data-role="pref-status"></span>
                    <details open><summary>API key and pricing</summary>
                        <label class="tba-key-label">Torn API key<input name="key" type="password" autocomplete="off" spellcheck="false" aria-label="Torn API key"></label>
                        <button type="button" data-action="save-key">Save key</button><span data-role="key-status" role="status"></span>
                        <label class="tba-pref">Undercut amount ($)<input type="number" name="undercut" min="0" step="1" required></label>
                        <label class="tba-pref">Minimum market price (%)<input type="number" name="floor" min="0" max="100" step="1" required></label>
                        <p>Set undercut to 0 to match the cheapest other seller. Loss protection sets a floor for automatic prices using Torn market value. Set the floor to 0 to switch it off. Your purchase cost is unknown.</p>
                    </details>
                    <details open><summary>Your bazaar</summary>
                        <label class="tba-pref">Price comparison range (±%)<input type="number" name="range" min="0" max="100" step="1" required></label>
                        <label class="tba-option"><input type="checkbox" name="highlight"> Highlight price outliers</label>
                    </details>
                    <details open><summary>Add items</summary>
                        <label class="tba-option"><input type="checkbox" name="show-rules"> Show saved stock rules on each row</label><span data-role="stock-status" role="status"></span>
                    </details>
                </div>
            </section>`;
        const drawer = template.content.firstElementChild;
        doc.body.appendChild(drawer);
        settingsUI = {trigger, drawer, root};
        const title = drawer.querySelector('h2');
        for (const name of [...Object.keys(numericPreferences), 'highlight']) {
            const field = drawer.querySelector('[name="' + name + '"]');
            const checkbox = field.type === 'checkbox';
            function restore() {
                if (checkbox) field.checked = settings[name];
                else field.value = settings[name];
            }
            restore();
            field.addEventListener('change', () => {
                const value = checkbox ? field.checked : field.valueAsNumber;
                if (!checkbox && (!field.checkValidity() || !Number.isSafeInteger(value))) {
                    field.reportValidity(); restore(); return;
                }
                const previous = settings[name];
                settings[name] = value;
                try {saveSettings();} catch {
                    settings[name] = previous; restore();
                    text(drawer.querySelector('[data-role=pref-status]'), 'Could not save your preference.'); return;
                }
                text(drawer.querySelector('[data-role=pref-status]'), '');
                if (name === 'undercut' || name === 'floor') reset();
                schedule();
            });
        }
        drawer.querySelector('[name=key]').value = settings.key;
        drawer.querySelector('[name=show-rules]').checked = !!read('tba_show_rules', true);
        drawer.querySelector('[name=show-rules]').addEventListener('change', event => {
            root.classList.toggle('tba-show-rules', event.target.checked);
            try {win.localStorage.setItem('tba_show_rules', JSON.stringify(event.target.checked));}
            catch {text(drawer.querySelector('[data-role=stock-status]'), 'This setting applies only to this visit.');}
        });
        root.classList.toggle('tba-show-rules', drawer.querySelector('[name=show-rules]').checked);
        function closeSettings() {
            if (drawer.hidePopover) drawer.hidePopover();
            drawer.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
            trigger.focus({preventScroll: true});
        }
        trigger.addEventListener('click', () => {
            if (trigger.getAttribute('aria-expanded') === 'true') {closeSettings();return;}
            drawer.hidden = false;
            if (drawer.showPopover) drawer.showPopover();
            trigger.setAttribute('aria-expanded', 'true');
            title.focus({preventScroll: true});
        });
        drawer.addEventListener('toggle', event => {
            if (event.newState === 'closed') {
                drawer.hidden = true;
                trigger.setAttribute('aria-expanded', 'false');
            }
        });
        drawer.querySelector('[data-action=close-settings]').addEventListener('click', closeSettings);
        drawer.addEventListener('keydown', event => {
            if (event.key === 'Escape') {event.preventDefault();closeSettings();}
            if (event.key === 'Enter' && event.target.name === 'key') {
                event.preventDefault();
                drawer.querySelector('[data-action=save-key]').click();
            }
        });
        drawer.querySelector('[data-action=save-key]').addEventListener('click', () => {
            const key = drawer.querySelector('[name=key]').value.trim();
            if (!key) {text(drawer.querySelector('[data-role=key-status]'), 'Enter a Torn API key.');return;}
            settings = {...settings, key, ownId: 0};boot = null;bootError = '';reset();api.clear();
            try {saveSettings();text(drawer.querySelector('[data-role=key-status]'), '');closeSettings();schedule();}
            catch {text(drawer.querySelector('[data-role=key-status]'), 'Could not save your key. Check the script’s storage permissions.');}
        });
    }
    function mount(root) {
        let panel = doc.getElementById('tba-panel');
        if (panel) return panel;
        panel = doc.createElement('section');panel.id = 'tba-panel';panel.setAttribute('aria-label', 'Bazaar Auto');
        panel.innerHTML = `<div class="tba-top"><strong>Bazaar Auto <small>8.4.0</small></strong><label><input name="enabled" type="checkbox"> Automatic pricing</label><button type="button" data-action="refresh">Refresh prices</button></div><p data-role="status" role="status" aria-live="polite"></p><p class="tba-help" data-role="help"></p>`;
        panel.querySelector('[name=enabled]').checked = settings.enabled;
        panel.querySelector('[name=enabled]').addEventListener('change', event => {
            settings.enabled = event.target.checked;
            try {saveSettings();reset();schedule();} catch {announce('This browser could not save the setting.');}
        });
        panel.querySelector('[data-action=refresh]').addEventListener('click', () => {reset();api.clear();bootError = '';schedule();});
        const target = root.querySelector('.items-wrap, .bazaar-manage, form') || root;
        target.prepend(panel);return panel;
    }
    function index(items) {
        byName = new Map();byId = new Map();
        for (const [id, raw] of Object.entries(items || {})) {
            if (!raw?.name || !integer(raw.id || id) || raw.tradeable === false) continue;
            const item = {...raw, id: integer(raw.id || id)};
            byId.set(item.id, item);byName.set(cleanName(item.name), item);
        }
        if (!byId.size) throw Error('The Torn API returned no items.');
        catalogue = items;
    }
    async function ready() {
        if (catalogue && settings.ownId) return true;
        if (bootError) return false;
        if (boot) return boot;
        const key = settings.key, epoch = generation, token = Symbol();bootToken = token;
        boot = (async () => {
            try {
                announce('Loading items from the Torn API…');
                const cached = read(CATALOG, null);
                if (!catalogue) {
                    if (cached?.until > Date.now()) {try {index(cached.items);} catch {catalogue = null;}}
                    if (!catalogue) {
                        const data = await api.items();
                        if (settings.key !== key || generation !== epoch || !active()) return false;
                        index(data.items);
                        try {win.localStorage.setItem(CATALOG, JSON.stringify({items: data.items, until: Date.now() + 86400000}));} catch {}
                    }
                }
                if (!settings.ownId) {
                    const data = await api.profile();
                    if (settings.key !== key || generation !== epoch || !active()) return false;
                    const id = integer(data.player_id ?? data.user_id ?? data.profile?.player_id);
                    if (!id) throw Error('The Torn API returned no player ID. Check that your key can read your profile.');
                    settings.ownId = id;saveSettings();
                }
                return true;
            } catch (error) {
                if (key === settings.key && epoch === generation && active()) {bootError = error.message;announce(bootError);}
                return false;
            } finally {if (bootToken === token) {boot = null;bootToken = null;}schedule();}
        })();
        return boot;
    }
    function visible(input) {return input.getClientRects().length > 0 && win.getComputedStyle(input).visibility !== 'hidden';}
    function scan(root, preview = false) {
        const result = [], seen = new Set();
        // Include already loaded variants in the shared stock budget. Prefer the
        // visible desktop/mobile field when a row has both, and never open groups.
        const candidates = [...root.querySelectorAll('input.input-money, .price input, [class*="price___"] input, [class*="priceMobile___"] input')]
            .map(price => ({price, visible: visible(price)})).sort((a, b) => Number(b.visible) - Number(a.visible));
        for (const {price} of candidates) {
            if (price.disabled || price.readOnly || price.type === 'hidden' || price.closest(owned)) continue;
            const row = price.closest('li.clearfix, [class*="item___"], tr');
            if (!row || seen.has(row) || row.matches('.parent-group[data-group="parent"]')) continue;
            const title = row.querySelector('.name-wrap .t-overflow') || row.querySelector('[class*="desc___"] b, .name-wrap, b');
            const item = byId.get(integer(row.getAttribute('data-item-id'))) || byName.get(cleanName(title?.textContent));
            if (!item && !preview) {row.querySelector('.tba-quick')?.remove();continue;}
            seen.add(row);
            const quantity = mode() === 'add' ? [...row.querySelectorAll('.amount input, [class*="amount___"] input')].find(input =>
                !input.disabled && !input.readOnly && !/^(checkbox|radio|hidden|button|submit)$/.test(input.type) && !input.closest(owned)) : null;
            const max = integer(quantity?.max || quantity?.getAttribute('data-max'));
            const count = integer(row.querySelector('.item-amount.qty')?.textContent?.replace(/^[x×]\s*/i, ''));
            const suffix = /[x×]\s*([\d,]+)\s*$/i.exec(title?.textContent || '');
            const choice = mode() === 'add' ? [...row.querySelectorAll('input[type=checkbox],input[type=radio]')].find(input => !input.disabled && !input.closest(owned)) : null;
            if (item && fieldItems.has(price) && fieldItems.get(price) !== item.id) {
                states.delete(price);manualPrice.delete(price);if (quantity) manualQty.delete(quantity);
                price.dataset.tbaState = 'pending';price.title = 'Bazaar Auto: Item changed. Waiting for its price.';
            }
            if (item) fieldItems.set(price, item.id);
            result.push({row, item: item || {name: title?.textContent?.trim() || 'item'}, price, quantity, choice, available: max || count || integer(suffix?.[1]) || (quantity || choice ? 1 : 0)});
        }
        return result;
    }
    function write(input, value) {
        if (!active() || !input?.isConnected || input.disabled || input.readOnly || input.value === String(value)) return;
        writing++;
        try {
            Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set.call(input, String(value));
            input.dispatchEvent(new win.Event('input', {bubbles: true}));input.dispatchEvent(new win.Event('change', {bubbles: true}));
        } finally {writing--;}
    }
    function groups() {
        const result = new Map();
        for (const row of rows) {if (!result.has(row.item.id)) result.set(row.item.id, []);result.get(row.item.id).push(row);}
        return result;
    }
    const quickRows = new WeakMap();
    function showQuick(row) {
        let control = row.row.querySelector('.tba-quick');
        let entry = control && quickRows.get(control);
        if (!row.quantity) {control?.remove();return;}
        if (!entry || entry.row.quantity !== row.quantity || entry.row.item.name !== row.item.name) {
            control?.remove();
            control = doc.createElement('span');
            control.className = 'tba-quick';
            control.innerHTML = '<label><input type="checkbox" data-role="pick"></label><button type="button" data-role="all">All</button>';
            const pick = control.querySelector('input'), all = control.querySelector('button');
            pick.setAttribute('aria-label', 'Select ' + row.item.name);
            all.setAttribute('aria-label', 'Select all available ' + row.item.name);
            all.title = 'Use all available stock within your reserve';
            entry = {row, pick, all, lastQuantity: 0, request: 0};
            quickRows.set(control, entry);
            async function choose(allStock) {
                const request = ++entry.request;
                const selected = allStock || pick.checked;
                const current = quantityOf(entry.row);
                const wanted = current || entry.lastQuantity || 1;
                if (current) entry.lastQuantity = current;
                entry.pending = false;
                if (!selected) {
                    manualQty.add(entry.row.quantity);
                    write(entry.row.quantity, '');
                    schedule();
                    return;
                }
                if (!settings.key) {
                    const trigger = settingsUI?.trigger;
                    if (trigger?.getAttribute('aria-expanded') === 'false') trigger.click();
                    pick.checked = current > 0;
                    return;
                }
                entry.pending = true;
                const loaded = await ready();
                if (request !== entry.request || !control.isConnected) return;
                entry.pending = false;
                if (!loaded || !active()) {pick.checked = quantityOf(entry.row) > 0;return;}
                const currentRows = scan(doc.getElementById('bazaarRoot'));
                const target = currentRows.find(r => r.quantity === entry.row.quantity);
                if (!target) {pick.checked = current > 0;announce('This item could not be matched to the Torn catalogue.');return;}
                const policy = rule(rules[target.item.id]);
                let limit = target.available;
                if (policy.mode === 'reserve') {
                    const remaining = currentRows.filter(r => r.item.id === target.item.id)
                        .reduce((sum, r) => sum + r.available - (r.quantity === target.quantity ? 0 : quantityOf(r)), 0);
                    limit = Math.max(0, Math.min(limit, remaining - policy.keep));
                }
                const amount = allStock ? limit : Math.min(wanted, limit);
                manualQty.add(target.quantity);
                write(target.quantity, amount || '');
                pick.checked = amount > 0;
                if (amount) entry.lastQuantity = amount;
                schedule();
            }
            control.addEventListener('click', event => event.stopPropagation());
            pick.addEventListener('change', () => void choose(false));
            all.addEventListener('click', () => void choose(true));
            (row.row.querySelector('.title-wrap') || row.row).appendChild(control);
        }
        entry.row = row;
        entry.pick.checked = entry.pending || quantityOf(row) > 0;
        entry.pick.disabled = entry.all.disabled = !settings.enabled || submitted;
    }
    function rowRule(row) {
        let controls = row.row.querySelector('.tba-rule');
        if (controls && controls.dataset.itemId !== String(row.item.id)) {controls.remove();controls = null;}
        if (!controls) {
            controls = doc.createElement('span');controls.className = 'tba-rule';
            controls.dataset.itemId = row.item.id;
            controls.innerHTML = `<select data-role="rule"><option value="manual">Choose quantity</option><option value="all">Use all (remember)</option><option value="reserve">Keep at least (remember)</option></select><label data-role="reserve">Keep <input data-role="keep" type="number" min="0" step="1" inputmode="numeric"> in stock</label>`;
            controls.querySelector('select').setAttribute('aria-label', 'Quantity rule for ' + row.item.name);
            controls.querySelector('input').setAttribute('aria-label', 'Minimum stock for ' + row.item.name);
            controls.querySelector('select').disabled = !row.quantity;
            if (!row.quantity) controls.title = 'Select this variant using Torn’s own control.';
            function changed() {
                const select = controls.querySelector('select'), input = controls.querySelector('input');
                const keep = Number(input.value || 0);
                if (input.validity.badInput || !Number.isSafeInteger(keep) || keep < 0) {input.setCustomValidity('Enter a whole number of 0 or more.');input.reportValidity();return;}
                input.setCustomValidity('');
                const previous = rules[row.item.id];
                if (select.value === 'manual') delete rules[row.item.id];else rules[row.item.id] = {mode: select.value, keep};
                try {win.localStorage.setItem(RULES, JSON.stringify(rules));}
                catch {if (previous) rules[row.item.id] = previous;else delete rules[row.item.id];announce('This browser could not save the stock rule.');return;}
                for (const sibling of groups().get(row.item.id) || []) if (sibling.quantity) manualQty.delete(sibling.quantity);
                schedule();
            }
            controls.querySelector('select').addEventListener('change', changed);controls.querySelector('input').addEventListener('change', changed);
            (row.row.querySelector('.title-wrap') || row.row).appendChild(controls);
        }
        const saved = rule(rules[row.item.id]), select = controls.querySelector('select'), input = controls.querySelector('input');
        if (doc.activeElement !== select && select.value !== saved.mode) select.value = saved.mode;
        if (doc.activeElement !== input && input.value !== String(saved.keep)) input.value = saved.keep;
        controls.querySelector('[data-role=reserve]').hidden = saved.mode !== 'reserve';
    }
    function quantities() {
        for (const [id, group] of groups()) {
            const policy = rule(rules[id]);
            const plan = allocate(group.map(row => ({available: row.available, quantity: quantityOf(row), manual: !row.quantity || manualQty.has(row.quantity)})), policy);
            group.forEach((row, index) => {if (plan[index] !== null && row.quantity && doc.activeElement !== row.quantity) write(row.quantity, plan[index] || '');rowRule(row);});
        }
    }
    const eligible = row => mode() === 'manage' || quantityOf(row) > 0;
    function fill(row, price) {
        if (!active() || !eligible(row) || manualPrice.has(row.price) || doc.activeElement === row.price) return;
        write(row.price, row.price.type === 'number' ? price : price.toLocaleString('en-US'));
        states.set(row.price, {generation, done: true, price});
        row.price.dataset.tbaState = 'ready';row.price.title = 'Bazaar Auto: $' + price.toLocaleString('en-US') + ' from Weav3r';
    }
    function pump() {
        while (active() && running.size < 2 && queued.size) {
            const [id, job] = queued.entries().next().value;queued.delete(id);running.set(id, job);
            api.market(id).then(data => {
                if (job.generation !== generation) return;
                const price = BazaarModel.price(data, job.item, settings.ownId, settings);
                prices.set(id, price);
            }).catch(error => {if (job.generation === generation && active()) errors.set(id, error.message);})
                .finally(() => {if (running.get(id) === job) running.delete(id);schedule();});
        }
    }
    function priceRows() {
        queued = new Map();
        const ordered = [...rows].sort((a, b) => Number(manualQty.has(b.quantity)) - Number(manualQty.has(a.quantity)));
        for (const row of ordered) {
            if (!eligible(row)) {
                if (row.price.dataset.tbaState && !manualPrice.has(row.price)) row.price.removeAttribute('title');
                delete row.price.dataset.tbaState;
                states.delete(row.price);
                continue;
            }
            if (manualPrice.has(row.price)) {
                row.price.dataset.tbaState = 'manual';
                row.price.title = 'Bazaar Auto: Your manual price.';
                continue;
            }
            const previous = states.get(row.price);
            if (previous?.generation === generation && previous.done && number(row.price) === previous.price) continue;
            if (prices.has(row.item.id)) {fill(row, prices.get(row.item.id));continue;}
            if (errors.has(row.item.id)) {row.price.dataset.tbaState = 'error';row.price.title = errors.get(row.item.id);continue;}
            row.price.dataset.tbaState = 'pending';
            if (!running.has(row.item.id)) queued.set(row.item.id, {generation, item: row.item});
        }
        pump();
    }
    function progress() {
        const selected = rows.filter(eligible), failed = selected.filter(row => errors.has(row.item.id) && !manualPrice.has(row.price));
        const filled = selected.filter(row => number(row.price) > 0 && (manualPrice.has(row.price) || states.get(row.price)?.generation === generation && states.get(row.price)?.done));
        const count = mode() === 'add' ? selected.length : rows.length;
        const prefix = count + (count === 1 ? ' row ' : ' rows ') + (mode() === 'add' ? 'selected' : 'loaded');
        const readyText = filled.length + (filled.length === 1 ? ' price ready' : ' prices ready');
        const detail = failed.length ? ' · ' + failed.length + (failed.length === 1 ? ' needs' : ' need') + ' a manual price: ' + errors.get(failed[0].item.id)
            : queued.size || running.size ? ' · fetching prices…' : '';
        announce(prefix + ' · ' + readyText + detail);
    }
    async function tick() {
        const root = win.location.pathname === '/bazaar.php' ? doc.querySelector('#bazaarRoot') : null;
        if (root) mountSettings(root);
        else if (settingsUI) {
            settingsUI.trigger.remove(); settingsUI.drawer.remove(); settingsUI = null;
        }
        void overview(root);
        if (!root || !mode()) {doc.getElementById('tba-panel')?.remove();return;}
        if (route !== win.location.href) {route = win.location.href;reset(true);rows = [];}
        const panel = mount(root);
        const isAdd = mode() === 'add';
        if (!isAdd) root.querySelectorAll('.tba-quick, .tba-rule').forEach(el => el.remove());
        else if (!catalogue || !settings.ownId || !active()) scan(root, !catalogue).forEach(showQuick);
        text(panel.querySelector('[data-role=help]'), mode() === 'add' ? 'Tick an item for one unit, edit its quantity, or choose All. Selected items are priced automatically.' : 'Prices fill in automatically for loaded items. You can edit any price. Review your changes before pressing Save changes.');
        if (!settings.enabled) {announce('Automatic pricing is off.');return;}
        if (submitted) {announce('Submitted to Torn. Check the confirmation and receipt.');return;}
        if (!settings.key) {announce('Save your Torn API key in Settings to get started.');return;}
        if (!active()) {announce('Interact with the Bazaar page to start or resume pricing.');return;}
        if (!await ready() || !active()) return;
        rows = scan(root);
        if (isAdd) {quantities();rows.forEach(showQuick);}
        priceRows();progress();
    }
    function userEvent(event) {
        if (!event.isTrusted || !foreground()) return;
        lastInteraction = Date.now();
        if (event.type === 'input' && !writing && !event.target.closest(owned)) {
            // Capture edits immediately, including before the catalogue has loaded.
            if (event.target.matches('input.input-money, .price input, [class*="price___"] input, [class*="priceMobile___"] input')) {
                manualPrice.add(event.target);event.target.dataset.tbaState = 'manual';event.target.title = 'Bazaar Auto: Your manual price.';
            }
            if (event.target.matches('.amount input, [class*="amount___"] input')) manualQty.add(event.target);
            for (const row of rows) {
                if (row.price === event.target) manualPrice.add(row.price);
                if (row.quantity === event.target) manualQty.add(row.quantity);
            }
        }
        schedule();
    }
    for (const name of ['pointerdown', 'keydown', 'input', 'click', 'wheel', 'touchstart']) doc.addEventListener(name, userEvent, {capture: true, passive: true});
    function guard(event) {
        if (!settings.enabled || !settings.key || !active() || !mode()) return;
        const button = event.type === 'submit' ? null : event.target.closest('button,input[type=submit],input[type=button]');
        if (event.type !== 'submit' && (!button || button.closest(owned) || !/^(add to (?:your )?bazaar|save changes)$/i.test((button.textContent || button.value || '').trim()))) return;
        if (event.type === 'submit' && !event.target.closest('#bazaarRoot')) return;
        if (!catalogue || !settings.ownId) {
            event.preventDefault();event.stopImmediatePropagation();announce(bootError || 'Waiting for the item catalogue and your player ID before checking prices and stock rules.');return;
        }
        const root = doc.getElementById('bazaarRoot');rows = scan(root);
        let error = '';
        if (mode() === 'add') {
            for (const [id, group] of groups()) {
                const policy = rule(rules[id]), count = group.reduce((sum, row) => sum + quantityOf(row), 0);
                if (policy.mode === 'reserve' && count > Math.max(0, group.reduce((sum, row) => sum + row.available, 0) - policy.keep)) error = 'The quantity of ' + group[0].item.name + ' exceeds your stock reserve.';
                if (group.some(row => row.quantity && number(row.quantity) > row.available)) error = 'A quantity exceeds the available stock.';
                if (group.some(row => row.quantity && row.quantity.value !== '' && (!/^[\d,\s]+$/.test(row.quantity.value) || !Number.isSafeInteger(Number(row.quantity.value.replace(/[,\s]/g, '')))))) error = 'Enter quantities as whole numbers of 0 or more.';
            }
        }
        if (!error && rows.some(row => eligible(row) && (!number(row.price) || row.price.dataset.tbaState === 'pending' && !manualPrice.has(row.price)))) error = 'Wait for prices for the selected items or enter them yourself.';
        if (error) {event.preventDefault();event.stopImmediatePropagation();announce(error);return;}
        submitted = true;generation++;queued.clear();announce('Submitted to Torn. Check the confirmation and receipt.');
    }
    doc.addEventListener('click', guard, true);doc.addEventListener('submit', guard, true);
    win.addEventListener('resize', schedule);
    win.addEventListener('hashchange', () => {route = '';queued.clear();schedule();});
    doc.addEventListener('visibilitychange', schedule);win.addEventListener('focus', schedule);win.addEventListener('blur', schedule);
    const observer = new win.MutationObserver(records => {
        if (!foreground()) return;
        if (records.some(record => {
            const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
            if (target?.closest(owned)) return false;
            const nodes = [...record.addedNodes, ...record.removedNodes];
            return !nodes.length || nodes.some(node => node.nodeType === 1 && !node.matches(owned));
        })) schedule();
    });
    observer.observe(doc.body, {subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'max', 'disabled', 'readonly']});
    win.setInterval(() => {if (foreground() && !active()) schedule();}, 10000);
    schedule();
}

const style = document.createElement('style');style.textContent = "#tba-panel, #tba-panel *, .tba-rule, .tba-rule * { box-sizing:border-box; }\n#tba-panel { width:100%; margin:8px 0; padding:10px 12px; border:1px solid #454a50; border-radius:7px; background:#262a2f; color:#e5e8ec; font:12px/1.45 Arial,sans-serif; }\n#tba-panel .tba-top { display:flex; flex-wrap:wrap; align-items:center; gap:8px 16px; }\n#tba-panel strong { color:#d8e9f5; font-size:14px; } #tba-panel small { color:#9faab4; font-size:10px; }\n#tba-panel label { display:inline-flex; gap:6px; align-items:center; }\n#tba-panel button, #tba-settings button, .tba-quick button {\n    appearance:none; padding:5px 11px; min-height:30px; border:1px solid #536767; border-radius:8px;\n    background:#293938; color:#e4f2ee; box-shadow:none; text-shadow:none; cursor:pointer; font:600 12px/1.2 Arial,sans-serif;\n}\n#tba-settings [data-action=save-key] { background:#a1dbca; color:#142922; border-color:#a1dbca; }\n#tba-panel p { margin:6px 0 0; overflow-wrap:anywhere; }\n#tba-panel .tba-help { color:#aab3bc; font-size:11px; }\n#tba-settings { position:fixed; z-index:2147483000; inset:80px auto auto 16px; margin:0; padding:0; width:min(460px,calc(100vw - 32px)); max-height:80vh; max-height:80dvh; display:flex; flex-direction:column; color-scheme:dark; background:#151c25; color:#eef4fb; border:1px solid #43546a; border-radius:14px; box-shadow:0 14px 40px #0008; font:13px/1.45 Arial,sans-serif; }\n#tba-settings header { display:flex; align-items:center; justify-content:space-between; padding:12px 16px; border-bottom:1px solid #344150; }\n#tba-settings h2 { margin:0; color:#fff; font:bold 20px/1.3 Arial,sans-serif; }\n#tba-settings button { min-height:34px; }\n#tba-settings [data-action=close-settings] { width:36px; padding:0; font-size:20px; }\n#tba-settings .tba-settings-body { overflow:auto; overscroll-behavior:contain; padding:12px 14px; }\n#tba-settings details { margin:0 0 8px; padding:10px 12px; border:1px solid #344150; border-radius:8px; background:#1b2634; }\n#tba-settings summary { color:#eef4fb; font-weight:bold; cursor:pointer; }\n#tba-settings .tba-key-label { display:grid; gap:5px; margin:10px 0; }\n#tba-settings input[type=password] { width:100%; min-width:0; padding:8px; background:#101720; color:white; border:1px solid #50637b; border-radius:6px; }\n#tba-settings p { margin-top:10px; color:#b5c4d7; }\n#tba-settings .tba-option { display:flex; align-items:center; gap:8px; min-height:40px; }\n@media(max-width:759px) {\n    #tba-settings { inset:auto 0 0; width:100%; max-height:78dvh; border-radius:14px 14px 0 0; padding-bottom:env(safe-area-inset-bottom); }\n    #tba-settings input[type=password] { font-size:16px; }\n}\n#tba-panel input[type=checkbox], #tba-settings input[type=checkbox], .tba-quick input[type=checkbox] {\n    appearance:none; box-sizing:border-box; display:inline-grid; place-content:center; flex:none;\n    width:18px; height:18px; margin:0; border:1.5px solid #859795; border-radius:5px; background:#192325; cursor:pointer;\n}\n:is(#tba-panel, #tba-settings, .tba-quick) input[type=checkbox]:checked { background:#a1dbca; border-color:#a1dbca; }\n:is(#tba-panel, #tba-settings, .tba-quick) input[type=checkbox]:checked::after {\n    content:\"\"; width:8px; height:4px; border:solid #142922; border-width:0 0 2px 2px; transform:translateY(-1px) rotate(-45deg);\n}\n@media (forced-colors:active) {\n    :is(#tba-panel, #tba-settings, .tba-quick) input[type=checkbox] { appearance:auto; }\n    :is(#tba-panel, #tba-settings, .tba-quick) input[type=checkbox]::after { display:none; }\n}\n.tba-rule { display:inline-flex; align-items:center; flex-wrap:wrap; gap:5px; margin:3px 0 3px 8px; color:#c7cdd3; font:11px/1.4 Arial,sans-serif; vertical-align:middle; }\n.tba-rule label { display:inline-flex; align-items:center; gap:4px; }\n.tba-rule select, .tba-rule input { min-height:25px; max-width:100%; padding:3px 5px; border:1px solid #526061; border-radius:7px; background:#222d30; color-scheme:dark; color:#eceef1; font:11px Arial,sans-serif; }\n.tba-rule select { max-width:155px; } .tba-rule input { width:65px; }\n.tba-rule [hidden] { display:none!important; }\ninput[data-tba-state=ready] { outline:1px solid #72a88a; outline-offset:1px; }\ninput[data-tba-state=error] { outline:1px solid #d5a65d; outline-offset:1px; }\n#tba-settings-button:focus-visible, #tba-panel :focus-visible, #tba-settings :focus-visible, .tba-quick :focus-visible, .tba-rule :focus-visible { outline:2px solid #9cc7e5; outline-offset:2px; }\n@media(max-width:480px) { #tba-panel { padding:8px; } #tba-panel .tba-top { gap:7px 10px; } .tba-rule { margin-left:4px; } }\n.tba-quick { display:inline-flex; align-items:center; gap:3px; margin-inline:4px; vertical-align:middle; }\n.tba-quick label, .tba-quick button { display:inline-flex; align-items:center; justify-content:center; min-width:28px; min-height:28px; cursor:pointer; }\n.tba-quick button { min-width:36px; padding:3px 8px; }\n@media (hover:hover) {\n    :is(#tba-panel, #tba-settings, .tba-quick) button:hover, #tba-settings-button:hover { border-color:#a1dbca; }\n}\n@media (pointer:coarse) {\n    .tba-quick label, .tba-quick button, #tba-panel button, #tba-panel label { min-height:36px; }\n}\n#bazaarRoot:not(.tba-show-rules) .tba-rule, #tba-panel [hidden] { display:none!important; }\n\n#tba-overview {box-sizing:border-box;width:100%;margin:8px 0;padding:10px 12px;border:1px solid #454a50;border-radius:7px;background:#262a2f;color:#e5e8ec;font:13px/1.45 Arial,sans-serif;}\n#tba-overview strong {color:#d8e9f5;font-size:15px;}\n#tba-overview p {margin:3px 0 0;}\n\n#tba-settings-button { display:inline-grid; place-items:center; box-sizing:border-box; width:32px; height:32px; flex:none; padding:0; border:1px solid #536173; border-radius:6px; background:#262e39; color:#e4edf7; cursor:pointer; font:20px/1 Arial,sans-serif; }\n#tba-settings-button.tba-floating { position:fixed; right:12px; bottom:max(8px,env(safe-area-inset-bottom)); width:42px; height:42px; z-index:2147482999; }\n#tba-settings[hidden] { display:none; }\n#tba-settings, #tba-settings * { box-sizing:border-box; }\n\n#tba-settings .tba-pref { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:10px; }\n#tba-settings .tba-pref input { width:7em; max-width:40%; padding:6px; border:1px solid #536767; border-radius:7px; background:#192325; color:#e4f2ee; }\n[data-tba-outlier=\"Above market\"] [data-testid=\"name\"]::after { content:\"Above market\"; color:#edbd80; }\n[data-tba-outlier=\"Below market\"] [data-testid=\"name\"]::after { content:\"Below market\"; color:#9edacb; }\n[data-tba-outlier] [data-testid=\"name\"]::after { display:inline-block; margin-inline-start:5px; font:600 10px/1.2 Arial,sans-serif; }\n";document.head.appendChild(style);
startBazaarAuto(window, document);
})();
