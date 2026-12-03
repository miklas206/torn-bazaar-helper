// Torn virtualizes the shop grid. Only the unfiltered API inventory is a full total.
function createBazaarOverview(win, doc, {api, key, active}) {
    const format = new Intl.NumberFormat('en-US');
    let panel, snapshot, failure, loading = false;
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
            return {price: BazaarModel.integer(price?.firstChild?.nodeValue),
                quantity: BazaarModel.integer(row.querySelector('[data-testid="amount-value"]')?.textContent),
                deviation: direction ? direction * percent : percent === 0 ? 0 : NaN};
        });
    }

    function render(root) {
        const items = snapshot || loadedItems(root);
        let value = 0n, over = 0, under = 0, compared = 0, missing = 0;
        for (const item of items) {
            if (!Number.isSafeInteger(item.price) || item.price <= 0 || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) { missing++; continue; }
            value += BigInt(item.price) * BigInt(item.quantity);
            const delta = snapshot ? item.market_price > 0 ? (item.price - item.market_price) * 100 / item.market_price : NaN : item.deviation;
            if (!Number.isFinite(delta)) continue;
            compared++;
            if (delta > 5) over++;
            if (delta < -5) under++;
        }
        const total = snapshot && !missing;
        const title = total ? 'Bazaar value at your prices' : snapshot ? 'Subtotal for priced stock' : 'Loaded stock subtotal';
        const headline = title + ' · $' + format.format(value);
        let note = compared ? over > compared / 2 ? 'Most listings are above market.' : under > compared / 2 ? 'Most listings are below market.' :
            compared - under - over > compared / 2 ? 'Most listings are near market.' : 'Pricing is mixed.' : '';
        if (compared) note += ' ' + over + ' above · ' + under + ' below · ' + (compared - over - under) + ' within 5% of Torn market value.';
        else note = snapshot && !items.length ? 'Your bazaar is empty.' : 'No market comparisons available.';
        if (items.length > compared) note += ' ' + (items.length - compared) + ' unassessed.';
        if (!snapshot) note += ' ' + (failure || (!key() ? 'Save a Bazaar-enabled API key in Settings for the full total.' : loading ? 'Loading full inventory…' : 'Interact with the page to load the full inventory.'));
        for (const [el, str] of [[panel.querySelector('strong'), headline], [panel.querySelector('p'), note]]) {
            if (el.textContent !== str) el.textContent = str;
        }
    }

    return async function overview(root) {
        if (!ownerShop(root)) {
            panel?.remove(); panel = null; snapshot = null; failure = ''; loading = false;
            return;
        }
        if (!panel?.isConnected) {
            panel = doc.createElement('section'); panel.id = 'tba-overview';
            panel.innerHTML = '<strong></strong><button type="button">Refresh value</button><p></p>';
            panel.querySelector('button').addEventListener('click', () => {
                if (loading) return;
                snapshot = null; failure = ''; api.clearBazaar(); void overview(root);
            });
            const search = root.querySelector('[data-testid="search-bar"]');
            if (search) search.before(panel); else root.prepend(panel);
        }
        render(root);
        if (snapshot || failure || loading || !key() || !active()) return;
        loading = true;
        const target = panel;
        try {
            const data = await api.bazaar();
            if (target !== panel || !ownerShop(root)) return;
            if (!Array.isArray(data?.bazaar?.items) || data._metadata?.links?.next) throw Error();
            snapshot = data.bazaar.items;
        } catch {
            if (target === panel) failure = 'Full inventory unavailable. Check your key’s Bazaar access and refresh to retry.';
        } finally {
            if (target === panel) { loading = false; if (ownerShop(root)) render(root); }
        }
    };
}
