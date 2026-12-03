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
