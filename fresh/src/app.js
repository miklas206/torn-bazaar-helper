function startBazaarAuto(win, doc) {
    'use strict';
    if (doc.getElementById('tba-installed')) return;
    const marker = doc.createElement('meta');marker.id = 'tba-installed';doc.head.appendChild(marker);
    const CONFIG = 'tba_settings_v1', RULES = 'tba_stock_rules_v1', CATALOG = 'tba_catalogue_v1';
    const {integer, cleanName, rule, allocate} = BazaarModel;
    const read = (key, fallback) => {try {return JSON.parse(win.localStorage.getItem(key)) || fallback;} catch {return fallback;}};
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
    let rules = read(RULES, {});if (typeof rules !== 'object' || Array.isArray(rules)) rules = {};
    let catalogue = null, byName = new Map(), byId = new Map(), boot = null, bootToken = null, bootError = '';
    let route = '', generation = 0, submitted = false, lastInteraction = 0, scheduled = false, writing = 0;
    let rows = [], states = new WeakMap(), fieldItems = new WeakMap(), manualQty = new WeakSet(), manualPrice = new WeakSet();
    const prices = new Map(), errors = new Map(), running = new Map();let queued = new Map();
    const owned = '#tba-panel, .tba-rule';
    const mode = () => /^#\/?(add|manage)(?:[/?&]|$)/i.exec(win.location.hash)?.[1]?.toLowerCase() || '';
    const foreground = () => !doc.hidden && doc.visibilityState === 'visible' && doc.hasFocus();
    const active = () => settings.enabled && !submitted && !!mode() && foreground() && lastInteraction > 0 && Date.now() - lastInteraction < 60000;
    const api = createBazaarApi({active, key: () => settings.key});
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
    function mount(root) {
        let panel = doc.getElementById('tba-panel');
        if (panel) return panel;
        panel = doc.createElement('section');panel.id = 'tba-panel';panel.setAttribute('aria-label', 'Bazaar Auto');
        panel.innerHTML = `<div class="tba-top"><strong>Bazaar Auto <small>8.0</small></strong><label><input name="enabled" type="checkbox"> Automatisk pris</label><button type="button" data-action="refresh">Opdater priser</button><details><summary>Indstillinger</summary><div class="tba-settings"><label>Torn API-nøgle<input name="key" type="password" autocomplete="off" spellcheck="false" aria-label="Torn API-nøgle"></label><button type="button" data-action="save-key">Gem nøgle</button><p>Pris: $1 under billigste anden Bazaar-sælger på Weav3r, mindst butikkens salgspris. Nøglen sendes kun til Torn API.</p></div></details></div><p data-role="status" role="status" aria-live="polite"></p><p class="tba-help" data-role="help"></p>`;
        panel.querySelector('[name=enabled]').checked = settings.enabled;
        panel.querySelector('[name=key]').value = settings.key;
        panel.querySelector('details').open = !settings.key;
        panel.querySelector('[name=enabled]').addEventListener('change', event => {
            settings.enabled = event.target.checked;
            try {saveSettings();reset();schedule();} catch {announce('Indstillingen kunne ikke gemmes i denne browser.');}
        });
        panel.querySelector('[data-action=save-key]').addEventListener('click', () => {
            const key = panel.querySelector('[name=key]').value.trim();
            if (!key) {announce('Indsæt en Torn API-nøgle.');return;}
            settings = {...settings, key, ownId: 0};boot = null;bootError = '';reset();api.clear();
            try {saveSettings();panel.querySelector('details').open = false;schedule();}
            catch {announce('Nøglen kunne ikke gemmes. Kontrollér scriptets lageradgang.');}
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
        if (!byId.size) throw Error('Torn API returnerede ingen vareoplysninger.');
        catalogue = items;
    }
    async function ready() {
        if (catalogue && settings.ownId) return true;
        if (bootError) return false;
        if (boot) return boot;
        const key = settings.key, epoch = generation, token = Symbol();bootToken = token;
        boot = (async () => {
            try {
                announce('Henter vareoplysninger fra Torn API…');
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
                    if (!id) throw Error('Torn API returnerede ingen spiller-ID. Kontrollér nøglens adgang til profile.');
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
    function scan(root) {
        const result = [], seen = new Set();
        // Include already loaded variants in the shared stock budget. Prefer the
        // visible desktop/mobile field when a row has both, and never open groups.
        const candidates = [...root.querySelectorAll('input.input-money, .price input, [class*="price___"] input, [class*="priceMobile___"] input')]
            .map(price => ({price, visible: visible(price)})).sort((a, b) => Number(b.visible) - Number(a.visible));
        for (const {price} of candidates) {
            if (price.disabled || price.readOnly || price.type === 'hidden' || price.closest(owned)) continue;
            const row = price.closest('li.clearfix, [class*="item___"], tr');
            if (!row || seen.has(row) || row.matches('.parent-group[data-group="parent"]')) continue;
            const title = row.querySelector('.name-wrap .t-overflow, [class*="desc___"] b, .name-wrap, b');
            const item = byId.get(integer(row.getAttribute('data-item-id'))) || byName.get(cleanName(title?.textContent));
            if (!item) continue;
            seen.add(row);
            const quantity = mode() === 'add' ? [...row.querySelectorAll('.amount input, [class*="amount___"] input')].find(input =>
                !input.disabled && !input.readOnly && !/^(checkbox|radio|hidden|button|submit)$/.test(input.type) && !input.closest(owned)) : null;
            const max = integer(quantity?.max || quantity?.getAttribute('data-max'));
            const count = integer(row.querySelector('.item-amount.qty')?.textContent?.replace(/^[x×]\s*/i, ''));
            const suffix = /[x×]\s*([\d,]+)\s*$/i.exec(title?.textContent || '');
            const choice = mode() === 'add' ? [...row.querySelectorAll('input[type=checkbox],input[type=radio]')].find(input => !input.disabled && !input.closest(owned)) : null;
            if (fieldItems.has(price) && fieldItems.get(price) !== item.id) {
                states.delete(price);manualPrice.delete(price);if (quantity) manualQty.delete(quantity);
                price.dataset.tbaState = 'pending';price.title = 'Bazaar Auto: varen er ændret; venter på dens pris.';
            }
            fieldItems.set(price, item.id);
            result.push({row, item, price, quantity, choice, available: max || count || integer(suffix?.[1]) || (quantity || choice ? 1 : 0)});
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
    function rowRule(row) {
        let controls = row.row.querySelector('.tba-rule');
        if (controls && controls.dataset.itemId !== String(row.item.id)) {controls.remove();controls = null;}
        if (!controls) {
            controls = doc.createElement('span');controls.className = 'tba-rule';
            controls.dataset.itemId = row.item.id;
            controls.innerHTML = `<select data-role="rule"><option value="manual">Vælg antal</option><option value="all">Alle — husk</option><option value="reserve">Behold mindst — husk</option></select><label data-role="reserve">Behold <input data-role="keep" type="number" min="0" step="1" inputmode="numeric"> stk.</label>`;
            controls.querySelector('select').setAttribute('aria-label', 'Antalsregel for ' + row.item.name);
            controls.querySelector('input').setAttribute('aria-label', 'Minimum på lager af ' + row.item.name);
            controls.querySelector('select').disabled = !row.quantity;
            if (!row.quantity) controls.title = 'Denne variant skal vælges med Torns egen kontrol.';
            function changed() {
                const select = controls.querySelector('select'), input = controls.querySelector('input');
                const keep = Number(input.value || 0);
                if (input.validity.badInput || !Number.isSafeInteger(keep) || keep < 0) {input.setCustomValidity('Angiv et helt antal på mindst 0.');input.reportValidity();return;}
                input.setCustomValidity('');
                const previous = rules[row.item.id];
                if (select.value === 'manual') delete rules[row.item.id];else rules[row.item.id] = {mode: select.value, keep};
                try {win.localStorage.setItem(RULES, JSON.stringify(rules));}
                catch {if (previous) rules[row.item.id] = previous;else delete rules[row.item.id];announce('Lagerreglen kunne ikke gemmes i denne browser.');return;}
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
        row.price.dataset.tbaState = 'ready';row.price.title = 'Bazaar Auto: $' + price.toLocaleString('en-US') + ' fra Weav3r';
    }
    function pump() {
        while (active() && running.size < 2 && queued.size) {
            const [id, job] = queued.entries().next().value;queued.delete(id);running.set(id, job);
            api.market(id).then(data => {
                if (job.generation !== generation) return;
                const price = BazaarModel.price(data, job.item, settings.ownId);
                prices.set(id, price);
            }).catch(error => {if (job.generation === generation && active()) errors.set(id, error.message);})
                .finally(() => {if (running.get(id) === job) running.delete(id);schedule();});
        }
    }
    function priceRows() {
        queued = new Map();
        const ordered = [...rows].sort((a, b) => Number(manualQty.has(b.quantity)) - Number(manualQty.has(a.quantity)));
        for (const row of ordered) {
            if (!eligible(row)) {delete row.price.dataset.tbaState;continue;}
            if (manualPrice.has(row.price)) {row.price.dataset.tbaState = 'manual';continue;}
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
        const prefix = mode() === 'add' ? `${selected.length} rækker valgt` : `${rows.length} indlæste rækker`;
        announce(`${prefix} · ${filled.length} priser klar${failed.length ? ' · ' + failed.length + ' kræver en manuel pris: ' + errors.get(failed[0].item.id) : queued.size || running.size ? ' · henter priser…' : ''}`);
    }
    async function tick() {
        const root = doc.querySelector('#bazaarRoot');
        if (!root || !mode()) {doc.getElementById('tba-panel')?.remove();return;}
        if (route !== win.location.href) {route = win.location.href;reset(true);rows = [];}
        const panel = mount(root);
        text(panel.querySelector('[data-role=help]'), mode() === 'add' ? 'Vælg antal i Torns felt. “Alle” og “Behold mindst” huskes pr. vare. Kontrollér, og tryk Add to Bazaar i Torn.' : 'Priser udfyldes automatisk i indlæste felter. Egne prisrettelser bevares. Kontrollér, og tryk Save changes i Torn.');
        if (!settings.enabled) {announce('Automatisk prissætning er slået fra.');return;}
        if (submitted) {announce('Afleveret til Torn. Kontrollér bekræftelse og kvittering.');return;}
        if (!settings.key) {announce('Gem din Torn API-nøgle i Indstillinger for at starte.');return;}
        if (!active()) {announce('Brug Bazaar-siden for at starte eller fortsætte prissætningen.');return;}
        if (!await ready() || !active()) return;
        rows = scan(root);
        if (mode() === 'add') quantities();else root.querySelectorAll('.tba-rule').forEach(el => el.remove());
        priceRows();progress();
    }
    function userEvent(event) {
        if (!event.isTrusted || !foreground()) return;
        lastInteraction = Date.now();
        if (event.type === 'input' && !writing && !event.target.closest(owned)) {
            // Capture edits immediately, including before the catalogue has loaded.
            if (event.target.matches('input.input-money, .price input, [class*="price___"] input, [class*="priceMobile___"] input')) {
                manualPrice.add(event.target);event.target.dataset.tbaState = 'manual';event.target.title = 'Bazaar Auto: din egen pris.';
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
            event.preventDefault();event.stopImmediatePropagation();announce(bootError || 'Venter på vareoplysninger og spiller-ID, så priser og lagerregler kan kontrolleres.');return;
        }
        const root = doc.getElementById('bazaarRoot');rows = scan(root);
        let error = '';
        if (mode() === 'add') {
            for (const [id, group] of groups()) {
                const policy = rule(rules[id]), count = group.reduce((sum, row) => sum + quantityOf(row), 0);
                if (policy.mode === 'reserve' && count > Math.max(0, group.reduce((sum, row) => sum + row.available, 0) - policy.keep)) error = 'Antallet af ' + group[0].item.name + ' overskrider din lagerreserve.';
                if (group.some(row => row.quantity && number(row.quantity) > row.available)) error = 'Et antal overstiger den indlæste beholdning.';
                if (group.some(row => row.quantity && row.quantity.value !== '' && (!/^[\d,\s]+$/.test(row.quantity.value) || !Number.isSafeInteger(Number(row.quantity.value.replace(/[,\s]/g, '')))))) error = 'Angiv hele, positive antal eller 0.';
            }
        }
        if (!error && rows.some(row => eligible(row) && (!number(row.price) || row.price.dataset.tbaState === 'pending' && !manualPrice.has(row.price)))) error = 'Vent på de valgte varers priser, eller indtast priserne selv.';
        if (error) {event.preventDefault();event.stopImmediatePropagation();announce(error);return;}
        submitted = true;generation++;queued.clear();announce('Afleveret til Torn. Kontrollér bekræftelse og kvittering.');
    }
    doc.addEventListener('click', guard, true);doc.addEventListener('submit', guard, true);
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
