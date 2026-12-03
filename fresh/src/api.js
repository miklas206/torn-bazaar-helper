/* Only these two public API services can be requested. No Torn page requests. */
function createBazaarApi({active, overviewActive = active, key, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))}) {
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
    function request(url, allowed = active) {
        const parsed = new URL(url), official = parsed.hostname === 'api.torn.com';
        if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password ||
            !(official && (/^\/(torn|user)\/$/.test(parsed.pathname) || parsed.pathname === '/v2/user/bazaar') ||
              parsed.hostname === 'weav3r.dev' && /^\/api\/marketplace\/\d+$/.test(parsed.pathname) && !parsed.search))
            return Promise.reject(Error('This address is not a supported pricing API.'));
        const credential = official ? parsed.searchParams.get('key') : '';
        const budget = parsed.hostname + ':' + credential;
        if (rejected.has(credential)) return Promise.reject(Error('Torn rejected the API key. Save a new key in Settings.'));
        const hit = cached.get(url);
        if (hit && now() < hit.until) return Promise.resolve(hit.data);
        if (pending.has(url)) return pending.get(url);
        const task = (queues.get(budget) || Promise.resolve()).then(async () => {
            if (!allowed()) throw Error('Pricing is paused. Interact with the Bazaar page to resume.');
            if (rejected.has(credential)) throw Error('Torn rejected the API key. Save a new key.');
            if (now() < (cooling.get(budget) || 0)) throw Error('API rate limit reached. Wait one minute and select Refresh prices.');
            const wait = Math.max(0, (sent.get(budget) ?? -Infinity) + (official ? 2100 : 1100) - now());
            if (wait) await sleep(wait);
            if (!allowed()) throw Error('Pricing is paused. Interact with the Bazaar page to resume.');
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
    const bazaarUrl = () => 'https://api.torn.com/v2/user/bazaar?cat=All&key=' + encodeURIComponent(key()) + '&comment=BazaarAuto';
    return {bazaar: () => request(bazaarUrl(), overviewActive), clearBazaar: () => cached.delete(bazaarUrl()),
        items: () => torn('torn', 'items'), profile: () => torn('user', 'profile'),
        market: id => request('https://weav3r.dev/api/marketplace/' + BazaarModel.integer(id)),
        clear: () => cached.clear()};
}
