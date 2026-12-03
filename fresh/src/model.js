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
