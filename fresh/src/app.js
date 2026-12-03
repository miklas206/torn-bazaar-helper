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
