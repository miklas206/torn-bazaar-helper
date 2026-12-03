// ==UserScript==
// @name         Questionably Legal Bazaar Helper PC & PDA
// @namespace    SlightlyLegal.Torn.Bazaar
// @version      5.1.0
// @description  PC/PDA Bazaar helper with dynamic own-XID detection so it ignores the current user's own Bazaar listings without changing SlightlyLegal donation links.
// @author       Miklas
// @license      MIT
// @contributionURL https://www.torn.com/profiles.php?XID=4254205
// @match        https://www.torn.com/bazaar.php*
// @require      https://ajax.googleapis.com/ajax/libs/jquery/3.3.1/jquery.min.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      api.torn.com
// @connect      weav3r.dev
// @run-at       document-idle
// @downloadURL https://update.greasyfork.org/scripts/580791/Questionably%20Legal%20Bazaar%20Helper%20PC%20%20PDA.user.js
// @updateURL https://update.greasyfork.org/scripts/580791/Questionably%20Legal%20Bazaar%20Helper%20PC%20%20PDA.meta.js
// ==/UserScript==

(function () {
    "use strict";

    // Real PDA/mobile branch only. PC stays PC even if the browser window is narrow.
    const QLBH_IS_PDA = (
        typeof window.PDA_httpGet === "function" ||
        /TornPDA|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "")
    );
    // Torn-side safety boundary: local DOM/form preparation and API lookups are allowed.
    // The helper must never submit Add/Save, purchase, or make a non-API Torn request.
    const QLBH_STRICT_ONE_ACTION_MODE = false;

    function qlbhPageIsActivelyViewed() {
        return document.visibilityState !== "hidden" && !document.hidden;
    }

    // Donation links intentionally stay pointed at SlightlyLegal.
    // Own-listing filtering is dynamic per user and is stored from their API profile lookup.
    const QLBH_DONATION_USER_ID = 4254205;
    const QLBH_OWN_USER_ID_KEY = "qlbh_current_user_id_v1";

    function qlbhGetOwnUserId() {
        const id = Number(localStorage.getItem(QLBH_OWN_USER_ID_KEY) || 0);
        return Number.isFinite(id) && id > 0 ? id : 0;
    }

    function qlbhSetOwnUserId(id) {
        const n = Number(id || 0);
        if (Number.isFinite(n) && n > 0) {
            localStorage.setItem(QLBH_OWN_USER_ID_KEY, String(n));
        }
    }

    function qlbhExtractUserIdFromProfile(data) {
        return (
            data?.player_id ||
            data?.user_id ||
            data?.id ||
            data?.profile?.player_id ||
            data?.profile?.user_id ||
            data?.profile?.id ||
            0
        );
    }

    function qlbhIsOwnBazaarListingUser(userId) {
        const ownId = qlbhGetOwnUserId();
        return !!ownId && !!userId && String(userId) === String(ownId);
    }

    const QLBH_SMART = (() => {
        const DATA_KEY = "qlbh_smart_pricing_v1";
        const MAX_HISTORY = 20;
        let data = load();
        let activeSession = null;
        let lastUndo = [];

        function load() {
            try {
                const parsed = JSON.parse(localStorage.getItem(DATA_KEY) || "{}");
                return {
                    items: parsed.items && typeof parsed.items === "object" ? parsed.items : {},
                    history: parsed.history && typeof parsed.history === "object" ? parsed.history : {}
                };
            } catch {
                return { items: {}, history: {} };
            }
        }

        function save() {
            try {
                localStorage.setItem(DATA_KEY, JSON.stringify(data));
            } catch (error) {
                console.warn("[QLBH Smart] save failed", error);
            }
        }

        function key(item) {
            return String(item?.id || item?.name || "unknown").toLowerCase();
        }

        function getItem(item) {
            const itemKey = key(item);
            data.items[itemKey] ||= {};
            return data.items[itemKey];
        }

        function updateItem(item, patch) {
            const current = getItem(item);
            Object.assign(current, patch || {});
            Object.keys(current).forEach(name => {
                if (current[name] === "" || current[name] === null || current[name] === undefined) delete current[name];
            });
            save();
            return current;
        }

        function rememberPrice(item, price) {
            const numericPrice = Number(price || 0);
            if (!numericPrice) return;
            const itemKey = key(item);
            const list = data.history[itemKey] ||= [];
            const previous = list[list.length - 1];
            if (!previous || previous.price !== numericPrice || Date.now() - previous.at > 60000) {
                list.push({ price: numericPrice, at: Date.now() });
                if (list.length > MAX_HISTORY) list.splice(0, list.length - MAX_HISTORY);
                save();
            }
        }

        function trend(item, currentPrice) {
            const list = data.history[key(item)] || [];
            const previous = [...list].reverse().find(entry => Number(entry.price) !== Number(currentPrice));
            if (!previous || !currentPrice) return { direction: "flat", amount: 0, percent: 0, previous: null };
            const amount = Number(currentPrice) - Number(previous.price);
            return {
                direction: amount > 0 ? "up" : amount < 0 ? "down" : "flat",
                amount,
                percent: previous.price ? amount / previous.price * 100 : 0,
                previous
            };
        }

        function depth(listings, basePrice) {
            const valid = (listings || []).filter(entry => Number(entry?.price) > 0);
            const base = Number(basePrice || valid[0]?.price || 0);
            const countWithin = pct => valid
                .filter(entry => Number(entry.price) <= base * (1 + pct / 100))
                .reduce((sum, entry) => sum + Math.max(1, Number(entry.amount || 1)), 0);
            const nextLevel = valid.find(entry => Number(entry.price) > base * 1.05);
            const within1 = countWithin(1);
            const within3 = countWithin(3);
            const within5 = countWithin(5);
            return {
                within1,
                within3,
                within5,
                nextLevel: Number(nextLevel?.price || 0),
                label: within3 < 10 ? "Thin" : within3 < 50 ? "Normal" : "Deep"
            };
        }

        function listingForQuantity(listings, quantity) {
            const wanted = Math.max(1, Number(quantity || 1));
            let accumulated = 0;
            for (const listing of listings || []) {
                accumulated += Math.max(1, Number(listing.amount || 1));
                if (accumulated >= wanted) return listing;
            }
            return (listings || []).at(-1) || null;
        }

        function inferCategory(item) {
            const value = String(item?.type || item?.category || item?.name || "").toLowerCase();
            if (/drug|xanax|vicodin|ecstasy|lsd|opium|ketamine|cannabis/.test(value)) return "drugs";
            if (/plush|flower/.test(value)) return "sets";
            if (/energy|can|drink/.test(value)) return "cans";
            if (/weapon|armor|armour|gun|rifle|melee/.test(value)) return "equipment";
            if (/collectible/.test(value)) return "collectibles";
            return "general";
        }

        function profile(item) {
            const meta = getItem(item);
            const name = meta.categoryProfile || inferCategory(item);
            const profiles = {
                drugs: { marginType: "absolute", marginValue: -1 },
                sets: { marginType: "absolute", marginValue: -1 },
                cans: { marginType: "percentage", marginValue: -0.5 },
                equipment: { marginType: "percentage", marginValue: 1 },
                collectibles: { marginType: "percentage", marginValue: 2 },
                general: null
            };
            return { name, rule: profiles[name] || null };
        }

        function applyMargin(price, marginType, marginValue) {
            const base = Number(price || 0);
            if (!base) return 0;
            return marginType === "percentage"
                ? Math.round(base * (1 + Number(marginValue || 0) / 100))
                : Math.round(base + Number(marginValue || 0));
        }

        function enrichPrice(item, listings, currentPrice, quantity, defaults = {}) {
            const meta = getItem(item);
            const category = profile(item);
            let price = Number(currentPrice || 0);
            let quantityBase = null;
            const useCategoryRule = !!meta.categoryProfile && meta.categoryProfile !== "general" && !meta.disableCategoryProfile;
            const marginType = meta.marginType || (useCategoryRule ? category.rule?.marginType : defaults.marginType);
            const marginValue = meta.marginValue ?? (useCategoryRule ? category.rule?.marginValue : defaults.marginValue);

            if (meta.quantityPricing !== false && Number(quantity || 0) > 1) {
                quantityBase = listingForQuantity(listings, quantity);
            }

            const pricingBase = Number(quantityBase?.price || listings?.[0]?.price || 0);
            if (pricingBase && marginType && marginValue !== undefined) {
                price = applyMargin(pricingBase, marginType, marginValue);
            }

            if (Number(meta.minPrice || 0) > price) price = Number(meta.minPrice);
            rememberPrice(item, price);

            const itemTrend = trend(item, price);
            const marketDepth = depth(listings, listings?.[0]?.price || price);
            const cost = Number(meta.cost || 0);
            const profitEach = cost ? price - cost : 0;
            const target = Number(meta.targetPrice || 0);

            return {
                price,
                meta,
                trend: itemTrend,
                depth: marketDepth,
                category: category.name,
                quantityBase,
                profitEach,
                profitTotal: profitEach * Math.max(1, Number(quantity || 1)),
                roi: cost ? profitEach / cost * 100 : 0,
                targetHit: !!target && price >= target
            };
        }

        function beginSession(label) {
            activeSession = { label: label || "Quick price set", startedAt: Date.now(), rows: [], warnings: 0, failures: 0 };
        }

        function recordChange(input, itemName, oldValue, newValue, warningCount = 0) {
            if (!activeSession || !input) return;
            activeSession.rows.push({ input, itemName, oldValue, newValue });
            activeSession.warnings += Number(warningCount || 0);
        }

        function fail() {
            if (activeSession) activeSession.failures++;
        }

        function finishSession() {
            if (!activeSession) return null;
            activeSession.finishedAt = Date.now();
            lastUndo = activeSession.rows.slice();
            const result = activeSession;
            activeSession = null;
            return result;
        }

        function undo() {
            let restored = 0;
            lastUndo.forEach(row => {
                if (!row.input || !document.body.contains(row.input)) return;
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
                if (setter) setter.call(row.input, row.oldValue ?? "");
                else row.input.value = row.oldValue ?? "";
                row.input.dispatchEvent(new Event("input", { bubbles: true }));
                row.input.dispatchEvent(new Event("change", { bubbles: true }));
                restored++;
            });
            lastUndo = [];
            return restored;
        }

        function summaryText(session) {
            if (!session) return "No pricing session recorded.";
            const oldTotal = session.rows.reduce((sum, row) => sum + Number(String(row.oldValue || 0).replace(/[^0-9.-]/g, "")), 0);
            const newTotal = session.rows.reduce((sum, row) => sum + Number(String(row.newValue || 0).replace(/[^0-9.-]/g, "")), 0);
            return [
                `${session.rows.length} prices changed`,
                `${session.warnings} warnings`,
                `${session.failures} failed/skipped`,
                `Price difference: $${Math.round(newTotal - oldTotal).toLocaleString("en-US")}`,
                "Use Undo before saving Torn's form if you want to restore the previous prices."
            ].join("\n");
        }

        function favorites() {
            return new Set(Object.entries(data.items).filter(([, value]) => value.favorite).map(([itemKey]) => itemKey));
        }

        return {
            key, getItem, updateItem, rememberPrice, trend, depth, listingForQuantity,
            inferCategory, profile, enrichPrice, beginSession, recordChange, fail,
            finishSession, undo, summaryText, favorites
        };
    })();

    const QLBH_SMART_UI = {
        escape(value) {
            return String(value ?? "")
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")
                .replace(/"/g, "&quot;");
        },

        money(value) {
            return "$" + Math.round(Number(value || 0)).toLocaleString("en-US");
        },

        render(item, suggestion, quantity = 1) {
            const smart = suggestion?.smart || QLBH_SMART.enrichPrice(item, [], suggestion?.price || 0, quantity);
            const meta = smart.meta || {};
            const trendIcon = smart.trend.direction === "up" ? "▲" : smart.trend.direction === "down" ? "▼" : "•";
            const trendClass = smart.trend.direction === "up" ? "up" : smart.trend.direction === "down" ? "down" : "flat";
            const trendText = smart.trend.previous
                ? `${trendIcon} ${Math.abs(smart.trend.percent).toFixed(1)}% (${this.money(Math.abs(smart.trend.amount))})`
                : "• First observation";
            const profitText = meta.cost
                ? `${this.money(smart.profitEach)} each · ${this.money(smart.profitTotal)} total · ${smart.roi.toFixed(1)}% ROI`
                : "Add purchase price to calculate profit";

            return `
                <section class="qlbh-smart-panel" data-item-key="${this.escape(QLBH_SMART.key(item))}">
                    <div class="qlbh-smart-head">
                        <div><b>Smart Pricing</b><small>Local analytics and item rules</small></div>
                        <button class="qlbh-smart-favorite${meta.favorite ? " active" : ""}" type="button" title="Favorite item">${meta.favorite ? "★" : "☆"}</button>
                    </div>
                    <div class="qlbh-smart-stats">
                        <div><span>Trend</span><b class="qlbh-trend-${trendClass}">${trendText}</b></div>
                        <div><span>Market depth</span><b>${smart.depth.label} · ${smart.depth.within3} within 3%</b></div>
                        <div><span>Quantity</span><b>${Number(quantity || 1).toLocaleString("en-US")}${smart.quantityBase ? ` · level ${this.money(smart.quantityBase.price)}` : ""}</b></div>
                        <div><span>Profit</span><b>${profitText}</b></div>
                    </div>
                    ${smart.targetHit ? '<div class="qlbh-smart-target-hit">Target price reached</div>' : ""}
                    <div class="qlbh-smart-fields">
                        <label>Purchase price<input class="qlbh-smart-cost" type="number" min="0" value="${this.escape(meta.cost || "")}" placeholder="Cost each"></label>
                        <label>Minimum price<input class="qlbh-smart-min" type="number" min="0" value="${this.escape(meta.minPrice || "")}" placeholder="No minimum"></label>
                        <label>Watch target<input class="qlbh-smart-target" type="number" min="0" value="${this.escape(meta.targetPrice || "")}" placeholder="Notify at price"></label>
                        <label>Category profile
                            <select class="qlbh-smart-category">
                                ${["", "drugs", "sets", "cans", "equipment", "collectibles", "general"].map(name =>
                                    `<option value="${name}"${String(meta.categoryProfile || "") === name ? " selected" : ""}>${name || `Auto (${smart.category})`}</option>`
                                ).join("")}
                            </select>
                        </label>
                        <label>Item margin
                            <select class="qlbh-smart-margin-type">
                                <option value=""${!meta.marginType ? " selected" : ""}>Use profile</option>
                                <option value="absolute"${meta.marginType === "absolute" ? " selected" : ""}>Absolute $</option>
                                <option value="percentage"${meta.marginType === "percentage" ? " selected" : ""}>Percentage %</option>
                            </select>
                        </label>
                        <label>Margin value<input class="qlbh-smart-margin" type="number" step="0.1" value="${this.escape(meta.marginValue ?? "")}" placeholder="Profile default"></label>
                    </div>
                    <label class="qlbh-smart-check"><input class="qlbh-smart-quantity" type="checkbox"${meta.quantityPricing !== false ? " checked" : ""}> Price by quantity / market depth</label>
                    <div class="qlbh-smart-actions">
                        <button class="qlbh-smart-save" type="button">Save item rules</button>
                        <button class="qlbh-smart-clear" type="button">Clear rules</button>
                    </div>
                </section>
            `;
        },

        bind(root, item, onSaved) {
            const panel = root?.querySelector?.(".qlbh-smart-panel");
            if (!panel) return;

            panel.querySelector(".qlbh-smart-favorite")?.addEventListener("click", event => {
                const current = QLBH_SMART.getItem(item);
                const nextFavorite = !current.favorite;
                QLBH_SMART.updateItem(item, { favorite: nextFavorite });
                event.currentTarget.classList.toggle("active", nextFavorite);
                event.currentTarget.textContent = nextFavorite ? "★" : "☆";
            });

            panel.querySelector(".qlbh-smart-save")?.addEventListener("click", () => {
                const value = selector => panel.querySelector(selector)?.value ?? "";
                QLBH_SMART.updateItem(item, {
                    cost: Number(value(".qlbh-smart-cost")) || "",
                    minPrice: Number(value(".qlbh-smart-min")) || "",
                    targetPrice: Number(value(".qlbh-smart-target")) || "",
                    categoryProfile: value(".qlbh-smart-category"),
                    marginType: value(".qlbh-smart-margin-type"),
                    marginValue: value(".qlbh-smart-margin") === "" ? "" : Number(value(".qlbh-smart-margin")),
                    quantityPricing: !!panel.querySelector(".qlbh-smart-quantity")?.checked
                });
                panel.querySelector(".qlbh-smart-save").textContent = "Saved ✓";
                setTimeout(() => {
                    const button = panel.querySelector(".qlbh-smart-save");
                    if (button) button.textContent = "Save item rules";
                }, 1400);
                if (typeof onSaved === "function") onSaved();
            });

            panel.querySelector(".qlbh-smart-clear")?.addEventListener("click", () => {
                QLBH_SMART.updateItem(item, {
                    cost: "", minPrice: "", targetPrice: "", categoryProfile: "",
                    marginType: "", marginValue: "", quantityPricing: true
                });
                panel.querySelectorAll('input[type="number"]').forEach(input => { input.value = ""; });
                panel.querySelector(".qlbh-smart-category").value = "";
                panel.querySelector(".qlbh-smart-margin-type").value = "";
            });
        }
    };

    if (QLBH_IS_PDA) {
        (function () {
    "use strict";
 
    const STORE_KEY = "qlbh_pda_settings_v6";
    const ITEMS_KEY = "qlbh_pda_items_v6";
    const LAST_FETCH_KEY = "qlbh_pda_last_fetch_v6";
    const SHEET_POS_KEY = "qlbh_pda_sheet_pos_v1";
    const SHEET_HEIGHT_KEY = "qlbh_pda_sheet_height_v1";
 
    const DEFAULTS = {
        apiKey: "",
        marginValue: -1,
        marginType: "absolute",
        source: "bazaar",
        priceChoice: "firstsafe",
        scamGapPercent: 15,
        popupPriceCount: 3,
        showPopup: true,
        blackFriday: false,
        blackFridayPrice: 1,
        clampMarketValue: false,
        neverBelowStore: true,
        autoFetchEnabled: true,
        autoFetchSeconds: 10
    };
 
    let settings = loadSettings();
    let itemDb = loadItemsDb();
    let busy = false;
    let activeSheetInfo = null;
    let activeSheetResizeObserver = null;
    const committedAddRows = new WeakSet();
    const committingAddRows = new WeakSet();
 
    let autoExpandedRows = new WeakSet();
    let lastHashSeen = location.hash;
    let addExpandQueued = false;
    let addExpandRunning = false;
 
    function log(...args) {
        console.log("[QLBH PDA]", ...args);
    }
 
    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function withTimeout(promise, ms, label = "Request") {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                reject(new Error(label + " timed out"));
            }, Math.max(1000, Number(ms) || 8000));

            Promise.resolve(promise)
                .then(value => {
                    clearTimeout(timer);
                    resolve(value);
                })
                .catch(error => {
                    clearTimeout(timer);
                    reject(error);
                });
        });
    }
 
    function isAddPage() {
        return location.hash.includes("add");
    }
 
    function isManagePage() {
        return location.hash.includes("manage");
    }
 
    function isWorkPage() {
        return isAddPage() || isManagePage();
    }
 
    function money(n) {
        if (n === null || n === undefined || isNaN(n)) return "-";
        return "$" + Number(n).toLocaleString("en-US");
    }
 
    function cleanNumber(value) {
        if (value === null || value === undefined) return 0;
        return Number(String(value).replace(/[,$\s]/g, "")) || 0;
    }
 
    function gmGet(key, fallback) {
        try {
            if (typeof GM_getValue === "function") return GM_getValue(key, fallback);
        } catch (e) {
            log("GM_getValue failed", e);
        }
 
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch {
            return fallback;
        }
    }
 
    function gmSet(key, value) {
        try {
            if (typeof GM_setValue === "function") {
                GM_setValue(key, value);
                return;
            }
        } catch (e) {
            log("GM_setValue failed", e);
        }
 
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch (e) {
            log("localStorage failed", e);
        }
    }
 
    function loadSettings() {
        return Object.assign({}, DEFAULTS, gmGet(STORE_KEY, {}));
    }
 
    function saveSettings() {
        gmSet(STORE_KEY, settings);
        updateTopButtons();
    }

    function getPdaPortableSettings() {
        const copy = Object.assign({}, settings);
        delete copy.apiKey;
        copy.source = copy.source === "best" ? "bestsafe" : copy.source;
        return {
            format: "QLBH-settings",
            version: 1,
            exportedAt: new Date().toISOString(),
            settings: copy
        };
    }

    function exportPdaSettings() {
        prompt("Copy this Bazaar Helper backup. The API key is intentionally excluded:", JSON.stringify(getPdaPortableSettings()));
    }

    function importPdaSettings() {
        const raw = prompt("Paste a Bazaar Helper settings backup:");
        if (!raw) return false;

        try {
            const parsed = JSON.parse(raw);
            if (parsed?.format !== "QLBH-settings" || !parsed.settings || typeof parsed.settings !== "object") {
                throw new Error("Not a QLBH settings backup");
            }

            const existingApiKey = settings.apiKey;
            const incoming = Object.assign({}, parsed.settings);
            incoming.source = incoming.source || incoming.primarySource || "bazaar";
            if (incoming.source === "bestsafe") incoming.source = "best";
            delete incoming.primarySource;
            delete incoming.apiKey;
            settings = Object.assign({}, DEFAULTS, settings, incoming, { apiKey: existingApiKey });
            saveSettings();
            alert("Settings imported. Your existing API key was kept.");
            return true;
        } catch (error) {
            alert("Import failed: " + error.message);
            return false;
        }
    }

    function showPdaDiagnostics() {
        const report = {
            script: "Questionably Legal Bazaar Helper",
            version: "5.1.0",
            branch: "PDA",
            url: location.href,
            userAgent: navigator.userAgent,
            ownUserIdDetected: !!qlbhGetOwnUserId(),
            cachedItems: Object.keys(itemDb || {}).length,
            lastItemFetch: lastFetchText(),
            settings: getPdaPortableSettings().settings
        };
        prompt("Copy this diagnostics report (API key excluded):", JSON.stringify(report, null, 2));
    }

    function applyPdaPricingProfile(profile) {
        const profiles = {
            fast: { source: "best", priceChoice: "firstsafe", marginType: "percentage", marginValue: -1.5, scamGapPercent: 15 },
            balanced: { source: "bazaar", priceChoice: "firstsafe", marginType: "absolute", marginValue: -1, scamGapPercent: 15 },
            profit: { source: "bazaar", priceChoice: "second", marginType: "absolute", marginValue: -1, scamGapPercent: 15 }
        };
        const selected = profiles[profile];
        if (!selected) return;
        $("#qlbh-pda-source").val(selected.source);
        $("#qlbh-pda-price-choice").val(selected.priceChoice);
        $("#qlbh-pda-margin-type").val(selected.marginType);
        $("#qlbh-pda-margin").val(selected.marginValue);
        $("#qlbh-pda-scam-gap").val(selected.scamGapPercent).trigger("change");
    }
 
    function loadItemsDb() {
        return gmGet(ITEMS_KEY, {});
    }
 
    function saveItemsDb(db) {
        itemDb = db || {};
        gmSet(ITEMS_KEY, itemDb);
        localStorage.setItem(LAST_FETCH_KEY, String(Date.now()));
    }
 
    function lastFetchText() {
        const ts = Number(localStorage.getItem(LAST_FETCH_KEY) || 0);
        return ts ? new Date(ts).toLocaleTimeString() : "never";
    }
 
    function setStatus(text) {
        $("#qlbh-pda-status").text(text);
    }
 
    function getPriceColor(price, marketValue) {
        if (!price || !marketValue) return "";
 
        const ratio = price / marketValue;
 
        if (ratio < 0.90) return "#ff6961";
        if (ratio < 0.98) return "#ffb347";
        if (ratio <= 1.05) return "#77dd77";
 
        return "#aec6cf";
    }
 
    function priceColorStyle(price, marketValue) {
        const color = getPriceColor(price, marketValue);
        return color ? `style="color:${color} !important;"` : "";
    }
 
    async function requestJson(url, headers = {}) {
        function parse(text) {
            if (typeof text !== "string") return text;
 
            try {
                return JSON.parse(text);
            } catch (e) {
                log("Bad JSON:", text);
                throw e;
            }
        }
 
        if (typeof GM_xmlhttpRequest === "function") {
            return new Promise((resolve, reject) => {
                GM_xmlhttpRequest({
                    method: "GET",
                    url,
                    headers,
                    onload: r => {
                        try {
                            resolve(parse(r.responseText));
                        } catch (e) {
                            reject(e);
                        }
                    },
                    onerror: reject
                });
            });
        }
 
        if (typeof window.PDA_httpGet === "function") {
            const r = await window.PDA_httpGet(url, headers);
 
            if (typeof r === "string") return parse(r);
            if (r && typeof r.responseText === "string") return parse(r.responseText);
            if (r && typeof r.body === "string") return parse(r.body);
 
            return r;
        }
 
        const r = await fetch(url, { method: "GET", headers });
        return parse(await r.text());
    }
 
    function setReactInputValue(input, value) {
        if (!input) return;
 
        const previousValue = input.value;
        input.value = value;
 
        const tracker = input._valueTracker;
        if (tracker) tracker.setValue(previousValue);
 
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("keyup", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
    }
 
    function applyMargin(basePrice) {
        const base = Number(basePrice);
        if (!base || isNaN(base)) return 0;
 
        if (settings.marginType === "percentage") {
            return Math.round(base * (1 + Number(settings.marginValue) / 100));
        }
 
        return Math.round(base + Number(settings.marginValue));
    }
 
    async function askForApiKey() {
        const key = prompt(
            "Questionably Legal Bazaar Helper\n\nPaste your Torn Public API key.\n\nThe key and returned Torn data are stored only in this browser. The key is sent only to api.torn.com and is never sent to Weav3r. Public item IDs are sent to Weav3r for Bazaar price results.\n\nWeav3r terms: https://weav3r.dev/terms-of-service\nPrivacy: https://weav3r.dev/privacy-policy",
            settings.apiKey || ""
        );
 
        if (!key || !key.trim()) {
            alert("No API key saved.");
            return false;
        }
 
        settings.apiKey = key.trim();
        saveSettings();
 
        await fetchTornItems(false);
        return true;
    }
 
    async function ensureApiKey() {
        if (settings.apiKey && settings.apiKey.trim()) return true;
        return await askForApiKey();
    }
 
    async function fetchTornItems(showAlert, options = {}) {
        const silent = options.silent === true;

        if (!settings.apiKey || !settings.apiKey.trim()) {
            if (showAlert && !silent) alert("Missing API key.");
            return false;
        }
 
        if (!silent) setStatus("Fetching values...");
 
        try {
            const url = `https://api.torn.com/torn/?selections=items&key=${encodeURIComponent(settings.apiKey.trim())}&comment=QLBH_PDA`;
            const data = await requestJson(url);
 
            if (data.error) {
                alert("Torn API error: " + data.error.error);
                setStatus("Fetch failed");
                return false;
            }
 
            const items = {};
 
            Object.entries(data.items || {}).forEach(([id, item]) => {
                if (!item.tradeable) return;
 
                items[id] = {
                    id: Number(id),
                    name: item.name,
                    market_value: Number(item.market_value || 0),
                    sell_price: Number(item.sell_price || item.value || 0)
                };
            });
 
            saveItemsDb(items);
            if (!silent) setStatus("Fetch: " + lastFetchText());
 
            if (showAlert && !silent) alert("Item values fetched: " + Object.keys(items).length);
            return true;
        } catch (e) {
            console.error(e);
            if (!silent) setStatus("Fetch failed");
            if (showAlert && !silent) alert("Fetch failed: " + e.message);
            return false;
        }
    }
 
    function cleanItemName(name) {
        return String(name || "")
            .replace(/^\s*x\d+\s+/i, "")
            .replace(/\s+x\d+\s*$/i, "")
            .trim();
    }
 
    function getItemByName(name) {
        if (!itemDb || !Object.keys(itemDb).length) itemDb = loadItemsDb();
 
        const clean = cleanItemName(name);
 
        const exact = Object.values(itemDb).find(x => x.name === clean);
        if (exact) return exact;
 
        const lower = clean.toLowerCase();
        return Object.values(itemDb).find(x => String(x.name || "").toLowerCase() === lower) || null;
    }
 
    async function ensurePdaOwnUserId() {
        if (qlbhGetOwnUserId()) return true;
        if (!settings.apiKey || !settings.apiKey.trim()) return false;

        try {
            const url = `https://api.torn.com/user/?selections=profile&key=${encodeURIComponent(settings.apiKey.trim())}&comment=QLBH_PDA`;
            const data = await requestJson(url);

            if (data && !data.error) {
                qlbhSetOwnUserId(qlbhExtractUserIdFromProfile(data));
            }
        } catch (e) {
            log("Own XID fetch failed", e);
        }

        return !!qlbhGetOwnUserId();
    }

    async function ensureItemsDb() {
        if (!await ensureApiKey()) return false;
        await ensurePdaOwnUserId();
        if (itemDb && Object.keys(itemDb).length) return true;
        return await fetchTornItems(false);
    }
 
    async function fetchItemMarket(itemId) {
        if (!settings.apiKey || !settings.apiKey.trim()) throw new Error("Missing API key");
 
        const url = `https://api.torn.com/v2/market/${itemId}/itemmarket?comment=QLBH_PDA`;
        const data = await requestJson(url, {
            Authorization: "ApiKey " + settings.apiKey.trim()
        });
 
        if (data.error) throw new Error("Torn API error: " + data.error.error);
 
        return (data.itemmarket?.listings || [])
            .map(x => ({
                price: Number(x.price),
                amount: Number(x.amount || x.quantity || 1),
                source: "itemmarket"
            }))
            .filter(x => x.price > 0)
            .sort((a, b) => a.price - b.price);
    }
 
    async function fetchBazaar(itemId) {
        await ensurePdaOwnUserId();

        const url = `https://weav3r.dev/api/marketplace/${itemId}`;
        const data = await requestJson(url);
 
        return (data.listings || [])
            .map(x => ({
                price: Number(x.price),
                amount: Number(x.amount || x.quantity || 1),
                userId:
                    x.user_id ||
                    x.userId ||
                    x.seller_id ||
                    x.sellerId ||
                    x.player_id ||
                    x.playerId ||
                    x.user?.id ||
                    x.user?.user_id ||
                    null,
                source: "bazaar"
            }))
            .filter(x => x.price > 0)
            .filter(x => !qlbhIsOwnBazaarListingUser(x.userId))
            .sort((a, b) => a.price - b.price);
    }
 
    function isPdaSuspiciousListing(listings, index = 0) {
        if (!listings || listings.length < 2) return false;

        const current = listings[index];
        const next = listings[index + 1];
        if (!current || !next || !current.price || !next.price) return false;

        const gapPercent = Math.max(5, Math.min(60, Number(settings.scamGapPercent || 15)));
        return Number(next.price) > Number(current.price) * (1 + gapPercent / 100);
    }

    function choosePdaListing(listings) {
        if (!listings || !listings.length) {
            return { listing: null, warning: "No listing found" };
        }

        const choice = settings.priceChoice || "firstsafe";

        if (choice === "cheapest") {
            return { listing: listings[0], warning: null };
        }

        if (choice === "second") {
            return { listing: listings[Math.min(1, listings.length - 1)], warning: listings.length > 1 ? null : "Only one listing found" };
        }

        if (choice === "third") {
            return { listing: listings[Math.min(2, listings.length - 1)], warning: listings.length > 2 ? null : "Fewer than three listings found" };
        }

        const safeIndex = listings.findIndex((_, index) => !isPdaSuspiciousListing(listings, index));
        const index = safeIndex >= 0 ? safeIndex : 0;

        return {
            listing: listings[index],
            warning: index > 0 ? "Suspicious low/scam price skipped. First safe listing was used." : null
        };
    }

    function choosePrice(item, itemMarket, bazaar) {
        let sourceListings = bazaar;
 
        if (settings.source === "itemmarket") {
            sourceListings = itemMarket;
        } else if (settings.source === "best") {
            const bzChoice = choosePdaListing(bazaar);
            const imChoice = choosePdaListing(itemMarket);
            const bz = bzChoice?.listing?.price || Infinity;
            const im = imChoice?.listing?.price || Infinity;
            sourceListings = bz <= im ? bazaar : itemMarket;
        }
 
        const choice = choosePdaListing(sourceListings);
        const listing = choice.listing;
 
        if (!listing) {
            return {
                price: null,
                basePrice: null,
                source: "-",
                warning: choice.warning || "No listing found"
            };
        }
 
        let price = applyMargin(listing.price);
        let warning = choice.warning || null;
 
        if (settings.blackFriday) {
            price = Math.max(1, Number(settings.blackFridayPrice || 1));
        }

        if (settings.clampMarketValue && item.market_value && price < item.market_value) {
            price = item.market_value;
            warning = warning || "Suggested price was below Market Value and was clamped.";
        }
 
        if (settings.neverBelowStore && item.sell_price && price < item.sell_price) {
            price = item.sell_price;
            warning = warning || "Suggested price was below store sell price and was clamped.";
        }
 
        return {
            price,
            basePrice: listing.price,
            source: listing.source,
            warning
        };
    }
 
    function getItemMarketLink(itemId) {
        return `https://www.torn.com/page.php?sid=ItemMarket#/market/view=search&itemID=${itemId}`;
    }
 
    function getBazaarUserLink(userId) {
        return `https://www.torn.com/bazaar.php?userId=${userId}#/`;
    }
 
    function escapeHtml(text) {
        return String(text || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }
 
    function isAddModeInfo(info) {
        return !!(info && info.mode === "add");
    }
 
    function isDisabledOrUnavailableElement(el) {
        if (!el) return true;
 
        const $el = $(el);
        const cls = String($el.attr("class") || "").toLowerCase();
        const ariaDisabled = String($el.attr("aria-disabled") || "").toLowerCase();
 
        return (
            el.disabled ||
            $el.prop("disabled") ||
            $el.attr("disabled") !== undefined ||
            ariaDisabled === "true" ||
            cls.includes("disabled") ||
            cls.includes("unavailable") ||
            cls.includes("locked")
        );
    }
 
    function elementTextAround(el) {
        if (!el) return "";
 
        const $el = $(el);
        const $variant = $el.closest(
            "li, tr, [class*='variant'], [class*='option'], [class*='row'], [class*='itemRow'], [class*='item-row']"
        );
 
        const text = $variant.length ? $variant.text() : $el.parent().text();
 
        return String(text || "").toLowerCase();
    }
 
    function isBadVariantElement(el) {
        const text = elementTextAround(el);
 
        return (
            text.includes("equipped") ||
            text.includes("untradeable") ||
            text.includes("untradable") ||
            text.includes("not tradeable") ||
            text.includes("not tradable") ||
            text.includes("cannot be traded") ||
            text.includes("can't be traded")
        );
    }
 
    function filterGoodChoices($items) {
        return $items.filter(function () {
            return !isDisabledOrUnavailableElement(this) && !isBadVariantElement(this);
        });
    }
 
    function rowHasChoiceControls(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return false;
 
        const $row = info.row;
 
        return $row.find(
            "input[type='checkbox'], div.amount.choice-container, .choice-container, [class*='choice']"
        ).length > 0;
    }
 
    function getDisplayedItemCount(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return 0;
 
        const text = String(info.row.text() || "");
        const matches = [...text.matchAll(/x\s*([\d,]+)/gi)];
 
        if (!matches.length) return 0;
 
        return Math.max(...matches.map(m => cleanNumber(m[1])));
    }
 
    function rowSaysEquipped(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return false;
 
        const text = String(info.row.text() || "").toLowerCase();
        return text.includes("equipped");
    }
 
    function shouldAutoExpandAddRow(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return false;
 
        const text = String(info.row.text() || "").toLowerCase();
        const variantCount = getAddVariantCount(info);
        const displayedCount = getDisplayedItemCount(info);
 
        if (rowHasChoiceControls(info)) {
            return (
                variantCount >= 2 ||
                text.includes("show") ||
                text.includes("more") ||
                text.includes("expand") ||
                /\+\s*\d+/.test(text)
            );
        }
 
        if (rowSaysEquipped(info) && displayedCount >= 2) {
            return true;
        }
 
        return false;
    }
 
    function findUsableChoiceInput($row) {
        const $inputs = $row.find("div.amount.choice-container input, input[type='checkbox']").filter(function () {
            return !isDisabledOrUnavailableElement(this);
        });
 
        const $visibleGood = filterGoodChoices($inputs.filter(":visible")).first();
        if ($visibleGood.length) return $visibleGood;
 
        const $good = filterGoodChoices($inputs).first();
        if ($good.length) return $good;
 
        return $inputs.first();
    }
 
    function findAllUsableChoiceInputs($row) {
        return filterGoodChoices($row.find("div.amount.choice-container input, input[type='checkbox']"));
    }
 
    function findUsableChoiceContainer($row) {
        const $choices = $row.find("div.amount.choice-container, .choice-container, [class*='choice']").filter(function () {
            return !isDisabledOrUnavailableElement(this);
        });
 
        const $visibleGood = filterGoodChoices($choices.filter(":visible")).first();
        if ($visibleGood.length) return $visibleGood;
 
        const $good = filterGoodChoices($choices).first();
        if ($good.length) return $good;
 
        return $choices.first();
    }
 
    function findAllUsableChoiceContainers($row) {
        return filterGoodChoices($row.find("div.amount.choice-container, .choice-container, [class*='choice']"));
    }
 
    function getAddVariantCount(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return 0;
 
        const $row = info.row;
 
        const checkboxCount = $row.find("input[type='checkbox']").length;
        const choiceCount = $row.find("div.amount.choice-container, .choice-container").length;
 
        let qty = 0;
 
        if (checkboxCount || choiceCount || rowSaysEquipped(info)) {
            qty = getDisplayedItemCount(info);
        }
 
        return Math.max(checkboxCount, choiceCount, qty || 0);
    }
 
    function getVisibleChoiceCount($row) {
        const a = $row.find("input[type='checkbox']:visible").length;
        const b = $row.find("div.amount.choice-container:visible, .choice-container:visible").length;
 
        return Math.max(a, b);
    }
 
    function rowAlreadyLooksExpanded(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return false;
 
        const total = getAddVariantCount(info);
        const visible = getVisibleChoiceCount(info.row);
 
        return total >= 2 && visible >= 2;
    }
 
    function rowSaysExpandableOrMultiple(info) {
        return shouldAutoExpandAddRow(info);
    }
 
    function hasUsableAddChoice(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return false;
 
        const $row = info.row;
 
        if (info.qtyInput && !isDisabledOrUnavailableElement(info.qtyInput) && !isBadVariantElement(info.qtyInput)) {
            return true;
        }
 
        if (info.choiceInput && !isDisabledOrUnavailableElement(info.choiceInput) && !isBadVariantElement(info.choiceInput)) {
            return true;
        }
 
        if (findAllUsableChoiceInputs($row).length) return true;
        if (findAllUsableChoiceContainers($row).length) return true;
 
        return false;
    }
 
    function getExpandButtonForRow(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return $();
        if (!shouldAutoExpandAddRow(info)) return $();
 
        const $row = info.row;
 
        return $row.find("button, a, [role='button'], [aria-expanded], [class*='expand'], [class*='toggle'], [class*='arrow'], [class*='more']").filter(function () {
            const $el = $(this);
            const text = String($el.text() || $el.attr("aria-label") || $el.attr("title") || "").toLowerCase();
            const ariaExpanded = String($el.attr("aria-expanded") || "").toLowerCase();
            const cls = String($el.attr("class") || "").toLowerCase();
 
            if ($el.is("input, select, textarea, label")) return false;
            if ($el.closest(".amount, .price, [class*='amount'], [class*='price'], [class*='choice'], .qlbh-pda-rowbtn").length) return false;
 
            if (cls.includes("qlbh")) return false;
            if (cls.includes("disabled") || cls.includes("locked")) return false;
 
            const looksAlreadyOpen =
                ariaExpanded === "true" ||
                cls.includes("open") ||
                cls.includes("expanded");
 
            if (looksAlreadyOpen) return false;
 
            const looksLikeDescription =
                text.includes("description") ||
                text.includes("info") ||
                text.includes("details") ||
                cls.includes("desc") ||
                cls.includes("info");
 
            if (looksLikeDescription) return false;
 
            const looksLikeExpand =
                ariaExpanded === "false" ||
                text.includes("expand") ||
                text.includes("show") ||
                text.includes("more") ||
                text.includes("+") ||
                cls.includes("expand") ||
                cls.includes("arrow") ||
                cls.includes("toggle") ||
                cls.includes("more");
 
            return looksLikeExpand;
        }).first();
    }
 
    function snapshotAddPageInputs() {
        const checked = new WeakSet();
        const inputValues = new WeakMap();
 
        $("input").each(function () {
            const input = this;
 
            if (input.type === "checkbox") {
                if (input.checked) checked.add(input);
                return;
            }
 
            const $input = $(input);
            if ($input.closest(".amount, .price, [class*='amount'], [class*='price']").length) {
                inputValues.set(input, input.value || "");
            }
        });
 
        return {
            checked,
            inputValues
        };
    }
 
    function restoreUnexpectedAutoSelection(snapshot) {
        // Kept as a compatibility stub. Compliance mode never clicks Torn controls.
        return;
    }
 
    function tryExpandAddRow(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return false;
        if (!shouldAutoExpandAddRow(info)) return false;

        const rowEl = info.row[0];
        if (autoExpandedRows.has(rowEl) || rowAlreadyLooksExpanded(info)) return false;

        const $expandButton = getExpandButtonForRow(info);
        if (!$expandButton.length || !isSafePdaVisualExpand($expandButton)) return false;

        autoExpandedRows.add(rowEl);
        $expandButton[0].click();
        return true;
    }
 
    function queueDelayedAutoExpand() {
        return;
    }
 
    async function waitForAddRowsToSettle() {
        let lastCount = -1;
        let stableTicks = 0;
        const start = Date.now();
 
        while (Date.now() - start < 4500) {
            if (!isAddPage()) return;
 
            const count = getVisibleRows()
                .map($row => getAddRowInfo($row))
                .filter(info =>
                    info &&
                    info.mode === "add" &&
                    info.priceInput &&
                    info.itemName
                ).length;
 
            if (count > 0 && count === lastCount) {
                stableTicks++;
            } else {
                stableTicks = 0;
            }
 
            lastCount = count;
 
            if (count > 0 && stableTicks >= 2) return;
 
            await sleep(450);
        }
    }
 
    async function runDelayedAutoExpandPass() {
        if (!isAddPage()) return;
        if (addExpandRunning) return;
 
        addExpandRunning = true;
 
        try {
            await waitForAddRowsToSettle();
 
            const rows = getVisibleRows()
                .map($row => getRowInfo($row))
                .filter(info =>
                    info &&
                    info.mode === "add" &&
                    info.row &&
                    info.row.length &&
                    info.priceInput &&
                    info.itemName
                );
 
            for (const info of rows) {
                if (!isAddPage()) break;
 
                const freshInfo = getRowInfo(info.row);
                if (!freshInfo || freshInfo.mode !== "add") continue;
 
                if (!shouldAutoExpandAddRow(freshInfo)) continue;
                if (rowAlreadyLooksExpanded(freshInfo)) continue;
 
                tryExpandAddRow(freshInfo);
 
                await sleep(700);
            }
        } finally {
            addExpandRunning = false;
        }
    }
 
    function clearAddChoiceForInfo(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return;

        const $checked = info.row.find("input[type='checkbox']:checked").filter(function () {
            return !$(this).hasClass("qlbh-toggle");
        }).first();

        if ($checked.length) $checked[0].click();
    }
 
    function clearQtyForInfo(info) {
        if (!isAddModeInfo(info)) return;
 
        if (info.qtyInput) {
            setReactInputValue(info.qtyInput, "");
 
            try {
                info.qtyInput.style.color = "";
            } catch {}
        }
 
        clearAddChoiceForInfo(info);
    }
 
    function clearPriceForInfo(info) {
        if (!info || !info.priceInput) return;
 
        setReactInputValue(info.priceInput, "");
 
        try {
            info.priceInput.style.color = "";
        } catch {}
    }
 
    function clearInsertedValuesForInfo(info) {
        if (!info) return;
 
        clearQtyForInfo(info);
        clearPriceForInfo(info);

        if (isAddModeInfo(info) && info.row && info.row.length) {
            try {
                committedAddRows.delete(info.row[0]);
            } catch {}
        }
    }

    function markAddInfoCommitted(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return;
        committedAddRows.add(info.row[0]);
    }

    function isAddInfoCommitted(info) {
        return !!(isAddModeInfo(info) && info.row && info.row.length && committedAddRows.has(info.row[0]));
    }

    function isAddInfoCommitting(info) {
        return !!(isAddModeInfo(info) && info.row && info.row.length && committingAddRows.has(info.row[0]));
    }

    function resetAddPreviewValues(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return;
        if (isAddInfoCommitted(info) || isAddInfoCommitting(info)) return;

        const freshInfo = getRowInfo(info.row) || info;

        if (isAddInfoCommitted(freshInfo) || isAddInfoCommitting(freshInfo)) return;

        // Preview mode must never leave Torn-ready add values behind.
        // Only the Use buttons are allowed to select choice/qty/price.
        clearQtyForInfo(freshInfo);
        clearPriceForInfo(freshInfo);

        try {
            committedAddRows.delete(freshInfo.row[0]);
        } catch {}
    }

    function scheduleAddPreviewReset(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return;

        const rowEl = info.row[0];
        const reset = () => {
            if (!document.body.contains(rowEl)) return;

            const freshInfo = getRowInfo($(rowEl)) || info;
            resetAddPreviewValues(freshInfo);
        };

        reset();
        requestAnimationFrame(reset);
        setTimeout(reset, 80);
        setTimeout(reset, 220);
    }

    function clearUncommittedActiveAddInfoBeforeSubmit(info) {
        if (!isAddModeInfo(info)) return;
        if (isAddInfoCommitted(info)) return;

        // The active add row may contain preview values because the helper checks prices before
        // the user has actually chosen Use price. Clear it so Torn does not add this item.
        clearInsertedValuesForInfo(info);
    }
 
    function isSkippedItemInfo(info) {
        if (!info || !info.row || !info.row.length) return false;
 
        const text = String(info.row.text() || "").toLowerCase();
 
        const saysBad =
            text.includes("equipped") ||
            text.includes("untradeable") ||
            text.includes("untradable") ||
            text.includes("not tradeable") ||
            text.includes("not tradable") ||
            text.includes("cannot be traded") ||
            text.includes("can't be traded");
 
        if (info.mode === "add") {
            const multipleOrExpandable = rowSaysExpandableOrMultiple(info);
 
            if (multipleOrExpandable) {
                if (!hasUsableAddChoice(info) && saysBad) {
                    return true;
                }
 
                return false;
            }
 
            if (saysBad) {
                return true;
            }
 
            return false;
        }
 
        return saysBad;
    }
 
    function shouldAutoSkipInfo(info) {
        return isSkippedItemInfo(info);
    }
 
    function closeMobileSheet(options = {}) {
        const clearQty = options.clearQty === true;
        const info = options.info || activeSheetInfo;
 
        if (clearQty) {
            clearQtyForInfo(info);
        }
 
        if (activeSheetResizeObserver) {
            try {
                activeSheetResizeObserver.disconnect();
            } catch {}
            activeSheetResizeObserver = null;
        }
 
        $(".qlbh-pda-sheet").remove();
        $(".qlbh-pda-top-warning-popup").remove();
        activeSheetInfo = null;
        updateBottomSpacerHeight(null);
    }
 
    function saveSheetPosition($sheet) {
        if (!$sheet || !$sheet.length) return;
 
        const rect = $sheet[0].getBoundingClientRect();
 
        gmSet(SHEET_POS_KEY, {
            left: rect.left,
            top: rect.top,
            width: rect.width
        });
    }
 
    function restoreSheetPosition($sheet) {
        if (!$sheet || !$sheet.length) return;

        if (QLBH_IS_PDA) {
            fitSheetToViewport($sheet, null);
            return;
        }
 
        const pos = gmGet(SHEET_POS_KEY, null);
        const savedTop = Number(pos?.top);
        fitSheetToViewport($sheet, Number.isFinite(savedTop) ? savedTop : null);
    }

    function fitSheetToViewport($sheet, preferredTop = null) {
        if (!$sheet || !$sheet.length) return;

        const viewportWidth = Math.max(240, window.innerWidth || document.documentElement.clientWidth || 0);
        const viewportHeight = Math.max(320, window.innerHeight || document.documentElement.clientHeight || 0);
        const edgeGap = viewportWidth < 600 ? 5 : 12;
        const width = Math.min(620, viewportWidth - edgeGap * 2);
        const left = Math.max(edgeGap, Math.round((viewportWidth - width) / 2));
        const currentTop = $sheet[0].getBoundingClientRect().top;
        const wantedTop = Number.isFinite(preferredTop) ? preferredTop : currentTop;
        const useTop = Number.isFinite(wantedTop) && wantedTop >= 0;
        const safeTop = useTop ? Math.max(4, Math.min(viewportHeight - 70, wantedTop)) : null;
        const style = $sheet[0].style;

        if (QLBH_IS_PDA) {
            const bounds = getPdaSheetHeightBounds();
            const savedHeight = Number(gmGet(SHEET_HEIGHT_KEY, 0));
            style.setProperty("left", "50%", "important");
            style.setProperty("right", "auto", "important");
            style.setProperty("width", width + "px", "important");
            style.setProperty("max-width", width + "px", "important");
            style.setProperty("top", "auto", "important");
            style.setProperty("bottom", "calc(8px + env(safe-area-inset-bottom))", "important");
            style.setProperty("transform", "translateX(-50%)", "important");
            style.setProperty("max-height", bounds.max + "px", "important");
            if (Number.isFinite(savedHeight) && savedHeight > 0) {
                style.setProperty("height", Math.max(bounds.min, Math.min(bounds.max, savedHeight)) + "px", "important");
            } else {
                style.removeProperty("height");
            }
            return;
        }
 
        style.setProperty("left", left + "px", "important");
        style.setProperty("right", "auto", "important");
        style.setProperty("width", width + "px", "important");
        style.setProperty("max-width", width + "px", "important");
        style.setProperty("transform", "none", "important");

        if (safeTop !== null) {
            style.setProperty("top", safeTop + "px", "important");
            style.setProperty("bottom", "auto", "important");
        }
    }

    function getPdaSheetHeightBounds() {
        const viewport = window.visualViewport;
        const height = viewport?.height || window.innerHeight || document.documentElement.clientHeight || 600;
        const reservedForCurrentItem = 150;
        const max = Math.max(240, Math.min(Math.round(height * 0.68), height - reservedForCurrentItem));
        const min = Math.min(max, Math.max(190, Math.round(height * 0.30)));
        return { min, max };
    }

    function clampSheetToViewport($sheet, wantedLeft = null, wantedTop = null) {
        if (!$sheet || !$sheet.length) return null;

        const sheet = $sheet[0];
        const rect = sheet.getBoundingClientRect();
        const viewport = window.visualViewport;
        const viewLeft = viewport?.offsetLeft || 0;
        const viewTop = viewport?.offsetTop || 0;
        const viewWidth = viewport?.width || window.innerWidth || document.documentElement.clientWidth;
        const viewHeight = viewport?.height || window.innerHeight || document.documentElement.clientHeight;
        const gap = 4;
        const minLeft = viewLeft + gap;
        const maxLeft = Math.max(minLeft, viewLeft + viewWidth - rect.width - gap);
        const minTop = viewTop + gap;
        const maxTop = Math.max(minTop, viewTop + viewHeight - rect.height - gap);
        const left = Math.max(minLeft, Math.min(maxLeft, Number.isFinite(wantedLeft) ? wantedLeft : rect.left));
        const top = Math.max(minTop, Math.min(maxTop, Number.isFinite(wantedTop) ? wantedTop : rect.top));

        sheet.style.setProperty("left", left + "px", "important");
        sheet.style.setProperty("top", top + "px", "important");
        sheet.style.setProperty("right", "auto", "important");
        sheet.style.setProperty("bottom", "auto", "important");
        sheet.style.setProperty("transform", "none", "important");
        return { left, top };
    }
 
    function getScrollParent(el) {
        let node = el ? el.parentElement : null;
 
        while (node && node !== document.body && node !== document.documentElement) {
            const style = window.getComputedStyle(node);
            const overflowY = style.overflowY || style.overflow;
 
            if (
                /(auto|scroll|overlay)/i.test(overflowY) &&
                node.scrollHeight > node.clientHeight + 8
            ) {
                return node;
            }
 
            node = node.parentElement;
        }
 
        return document.scrollingElement || document.documentElement;
    }
 
    function scrollByForElement(el, dy) {
        return;
    }
 
    function getFocusElementForInfo(info) {
        if (!info) return null;
 
        if (info.priceInput) {
            const $input = $(info.priceInput);
 
            const $focus =
                $input.closest("li.clearfix, tr, [class*='item___'], [class*='row'], [class*='price']").first();
 
            if ($focus.length) return $focus[0];
 
            return info.priceInput;
        }
 
        if (info.row && info.row.length) return info.row[0];
 
        return null;
    }
 
    function alignActiveRowAboveSheet(info, $sheet) {
        if (QLBH_STRICT_ONE_ACTION_MODE) return;
        if (!info || !$sheet || !$sheet.length) return;
 
        const sheet = $sheet[0];
        if (!document.body.contains(sheet)) return;
 
        const focusEl = getFocusElementForInfo(info);
        if (!focusEl || !document.body.contains(focusEl)) return;
 
        const sheetRect = sheet.getBoundingClientRect();
        const focusRect = focusEl.getBoundingClientRect();
 
        if (!sheetRect.height || !focusRect.height) return;
 
        const gap = 8;
        const minTopSafe = 8;
        const targetBottom = Math.max(minTopSafe + focusRect.height, sheetRect.top - gap);
 
        const dy = focusRect.bottom - targetBottom;
 
        if (Math.abs(dy) > 3) {
            scrollByForElement(focusEl, dy);
        }
    }
 
    function scheduleActiveRowAlign(info, $sheet) {
        if (!info || !$sheet || !$sheet.length) return;
 
        updateBottomSpacerHeight($sheet);
 
        const run = () => alignActiveRowAboveSheet(info, $sheet);
 
        requestAnimationFrame(run);
        setTimeout(run, 90);
        setTimeout(run, 220);
        setTimeout(run, 450);
        setTimeout(run, 850);
    }
 
    function installSheetAutoAlign(info, $sheet) {
        if (!$sheet || !$sheet.length || !info) return;
 
        if (activeSheetResizeObserver) {
            try {
                activeSheetResizeObserver.disconnect();
            } catch {}
            activeSheetResizeObserver = null;
        }
 
        if (typeof ResizeObserver === "function") {
            activeSheetResizeObserver = new ResizeObserver(() => {
                updateBottomSpacerHeight($sheet);
                alignActiveRowAboveSheet(info, $sheet);
            });
 
            activeSheetResizeObserver.observe($sheet[0]);
        }
    }
 
    function makeSheetDraggable($sheet) {
        if (!$sheet || !$sheet.length) return;

        if (!window.__qlbhSheetViewportClampInstalled) {
            window.__qlbhSheetViewportClampInstalled = true;
            const clampActiveSheet = () => {
                const $active = $(".qlbh-pda-sheet").last();
                if (!$active.length) return;
                if (QLBH_IS_PDA) fitSheetToViewport($active);
                else clampSheetToViewport($active);
            };
            window.addEventListener("resize", clampActiveSheet);
            window.visualViewport?.addEventListener("resize", clampActiveSheet);
        }
 
        const sheet = $sheet[0];
        const header = $sheet.find(".qlbh-pda-drag-handle")[0];
        if (!header) return;
 
        let dragging = false;
        let startX = 0;
        let startY = 0;
        let startLeft = 0;
        let startTop = 0;
        let startWidth = 0;
        let startHeight = 0;
 
        function pointer(e) {
            const oe = e.originalEvent || e;
 
            if (oe.touches && oe.touches[0]) {
                return {
                    x: oe.touches[0].clientX,
                    y: oe.touches[0].clientY
                };
            }
 
            if (oe.changedTouches && oe.changedTouches[0]) {
                return {
                    x: oe.changedTouches[0].clientX,
                    y: oe.changedTouches[0].clientY
                };
            }
 
            return {
                x: oe.clientX,
                y: oe.clientY
            };
        }
 
        function down(e) {
            if ($(e.target).closest("button, a, input, select, textarea").length) return;
 
            const p = pointer(e);
            const rect = sheet.getBoundingClientRect();
 
            dragging = true;
            startX = p.x;
            startY = p.y;
            startLeft = rect.left;
            startTop = rect.top;
            startWidth = rect.width;
            startHeight = rect.height;

            if (QLBH_IS_PDA) {
                const bounds = getPdaSheetHeightBounds();
                sheet.style.setProperty("left", "50%", "important");
                sheet.style.setProperty("right", "auto", "important");
                sheet.style.setProperty("top", "auto", "important");
                sheet.style.setProperty("bottom", "calc(8px + env(safe-area-inset-bottom))", "important");
                sheet.style.setProperty("width", rect.width + "px", "important");
                sheet.style.setProperty("height", Math.max(bounds.min, Math.min(bounds.max, rect.height)) + "px", "important");
                sheet.style.setProperty("max-height", bounds.max + "px", "important");
                sheet.style.setProperty("transform", "translateX(-50%)", "important");
            } else {
 
                sheet.style.setProperty("left", rect.left + "px", "important");
                sheet.style.setProperty("top", rect.top + "px", "important");
                sheet.style.setProperty("right", "auto", "important");
                sheet.style.setProperty("bottom", "auto", "important");
                sheet.style.setProperty("width", rect.width + "px", "important");
                sheet.style.setProperty("transform", "none", "important");
            }
 
            $(document).on("mousemove.qlbhDrag touchmove.qlbhDrag", move);
            $(document).on("mouseup.qlbhDrag touchend.qlbhDrag touchcancel.qlbhDrag", up);
 
            e.preventDefault();
            e.stopPropagation();
        }
 
        function move(e) {
            if (!dragging) return;
 
            const p = pointer(e);
            const dx = p.x - startX;
            const dy = p.y - startY;

            if (QLBH_IS_PDA) {
                const bounds = getPdaSheetHeightBounds();
                const newHeight = Math.max(bounds.min, Math.min(bounds.max, startHeight - dy));
                sheet.style.setProperty("height", newHeight + "px", "important");
                sheet.style.setProperty("max-height", bounds.max + "px", "important");
                updateBottomSpacerHeight($sheet);
                alignActiveRowAboveSheet(activeSheetInfo, $sheet);
                e.preventDefault();
                return;
            }
 
            const newLeft = startLeft + dx;
            const newTop = startTop + dy;
            clampSheetToViewport($sheet, newLeft, newTop);
 
            updateBottomSpacerHeight($sheet);
            alignActiveRowAboveSheet(activeSheetInfo, $sheet);
 
            e.preventDefault();
        }
 
        function up() {
            if (!dragging) return;
 
            dragging = false;
            if (QLBH_IS_PDA) {
                const bounds = getPdaSheetHeightBounds();
                const height = Math.max(bounds.min, Math.min(bounds.max, sheet.getBoundingClientRect().height));
                sheet.style.setProperty("height", height + "px", "important");
                gmSet(SHEET_HEIGHT_KEY, Math.round(height));
            } else {
                clampSheetToViewport($sheet);
                saveSheetPosition($sheet);
            }
            updateBottomSpacerHeight($sheet);
            alignActiveRowAboveSheet(activeSheetInfo, $sheet);
 
            $(document).off(".qlbhDrag");
        }
 
        $(header).off(".qlbhDragStart");
        $(header).on("mousedown.qlbhDragStart touchstart.qlbhDragStart", down);
    }
 
    function renderTopListings(title, listings, type, marketValue) {
        const count = Math.max(1, Math.min(20, Number(settings.popupPriceCount || 3)));
        const top = (listings || []).slice(0, count);
 
        if (!top.length) {
            return `
                <div class="qlbh-pda-list-section">
                    <div class="qlbh-pda-list-title">${escapeHtml(title)}</div>
                    <div class="qlbh-pda-empty">No listings found</div>
                </div>
            `;
        }
 
        return `
            <div class="qlbh-pda-list-section">
                <div class="qlbh-pda-list-title">${escapeHtml(title)}</div>
 
                ${top.map((listing, index) => {
                    const suggested = applyMargin(listing.price);
                    const amount = listing.amount || 1;
 
                    return `
                        <div class="qlbh-pda-list-row">
                            <div class="qlbh-pda-rank">#${index + 1}</div>
 
                            <div class="qlbh-pda-list-main">
                                <b ${priceColorStyle(listing.price, marketValue)}>${money(listing.price)}</b>
                                <span>Qty: ${escapeHtml(amount)}</span>
                            </div>
 
                            <button
                                class="qlbh-pda-use-listing"
                                type="button"
                                data-price="${escapeHtml(suggested)}"
                                data-base="${escapeHtml(listing.price)}"
                                data-type="${escapeHtml(type)}"
                            >Use</button>
                        </div>
                    `;
                }).join("")}
            </div>
        `;
    }
 
    function getBaitWarning(bazaar, itemMarket) {
        const warnings = [];
 
        if (bazaar && bazaar.length >= 2) {
            const first = bazaar[0].price;
            const second = bazaar[1].price;
 
            if (first && second && second > first * 1.15) {
                warnings.push("Bazaar #1 is much cheaper than #2. It may be bait or very low stock.");
            }
        }
 
        if (itemMarket && itemMarket.length >= 2) {
            const first = itemMarket[0].price;
            const second = itemMarket[1].price;
 
            if (first && second && second > first * 1.15) {
                warnings.push("Item Market #1 is much cheaper than #2. Check before undercutting.");
            }
        }
 
        return warnings;
    }


    function showPdaTopWarnings(warnings) {
        const list = (warnings || []).filter(Boolean);
        $(".qlbh-pda-top-warning-popup").remove();
        if (!list.length) return;

        const html = `
            <div class="qlbh-pda-top-warning-popup" role="alert">
                <div class="qlbh-pda-top-warning-head">
                    <div class="qlbh-pda-top-warning-title">
                        <span aria-hidden="true">!</span>
                        <div><b>Price warning</b><small>Review before using this price</small></div>
                    </div>
                    <button class="qlbh-pda-top-warning-close" type="button" aria-label="Close warning">×</button>
                </div>
                <div class="qlbh-pda-top-warning-body">
                    ${list.map(w => `<div>${escapeHtml(w)}</div>`).join("")}
                </div>
            </div>
        `;

        $("body").append(html);
        $(".qlbh-pda-top-warning-close").last().on("click", () => {
            $(".qlbh-pda-top-warning-popup").remove();
        });
    }
 
    function getNextVisibleInfo(currentInfo) {
        if (!currentInfo || !currentInfo.row || !currentInfo.row.length) return null;
 
        const rows = getVisibleRows()
            .map($row => ({
                $row,
                info: getRowInfo($row)
            }))
            .filter(x =>
                x.info &&
                x.info.priceInput &&
                x.info.itemName &&
                x.info.mode === currentInfo.mode
            );
 
        const currentEl = currentInfo.row[0];
        const currentIndex = rows.findIndex(x => x.$row[0] === currentEl);
 
        if (currentIndex === -1) return null;
 
        for (let i = currentIndex + 1; i < rows.length; i++) {
            const next = rows[i].info;
 
            if (!next || !next.priceInput || !next.itemName) continue;
 
            if (shouldAutoSkipInfo(next)) {
                clearInsertedValuesForInfo(next);
                continue;
            }
 
            return next;
        }
 
        return null;
    }
 
    function getManageSummaryName($row) {
        if (!$row || !$row.length) return "";
 
        let itemName = $row.find('[class*="desc___"] b').first().text().trim();
 
        if (!itemName) {
            itemName = $row.find("b").first().text().trim();
        }
 
        if (!itemName) {
            itemName = $row.find('[class*="name"], .name-wrap').first().text().trim();
        }
 
        if (!itemName) {
            const pieces = String($row.text() || "")
                .split(/\n|\r/)
                .map(x => x.trim())
                .filter(Boolean)
                .filter(x => {
                    const lower = x.toLowerCase();
                    if (lower.includes("rrp")) return false;
                    if (lower.includes("remove")) return false;
                    if (lower.includes("price per unit")) return false;
                    if (lower.includes("save changes")) return false;
                    if (lower.includes("undo changes")) return false;
                    if (lower.includes("manage your bazaar")) return false;
                    if (lower.includes("manage items")) return false;
                    return /[a-z]/i.test(x) && x.length < 80;
                });
 
            itemName = pieces[0] || "";
        }
 
        return cleanItemName(itemName);
    }
 
    function getManageSummaryRows() {
        const rows = getVisibleRows()
            .map($row => {
                const itemName = getManageSummaryName($row);
                return {
                    mode: "manage",
                    itemName,
                    priceInput: null,
                    row: $row
                };
            })
            .filter(info => {
                if (!info.itemName || !info.row || !info.row.length) return false;
 
                const text = String(info.row.text() || "").toLowerCase();
 
                if (text.includes("save changes") && text.includes("manage your bazaar")) return false;
                if (info.itemName.toLowerCase() === "manage items") return false;
                if (info.itemName.toLowerCase() === "manage your bazaar") return false;
 
                return true;
            });
 
        const unique = [];
        const seen = new WeakSet();
 
        rows.forEach(info => {
            if (seen.has(info.row[0])) return;
            seen.add(info.row[0]);
            unique.push(info);
        });
 
        return unique;
    }
 
    function sameCleanName(a, b) {
        return cleanItemName(a).toLowerCase() === cleanItemName(b).toLowerCase();
    }
 
    function findCurrentManageSummaryIndex(currentInfo, summaries) {
        if (!currentInfo || !currentInfo.row || !currentInfo.row.length) return -1;
 
        const currentEl = currentInfo.row[0];
 
        let index = summaries.findIndex(x => x.row[0] === currentEl);
        if (index !== -1) return index;
 
        index = summaries.findIndex(x => x.row[0].contains && x.row[0].contains(currentEl));
        if (index !== -1) return index;
 
        index = summaries.findIndex(x =>
            currentInfo.itemName &&
            sameCleanName(x.itemName, currentInfo.itemName)
        );
 
        if (index !== -1) return index;
 
        let lastBefore = -1;
 
        summaries.forEach((summary, i) => {
            const relation = summary.row[0].compareDocumentPosition(currentEl);
 
            if (relation & Node.DOCUMENT_POSITION_FOLLOWING) {
                lastBefore = i;
            }
        });
 
        return lastBefore;
    }
 
    function getNextManageSummaryInfo(currentInfo) {
        const summaries = getManageSummaryRows();
 
        if (!summaries.length) return null;
 
        const currentIndex = findCurrentManageSummaryIndex(currentInfo, summaries);
 
        if (currentIndex === -1) return null;
 
        for (let i = currentIndex + 1; i < summaries.length; i++) {
            const next = summaries[i];
 
            if (!next || !next.itemName || !next.row || !next.row.length) continue;
 
            if (shouldAutoSkipInfo(next)) continue;
 
            return next;
        }
 
        return null;
    }
 
    function getManageExpandButton($row) {
        if (!$row || !$row.length) return $();
 
        let $button = $row.find("button, a, [role='button'], [aria-expanded], [class*='arrow'], [class*='toggle'], [class*='expand']").filter(function () {
            const $el = $(this);
            const cls = String($el.attr("class") || "").toLowerCase();
            const text = String($el.text() || $el.attr("aria-label") || $el.attr("title") || "").toLowerCase();
 
            if ($el.is("input, select, textarea, label")) return false;
            if ($el.closest(".qlbh-pda-rowbtn, .qlbh-pda-removefill, .amount, .price, [class*='amount'], [class*='price'], [class*='remove']").length) return false;
            if (cls.includes("qlbh")) return false;
            if (cls.includes("disabled") || cls.includes("locked")) return false;
 
            if (text.includes("market") || text.includes("bazaar") || text.includes("settings") || text.includes("fetch")) return false;
            if (text.includes("view bazaar")) return false;
 
            return true;
        });
 
        if ($button.length) {
            const $explicit = $button.filter(function () {
                const $el = $(this);
                const cls = String($el.attr("class") || "").toLowerCase();
                const text = String($el.text() || $el.attr("aria-label") || $el.attr("title") || "").toLowerCase();
                const ariaExpanded = String($el.attr("aria-expanded") || "").toLowerCase();
 
                return (
                    ariaExpanded === "false" ||
                    cls.includes("arrow") ||
                    cls.includes("toggle") ||
                    cls.includes("expand") ||
                    text.includes("expand") ||
                    text.includes("show") ||
                    text.includes("open")
                );
            });
 
            if ($explicit.length) return $explicit.last();
 
            return $button.last();
        }
 
        const $children = $row.children(":visible");
        if ($children.length) return $children.last();
 
        return $();
    }

    function isSafePdaVisualExpand($control) {
        if (!QLBH_IS_PDA || !$control || !$control.length) return false;

        const el = $control[0];
        const $el = $(el);
        const tag = String(el.tagName || "").toLowerCase();
        const type = String($el.attr("type") || "").toLowerCase();
        const href = String($el.attr("href") || "").trim().toLowerCase();
        const cls = String($el.attr("class") || "").toLowerCase();
        const text = String($el.text() || $el.attr("aria-label") || $el.attr("title") || "").toLowerCase();
        const ariaExpanded = String($el.attr("aria-expanded") || "").toLowerCase();

        if (tag === "button" && type === "submit") return false;
        if (tag === "a" && href && href !== "#" && !href.startsWith("javascript:")) return false;

        return (
            ariaExpanded === "false" ||
            cls.includes("arrow") ||
            cls.includes("toggle") ||
            cls.includes("expand") ||
            text.includes("expand") ||
            text.includes("show") ||
            text.includes("open")
        );
    }
 
    function findManagePriceInput($row) {
        if (!$row || !$row.length) return $();
 
        let $priceInput = $row.find('[class*="price___"] input.input-money').first();
 
        if (!$priceInput.length) {
            $priceInput = $row.find('[class*="priceMobile___"] input.input-money').first();
        }
 
        if (!$priceInput.length) {
            $priceInput = $row.find("input.input-money").first();
        }
 
        if (!$priceInput.length) {
            $priceInput = $row.find("input").filter(function () {
                const val = $(this).val() || "";
                const cls = String(this.className || "").toLowerCase();
                const name = String($(this).attr("name") || "").toLowerCase();
                const placeholder = String($(this).attr("placeholder") || "").toLowerCase();
 
                if (cls.includes("remove") || name.includes("remove") || placeholder.includes("remove")) return false;
 
                return cls.includes("money") || cls.includes("price") || /^\d[\d,]*$/.test(val);
            }).first();
        }
 
        return $priceInput;
    }
 
    async function waitForManageExpandedInfo(summaryInfo, $sheet) {
        if (!summaryInfo || !summaryInfo.row || !summaryInfo.row.length) return null;
 
        const name = summaryInfo.itemName;
        const start = Date.now();
 
        if ($sheet && $sheet.length) {
            scheduleActiveRowAlign(summaryInfo, $sheet);
        }
 
        await sleep(40);
 
        while (Date.now() - start < 1800) {
            if ($sheet && $sheet.length) {
                scheduleActiveRowAlign(summaryInfo, $sheet);
            }
 
            const directInfo = getRowInfo(summaryInfo.row);
 
            if (
                directInfo &&
                directInfo.mode === "manage" &&
                directInfo.priceInput &&
                directInfo.itemName
            ) {
                return directInfo;
            }
 
            const rows = getVisibleRows();
            const startIndex = rows.findIndex($row => $row[0] === summaryInfo.row[0]);
 
            for (let i = Math.max(0, startIndex); i < rows.length; i++) {
                const $row = rows[i];
                const priceInput = findManagePriceInput($row);
 
                if (!priceInput.length) continue;
 
                const info = getManageRowInfo($row);
                const itemName = info.itemName || name;
 
                if (!itemName) continue;
 
                if (name && !sameCleanName(itemName, name)) {
                    const text = String($row.text() || "").toLowerCase();
 
                    if (!text.includes(name.toLowerCase())) {
                        continue;
                    }
                }
 
                return {
                    mode: "manage",
                    itemName,
                    qtyInput: null,
                    choiceInput: null,
                    priceInput: priceInput[0],
                    row: $row
                };
            }
 
            await sleep(55);
        }
 
        return null;
    }
 
    async function goToNextManageItem(currentInfo) {
        const nextSummary = getNextManageSummaryInfo(currentInfo);
 
        if (!nextSummary) {
            setStatus("Last item - ready to save");
            const $sheet = $(".qlbh-pda-sheet").last();
            scheduleActiveRowAlign(activeSheetInfo, $sheet);
            return;
        }
 
        if (busy) return;
        busy = true;
 
        try {
            activeSheetInfo = nextSummary;
            showMobileSheetLoading(nextSummary, "Opening next item...");
            setStatus("Opening " + nextSummary.itemName + "...");
 
            const $currentSheet = $(".qlbh-pda-sheet").last();
 
            requestAnimationFrame(() => {
                scheduleActiveRowAlign(nextSummary, $currentSheet);
            });
 
            const alreadyOpenInfo = getRowInfo(nextSummary.row);

            if (!alreadyOpenInfo || !alreadyOpenInfo.priceInput) {
                const $expand = getManageExpandButton(nextSummary.row);
                if (!isSafePdaVisualExpand($expand)) {
                    setStatus("Expand " + nextSummary.itemName + " manually in Torn");
                    return;
                }
                $expand[0].click();
            }
 
            const nextInfo = await waitForManageExpandedInfo(nextSummary, $currentSheet);
 
            if (!nextInfo || !nextInfo.priceInput || !nextInfo.itemName) {
                setStatus("Could not open next item");
                return;
            }
 
            activeSheetInfo = nextInfo;
            showMobileSheetLoading(nextInfo, "Checking prices...");
 
            await fillPriceForRow(nextInfo);
        } finally {
            busy = false;
        }
    }
 
    async function goToNextItem(currentInfo) {
        if (currentInfo && currentInfo.mode === "manage") {
            await goToNextManageItem(currentInfo);
            return;
        }
 
        const nextInfo = getNextVisibleInfo(currentInfo);
 
        if (!nextInfo) {
            setStatus("Last item - ready to add");
            const $sheet = $(".qlbh-pda-sheet").last();
            scheduleActiveRowAlign(activeSheetInfo, $sheet);
            return;
        }
 
        if (busy) return;
        busy = true;
 
        try {
            const freshInfo = getRowInfo(nextInfo.row) || nextInfo;
 
            activeSheetInfo = freshInfo;
            showMobileSheetLoading(freshInfo, "Checking next item...");
            setStatus("Checking " + freshInfo.itemName + "...");
 
            requestAnimationFrame(() => {
                const $sheet = $(".qlbh-pda-sheet").last();
                scheduleActiveRowAlign(freshInfo, $sheet);
            });
 
            await fillPriceForRow(freshInfo);
        } finally {
            busy = false;
        }
    }
 
    function getPrimaryPageActionLabel(info) {
        if (info && info.mode === "manage") return "Save changes";
        if (info && info.mode === "add") return "Add to Bazaar";
 
        if (isManagePage()) return "Save changes";
        return "Add to Bazaar";
    }
 
    function getPrimaryPageActionMode(info) {
        if (info && info.mode === "manage") return "manage";
        if (info && info.mode === "add") return "add";
 
        if (isManagePage()) return "manage";
        return "add";
    }
 
    function findPrimaryPageActionButton(mode) {
        const wanted = mode === "manage" ? "save changes" : "add to bazaar";
 
        const $buttons = $("button, input[type='button'], input[type='submit'], a").filter(function () {
            const $el = $(this);
 
            if ($el.closest(".qlbh-pda-sheet, .qlbh-pda-settings-modal, #qlbh-pda-topbar-wrap").length) return false;
 
            const text = String(
                $el.text() ||
                $el.val() ||
                $el.attr("aria-label") ||
                $el.attr("title") ||
                ""
            ).trim().toLowerCase();
 
            if (!text) return false;
 
            return text.includes(wanted);
        });
 
        return $buttons.first();
    }
 
    function runPrimaryPageAction(info) {
        const mode = getPrimaryPageActionMode(info);
        const label = getPrimaryPageActionLabel(info);
        const $button = findPrimaryPageActionButton(mode);
 
        if (!$button.length) {
            alert("Could not find Torn button: " + label + "\n\nTry scrolling to top once or refresh the page.");
            return;
        }

        clearUncommittedActiveAddInfoBeforeSubmit(info);
        setStatus("Use Torn's own " + label + " button");
        closeMobileSheet({ clearQty: false });

        const button = $button[0];
        setTimeout(() => {
            button.style.setProperty("outline", "3px solid #77dd77", "important");
            button.style.setProperty("outline-offset", "3px", "important");
            button.style.setProperty("box-shadow", "0 0 0 6px rgba(119,221,119,.20)", "important");
            setTimeout(() => {
                button.style.removeProperty("outline");
                button.style.removeProperty("outline-offset");
                button.style.removeProperty("box-shadow");
            }, 5000);
        }, 80);
    }
 
    function showMobileSheetLoading(info, label = "Checking prices...") {
        if (settings.showPopup === false) return;
        if (!info || !info.itemName) return;

        const oldRect = $(".qlbh-pda-sheet").last()[0]?.getBoundingClientRect();

        if (activeSheetResizeObserver) {
            try {
                activeSheetResizeObserver.disconnect();
            } catch {}
            activeSheetResizeObserver = null;
        }

        activeSheetInfo = info;

        if (isAddModeInfo(info)) {
            scheduleAddPreviewReset(info);
        }

        $(".qlbh-pda-top-warning-popup").remove();

        const primaryActionLabel = getPrimaryPageActionLabel(info);

        const html = `
            <div class="qlbh-pda-sheet qlbh-pda-sheet-loading">
                <div class="qlbh-pda-drag-handle">
                    <div class="qlbh-pda-grip"></div>

                    <div class="qlbh-pda-head">
                        <div>
                            <div class="qlbh-pda-brand">Questionably Legal</div>
                            <div class="qlbh-pda-title">${escapeHtml(info.itemName)}</div>
                        </div>
                        <button class="qlbh-pda-close" type="button">×</button>
                    </div>
                </div>

                <div class="qlbh-pda-sheet-content">
                    <div class="qlbh-pda-suggest">
                        <span>${escapeHtml(label)}</span>
                        <b>Loading...</b>
                    </div>

                    <div class="qlbh-pda-grid">
                        <div><span>Item</span><b>${escapeHtml(info.itemName)}</b></div>
                        <div><span>Status</span><b>Fetching prices</b></div>
                    </div>

                    <div class="qlbh-pda-actions">
                        <button class="qlbh-pda-skip" type="button">Skip</button>
                    </div>

                    <div class="qlbh-pda-actions qlbh-pda-actions-submit">
                        <button class="qlbh-pda-submit-page" type="button">Locate Torn ${escapeHtml(primaryActionLabel)}</button>
                    </div>

                    <div class="qlbh-pda-help">
                        Loading next item. Prices will appear as soon as the market checks finish.
                    </div>
                </div>
            </div>
        `;

        $(".qlbh-pda-sheet").remove();
        $("body").append(html);

        const $sheet = $(".qlbh-pda-sheet").last();

        if (oldRect) fitSheetToViewport($sheet, oldRect.top);
        else restoreSheetPosition($sheet);

        makeSheetDraggable($sheet);
        installSheetAutoAlign(info, $sheet);
        scheduleActiveRowAlign(info, $sheet);

        $sheet.find(".qlbh-pda-close").on("click", () => {
            closeMobileSheet({
                clearQty: isAddModeInfo(activeSheetInfo),
                info: activeSheetInfo
            });
        });

        $sheet.find(".qlbh-pda-submit-page").on("click", e => {
            e.preventDefault();
            e.stopPropagation();
            runPrimaryPageAction(activeSheetInfo);
        });

        $sheet.find(".qlbh-pda-skip").on("click", async () => {
            const currentInfo = activeSheetInfo;
            clearInsertedValuesForInfo(currentInfo);
            await goToNextItem(currentInfo);
        });
    }

    function showMobileSheet({ item, itemMarket, bazaar, suggestion, input, info }) {
        if (settings.showPopup === false) return;

        const $oldSheet = $(".qlbh-pda-sheet").last();
 
        if (activeSheetResizeObserver) {
            try {
                activeSheetResizeObserver.disconnect();
            } catch {}
            activeSheetResizeObserver = null;
        }
 
        activeSheetInfo = info || null;

        if (isAddModeInfo(info)) {
            scheduleAddPreviewReset(info);
        }
 
        const bestMarket = itemMarket?.[0] || null;
        const bestBazaar = bazaar?.[0] || null;
        const baitWarnings = getBaitWarning(bazaar, itemMarket);
        const sheetWarnings = [suggestion.warning, ...baitWarnings].filter(Boolean);
        showPdaTopWarnings(sheetWarnings);
        const addMode = isAddModeInfo(info);
        const primaryActionLabel = getPrimaryPageActionLabel(info);
 
        const html = `
            <div class="qlbh-pda-sheet">
                <div class="qlbh-pda-drag-handle">
                    <div class="qlbh-pda-grip"></div>
 
                    <div class="qlbh-pda-head">
                        <div>
                            <div class="qlbh-pda-brand">Questionably Legal</div>
                            <div class="qlbh-pda-title">${escapeHtml(item.name)}</div>
                        </div>
                        <button class="qlbh-pda-close" type="button">×</button>
                    </div>
                </div>
 
                <div class="qlbh-pda-sheet-content">
                    <div class="qlbh-pda-suggest">
                        <span>Suggested</span>
                        <b ${priceColorStyle(suggestion.price, item.market_value)}>
                            ${suggestion.price ? money(suggestion.price) : "No price"}
                        </b>
                    </div>
 
                    <div class="qlbh-pda-grid">
                        <div><span>Base</span><b ${priceColorStyle(suggestion.basePrice, item.market_value)}>${money(suggestion.basePrice)}</b></div>
                        <div><span>Source</span><b>${suggestion.source || "-"}</b></div>
                        <div><span>Bazaar</span><b ${priceColorStyle(bestBazaar?.price, item.market_value)}>${bestBazaar ? money(bestBazaar.price) : "-"}</b></div>
                        <div><span>Item Market</span><b ${priceColorStyle(bestMarket?.price, item.market_value)}>${bestMarket ? money(bestMarket.price) : "-"}</b></div>
                        <div><span>Market value</span><b>${money(item.market_value)}</b></div>
                        <div><span>Store sell</span><b>${item.sell_price ? money(item.sell_price) : "unknown"}</b></div>
                    </div>

                    <div class="qlbh-pda-actions">
                        <button class="qlbh-pda-use" type="button">Use price</button>
                        <button class="qlbh-pda-skip" type="button">Skip</button>
                    </div>
 
                    <div class="qlbh-pda-actions qlbh-pda-actions-submit">
                        <button class="qlbh-pda-submit-page" type="button">Locate Torn ${escapeHtml(primaryActionLabel)}</button>
                    </div>
 
                    <div class="qlbh-pda-actions">
                        <button class="qlbh-pda-market" type="button">Market</button>
                        <button class="qlbh-pda-bazaar" type="button">Bazaar</button>
                    </div>
 
                    ${addMode ? `
                        <div class="qlbh-pda-actions qlbh-pda-actions-secondary">
                            <button class="qlbh-pda-close-clear" type="button">Close</button>
                        </div>
                    ` : ""}


                    ${renderTopListings("Bazaar/weav3r top " + Math.max(1, Math.min(20, Number(settings.popupPriceCount || 3))), bazaar, "bazaar", item.market_value)}
                    ${renderTopListings("Item Market top " + Math.max(1, Math.min(20, Number(settings.popupPriceCount || 3))), itemMarket, "itemmarket", item.market_value)}
 
                    <a title="XANAX donations appreciated" class="qlbh-donate-link qlbh-pda-popup-donate" href="https://www.torn.com/profiles.php?XID=4254205" target="_blank" rel="noopener noreferrer">💊 Donation</a>

                    <div class="qlbh-pda-help">
                        Use price prepares this item and opens the next local PDA row. Torn's own ${escapeHtml(primaryActionLabel)} button must still be pressed manually.
                    </div>
                </div>
            </div>
        `;
 
        $("body").append(html);
 
        const $sheet = $(".qlbh-pda-sheet").last();
 
        if ($oldSheet.length) {
            $oldSheet.remove();
            $(".qlbh-pda-top-warning-popup").remove();
        }
 
        restoreSheetPosition($sheet);
        makeSheetDraggable($sheet);
        installSheetAutoAlign(info, $sheet);
        scheduleActiveRowAlign(info, $sheet);
 
        $sheet.find(".qlbh-pda-close").on("click", () => {
            closeMobileSheet({
                clearQty: isAddModeInfo(activeSheetInfo),
                info: activeSheetInfo
            });
        });
 
        $sheet.find(".qlbh-pda-close-clear").on("click", () => {
            closeMobileSheet({
                clearQty: true,
                info: activeSheetInfo
            });
        });
 
        $sheet.find(".qlbh-pda-submit-page").on("click", e => {
            e.preventDefault();
            e.stopPropagation();
            runPrimaryPageAction(activeSheetInfo);
        });
 
        $sheet.find(".qlbh-pda-use").on("click", async () => {
            if (!suggestion.price) return;

            const currentInfo = info || activeSheetInfo;

            if (isAddModeInfo(currentInfo)) {
                await commitAddInfoPrice(currentInfo, input, suggestion.price, item);
            } else {
                setReactInputValue(input, suggestion.price.toLocaleString("en-US"));
                input.style.color = getPriceColor(suggestion.price, item.market_value);
            }

            await goToNextItem(currentInfo);
        });
 
        $sheet.find(".qlbh-pda-skip").on("click", async () => {
            const currentInfo = activeSheetInfo;
 
            clearInsertedValuesForInfo(currentInfo);
 
            await goToNextItem(currentInfo);
        });
 
        $sheet.find(".qlbh-pda-use-listing").on("click", async function () {
            const currentInfo = info || activeSheetInfo;
            const price = cleanNumber($(this).attr("data-price"));
            if (!price) return;

            if (isAddModeInfo(currentInfo)) {
                await commitAddInfoPrice(currentInfo, input, price, item);
            } else {
                setReactInputValue(input, price.toLocaleString("en-US"));
                input.style.color = getPriceColor(price, item.market_value);
            }

            await goToNextItem(currentInfo);
        });
 
        $sheet.find(".qlbh-pda-market").on("click", () => {
            window.open(getItemMarketLink(item.id), "_blank");
        });
 
        $sheet.find(".qlbh-pda-bazaar").on("click", () => {
            if (bestBazaar?.userId) window.open(getBazaarUserLink(bestBazaar.userId), "_blank");
            else window.open("https://www.torn.com/bazaar.php", "_blank");
        });
    }
 
    function setAddRowQtyToMax(info) {
        if (!info || info.mode !== "add" || !info.row) return;

        const $row = info.row;

        if (info.qtyInput && !isDisabledOrUnavailableElement(info.qtyInput) && !isBadVariantElement(info.qtyInput)) {
            const maxQty = getAddRowMaxQty($row);

            if (maxQty) {
                setReactInputValue(info.qtyInput, String(maxQty));
            }
        }
    }

    function selectAddRowChoice(info) {
        if (!info || info.mode !== "add" || !info.row) return false;

        const $choiceCheckbox = findUsableChoiceInput(info.row);
        if ($choiceCheckbox.length && !$choiceCheckbox.prop("checked")) {
            $choiceCheckbox[0].click();
            return true;
        }

        return false;
    }

    async function commitAddInfoPrice(info, fallbackInput, price, item) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length || !price) return false;

        const rowEl = info.row[0];

        committingAddRows.add(rowEl);

        try {
            let workingInfo = getRowInfo($(rowEl)) || info;

            // Select variant/choice first. Torn often creates or resets the qty field after this,
            // so qty must be set after the choice click, not before it.
            const changedChoice = selectAddRowChoice(workingInfo);

            if (changedChoice) {
                await new Promise(resolve => requestAnimationFrame(() => resolve()));
                await sleep(90);
            }

            workingInfo = getRowInfo($(rowEl)) || workingInfo || info;

            // Same local form-preparation model as Customizable Bazaar Filler:
            // choose the usable variant and fill the available quantity and price.
            selectAddRowChoice(workingInfo);
            setAddRowQtyToMax(workingInfo);

            const priceInput = workingInfo.priceInput || fallbackInput;

            if (priceInput) {
                setReactInputValue(priceInput, Number(price).toLocaleString("en-US"));
                priceInput.style.color = getPriceColor(price, item?.market_value);
            }

            markAddInfoCommitted(workingInfo);
            activeSheetInfo = workingInfo;
            return true;
        } finally {
            setTimeout(() => {
                try {
                    committingAddRows.delete(rowEl);
                } catch {}
            }, 350);
        }
    }
 
    async function fillPriceForRow(info, options = {}) {
        if (!info || !info.priceInput || !info.itemName) return false;

        if (!qlbhPageIsActivelyViewed()) {
            setStatus("Paused - return to the Torn tab to check this item");
            return false;
        }
 
        if (shouldAutoSkipInfo(info)) {
            clearInsertedValuesForInfo(info);
            return false;
        }
 
        if (info.mode === "add") {
            // Add page preview only: do not select qty/choice AND do not write the price input here.
            // Torn can treat filled add-row fields as selected items. The row is only committed
            // when the user presses Use price or a specific listing Use button.
            scheduleAddPreviewReset(info);
        }
 
        if (!await ensureItemsDb()) return false;
 
        const item = getItemByName(info.itemName);
        if (!item) {
            alert("Item not found in Torn item database:\n" + info.itemName + "\n\nTry Fetch in Settings.");
            return false;
        }
 
        try {
            setStatus("Checking " + item.name + "...");
 
            const priceTimeoutMs = Number(options.priceTimeoutMs || (options.noPopup ? 5500 : 9000));

            const [itemMarket, bazaar] = await Promise.all([
                withTimeout(fetchItemMarket(item.id), priceTimeoutMs, "Item Market")
                    .catch(e => {
                        log("Item Market failed", e);
                        return [];
                    }),
                withTimeout(fetchBazaar(item.id), priceTimeoutMs, "Bazaar")
                    .catch(e => {
                        log("Bazaar failed", e);
                        return [];
                    })
            ]);

            if (!qlbhPageIsActivelyViewed()) {
                setStatus("Paused - return to the Torn tab");
                return false;
            }
 
            const suggestion = choosePrice(item, itemMarket, bazaar);
 
            if (suggestion.price && info.mode !== "add") {
                setReactInputValue(info.priceInput, suggestion.price.toLocaleString("en-US"));
                info.priceInput.style.color = getPriceColor(suggestion.price, item.market_value);
            }
 
            if (!options.noPopup) {
                showMobileSheet({
                    item,
                    itemMarket,
                    bazaar,
                    suggestion,
                    input: info.priceInput,
                    info
                });
            }
 
            setStatus("Fetch: " + lastFetchText());
            return true;
        } catch (e) {
            console.error(e);
            alert("Price error: " + e.message);
            setStatus("Price error");
            return false;
        }
    }
 
    function getAddRowInfo($row) {
        const $qtyInput = $row.find(".amount input").not("[type='checkbox']").filter(function () {
            return !isDisabledOrUnavailableElement(this) && !isBadVariantElement(this);
        }).first();
 
        const $priceInput = $row.find(".price input").first();
 
        const $choiceInput = findUsableChoiceInput($row);
 
        let itemName = $row.find(".name-wrap span.t-overflow").text().trim();
 
        if (!itemName) {
            itemName = $row.find(".name-wrap").text().trim();
        }
 
        itemName = cleanItemName(itemName);
 
        return {
            mode: "add",
            itemName,
            qtyInput: $qtyInput[0] || null,
            choiceInput: $choiceInput[0] || null,
            priceInput: $priceInput[0] || null,
            row: $row
        };
    }
 
    function getManageRowInfo($row) {
        const $priceInput = findManagePriceInput($row);
 
        let itemName = $row.find('[class*="desc___"] b').first().text().trim();
 
        if (!itemName) {
            itemName = $row.find("b").first().text().trim();
        }
 
        if (!itemName) {
            itemName = $row.find("span, div").filter(function () {
                const text = ($(this).text() || "").trim();
                return text && text.length < 80 && /\sx\d+$/i.test(text);
            }).first().text().trim();
        }
 
        if (!itemName) {
            itemName = getManageSummaryName($row);
        }
 
        itemName = cleanItemName(itemName);
 
        return {
            mode: "manage",
            itemName,
            qtyInput: null,
            choiceInput: null,
            priceInput: $priceInput[0] || null,
            row: $row
        };
    }
 
    function getRowInfo($row) {
        const addInfo = getAddRowInfo($row);
        if (addInfo.priceInput && addInfo.itemName) return addInfo;
 
        const manageInfo = getManageRowInfo($row);
        if (manageInfo.priceInput && manageInfo.itemName) return manageInfo;
 
        return null;
    }
 
    function getVisibleRows() {
        return $("li.clearfix, [class*='item___'], tr").toArray()
            .map(el => $(el))
            .filter($row => $row.is(":visible"));
    }
 
    function findButtonTarget($row, info) {
        if (info.mode === "add") {
            let $target = $row.find(".name-wrap").first();
            if ($target.length) return $target;
 
            $target = $row.children().eq(1);
            if ($target.length) return $target;
        }
 
        if (info.mode === "manage") {
            const $priceInput = $(info.priceInput);
            const $priceBox = $priceInput.closest("div").first();
 
            if ($priceBox.length) return $priceBox;
        }
 
        return $row.children().first();
    }
 
    function cleanupRowButtonsOutsideWorkPages() {
        if (isWorkPage()) return;
 
        $(".qlbh-pda-rowbtn").remove();
        $(".qlbh-pda-rowbtn-target").removeClass("qlbh-pda-rowbtn-target");
    }
 
    function addRowButtons() {
        if (!isWorkPage()) {
            cleanupRowButtonsOutsideWorkPages();
            return;
        }
 
        getVisibleRows().forEach($row => {
            if ($row.find(".qlbh-pda-rowbtn").length) return;
 
            const info = getRowInfo($row);
            if (!info || !info.priceInput || !info.itemName) return;
 
            if (shouldAutoSkipInfo(info)) return;
 
            const $target = findButtonTarget($row, info);
            if (!$target || !$target.length) return;
 
            $target.css("position", "relative");
            $target.addClass("qlbh-pda-rowbtn-target");
 
            const $btn = $('<button type="button" class="qlbh-pda-rowbtn" title="Questionably Legal price check">✓</button>');
 
            $btn.on("click", async function (e) {
                e.preventDefault();
                e.stopPropagation();
 
                if (busy) return;
                busy = true;
 
                try {
                    $btn.text("…");
                    const freshInfo = getRowInfo($row);
 
                    if (shouldAutoSkipInfo(freshInfo)) {
                        clearInsertedValuesForInfo(freshInfo);
                        $btn.text("✓");
                        return;
                    }
 
                    await fillPriceForRow(freshInfo);
                    $btn.text("✓");
                } finally {
                    busy = false;
                }
            });
 
            $target.append($btn);
        });
    }
 
    function getAddRowMaxQty($row) {
        let qty = cleanNumber($row.find(".item-amount.qty").first().text());
 
        if (!qty) {
            const text = $row.text() || "";
            const match = text.match(/x\s*([\d,]+)/i);
            if (match) qty = cleanNumber(match[1]);
        }
 
        return qty;
    }
 
    function getManageRowAmount($row) {
        if (!$row || !$row.length) return 0;
 
        const possibleTexts = [
            $row.find(".item-amount.qty").first().text(),
            $row.find('[class*="amount"], [class*="quantity"], [class*="qty"]').not("input").text(),
            $row.find('[class*="desc"], .name-wrap, b').text(),
            $row.text()
        ];
 
        for (const source of possibleTexts) {
            const text = String(source || "");
 
            let match = text.match(/x\s*([\d,]+)/i);
            if (match) return cleanNumber(match[1]);
 
            match = text.match(/([\d,]+)\s*x/i);
            if (match) return cleanNumber(match[1]);
        }
 
        return 0;
    }
 
    function findManageRemoveInput($row, info) {
        if (!$row || !$row.length) return $();
 
        const priceInput = info && info.priceInput ? info.priceInput : null;
 
        let $input = $row.find('[class*="remove"] input').filter(function () {
            return this !== priceInput;
        }).first();
 
        if ($input.length) return $input;
 
        $input = $row.find('[class*="removeMobile"] input').filter(function () {
            return this !== priceInput;
        }).first();
 
        if ($input.length) return $input;
 
        $input = $row.find("input").filter(function () {
            if (this === priceInput) return false;
 
            const $el = $(this);
            const cls = String(this.className || "").toLowerCase();
            const name = String($el.attr("name") || "").toLowerCase();
            const placeholder = String($el.attr("placeholder") || "").toLowerCase();
            const aria = String($el.attr("aria-label") || "").toLowerCase();
 
            if (cls.includes("money") || cls.includes("price")) return false;
 
            return (
                cls.includes("remove") ||
                name.includes("remove") ||
                placeholder.includes("remove") ||
                aria.includes("remove")
            );
        }).first();
 
        if ($input.length) return $input;
 
        return $row.find("input").filter(function () {
            if (this === priceInput) return false;
 
            const cls = String(this.className || "").toLowerCase();
            const $el = $(this);
            const type = String($el.attr("type") || "").toLowerCase();
 
            if (cls.includes("money") || cls.includes("price")) return false;
            if (type === "hidden" || type === "checkbox" || type === "radio") return false;
 
            return true;
        }).last();
    }
 
    function addManageRemoveFillButtons() {
        if (!isManagePage()) return;
 
        getVisibleRows().forEach($row => {
            if ($row.find(".qlbh-pda-removefill").length) return;
 
            const info = getRowInfo($row);
            if (!info || info.mode !== "manage") return;
 
            const amount = getManageRowAmount($row);
            if (!amount) return;
 
            const $removeInput = findManageRemoveInput($row, info);
            if (!$removeInput.length) return;
 
            const $target = $removeInput.parent();
            if (!$target.length) return;
 
            $target.css("position", "relative");
            $target.addClass("qlbh-pda-removefill-target");
 
            const $btn = $('<button type="button" class="qlbh-pda-removefill" title="Fill remove amount">All</button>');
 
            $btn.on("click", function (e) {
                e.preventDefault();
                e.stopPropagation();
 
                const freshInfo = getRowInfo($row);
                const freshAmount = getManageRowAmount($row) || amount;
                const $freshRemoveInput = findManageRemoveInput($row, freshInfo || info);
 
                if (!$freshRemoveInput.length || !freshAmount) return;
 
                setReactInputValue($freshRemoveInput[0], String(freshAmount));
            });
 
            $target.append($btn);
        });
    }
 
    async function openManageSummaryAndFill(summaryInfo, options = {}) {
        if (!summaryInfo || !summaryInfo.row || !summaryInfo.row.length || !summaryInfo.itemName) {
            return false;
        }

        const $sheet = $(".qlbh-pda-sheet").last();

        followPdaQuickActiveRow(summaryInfo, { force: true });

        if ($sheet.length) {
            scheduleActiveRowAlign(summaryInfo, $sheet);
        }

        setStatus("Opening " + summaryInfo.itemName + "...");
        await sleep(120);

        let expandedInfo = getRowInfo(summaryInfo.row);

        if (!expandedInfo || !expandedInfo.priceInput) {
            const $expand = getManageExpandButton(summaryInfo.row);
            if (!isSafePdaVisualExpand($expand)) {
                setStatus("Expand " + summaryInfo.itemName + " manually in Torn");
                return false;
            }

            $expand[0].click();
            await sleep(180);
            expandedInfo = await waitForManageExpandedInfo(summaryInfo, $sheet);
        }

        if (!expandedInfo || !expandedInfo.priceInput || !expandedInfo.itemName) {
            setStatus("Could not open " + summaryInfo.itemName);
            return false;
        }

        // Expanded row can change height/position; only update border here to avoid a second scroll bounce.
        setPdaActiveRowHighlight(expandedInfo);

        return await fillPriceForRow(expandedInfo, options);
    }


    function getPdaQuickManageKey(info) {
        if (!info || !info.row || !info.row.length) return "";

        const name = cleanItemName(info.itemName || getManageSummaryName(info.row));
        const amount = getManageRowAmount(info.row) || 0;
        const text = String(info.row.text() || "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 180);

        return `${name}|${amount}|${text}`;
    }

    function getPdaManageScrollRoot() {
        const firstSummary = getManageSummaryRows()[0];
        const firstEl = firstSummary?.row?.[0] || document.querySelector('[class*="item___"], tr, input.input-money') || document.body;
        return getScrollParent(firstEl);
    }

    function getPdaScrollTop(root) {
        if (!root || root === document.scrollingElement || root === document.documentElement || root === document.body) {
            return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
        }

        return root.scrollTop || 0;
    }

    function getPdaScrollHeight(root) {
        if (!root || root === document.scrollingElement || root === document.documentElement || root === document.body) {
            return Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
        }

        return root.scrollHeight || 0;
    }

    function getPdaClientHeight(root) {
        if (!root || root === document.scrollingElement || root === document.documentElement || root === document.body) {
            return window.innerHeight || document.documentElement.clientHeight || 0;
        }

        return root.clientHeight || 0;
    }

    function pdaManageAtBottom(root) {
        return getPdaScrollTop(root) + getPdaClientHeight(root) >= getPdaScrollHeight(root) - 18;
    }

    function scrollPdaManageDown(root) {
        return;
    }

    function getPdaHighlightElementForInfo(info) {
        if (!info) return null;

        if (info.priceInput && document.body.contains(info.priceInput)) {
            const closest = info.priceInput.closest(
                "li.clearfix, [class*='item___'], [class*='item-row'], [class*='itemRow'], tr"
            );

            if (closest) return closest;
        }

        if (info.row && info.row.length && document.body.contains(info.row[0])) {
            return info.row[0];
        }

        return null;
    }

    function clearPdaActiveRowHighlight() {
        $(".qlbh-pda-active-row").removeClass("qlbh-pda-active-row");
    }

    function setPdaActiveRowHighlight(info) {
        clearPdaActiveRowHighlight();

        const el = getPdaHighlightElementForInfo(info);
        if (!el) return null;

        el.classList.add("qlbh-pda-active-row");
        return el;
    }

    let lastPdaQuickFollowAt = 0;

    function followPdaQuickActiveRow(info, options = {}) {
        return;
    }

    async function checkAllVisibleItems() {
        if (busy) return;
        if (!isManagePage()) return;
 
        if (!await ensureItemsDb()) return;
 
        busy = true;
 
        const $quickBtn = $("#qlbh-pda-checkall");
        const oldText = $quickBtn.text() || "Quick price set";
        const processed = new Set();
        const failedKeys = new Set();
 
        let done = 0;
        let changed = 0;
        let failed = 0;
        let idlePasses = 0;
        let lastScrollTop = -1;
 
        try {
            closeMobileSheet({ clearQty: false });
            setStatus("Quick price set scanning...");
 
            while (isManagePage()) {
                const summaries = getManageSummaryRows()
                    .filter(info =>
                        info &&
                        info.itemName &&
                        info.row &&
                        info.row.length &&
                        !shouldAutoSkipInfo(info)
                    );

                const nextSummary = summaries.find(info => {
                    const key = getPdaQuickManageKey(info);
                    return key && !processed.has(key) && !failedKeys.has(key);
                });
 
                if (nextSummary) {
                    idlePasses = 0;

                    const key = getPdaQuickManageKey(nextSummary);
                    done++;

                    $quickBtn.text(`${done}...`);
                    setStatus(`Quick price set: ${done} - ${nextSummary.itemName}`);
                    followPdaQuickActiveRow(nextSummary, { force: true });
 
                    const ok = await openManageSummaryAndFill(nextSummary, {
                        noPopup: true,
                        priceTimeoutMs: 5500
                    });
 
                    if (ok) {
                        changed++;
                        if (key) processed.add(key);
                        $quickBtn.text(`${changed} set`);
                        setStatus(`Quick price set: ${changed} set - ${nextSummary.itemName}`);
                    } else {
                        failed++;
                        if (key) failedKeys.add(key);
                        $quickBtn.text(`Fail ${failed}`);
                        setStatus(`Quick price set: failed/skipped - ${nextSummary.itemName}`);
                    }
 
                    await sleep(180);
                    continue;
                }
 
                const scrollRoot = getPdaManageScrollRoot();
 
                if (pdaManageAtBottom(scrollRoot)) {
                    break;
                }
 
                const beforeTop = getPdaScrollTop(scrollRoot);
 
                if (beforeTop === lastScrollTop) idlePasses++;
                else idlePasses = 0;
 
                lastScrollTop = beforeTop;
 
                if (idlePasses >= 8) {
                    break;
                }
 
                $quickBtn.text(`Scroll ${changed}`);
                setStatus(`Quick price set: scrolling for more items... ${changed} set`);
                scrollPdaManageDown(scrollRoot);
 
                await sleep(520);
            }
 
            if (!done) {
                alert("No managed Bazaar items found.");
                setStatus("No managed Bazaar items found");
                $quickBtn.text("No items");
            } else {
                $quickBtn.text(failed ? `Done ${changed}/${done}` : "Done ✓");
                setStatus(failed ? `Quick price set done - ${changed} set, ${failed} failed/skipped` : "Quick price set done - ready to save");
            }
 
            setTimeout(() => {
                $quickBtn.text(oldText || "Quick price set");
            }, 3000);
        } finally {
            clearPdaActiveRowHighlight();
            busy = false;
        }
    }

    function updateTopButtons() {
        const $settings = $("#qlbh-pda-settings");
        if ($settings.length) {
            $settings.text(settings.apiKey && settings.apiKey.trim() ? "Settings" : "Set API");
        }
 
        const $bf = $("#qlbh-pda-bf-small");
        if ($bf.length) {
            $bf.text(settings.blackFriday ? "BF ON" : "BF");
            $bf.toggleClass("qlbh-pda-bf-on", !!settings.blackFriday);
        }
    }
 
    function addTopControls() {
        const $container = findBazaarContentContainer();
        if (!$container || !$container.length) return;
 
        if (!$("#qlbh-pda-topbar-wrap").length) {
            const html = `
                <div id="qlbh-pda-topbar-wrap">
                    <div id="qlbh-pda-topbar">
                        <div class="qlbh-pda-top-left">
                            <span class="qlbh-pda-top-title">QL Helper</span>
                            <span id="qlbh-pda-status">Fetch: ${lastFetchText()}</span>
                        </div>
 
                        <div class="qlbh-pda-top-actions">
                            <div class="qlbh-pda-button-row">
                                <button id="qlbh-pda-settings" type="button">${settings.apiKey ? "Settings" : "Set API"}</button>
                                <button id="qlbh-pda-fetch-small" type="button">Fetch</button>
                                <button id="qlbh-pda-checkall" type="button">Quick price set</button>
                                <button id="qlbh-pda-bf-small" type="button">${settings.blackFriday ? "BF ON" : "BF"}</button>
                            </div>
                            <a aria-label="XANAX donations appreciated" title="XANAX donations appreciated" class="qlbh-donate-link qlbh-pda-donate-link" href="https://www.torn.com/profiles.php?XID=4254205" target="_blank" rel="noopener noreferrer">💊 Donation</a>
                        </div>
                    </div>
                </div>
            `;
 
            $container.before(html);
 
            $("#qlbh-pda-settings").on("click", function (e) {
                e.preventDefault();
                e.stopPropagation();
                openPdaSettings();
            });
 
            $("#qlbh-pda-fetch-small").on("click", async function (e) {
                e.preventDefault();
                e.stopPropagation();
 
                if (!settings.apiKey || !settings.apiKey.trim()) {
                    await askForApiKey();
                    return;
                }
 
                await fetchTornItems(false);
            });

            $("#qlbh-pda-checkall").on("click", async function (e) {
                e.preventDefault();
                e.stopPropagation();
                await checkAllVisibleItems();
            });

            $("#qlbh-pda-bf-small").on("click", function (e) {
                e.preventDefault();
                e.stopPropagation();
 
                settings.blackFriday = !settings.blackFriday;
                saveSettings();
            });
        }
 
        updateTopButtons();
        setStatus("Fetch: " + lastFetchText());
    }
 
    function findBazaarContentContainer() {
        const $saveOrAdd = $("button, input[type='button'], input[type='submit'], a").filter(function () {
            const text = ($(this).text() || $(this).val() || "").trim().toLowerCase();
            return text.includes("save changes") || text.includes("add to bazaar");
        }).first();
 
        if ($saveOrAdd.length) {
            const $candidate = $saveOrAdd.closest("div").filter(function () {
                const text = ($(this).text() || "").toLowerCase();
                return text.includes("manage your bazaar") || text.includes("add items to your bazaar");
            }).first();
 
            if ($candidate.length) return $candidate;
        }
 
        const $title = $("div, span, h3, h4, h5").filter(function () {
            const own = ($(this).clone().children().remove().end().text() || "").trim().toLowerCase();
            return own === "manage your bazaar" || own === "add items to your bazaar";
        }).first();
 
        if ($title.length) {
            const $parent = $title.closest("div").first();
            if ($parent.length) return $parent;
        }
 
        return $();
    }
 
    function setupPdaSettingsAccordion() {
        const $cards = $(".qlbh-pda-settings-fresh .qlbh-settings-card");

        $cards.each(function (index) {
            const $card = $(this);
            const $title = $card.children(".qlbh-section-title").first();
            if (!$title.length) return;

            const titleText = $title.text().replace(/\s+/g, " ").trim();
            const shouldOpen = (!settings.apiKey && index === 0) || titleText.includes("Pricing");

            $card.toggleClass("qlbh-card-open", shouldOpen);
            $title.attr({
                role: "button",
                tabindex: "0",
                "aria-expanded": shouldOpen ? "true" : "false"
            });
            $title.append('<span class="qlbh-card-chevron" aria-hidden="true">⌄</span>');

            const toggle = () => {
                const opening = !$card.hasClass("qlbh-card-open");
                $card.toggleClass("qlbh-card-open", opening);
                $title.attr("aria-expanded", opening ? "true" : "false");
            };

            $title.on("click", toggle);
            $title.on("keydown", event => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                toggle();
            });
        });
    }

    function openPdaSettings() {
        $(".qlbh-pda-settings-modal").remove();
 
        const html = `
            <div class="qlbh-pda-settings-modal qlbh-settings-fresh-overlay qlbh-pda-settings-fresh-overlay">
                <div class="qlbh-pda-settings-box qlbh-settings-fresh qlbh-pda-settings-fresh" role="dialog" aria-modal="true">
                    <div class="qlbh-settings-head">
                        <div>
                            <div class="qlbh-settings-kicker">PC & PDA · v5.1.0 · Mobile settings</div>
                            <h2>Bazaar Helper Settings</h2>
                            <p>Clean mobile layout. Same working PDA flow, just easier settings.</p>
                        </div>
                        <button id="qlbh-pda-close-settings" class="qlbh-settings-x" type="button" aria-label="Close settings">×</button>
                    </div>

                    <div class="qlbh-settings-status-card">
                        <div>
                            <span>Latest item value fetch</span>
                            <b id="qlbh-pda-refresh-status">${escapeHtml(lastFetchText())}</b>
                        </div>
                        <button id="qlbh-pda-fetch" class="qlbh-settings-accent" type="button">Fetch prices</button>
                    </div>

                    <div class="qlbh-settings-grid">
                        <section class="qlbh-settings-card qlbh-settings-card-wide">
                            <div class="qlbh-section-title">
                                <span>🔑</span>
                                <div>
                                    <b>API</b>
                                    <small>Public Torn API key</small>
                                </div>
                            </div>
                            <label>Public API key</label>
                            <input id="qlbh-pda-api" type="text" value="${escapeHtml(settings.apiKey || "")}" placeholder="Paste Torn Public API key">
                            <div class="qlbh-tip">Use a <b>Public</b> Torn API key. The key and returned Torn data are stored only in this browser. The key is sent only to <b>api.torn.com</b> and is never sent to Weav3r. Public item IDs are automatically sent to Weav3r for Bazaar price results. <a href="https://weav3r.dev/terms-of-service" target="_blank" rel="noopener noreferrer">Terms</a> · <a href="https://weav3r.dev/privacy-policy" target="_blank" rel="noopener noreferrer">Privacy</a></div>
                        </section>

                        <section class="qlbh-settings-card">
                            <div class="qlbh-section-title">
                                <span>💰</span>
                                <div>
                                    <b>Pricing</b>
                                    <small>Source and undercut</small>
                                </div>
                            </div>

                            <label>Primary source</label>
                            <select id="qlbh-pda-source">
                                <option value="bazaar">Bazaar/weav3r</option>
                                <option value="itemmarket">Item Market</option>
                                <option value="best">Best safe price</option>
                            </select>

                            <label>Price choice</label>
                            <select id="qlbh-pda-price-choice">
                                <option value="firstsafe">First safe price / avoid scam</option>
                                <option value="cheapest">Cheapest price</option>
                                <option value="second">2nd cheapest</option>
                                <option value="third">3rd cheapest</option>
                            </select>

                            <label class="qlbh-range-label">Scam sensitivity <span id="qlbh-pda-scam-gap-label">${settings.scamGapPercent || 15}%</span></label>
                            <input id="qlbh-pda-scam-gap" type="range" min="5" max="60" step="1" value="${settings.scamGapPercent || 15}">
                            <div class="qlbh-tip">Recommended: <b>First safe price</b>. If #1 looks like bait/scam-low, it skips to the first listing that does not look suspicious.</div>

                            <div class="qlbh-two-col">
                                <div>
                                    <label>Margin type</label>
                                    <select id="qlbh-pda-margin-type">
                                        <option value="absolute">Absolute $</option>
                                        <option value="percentage">Percentage %</option>
                                    </select>
                                </div>
                                <div>
                                    <label>Margin value</label>
                                    <input id="qlbh-pda-margin" type="number" step="0.1" value="${settings.marginValue}">
                                </div>
                            </div>
                            <div class="qlbh-tip">Recommended: <b>Bazaar/weav3r</b>, <b>Absolute $</b>, margin <b>-1</b>.</div>
                        </section>

                        <section class="qlbh-settings-card">
                            <div class="qlbh-section-title">
                                <span>⚙</span>
                                <div>
                                    <b>Pricing profile</b>
                                    <small>Safe presets you can adjust</small>
                                </div>
                            </div>
                            <label>Apply preset</label>
                            <select id="qlbh-pda-profile">
                                <option value="">Custom / unchanged</option>
                                <option value="fast">Fast sale</option>
                                <option value="balanced">Balanced</option>
                                <option value="profit">Maximum profit</option>
                            </select>
                            <div class="qlbh-tip">A preset only fills the pricing fields. Review them, then press <b>Save settings</b>.</div>
                        </section>

                        <section class="qlbh-settings-card">
                            <div class="qlbh-section-title">
                                <span>🛡️</span>
                                <div>
                                    <b>Torn-safe workflow</b>
                                    <small>Local preparation only</small>
                                </div>
                            </div>
                            <div class="qlbh-tip">Like Weav3r's Customizable Bazaar Filler, the helper may prepare local quantity, variant and price fields and expand local PDA rows. It never submits Add/Save, buys anything or makes an automatic non-API Torn request.</div>
                        </section>

                        <section class="qlbh-settings-card">
                            <div class="qlbh-section-title">
                                <span>🛒</span>
                                <div>
                                    <b>Black Friday</b>
                                    <small>Special fixed pricing</small>
                                </div>
                            </div>
                            <label>Black Friday price</label>
                            <input id="qlbh-pda-bf-price" type="number" min="1" step="1" value="${settings.blackFridayPrice || 1}">
                            <div class="qlbh-tip">When Black Friday mode is enabled, this fixed price is used instead of market pricing.</div>
                        </section>

                        <section class="qlbh-settings-card">
                            <div class="qlbh-section-title">
                                <span>🪟</span>
                                <div>
                                    <b>Popup</b>
                                    <small>Mobile sheet display</small>
                                </div>
                            </div>
                            <label>Prices shown</label>
                            <input id="qlbh-pda-popup-count" type="number" min="1" max="20" step="1" value="${settings.popupPriceCount || 3}">
                            <div class="qlbh-tip">Controls how many Bazaar and Item Market prices are shown in the PDA popup.</div>
                        </section>

                        <section class="qlbh-settings-card">
                            <div class="qlbh-section-title">
                                <span>🔄</span>
                                <div>
                                    <b>Auto fetch</b>
                                    <small>Background item values</small>
                                </div>
                            </div>
                            <label>Fetch interval seconds</label>
                            <input id="qlbh-pda-auto-fetch-seconds" type="number" min="5" max="300" step="1" value="${settings.autoFetchSeconds || 10}">
                            <div class="qlbh-tip">When enabled, the script updates Torn item values quietly in the background about every 10 seconds.</div>
                        </section>

                        <section class="qlbh-settings-card qlbh-settings-card-wide">
                            <div class="qlbh-section-title">
                                <span>✅</span>
                                <div>
                                    <b>Modes</b>
                                    <small>Enable or disable protection</small>
                                </div>
                            </div>
                            <div class="qlbh-switch-grid">
                                <label class="qlbh-switch"><input id="qlbh-pda-popup-enabled" type="checkbox"><span></span><b>Show price popup</b></label>
                                <label class="qlbh-switch"><input id="qlbh-pda-bf" type="checkbox"><span></span><b>Black Friday mode</b></label>
                                <label class="qlbh-switch"><input id="qlbh-pda-clamp-mv" type="checkbox"><span></span><b>Never below Market Value</b></label>
                                <label class="qlbh-switch"><input id="qlbh-pda-store" type="checkbox"><span></span><b>Never below store sell price</b></label>
                                <label class="qlbh-switch"><input id="qlbh-pda-auto-fetch" type="checkbox"><span></span><b>Auto fetch in background</b></label>
                            </div>
                        </section>

                        <section class="qlbh-settings-card qlbh-settings-card-wide">
                            <div class="qlbh-section-title">
                                <span>🧰</span>
                                <div>
                                    <b>Backup & diagnostics</b>
                                    <small>Move settings or make bug reports</small>
                                </div>
                            </div>
                            <div class="qlbh-two-col">
                                <button id="qlbh-pda-export" class="qlbh-settings-small-action" type="button">Export settings</button>
                                <button id="qlbh-pda-import" class="qlbh-settings-small-action" type="button">Import settings</button>
                            </div>
                            <button id="qlbh-pda-diagnostics" class="qlbh-settings-small-action" type="button">Show diagnostics</button>
                            <div class="qlbh-tip">Backups and diagnostics never contain your API key.</div>
                        </section>
                    </div>

                    <div class="qlbh-settings-donate-row">
                        <a title="XANAX donations appreciated" class="qlbh-donate-link qlbh-settings-donate-link" href="https://www.torn.com/profiles.php?XID=4254205" target="_blank" rel="noopener noreferrer">💊 Donation</a>
                    </div>

                    <div class="qlbh-settings-bottom">
                        <button id="qlbh-pda-save" class="qlbh-settings-save" type="button">Save settings</button>
                        <button id="qlbh-pda-close-settings-bottom" class="qlbh-settings-cancel" type="button">Cancel</button>
                    </div>
                </div>
            </div>
        `;
 
        $("body").append(html);
        setupPdaSettingsAccordion();
 
        $("#qlbh-pda-source").val(settings.source);
        $("#qlbh-pda-price-choice").val(settings.priceChoice || "firstsafe");
        $("#qlbh-pda-margin-type").val(settings.marginType);
        $("#qlbh-pda-bf").prop("checked", settings.blackFriday);
        $("#qlbh-pda-popup-enabled").prop("checked", settings.showPopup !== false);
        $("#qlbh-pda-clamp-mv").prop("checked", !!settings.clampMarketValue);
        $("#qlbh-pda-store").prop("checked", settings.neverBelowStore !== false);
        $("#qlbh-pda-auto-fetch").prop("checked", settings.autoFetchEnabled !== false);

        $("#qlbh-pda-scam-gap").on("input change", function () {
            $("#qlbh-pda-scam-gap-label").text(String($(this).val() || 15) + "%");
        });
        $("#qlbh-pda-profile").on("change", function () {
            applyPdaPricingProfile($(this).val());
        });
        $("#qlbh-pda-export").on("click", exportPdaSettings);
        $("#qlbh-pda-import").on("click", () => {
            if (importPdaSettings()) {
                $(".qlbh-pda-settings-modal").remove();
                openPdaSettings();
            }
        });
        $("#qlbh-pda-diagnostics").on("click", showPdaDiagnostics);
 
        $("#qlbh-pda-close-settings, #qlbh-pda-close-settings-bottom").on("click", () => $(".qlbh-pda-settings-modal").remove());
 
        $("#qlbh-pda-save").on("click", async () => {
            settings.apiKey = $("#qlbh-pda-api").val().trim();
            settings.source = $("#qlbh-pda-source").val();
            settings.priceChoice = $("#qlbh-pda-price-choice").val() || "firstsafe";
            settings.scamGapPercent = Math.max(5, Math.min(60, Number($("#qlbh-pda-scam-gap").val() || 15)));
            settings.marginType = $("#qlbh-pda-margin-type").val();
            settings.marginValue = Number($("#qlbh-pda-margin").val() || -1);
            settings.popupPriceCount = Math.max(1, Math.min(20, Number($("#qlbh-pda-popup-count").val() || 3)));
            settings.blackFridayPrice = Math.max(1, Number($("#qlbh-pda-bf-price").val() || 1));
            settings.blackFriday = $("#qlbh-pda-bf").is(":checked");
            settings.showPopup = $("#qlbh-pda-popup-enabled").is(":checked");
            settings.clampMarketValue = $("#qlbh-pda-clamp-mv").is(":checked");
            settings.neverBelowStore = $("#qlbh-pda-store").is(":checked");
            settings.autoFetchEnabled = $("#qlbh-pda-auto-fetch").is(":checked");
            settings.autoFetchSeconds = Math.max(5, Math.min(300, Number($("#qlbh-pda-auto-fetch-seconds").val() || 10)));
 
            saveSettings();
            $(".qlbh-pda-settings-modal").remove();
 
            if (settings.apiKey && !Object.keys(itemDb || {}).length) {
                await fetchTornItems(false);
            }
        });
 
        $("#qlbh-pda-fetch").on("click", async () => {
            settings.apiKey = $("#qlbh-pda-api").val().trim();
            saveSettings();
            $("#qlbh-pda-refresh-status").text("Fetching...");
            const ok = await fetchTornItems(false);
            $("#qlbh-pda-refresh-status").text(ok ? lastFetchText() + " ✓" : "Fetch failed");
        });
    }
 
    function watchCancelRemoveButtons() {
        if (window.__qlbhPdaCancelWatcherInstalled) return;
        window.__qlbhPdaCancelWatcherInstalled = true;
 
        $(document).on("click.qlbhCancelWatcher", "button, a, input[type='button'], input[type='submit'], [role='button']", function () {
            const $btn = $(this);
            const text = String(
                $btn.text() ||
                $btn.val() ||
                $btn.attr("aria-label") ||
                $btn.attr("title") ||
                ""
            ).trim().toLowerCase();
 
            const looksLikeCancel =
                text.includes("cancel") ||
                text.includes("remove") ||
                text.includes("clear") ||
                text.includes("delete") ||
                text.includes("discard") ||
                text.includes("fortryd") ||
                text.includes("fjern") ||
                text.includes("slet") ||
                text.includes("ryd");
 
            if (!looksLikeCancel) return;
            if (!isAddPage()) return;
 
            const $row = $btn.closest("li.clearfix, [class*='item___'], tr");
            let info = null;
 
            if ($row.length) {
                info = getRowInfo($row);
            }
 
            if (info && info.mode === "add") {
                clearQtyForInfo(info);
            } else if (activeSheetInfo && activeSheetInfo.mode === "add") {
                clearQtyForInfo(activeSheetInfo);
            }
 
            closeMobileSheet({
                clearQty: true,
                info: info || activeSheetInfo
            });
        });
    }
 
    function watchActiveRowRemoved() {
        if (window.__qlbhPdaRowRemovedWatcherInstalled) return;
        window.__qlbhPdaRowRemovedWatcherInstalled = true;
 
        const observer = new MutationObserver(() => {
            if (!activeSheetInfo || !activeSheetInfo.row || !$(".qlbh-pda-sheet").length) return;
 
            const rowEl = activeSheetInfo.row[0];
 
            if (rowEl && !document.body.contains(rowEl)) {
                closeMobileSheet({
                    clearQty: false
                });
            }
        });
 
        observer.observe(document.body, {
            childList: true,
            subtree: true
        });
    }
 
    function updateBottomSpacerHeight($sheet) {
        const $spacer = $("#qlbh-pda-bottom-spacer");
 
        if (!$spacer.length) return;
 
        let height = Math.max(260, Math.round(window.innerHeight * 0.48));
 
        if ($sheet && $sheet.length) {
            const rect = $sheet[0].getBoundingClientRect();
 
            if (rect && rect.height) {
                height = Math.max(height, Math.round(rect.height + 170));
            }
        }
 
        $spacer.css({
            height: height + "px",
            minHeight: height + "px"
        });
    }
 
    function addBottomScrollSpacer() {
        if (!isWorkPage()) {
            $("#qlbh-pda-bottom-spacer").remove();
            return;
        }
 
        if (!$("#qlbh-pda-bottom-spacer").length) {
            $("body").append('<div id="qlbh-pda-bottom-spacer"></div>');
        }
 
        const $sheet = $(".qlbh-pda-sheet").last();
        updateBottomSpacerHeight($sheet.length ? $sheet : null);
    }
 
    function addStyles() {
        if ($("#qlbh-pda-style").length) return;
 
        const css = `
            #qlbh-pda-bottom-spacer {
                display: block !important;
                width: 100% !important;
                height: 48vh !important;
                min-height: 260px !important;
                pointer-events: none !important;
                opacity: 0 !important;
            }
 
            #qlbh-pda-topbar-wrap { margin: 6px 0 8px 0 !important; }

            .qlbh-pda-active-row {
                outline: 2px solid rgba(240, 195, 106, .98) !important;
                outline-offset: -2px !important;
                border-radius: 8px !important;
                box-shadow:
                    inset 0 0 0 2px rgba(240, 195, 106, .35),
                    0 0 14px rgba(240, 195, 106, .35) !important;
                background-color: rgba(240, 195, 106, .10) !important;
                transition: outline-color .12s ease, box-shadow .12s ease, background-color .12s ease !important;
            }

            tr.qlbh-pda-active-row > td,
            tr.qlbh-pda-active-row > th {
                background-color: rgba(240, 195, 106, .10) !important;
            }
 
            #qlbh-pda-topbar {
                display: flex !important;
                align-items: center !important;
                justify-content: space-between !important;
                gap: 6px !important;
                width: calc(100% - 16px) !important;
                margin: 0 8px !important;
                padding: 6px 7px !important;
                box-sizing: border-box !important;
                border-radius: 7px !important;
                background: linear-gradient(#2f3339, #24272c) !important;
                border: 1px solid rgba(255,255,255,.10) !important;
                box-shadow: inset 0 1px 0 rgba(255,255,255,.05) !important;
                font-family: Arial, sans-serif !important;
            }
 
            .qlbh-pda-top-left {
                min-width: 0 !important;
                flex: 1 1 auto !important;
                display: flex !important;
                flex-direction: column !important;
                gap: 1px !important;
            }
 
            .qlbh-pda-top-title {
                color: #f1f1f1 !important;
                font-size: 12px !important;
                line-height: 14px !important;
                font-weight: 800 !important;
                white-space: nowrap !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
            }
 
            #qlbh-pda-status {
                color: #aaa !important;
                font-size: 9px !important;
                line-height: 12px !important;
                white-space: nowrap !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
            }
 
            .qlbh-pda-top-actions {
                display: flex !important;
                flex-direction: column !important;
                align-items: stretch !important;
                gap: 6px !important;
                flex: 0 0 auto !important;
                max-width: 100% !important;
            }

            .qlbh-pda-donate-link {
                width: 100% !important;
                min-height: 28px !important;
                font-size: 10.5px !important;
                padding: 6px 8px !important;
                border-radius: 9px !important;
            }

            .qlbh-pda-button-row {
                display: flex !important;
                align-items: center !important;
                justify-content: flex-end !important;
                gap: 4px !important;
                width: 100% !important;
            }
 
            #qlbh-pda-settings,
            #qlbh-pda-fetch-small,
            #qlbh-pda-checkall,
            #qlbh-pda-bf-small {
                height: 28px !important;
                padding: 0 6px !important;
                border-radius: 6px !important;
                font-size: 9.5px !important;
                font-weight: 800 !important;
                background: linear-gradient(#5d6269, #3d4249) !important;
                color: #f2f2f2 !important;
                border: 1px solid rgba(255,255,255,.14) !important;
                box-shadow: inset 0 1px 0 rgba(255,255,255,.08) !important;
                margin: 0 !important;
                min-width: 0 !important;
            }
 

            #qlbh-pda-checkall {
                color: #ffd96a !important;
                border-color: rgba(255,217,106,.45) !important;
                white-space: nowrap !important;
            }

            #qlbh-pda-bf-small.qlbh-pda-bf-on {
                color: #79d65c !important;
                border-color: rgba(121,214,92,.45) !important;
            }
 
            .qlbh-pda-rowbtn-target {
                box-sizing: border-box !important;
                overflow: visible !important;
            }
 
            li.clearfix .qlbh-pda-rowbtn-target { padding-right: 6px !important; }
            li.clearfix .qlbh-pda-rowbtn { right: -20px !important; }
 
            .qlbh-pda-rowbtn-target input {
                padding-right: 34px !important;
                box-sizing: border-box !important;
            }
 
            li.clearfix .qlbh-pda-rowbtn-target input {
                padding-right: inherit !important;
            }
 
            .qlbh-pda-rowbtn {
                position: absolute !important;
                right: 5px !important;
                top: 50% !important;
                transform: translateY(-50%) !important;
                width: 22px !important;
                height: 22px !important;
                z-index: 50 !important;
                border-radius: 6px !important;
                border: 1px solid #5b5f66 !important;
                background: linear-gradient(#3b3e42, #25282c) !important;
                color: #f1f1f1 !important;
                font-size: 14px !important;
                font-weight: 900 !important;
                padding: 0 !important;
                margin: 0 !important;
                line-height: 22px !important;
                text-align: center !important;
                box-shadow:
                    inset 0 1px 0 rgba(255,255,255,.08),
                    0 1px 2px rgba(0,0,0,.45) !important;
            }
 
            .qlbh-pda-rowbtn:active {
                background: linear-gradient(#69717b, #434951) !important;
                border-color: #969da7 !important;
            }
 
            .qlbh-pda-removefill-target {
                position: relative !important;
                overflow: visible !important;
            }
 
            .qlbh-pda-removefill-target input {
                padding-right: 32px !important;
                box-sizing: border-box !important;
            }
 
            .qlbh-pda-removefill {
                position: absolute !important;
                right: 4px !important;
                top: 50% !important;
                transform: translateY(-50%) !important;
                width: 28px !important;
                height: 22px !important;
                z-index: 50 !important;
                border-radius: 6px !important;
                border: 1px solid #5b5f66 !important;
                background: linear-gradient(#3b3e42, #25282c) !important;
                color: #f1f1f1 !important;
                font-size: 9px !important;
                font-weight: 900 !important;
                padding: 0 !important;
                margin: 0 !important;
                line-height: 20px !important;
                text-align: center !important;
                box-shadow:
                    inset 0 1px 0 rgba(255,255,255,.08),
                    0 1px 2px rgba(0,0,0,.45) !important;
            }
 
            .qlbh-pda-removefill:active {
                background: linear-gradient(#69717b, #434951) !important;
                border-color: #969da7 !important;
            }
 
            .qlbh-pda-sheet {
                position: fixed !important;
                left: 50% !important;
                right: auto !important;
                bottom: 62px !important;
                width: min(620px, calc(100vw - 16px)) !important;
                transform: translateX(-50%);
                z-index: 999999 !important;
                background: linear-gradient(#30343a, #22252a) !important;
                color: #f1f1f1 !important;
                border: 1px solid rgba(255,255,255,.16) !important;
                border-radius: 12px !important;
                box-shadow: 0 8px 28px rgba(0,0,0,.65) !important;
                padding: 0 !important;
                font-family: Arial, sans-serif !important;
                box-sizing: border-box !important;
                max-height: 65vh !important;
                overflow-y: auto !important;
                -webkit-overflow-scrolling: touch !important;
                touch-action: auto !important;
            }
 
            .qlbh-pda-drag-handle {
                position: sticky !important;
                top: 0 !important;
                z-index: 2 !important;
                background: linear-gradient(#30343a, #292d33) !important;
                border-radius: 12px 12px 0 0 !important;
                padding: 10px 10px 8px 10px !important;
                border-bottom: 1px solid rgba(255,255,255,.08) !important;
                cursor: grab !important;
                touch-action: none !important;
                user-select: none !important;
            }
 
            .qlbh-pda-sheet-content { padding: 0 10px 10px 10px !important; }
 
            .qlbh-pda-grip {
                width: 46px !important;
                height: 5px !important;
                border-radius: 99px !important;
                background: rgba(255,255,255,.28) !important;
                margin: 0 auto 8px auto !important;
            }
 
            .qlbh-pda-head {
                display: flex !important;
                justify-content: space-between !important;
                align-items: flex-start !important;
                gap: 10px !important;
                margin-bottom: 0 !important;
            }
 
            .qlbh-pda-brand {
                color: #aaa !important;
                font-size: 11px !important;
                line-height: 14px !important;
                font-weight: 700 !important;
            }
 
            .qlbh-pda-title {
                color: #fff !important;
                font-size: 15px !important;
                line-height: 19px !important;
                font-weight: 800 !important;
            }
 
            .qlbh-pda-close {
                width: 28px !important;
                height: 28px !important;
                border-radius: 7px !important;
                border: 1px solid rgba(255,255,255,.16) !important;
                background: linear-gradient(#444950, #2c3036) !important;
                color: #fff !important;
                font-size: 20px !important;
                line-height: 20px !important;
                padding: 0 !important;
            }
 
            .qlbh-pda-suggest {
                display: flex !important;
                align-items: center !important;
                justify-content: space-between !important;
                gap: 10px !important;
                padding: 8px 10px !important;
                margin: 10px 0 8px 0 !important;
                border-radius: 8px !important;
                background: rgba(255,255,255,.08) !important;
                border: 1px solid rgba(255,255,255,.10) !important;
            }
 
            .qlbh-pda-suggest span {
                color: #bbb !important;
                font-size: 12px !important;
                font-weight: 700 !important;
            }
 
            .qlbh-pda-suggest b { font-size: 18px !important; }
 
            .qlbh-pda-grid {
                display: grid !important;
                grid-template-columns: 1fr 1fr !important;
                gap: 7px !important;
                margin-top: 8px !important;
            }
 
            .qlbh-pda-grid div {
                background: rgba(0,0,0,.18) !important;
                border: 1px solid rgba(255,255,255,.08) !important;
                border-radius: 7px !important;
                padding: 7px !important;
                min-width: 0 !important;
            }
 
            .qlbh-pda-grid span {
                display: block !important;
                color: #aaa !important;
                font-size: 10px !important;
                line-height: 13px !important;
                margin-bottom: 2px !important;
            }
 
            .qlbh-pda-grid b {
                display: block !important;
                color: #f1f1f1 !important;
                font-size: 12px !important;
                line-height: 15px !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
                white-space: nowrap !important;
            }
 
            .qlbh-pda-warning {
                margin-top: 6px !important;
                padding: 7px !important;
                border-radius: 7px !important;
                background: rgba(244,190,70,.08) !important;
                color: #f1e4c5 !important;
                border: 1px solid rgba(244,190,70,.28) !important;
                border-left: 3px solid #f4be46 !important;
                font-size: 11px !important;
                line-height: 15px !important;
            }

            .qlbh-pda-warning-stack {
                margin-top: 10px !important;
                max-height: 78px !important;
                overflow-y: auto !important;
                -webkit-overflow-scrolling: touch !important;
            }
 
            .qlbh-pda-top-warning-popup {
                position: fixed !important;
                top: max(10px, env(safe-area-inset-top)) !important;
                left: 50% !important;
                right: auto !important;
                width: min(560px, calc(100vw - 20px)) !important;
                transform: translateX(-50%) !important;
                z-index: 2147483647 !important;
                background: rgba(28, 31, 37, .98) !important;
                color: #f4f7fb !important;
                border: 1px solid rgba(244, 190, 70, .34) !important;
                border-radius: 14px !important;
                box-shadow: 0 14px 42px rgba(0,0,0,.62), 0 0 0 1px rgba(255,255,255,.035) !important;
                backdrop-filter: blur(12px) !important;
                -webkit-backdrop-filter: blur(12px) !important;
                font-family: Arial, sans-serif !important;
                font-size: 11px !important;
                line-height: 15px !important;
                overflow: hidden !important;
            }

            .qlbh-pda-top-warning-head {
                display: flex !important;
                justify-content: space-between !important;
                align-items: center !important;
                gap: 10px !important;
                padding: 9px 10px !important;
                border-bottom: 1px solid rgba(255,255,255,.08) !important;
                background: linear-gradient(135deg, rgba(244,190,70,.14), rgba(255,255,255,.025)) !important;
            }

            .qlbh-pda-top-warning-title {
                display: flex !important;
                align-items: center !important;
                gap: 8px !important;
                min-width: 0 !important;
            }

            .qlbh-pda-top-warning-title > span {
                display: flex !important;
                align-items: center !important;
                justify-content: center !important;
                width: 24px !important;
                height: 24px !important;
                flex: 0 0 24px !important;
                border-radius: 8px !important;
                background: rgba(244,190,70,.16) !important;
                border: 1px solid rgba(244,190,70,.35) !important;
                color: #f4be46 !important;
                font-size: 14px !important;
                font-weight: 900 !important;
            }

            .qlbh-pda-top-warning-title b {
                display: block !important;
                color: #fff !important;
                font-size: 11px !important;
            }

            .qlbh-pda-top-warning-title small {
                display: block !important;
                margin-top: 1px !important;
                color: #aeb7c4 !important;
                font-size: 9px !important;
            }

            .qlbh-pda-top-warning-close {
                width: 26px !important;
                height: 26px !important;
                border: 1px solid rgba(255,255,255,.10) !important;
                border-radius: 8px !important;
                background: rgba(255,255,255,.06) !important;
                color: #dce3ec !important;
                font-size: 18px !important;
                line-height: 20px !important;
                font-weight: 900 !important;
            }

            .qlbh-pda-top-warning-body {
                padding: 7px 9px 9px !important;
                max-height: 110px !important;
                overflow-y: auto !important;
                -webkit-overflow-scrolling: touch !important;
            }

            .qlbh-pda-top-warning-body div + div {
                margin-top: 4px !important;
            }

            .qlbh-pda-top-warning-body div {
                position: relative !important;
                padding: 6px 8px 6px 20px !important;
                border-radius: 8px !important;
                background: rgba(244,190,70,.07) !important;
                color: #e8edf4 !important;
            }

            .qlbh-pda-top-warning-body div::before {
                content: "•" !important;
                position: absolute !important;
                left: 8px !important;
                color: #f4be46 !important;
                font-weight: 900 !important;
            }

            .qlbh-pda-actions {
                display: flex !important;
                gap: 7px !important;
                margin-top: 10px !important;
            }

            .qlbh-smart-panel {
                margin-top: 8px !important;
                padding: 8px !important;
                border: 1px solid rgba(143,192,255,.14) !important;
                border-radius: 10px !important;
                background: rgba(143,192,255,.045) !important;
            }

            .qlbh-smart-head {
                display: flex !important;
                align-items: center !important;
                justify-content: space-between !important;
                gap: 8px !important;
                margin-bottom: 6px !important;
            }

            .qlbh-smart-head b,
            .qlbh-smart-head small {
                display: block !important;
            }

            .qlbh-smart-head b { font-size: 11px !important; color: #fff !important; }
            .qlbh-smart-head small { font-size: 8px !important; color: #9ca8b8 !important; }

            .qlbh-smart-favorite {
                width: 28px !important;
                height: 28px !important;
                padding: 0 !important;
                border-radius: 8px !important;
                border: 1px solid rgba(255,255,255,.12) !important;
                background: rgba(255,255,255,.05) !important;
                color: #9ca8b8 !important;
                font-size: 17px !important;
            }

            .qlbh-smart-favorite.active { color: #ffd96a !important; border-color: rgba(255,217,106,.35) !important; }

            .qlbh-smart-stats,
            .qlbh-smart-fields {
                display: grid !important;
                grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                gap: 4px !important;
            }

            .qlbh-smart-stats > div {
                padding: 5px !important;
                border-radius: 7px !important;
                background: rgba(0,0,0,.17) !important;
                min-width: 0 !important;
            }

            .qlbh-smart-stats span,
            .qlbh-smart-stats b {
                display: block !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
                white-space: nowrap !important;
            }

            .qlbh-smart-stats span { color: #9ca8b8 !important; font-size: 8px !important; }
            .qlbh-smart-stats b { color: #e8edf4 !important; font-size: 9px !important; margin-top: 1px !important; }
            .qlbh-trend-up { color: #77dd77 !important; }
            .qlbh-trend-down { color: #ff8d87 !important; }

            .qlbh-smart-fields { margin-top: 5px !important; }
            .qlbh-smart-fields label { margin: 0 !important; color: #aeb7c4 !important; font-size: 8px !important; }
            .qlbh-smart-fields input,
            .qlbh-smart-fields select {
                width: 100% !important;
                height: 28px !important;
                margin-top: 2px !important;
                padding: 3px 5px !important;
                box-sizing: border-box !important;
                border-radius: 6px !important;
                border: 1px solid rgba(255,255,255,.11) !important;
                background: #101319 !important;
                color: #fff !important;
                font-size: 9px !important;
            }

            .qlbh-smart-check {
                display: flex !important;
                align-items: center !important;
                gap: 6px !important;
                margin-top: 6px !important;
                color: #cbd3de !important;
                font-size: 9px !important;
            }

            .qlbh-smart-check input { width: auto !important; }
            .qlbh-smart-actions { display: flex !important; gap: 4px !important; margin-top: 5px !important; }
            .qlbh-smart-actions button { flex: 1 1 0 !important; height: 28px !important; border-radius: 7px !important; font-size: 9px !important; }
            .qlbh-smart-target-hit { margin-top: 5px !important; padding: 5px !important; border-radius: 7px !important; background: rgba(121,214,92,.10) !important; color: #77dd77 !important; font-size: 9px !important; font-weight: 800 !important; text-align: center !important; }
 
            .qlbh-pda-actions button {
                flex: 1 1 0 !important;
                min-width: 0 !important;
                height: 34px !important;
                border-radius: 7px !important;
                border: 1px solid rgba(255,255,255,.16) !important;
                background: linear-gradient(#444950, #2c3036) !important;
                color: #e7e7e7 !important;
                font-size: 11px !important;
                font-weight: 800 !important;
                padding: 0 6px !important;
            }
 
            .qlbh-pda-actions-submit button {
                color: #79d65c !important;
                border-color: rgba(121,214,92,.45) !important;
                font-size: 12px !important;
                background: linear-gradient(#405047, #26352c) !important;
            }
 
            .qlbh-pda-skip,
            .qlbh-pda-actions-secondary button {
                color: #ffd0d0 !important;
                border-color: rgba(255,120,120,.25) !important;
            }
 
            .qlbh-pda-list-section {
                margin-top: 10px !important;
                padding-top: 8px !important;
                border-top: 1px solid rgba(255,255,255,.10) !important;
            }
 
            .qlbh-pda-list-title {
                color: #fff !important;
                font-size: 12px !important;
                line-height: 15px !important;
                font-weight: 900 !important;
                margin-bottom: 6px !important;
            }
 
            .qlbh-pda-empty {
                color: #aaa !important;
                font-size: 11px !important;
                padding: 6px 0 !important;
            }
 
            .qlbh-pda-list-row {
                display: grid !important;
                grid-template-columns: 32px 1fr 54px !important;
                align-items: center !important;
                gap: 7px !important;
                padding: 6px !important;
                margin: 4px 0 !important;
                border-radius: 7px !important;
                background: rgba(0,0,0,.18) !important;
                border: 1px solid rgba(255,255,255,.07) !important;
            }
 
            .qlbh-pda-rank {
                color: #ccc !important;
                font-size: 12px !important;
                font-weight: 900 !important;
            }
 
            .qlbh-pda-list-main { min-width: 0 !important; }
 
            .qlbh-pda-list-main b {
                display: block !important;
                font-size: 13px !important;
                line-height: 16px !important;
            }
 
            .qlbh-pda-list-main span {
                display: block !important;
                color: #aaa !important;
                font-size: 10px !important;
                line-height: 13px !important;
            }
 
            .qlbh-pda-use-listing {
                height: 28px !important;
                border-radius: 6px !important;
                border: 1px solid rgba(255,255,255,.16) !important;
                background: linear-gradient(#444950, #2c3036) !important;
                color: #e7e7e7 !important;
                font-size: 10px !important;
                font-weight: 900 !important;
                padding: 0 4px !important;
            }
 
            .qlbh-pda-settings-modal {
                position: fixed !important;
                inset: 0 !important;
                z-index: 999999 !important;
                background: rgba(0,0,0,.62) !important;
                display: flex !important;
                align-items: center !important;
                justify-content: center !important;
                padding: 12px !important;
                box-sizing: border-box !important;
            }
 
            .qlbh-pda-settings-box {
                width: 100% !important;
                max-width: 420px !important;
                max-height: 88vh !important;
                overflow-y: auto !important;
                background: #2f3237 !important;
                color: #fff !important;
                border: 1px solid #555 !important;
                border-radius: 10px !important;
                padding: 14px !important;
                box-shadow: 0 8px 30px rgba(0,0,0,.55) !important;
                box-sizing: border-box !important;
                font-family: Arial, sans-serif !important;
            }
 
            .qlbh-pda-settings-box h2 {
                margin: 0 0 12px 0 !important;
                font-size: 19px !important;
            }
 
            .qlbh-pda-settings-box label {
                display: block !important;
                margin-top: 10px !important;
                margin-bottom: 4px !important;
                color: #ddd !important;
                font-size: 12px !important;
                font-weight: 800 !important;
            }
 
            .qlbh-pda-settings-box input,
            .qlbh-pda-settings-box select {
                width: 100% !important;
                box-sizing: border-box !important;
                padding: 9px !important;
                background: #3c3f41 !important;
                color: #fff !important;
                border: 1px solid #666 !important;
                border-radius: 5px !important;
                font-size: 14px !important;
            }
 
            .qlbh-pda-check {
                display: flex !important;
                align-items: center !important;
                gap: 8px !important;
            }
 
            .qlbh-pda-check input { width: auto !important; }
 
            .qlbh-pda-settings-actions {
                display: flex !important;
                gap: 7px !important;
                margin-top: 14px !important;
            }
 
            .qlbh-pda-settings-actions button {
                flex: 1 1 0 !important;
                height: 34px !important;
                border-radius: 7px !important;
                border: 1px solid rgba(255,255,255,.16) !important;
                background: linear-gradient(#444950, #2c3036) !important;
                color: #e7e7e7 !important;
                font-size: 11px !important;
                font-weight: 800 !important;
                padding: 0 6px !important;
            }
 
            .qlbh-pda-help {
                margin-top: 10px !important;
                color: #bbb !important;
                font-size: 11px !important;
                line-height: 15px !important;
            }


            /* Fresh settings UI v4.2 */
            .qlbh-settings-fresh-overlay {
                padding: 16px !important;
                background: radial-gradient(circle at top, rgba(80,112,145,.35), rgba(0,0,0,.76) 55%) !important;
                backdrop-filter: blur(4px) !important;
                -webkit-backdrop-filter: blur(4px) !important;
            }

            .qlbh-settings-fresh {
                width: min(880px, 96vw) !important;
                max-height: min(92vh, 900px) !important;
                padding: 0 !important;
                overflow: hidden !important;
                background: #171a20 !important;
                border: 1px solid rgba(255,255,255,.14) !important;
                border-radius: 18px !important;
                box-shadow: 0 22px 70px rgba(0,0,0,.68) !important;
                color: #f4f7fb !important;
                display: flex !important;
                flex-direction: column !important;
                font-family: Arial, sans-serif !important;
            }

            .qlbh-settings-head {
                display: flex !important;
                align-items: flex-start !important;
                justify-content: space-between !important;
                gap: 14px !important;
                padding: 18px 18px 14px !important;
                border-bottom: 1px solid rgba(255,255,255,.1) !important;
                background: linear-gradient(135deg, rgba(84,106,132,.34), rgba(20,23,28,.96)) !important;
                flex: 0 0 auto !important;
            }

            .qlbh-settings-kicker {
                color: #8fc0ff !important;
                font-size: 11px !important;
                font-weight: 900 !important;
                letter-spacing: .06em !important;
                text-transform: uppercase !important;
                margin-bottom: 4px !important;
            }

            .qlbh-settings-head h2 {
                margin: 0 !important;
                font-size: 22px !important;
                line-height: 1.1 !important;
            }

            .qlbh-settings-head p {
                margin: 6px 0 0 !important;
                color: #b7bfcc !important;
                font-size: 12px !important;
                line-height: 1.35 !important;
            }

            .qlbh-settings-x {
                width: 38px !important;
                height: 38px !important;
                min-width: 38px !important;
                margin: 0 !important;
                padding: 0 !important;
                border-radius: 12px !important;
                border: 1px solid rgba(255,255,255,.13) !important;
                background: rgba(255,255,255,.08) !important;
                color: #fff !important;
                font-size: 24px !important;
                line-height: 34px !important;
                font-weight: 800 !important;
                cursor: pointer !important;
            }

            .qlbh-settings-status-card {
                margin: 14px 18px 0 !important;
                padding: 12px !important;
                display: flex !important;
                align-items: center !important;
                justify-content: space-between !important;
                gap: 12px !important;
                border-radius: 14px !important;
                background: rgba(255,255,255,.055) !important;
                border: 1px solid rgba(255,255,255,.09) !important;
                flex: 0 0 auto !important;
            }

            .qlbh-settings-status-card span {
                display: block !important;
                color: #9ca8b8 !important;
                font-size: 11px !important;
                margin-bottom: 2px !important;
            }

            .qlbh-settings-status-card b {
                color: #fff !important;
                font-size: 12px !important;
                font-weight: 800 !important;
            }

            .qlbh-settings-grid {
                padding: 14px 18px 18px !important;
                overflow-y: auto !important;
                display: grid !important;
                grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                gap: 12px !important;
                min-height: 0 !important;
            }

            .qlbh-settings-card {
                background: rgba(255,255,255,.045) !important;
                border: 1px solid rgba(255,255,255,.10) !important;
                border-radius: 16px !important;
                padding: 13px !important;
                min-width: 0 !important;
            }

            .qlbh-settings-card-wide {
                grid-column: 1 / -1 !important;
            }

            .qlbh-section-title {
                display: flex !important;
                align-items: center !important;
                gap: 10px !important;
                margin-bottom: 10px !important;
            }

            .qlbh-section-title > span {
                width: 34px !important;
                height: 34px !important;
                border-radius: 12px !important;
                display: flex !important;
                align-items: center !important;
                justify-content: center !important;
                background: rgba(143,192,255,.14) !important;
                border: 1px solid rgba(143,192,255,.18) !important;
                flex: 0 0 auto !important;
            }

            .qlbh-section-title b {
                display: block !important;
                color: #fff !important;
                font-size: 14px !important;
                line-height: 1.15 !important;
            }

            .qlbh-section-title small {
                display: block !important;
                color: #9ca8b8 !important;
                font-size: 11px !important;
                margin-top: 2px !important;
            }

            .qlbh-settings-fresh label {
                display: block !important;
                margin: 10px 0 5px !important;
                color: #dce4ef !important;
                font-size: 11px !important;
                font-weight: 900 !important;
                letter-spacing: .02em !important;
            }

            .qlbh-settings-fresh input[type="text"],
            .qlbh-settings-fresh input[type="number"],
            .qlbh-settings-fresh select {
                width: 100% !important;
                box-sizing: border-box !important;
                min-height: 38px !important;
                padding: 8px 10px !important;
                margin: 0 !important;
                border-radius: 12px !important;
                background: #101319 !important;
                color: #fff !important;
                border: 1px solid rgba(255,255,255,.13) !important;
                outline: none !important;
                font-size: 13px !important;
            }

            .qlbh-settings-fresh input[type="range"] {
                width: 100% !important;
                margin: 6px 0 0 !important;
                accent-color: #8fc0ff !important;
            }

            .qlbh-range-label {
                display: flex !important;
                align-items: center !important;
                justify-content: space-between !important;
                gap: 10px !important;
            }

            .qlbh-range-label span {
                color: #8fc0ff !important;
                font-size: 12px !important;
            }

            .qlbh-two-col {
                display: grid !important;
                grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                gap: 8px 10px !important;
            }

            .qlbh-tip {
                margin-top: 8px !important;
                color: #b7bfcc !important;
                font-size: 11px !important;
                line-height: 1.35 !important;
                background: rgba(143,192,255,.07) !important;
                border: 1px solid rgba(143,192,255,.13) !important;
                border-left: 3px solid #8fc0ff !important;
                padding: 7px 9px !important;
                border-radius: 10px !important;
            }

            .qlbh-switch-grid {
                display: grid !important;
                grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                gap: 10px !important;
            }

            .qlbh-switch {
                margin: 0 !important;
                display: grid !important;
                grid-template-columns: 42px minmax(0, 1fr) !important;
                align-items: center !important;
                gap: 10px !important;
                padding: 10px !important;
                border-radius: 14px !important;
                background: rgba(255,255,255,.045) !important;
                border: 1px solid rgba(255,255,255,.09) !important;
                cursor: pointer !important;
            }

            .qlbh-switch input {
                position: absolute !important;
                opacity: 0 !important;
                pointer-events: none !important;
            }

            .qlbh-switch span {
                width: 40px !important;
                height: 22px !important;
                border-radius: 999px !important;
                background: rgba(255,255,255,.14) !important;
                border: 1px solid rgba(255,255,255,.12) !important;
                position: relative !important;
                display: block !important;
            }

            .qlbh-switch span::after {
                content: "" !important;
                position: absolute !important;
                width: 18px !important;
                height: 18px !important;
                left: 2px !important;
                top: 2px !important;
                border-radius: 50% !important;
                background: #dfe8f4 !important;
                transition: left .14s ease, background .14s ease !important;
            }

            .qlbh-switch input:checked + span {
                background: rgba(121,214,92,.25) !important;
                border-color: rgba(121,214,92,.55) !important;
            }

            .qlbh-switch input:checked + span::after {
                left: 20px !important;
                background: #77dd77 !important;
            }

            .qlbh-switch b {
                font-size: 12px !important;
                line-height: 1.25 !important;
                color: #edf3fb !important;
            }

            .qlbh-settings-bottom {
                display: flex !important;
                gap: 10px !important;
                padding: 14px 18px 18px !important;
                border-top: 1px solid rgba(255,255,255,.1) !important;
                background: rgba(0,0,0,.18) !important;
                flex: 0 0 auto !important;
            }

            .qlbh-settings-fresh button {
                min-height: 40px !important;
                margin: 0 !important;
                padding: 9px 14px !important;
                border-radius: 12px !important;
                border: 1px solid rgba(255,255,255,.13) !important;
                background: rgba(255,255,255,.08) !important;
                color: #fff !important;
                font-weight: 900 !important;
                cursor: pointer !important;
                font-size: 12px !important;
            }

            .qlbh-settings-accent,
            .qlbh-settings-save {
                background: linear-gradient(135deg, #397fd9, #285caf) !important;
                border-color: rgba(143,192,255,.35) !important;
            }

            .qlbh-settings-save {
                flex: 1 1 auto !important;
            }

            .qlbh-settings-cancel {
                min-width: 110px !important;
                background: rgba(255,255,255,.07) !important;
            }

            .qlbh-settings-small-action {
                width: 100% !important;
                margin-top: 10px !important;
                background: rgba(255,255,255,.07) !important;
            }



            .qlbh-donate-link {
                display: inline-flex !important;
                align-items: center !important;
                justify-content: center !important;
                gap: 6px !important;
                padding: 7px 10px !important;
                border-radius: 12px !important;
                border: 1px solid rgba(255, 215, 90, .45) !important;
                background: linear-gradient(135deg, rgba(255, 215, 90, .18), rgba(255,255,255,.06)) !important;
                color: #ffe680 !important;
                font-weight: 800 !important;
                text-decoration: none !important;
                box-shadow: 0 0 14px rgba(255, 215, 90, .16) !important;
                cursor: pointer !important;
                white-space: nowrap !important;
                max-width: 100% !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
                box-sizing: border-box !important;
            }

            .qlbh-donate-link:hover {
                filter: brightness(1.12) !important;
                text-decoration: none !important;
            }

            .qlbh-pda-donate-link {
                flex: 0 0 auto !important;
                width: 100% !important;
                margin: 0 !important;
                font-size: 11px !important;
                min-height: 30px !important;
                padding: 6px 10px !important;
                white-space: nowrap !important;
            }

            .qlbh-pda-popup-donate,
            .qlbh-settings-donate-link {
                width: 100% !important;
                margin: 10px 0 !important;
                box-sizing: border-box !important;
                font-size: 12px !important;
            }

            .qlbh-settings-donate-row {
                padding: 0 16px 10px !important;
            }

            @media (max-width: 740px) {
                /* Compact PDA layout v4.6.1 */
                #qlbh-pda-topbar-wrap {
                    margin: 4px 0 5px !important;
                }

                #qlbh-pda-topbar {
                    width: calc(100% - 10px) !important;
                    margin: 0 5px !important;
                    padding: 4px 5px !important;
                    gap: 4px !important;
                    border-radius: 10px !important;
                    background: rgba(24, 28, 34, .96) !important;
                    box-shadow: 0 3px 12px rgba(0,0,0,.28), inset 0 1px 0 rgba(255,255,255,.05) !important;
                }

                .qlbh-pda-top-title {
                    font-size: 11px !important;
                    line-height: 12px !important;
                }

                #qlbh-pda-status {
                    font-size: 8px !important;
                    line-height: 10px !important;
                }

                .qlbh-pda-top-actions {
                    flex-direction: row !important;
                    align-items: center !important;
                    gap: 4px !important;
                }

                .qlbh-pda-button-row {
                    gap: 3px !important;
                }

                #qlbh-pda-settings,
                #qlbh-pda-fetch-small,
                #qlbh-pda-checkall,
                #qlbh-pda-bf-small {
                    height: 26px !important;
                    padding: 0 5px !important;
                    border-radius: 7px !important;
                    font-size: 8.5px !important;
                }

                .qlbh-pda-donate-link {
                    width: auto !important;
                    min-width: 72px !important;
                    min-height: 26px !important;
                    height: 26px !important;
                    margin: 0 !important;
                    padding: 0 7px !important;
                    border-radius: 7px !important;
                    font-size: 9px !important;
                    flex: 0 0 auto !important;
                }

                .qlbh-pda-sheet {
                    left: 50% !important;
                    right: auto !important;
                    width: min(620px, calc(100vw - 10px)) !important;
                    transform: translateX(-50%);
                    bottom: 56px !important;
                    max-height: 58vh !important;
                    border-radius: 14px !important;
                    background: rgba(24, 28, 34, .98) !important;
                    box-shadow: 0 12px 38px rgba(0,0,0,.68) !important;
                }

                .qlbh-pda-drag-handle {
                    cursor: ns-resize !important;
                }

                .qlbh-pda-drag-handle {
                    padding: 6px 8px !important;
                    border-radius: 14px 14px 0 0 !important;
                    background: rgba(31, 36, 43, .98) !important;
                }

                .qlbh-pda-grip {
                    width: 34px !important;
                    height: 3px !important;
                    margin-bottom: 5px !important;
                }

                .qlbh-pda-brand {
                    font-size: 9px !important;
                    line-height: 10px !important;
                }

                .qlbh-pda-title {
                    font-size: 13px !important;
                    line-height: 16px !important;
                }

                .qlbh-pda-close {
                    width: 26px !important;
                    height: 26px !important;
                    font-size: 18px !important;
                }

                .qlbh-pda-sheet-content {
                    padding: 0 7px 7px !important;
                }

                .qlbh-pda-suggest {
                    min-height: 34px !important;
                    margin: 6px 0 5px !important;
                    padding: 4px 8px !important;
                    border-radius: 9px !important;
                    background: rgba(143,192,255,.08) !important;
                }

                .qlbh-pda-suggest span {
                    font-size: 10px !important;
                }

                .qlbh-pda-suggest b {
                    font-size: 15px !important;
                }

                .qlbh-pda-grid {
                    grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
                    gap: 4px !important;
                    margin-top: 5px !important;
                }

                .qlbh-pda-grid div {
                    padding: 4px 5px !important;
                    border-radius: 7px !important;
                }

                .qlbh-pda-grid span {
                    font-size: 8px !important;
                    line-height: 10px !important;
                    margin-bottom: 1px !important;
                }

                .qlbh-pda-grid b {
                    font-size: 10px !important;
                    line-height: 12px !important;
                }

                .qlbh-pda-actions {
                    gap: 4px !important;
                    margin-top: 5px !important;
                }

                .qlbh-pda-actions button {
                    height: 30px !important;
                    border-radius: 8px !important;
                    font-size: 10px !important;
                }

                .qlbh-pda-list-section {
                    margin-top: 6px !important;
                    padding-top: 5px !important;
                }

                .qlbh-pda-list-title {
                    margin-bottom: 3px !important;
                    font-size: 10px !important;
                    line-height: 12px !important;
                }

                .qlbh-pda-list-row {
                    grid-template-columns: 22px minmax(0, 1fr) 46px !important;
                    gap: 4px !important;
                    padding: 4px !important;
                    margin: 3px 0 !important;
                }

                .qlbh-settings-fresh-overlay {
                    align-items: flex-end !important;
                    padding: 0 !important;
                }

                .qlbh-settings-fresh {
                    width: 100vw !important;
                    max-width: 100vw !important;
                    height: min(88vh, 720px) !important;
                    max-height: 88vh !important;
                    border-radius: 18px 18px 0 0 !important;
                    border-left: none !important;
                    border-right: none !important;
                    border-bottom: none !important;
                }

                .qlbh-settings-head {
                    padding: 10px 12px 8px !important;
                }

                .qlbh-settings-head h2 {
                    font-size: 16px !important;
                }

                .qlbh-settings-head p {
                    display: none !important;
                }

                .qlbh-settings-kicker {
                    font-size: 9px !important;
                    margin-bottom: 2px !important;
                }

                .qlbh-settings-x {
                    width: 32px !important;
                    min-width: 32px !important;
                    height: 32px !important;
                    border-radius: 9px !important;
                    font-size: 20px !important;
                }

                .qlbh-settings-status-card {
                    margin: 6px 8px 0 !important;
                    padding: 6px 8px !important;
                    border-radius: 10px !important;
                }

                .qlbh-settings-status-card span {
                    font-size: 9px !important;
                }

                .qlbh-settings-status-card b {
                    font-size: 10px !important;
                }

                .qlbh-settings-status-card button {
                    min-height: 30px !important;
                    padding: 5px 9px !important;
                    font-size: 10px !important;
                }

                .qlbh-settings-grid {
                    grid-template-columns: 1fr !important;
                    padding: 7px 8px !important;
                    gap: 5px !important;
                }

                .qlbh-settings-card {
                    border-radius: 11px !important;
                    padding: 7px 8px !important;
                }

                .qlbh-pda-settings-fresh .qlbh-settings-card:not(.qlbh-card-open) > :not(.qlbh-section-title) {
                    display: none !important;
                }

                .qlbh-pda-settings-fresh .qlbh-section-title {
                    margin: 0 !important;
                    gap: 7px !important;
                    cursor: pointer !important;
                    user-select: none !important;
                }

                .qlbh-pda-settings-fresh .qlbh-section-title > span:first-child {
                    width: 27px !important;
                    height: 27px !important;
                    border-radius: 8px !important;
                    font-size: 13px !important;
                }

                .qlbh-pda-settings-fresh .qlbh-section-title b {
                    font-size: 12px !important;
                }

                .qlbh-pda-settings-fresh .qlbh-section-title small {
                    font-size: 9px !important;
                    margin-top: 0 !important;
                }

                .qlbh-card-chevron {
                    width: auto !important;
                    height: auto !important;
                    margin-left: auto !important;
                    border: 0 !important;
                    background: transparent !important;
                    color: #8fc0ff !important;
                    font-size: 18px !important;
                    transform: rotate(-90deg) !important;
                    transition: transform .15s ease !important;
                }

                .qlbh-card-open .qlbh-card-chevron {
                    transform: rotate(0deg) !important;
                }

                .qlbh-pda-settings-fresh .qlbh-card-open .qlbh-section-title {
                    margin-bottom: 6px !important;
                    padding-bottom: 6px !important;
                    border-bottom: 1px solid rgba(255,255,255,.08) !important;
                }

                .qlbh-settings-fresh label {
                    margin: 6px 0 3px !important;
                    font-size: 9.5px !important;
                }

                .qlbh-settings-fresh input[type="text"],
                .qlbh-settings-fresh input[type="number"],
                .qlbh-settings-fresh select {
                    min-height: 32px !important;
                    padding: 5px 7px !important;
                    border-radius: 8px !important;
                    font-size: 11px !important;
                }

                .qlbh-tip {
                    margin-top: 5px !important;
                    padding: 5px 6px !important;
                    border-radius: 7px !important;
                    font-size: 9px !important;
                    line-height: 1.25 !important;
                }

                .qlbh-two-col {
                    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                    gap: 4px 6px !important;
                }

                .qlbh-switch-grid {
                    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                    gap: 5px !important;
                }

                .qlbh-switch {
                    grid-template-columns: 32px minmax(0, 1fr) !important;
                    gap: 6px !important;
                    padding: 6px !important;
                    border-radius: 9px !important;
                }

                .qlbh-switch span {
                    width: 30px !important;
                    height: 18px !important;
                }

                .qlbh-switch span::after {
                    width: 14px !important;
                    height: 14px !important;
                }

                .qlbh-switch input:checked + span::after {
                    left: 14px !important;
                }

                .qlbh-switch b {
                    font-size: 9px !important;
                }

                .qlbh-settings-bottom {
                    gap: 6px !important;
                    padding: 7px 8px calc(7px + env(safe-area-inset-bottom)) !important;
                }

                .qlbh-settings-save,
                .qlbh-settings-cancel {
                    min-height: 36px !important;
                    font-size: 11px !important;
                }

                .qlbh-settings-donate-row {
                    padding: 0 8px 5px !important;
                }

                .qlbh-settings-donate-link {
                    min-height: 28px !important;
                    margin: 4px 0 !important;
                    padding: 4px 7px !important;
                    font-size: 10px !important;
                }
            }

        `;
 
        $("<style id='qlbh-pda-style'>").text(css).appendTo("head");
    }
 
    function resetAutoExpandIfPageChanged() {
        if (location.hash !== lastHashSeen) {
            lastHashSeen = location.hash;
            autoExpandedRows = new WeakSet();
            addExpandQueued = false;
            addExpandRunning = false;
        }
    }
 
    function init() {
        try {
            resetAutoExpandIfPageChanged();
            addStyles();
            watchCancelRemoveButtons();
            watchActiveRowRemoved();
            addTopControls();
            addBottomScrollSpacer();
 
            if (isAddPage()) {
                queueDelayedAutoExpand();
            }
 
            addRowButtons();
            addManageRemoveFillButtons();
        } catch (e) {
            console.error("[QLBH PDA] init error", e);
        }
    }
 

    let qlbhPdaAutoFetchTimer = null;

    function startPdaBackgroundAutoFetch() {
        if (qlbhPdaAutoFetchTimer) return;

        qlbhPdaAutoFetchTimer = setInterval(async () => {
            try {
                if (settings.autoFetchEnabled === false) return;
                if (!settings.apiKey || !settings.apiKey.trim()) return;

                const seconds = Math.max(5, Math.min(300, Number(settings.autoFetchSeconds || 10)));
                if (Date.now() - Number(localStorage.getItem(LAST_FETCH_KEY) || 0) < seconds * 1000 - 500) return;

                await fetchTornItems(false, { silent: true });
            } catch (e) {
                console.warn("[QLBH PDA] background fetch failed", e);
            }
        }, 1000);
    }

    log("Loaded", {
        href: location.href,
        hash: location.hash,
        userAgent: navigator.userAgent
    });
 
    addStyles();
    startPdaBackgroundAutoFetch();

    $(window).off("resize.qlbhSheetFit orientationchange.qlbhSheetFit");
    $(window).on("resize.qlbhSheetFit orientationchange.qlbhSheetFit", () => {
        const $sheet = $(".qlbh-pda-sheet").last();
        if (!$sheet.length) return;
        fitSheetToViewport($sheet);
        updateBottomSpacerHeight($sheet);
        scheduleActiveRowAlign(activeSheetInfo, $sheet);
    });
 
    setInterval(init, 900);
    setTimeout(init, 300);
    setTimeout(init, 900);
    setTimeout(init, 1600);
    setTimeout(init, 2600);
})();
        return;
    }

    (function () {
    "use strict";
 
    const DEFAULTS = {
        apiKey: "",
        primarySource: "bazaar",
        marginType: "absolute",
        marginValue: -1,
        listingIndex: 1,
        badPriceMode: "firstsafe",
        priceChoice: "firstsafe",
        avoidScamPrices: true,
        scamGapPercent: 15,
        showPopup: true,
        blackFriday: false,
        blackFridayPrice: 1,
        clampMarketValue: false,
        neverBelowStore: true,
        anomalyInternal: 0.70,
        anomalyCross: 0.50,
        anomalyMinPrice: 10000,
        compareCount: 3,
        popupPriceCount: 5,
        popupFontSize: 13,
        popupDefaultWidth: 430,
        popupDefaultHeight: 640,
        popupScale: 100,
        autoFetchEnabled: true,
        autoFetchSeconds: 10
    };
 
    const state = {
        settings: loadSettings(),
        itemCache: {},
        marketCache: new Map(),
        bazaarCache: new Map(),
        checkedRows: new Set(),
        rowColors: new Map(),
        currentView: "",
        isRefreshingItems: false,
        isCheckingAll: false,
        isMovingNext: false,
        isAutoExpandQueued: false,
        isAutoExpandRunning: false,
        prefetchPromises: new Map(),
        lastPrefetchedNextKey: "",
        activeHighlightRow: null
    };

    const autoExpandedAddRows = new WeakSet();
 
    function loadSettings() {
        return Object.assign({}, DEFAULTS, GM_getValue("qlbh_settings", {}));
    }
 
    function saveSettings() {
        GM_setValue("qlbh_settings", state.settings);
    }

    function getPcPortableSettings() {
        const copy = Object.assign({}, state.settings);
        delete copy.apiKey;
        copy.source = copy.primarySource;
        delete copy.primarySource;
        return {
            format: "QLBH-settings",
            version: 1,
            exportedAt: new Date().toISOString(),
            settings: copy
        };
    }

    function exportPcSettings() {
        prompt("Copy this Bazaar Helper backup. The API key is intentionally excluded:", JSON.stringify(getPcPortableSettings()));
    }

    function importPcSettings() {
        const raw = prompt("Paste a Bazaar Helper settings backup:");
        if (!raw) return false;

        try {
            const parsed = JSON.parse(raw);
            if (parsed?.format !== "QLBH-settings" || !parsed.settings || typeof parsed.settings !== "object") {
                throw new Error("Not a QLBH settings backup");
            }

            const existingApiKey = state.settings.apiKey;
            const incoming = Object.assign({}, parsed.settings);
            incoming.primarySource = incoming.primarySource || incoming.source || "bazaar";
            if (incoming.primarySource === "best") incoming.primarySource = "bestsafe";
            delete incoming.source;
            delete incoming.apiKey;
            state.settings = Object.assign({}, DEFAULTS, state.settings, incoming, { apiKey: existingApiKey });
            saveSettings();
            alert("Settings imported. Your existing API key was kept.");
            return true;
        } catch (error) {
            alert("Import failed: " + error.message);
            return false;
        }
    }

    function showPcDiagnostics() {
        const report = {
            script: "Questionably Legal Bazaar Helper",
            version: "5.1.0",
            branch: "PC",
            url: location.href,
            userAgent: navigator.userAgent,
            ownUserIdDetected: !!qlbhGetOwnUserId(),
            cachedItems: Object.keys(state.itemCache || {}).length,
            lastItemFetch: localStorage.getItem("qlbh_torn_items_last_refresh") || "never",
            marketCacheEntries: state.marketCache.size,
            bazaarCacheEntries: state.bazaarCache.size,
            settings: getPcPortableSettings().settings
        };
        prompt("Copy this diagnostics report (API key excluded):", JSON.stringify(report, null, 2));
    }

    function applyPcPricingProfile(profile) {
        const profiles = {
            fast: { primarySource: "bestsafe", priceChoice: "firstsafe", marginType: "percentage", marginValue: -1.5, scamGapPercent: 15 },
            balanced: { primarySource: "bazaar", priceChoice: "firstsafe", marginType: "absolute", marginValue: -1, scamGapPercent: 15 },
            profit: { primarySource: "bazaar", priceChoice: "second", marginType: "absolute", marginValue: -1, scamGapPercent: 15 }
        };
        const selected = profiles[profile];
        if (!selected) return;
        $("#qlbh-primary").val(selected.primarySource);
        $("#qlbh-price-choice").val(selected.priceChoice);
        $("#qlbh-margin-type").val(selected.marginType);
        $("#qlbh-margin").val(selected.marginValue);
        $("#qlbh-scam-gap").val(selected.scamGapPercent).trigger("change");
    }
 
    function money(n) {
        if (n === null || n === undefined || isNaN(n)) return "-";
        return "$" + Number(n).toLocaleString("en-US");
    }
 
    function cleanNumber(value) {
        if (value === null || value === undefined) return 0;
        return Number(String(value).replace(/[,$\s]/g, "")) || 0;
    }
 
    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
 
    function setReactInputValue(input, value) {
        if (!input) return;
 
        const previousValue = input.value;
        input.value = value;
 
        const tracker = input._valueTracker;
        if (tracker) tracker.setValue(previousValue);
 
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("keyup", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
    }
 
    function applyMargin(basePrice) {
        const s = state.settings;
        const base = Number(basePrice);
 
        if (!base || isNaN(base)) return 0;
 
        if (s.marginType === "percentage") {
            return Math.round(base * (1 + Number(s.marginValue) / 100));
        }
 
        return Math.round(base + Number(s.marginValue));
    }
 
    function clearPriceCaches() {
        state.marketCache.clear();
        state.bazaarCache.clear();
    }
 
    function getCached(map, key, ttlMs) {
        const cached = map.get(String(key));
        if (!cached) return null;
 
        if (Date.now() - cached.time > ttlMs) {
            map.delete(String(key));
            return null;
        }
 
        return cached.data;
    }
 
    function setCached(map, key, data) {
        map.set(String(key), { time: Date.now(), data });
    }
 
    async function gmGetJson(url, headers = {}) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: "GET",
                url,
                headers,
                onload: (response) => {
                    try {
                        resolve(JSON.parse(response.responseText));
                    } catch (e) {
                        reject(e);
                    }
                },
                onerror: reject
            });
        });
    }
 
    function formatLastFetch() {
        const lastRefresh = Number(localStorage.getItem("qlbh_torn_items_last_refresh") || 0);
        return lastRefresh ? new Date(lastRefresh).toLocaleTimeString() : "never";
    }
 
    function setMarketFetchStatus(mode, text) {
        const btn = document.getElementById("qlbh-fetch-prices");
        const status = document.getElementById("qlbh-market-fetch-status");
 
        if (btn) {
            btn.classList.remove("qlbh-ok", "qlbh-error", "qlbh-loading");
            if (mode) btn.classList.add(mode);
        }
 
        if (status) {
            status.classList.remove("qlbh-ok", "qlbh-error", "qlbh-loading");
            if (mode) status.classList.add(mode);
            status.textContent = text;
        }
    }
 
    function setReadyStatus() {
        setMarketFetchStatus("", `QL Helper ready · Latest market fetch: ${formatLastFetch()}`);
    }
 
    async function refreshTornItems(options = {}) {
        const showErrorAlert = options.showErrorAlert ?? false;
        const showSuccessAlert = options.showSuccessAlert ?? false;
        const silent = options.silent === true;
 
        const apiKey = state.settings.apiKey.trim();
 
        if (!apiKey) {
            if (!silent) setMarketFetchStatus("qlbh-error", "Missing API Key");
            if (showErrorAlert && !silent) alert("Indsæt din Torn API key i settings først.");
            if (!silent) setTimeout(setReadyStatus, 3500);
            return false;
        }
 
        if (state.isRefreshingItems) return false;
 
        state.isRefreshingItems = true;
        if (!silent) setMarketFetchStatus("qlbh-loading", "Fetching latest prices...");
 
        const fetchBtn = document.getElementById("qlbh-fetch-prices");
        if (fetchBtn && !silent) fetchBtn.textContent = "Fetching...";
 
        try {
            clearPriceCaches();
 
            const url = `https://api.torn.com/torn/?selections=items&key=${encodeURIComponent(apiKey)}&comment=QLBazaarHelper`;
            const data = await gmGetJson(url);
 
            if (data.error) {
                if (!silent) setMarketFetchStatus("qlbh-error", "Fetch failed");
                if (showErrorAlert && !silent) alert("Torn API error: " + data.error.error);
                return false;
            }
 
            const items = {};
 
            Object.entries(data.items || {}).forEach(([id, item]) => {
                if (!item.tradeable) return;
 
                items[id] = {
                    id: Number(id),
                    name: item.name,
                    type: item.type || item.category || "",
                    category: item.category || item.type || "",
                    market_value: Number(item.market_value || 0),
                    sell_price: Number(item.sell_price || item.value || 0)
                };
            });
 
            localStorage.setItem("qlbh_torn_items", JSON.stringify(items));
            localStorage.setItem("qlbh_torn_items_last_refresh", String(Date.now()));
            state.itemCache = items;
 
            if (!silent) setMarketFetchStatus("qlbh-ok", `✓ Latest prices fetched: ${formatLastFetch()}`);
 
            if (fetchBtn && !silent) fetchBtn.textContent = "Fetch Latest Prices";
            if (showSuccessAlert && !silent) alert(`Values updated: ${Object.keys(items).length} items.`);
 
            if (!silent) {
                setTimeout(() => {
                    if (!state.isRefreshingItems) setReadyStatus();
                }, 3500);
            }
 
            return true;
        } catch (e) {
            console.error(e);
            if (!silent) setMarketFetchStatus("qlbh-error", "Fetch failed");
 
            if (fetchBtn && !silent) fetchBtn.textContent = "Fetch Latest Prices";
            if (showErrorAlert && !silent) alert("Fetch failed: " + e.message);
 
            if (!silent) {
                setTimeout(() => {
                    if (!state.isRefreshingItems) setReadyStatus();
                }, 4500);
            }
 
            return false;
        } finally {
            state.isRefreshingItems = false;
            if (fetchBtn && !silent) fetchBtn.textContent = "Fetch Latest Prices";
        }
    }
 
    function getItemsDb() {
        if (Object.keys(state.itemCache).length) return state.itemCache;
 
        try {
            state.itemCache = JSON.parse(localStorage.getItem("qlbh_torn_items") || "{}");
        } catch {
            state.itemCache = {};
        }
 
        return state.itemCache;
    }
 
    function hasItemsDb() {
        return Object.keys(getItemsDb()).length > 0;
    }
 
    function cleanItemName(name) {
        return String(name || "")
            .replace(/^\s*x\d+\s+/i, "")
            .replace(/\s+x\d+\s*$/i, "")
            .trim();
    }

    function getItemByName(name) {
        const db = getItemsDb();
        const clean = cleanItemName(name);

        const exact = Object.values(db).find(x => x.name === clean);
        if (exact) return exact;

        const lower = clean.toLowerCase();
        return Object.values(db).find(x => String(x.name || "").toLowerCase() === lower) || null;
    }

    function itemDbHasTypeData() {
        const values = Object.values(getItemsDb());
        if (!values.length) return false;
        return values.some(x => x && (x.type || x.category));
    }

    function getInfoKey(info) {
        if (!info || !info.mode || !info.itemName) return "";
        return [
            info.mode,
            cleanItemName(info.itemName).toLowerCase(),
            state.settings.primarySource,
            state.settings.marginType,
            state.settings.marginValue,
            state.settings.priceChoice,
            state.settings.listingIndex,
            state.settings.scamGapPercent,
            state.settings.avoidScamPrices,
            state.settings.clampMarketValue,
            state.settings.neverBelowStore,
            state.settings.blackFriday,
            state.settings.blackFridayPrice
        ].join("|");
    }

    function getNextPriceableInfo(currentInfo) {
        if (!currentInfo) return null;

        let cursorInfo = currentInfo;
        let nextInfo = getNextRowInfo(cursorInfo);

        while (nextInfo) {
            if (!nextInfo.priceInput || !nextInfo.itemName) return null;

            // Do not auto-expand/select variants during prefetch.
            // Prefetch should only warm market caches, not touch Torn's row state.
            if (nextInfo.mode !== "add" || !shouldAutoSkipInfo(nextInfo)) {
                return nextInfo;
            }

            cursorInfo = nextInfo;
            nextInfo = getNextRowInfo(cursorInfo);
        }

        return null;
    }

    async function prefetchPriceDataForInfo(info) {
        if (!info || !info.itemName) return false;
        if (state.settings.blackFriday) return true;

        const key = getInfoKey(info);
        if (!key) return false;

        if (state.prefetchPromises.has(key)) {
            return state.prefetchPromises.get(key);
        }

        const promise = (async () => {
            if (!await ensureItemsDbReady({ requireTypeData: false })) return false;

            const item = getItemByName(info.itemName);
            if (!item) return false;

            await fetchMarketPairWithRetry(item, {
                forceFresh: false,
                attempts: 1
            });

            return true;
        })().catch(e => {
            console.warn("[QLBH PC] prefetch failed", e);
            return false;
        }).finally(() => {
            setTimeout(() => state.prefetchPromises.delete(key), 30000);
        });

        state.prefetchPromises.set(key, promise);
        return promise;
    }

    function prefetchNextPriceData(currentInfo) {
        const nextInfo = getNextPriceableInfo(currentInfo);
        if (!nextInfo) return;

        const key = getInfoKey(nextInfo);
        if (!key || key === state.lastPrefetchedNextKey) return;

        state.lastPrefetchedNextKey = key;

        // Fire and forget. The goal is that the next Use/Skip can reuse warm caches.
        prefetchPriceDataForInfo(nextInfo);
    }

 
    async function ensurePcOwnUserId() {
        if (qlbhGetOwnUserId()) return true;

        const apiKey = state.settings.apiKey.trim();
        if (!apiKey) return false;

        try {
            const url = `https://api.torn.com/user/?selections=profile&key=${encodeURIComponent(apiKey)}&comment=QLBazaarHelper`;
            const data = await gmGetJson(url);

            if (data && !data.error) {
                qlbhSetOwnUserId(qlbhExtractUserIdFromProfile(data));
            }
        } catch (e) {
            console.warn("[QLBH PC] Own XID fetch failed", e);
        }

        return !!qlbhGetOwnUserId();
    }

    async function ensureItemsDbReady(options = {}) {
        const requireTypeData = options.requireTypeData === true;

        await ensurePcOwnUserId();

        if (hasItemsDb() && (!requireTypeData || itemDbHasTypeData())) return true;
        return await refreshTornItems({ showErrorAlert: !hasItemsDb() });
    }
 
    async function fetchItemMarket(itemId, options = {}) {
        const ttl = options.forceFresh ? 0 : 60000;
        const cached = ttl ? getCached(state.marketCache, itemId, ttl) : null;
        if (cached) return cached;
 
        const apiKey = state.settings.apiKey.trim();
        if (!apiKey) throw new Error("Missing Torn API key");
 
        const url = `https://api.torn.com/v2/market/${itemId}/itemmarket?comment=QLBazaarHelper`;
        const data = await gmGetJson(url, {
            Authorization: "ApiKey " + apiKey
        });
 
        if (data.error) throw new Error("Torn API error: " + data.error.error);
 
        const listings = (data.itemmarket?.listings || [])
            .map(x => ({
                price: Number(x.price),
                amount: Number(x.amount || x.quantity || 1),
                source: "itemmarket",
                directUrl: getItemMarketLink(itemId)
            }))
            .filter(x => x.price > 0)
            .sort((a, b) => a.price - b.price);
 
        setCached(state.marketCache, itemId, listings);
        return listings;
    }
 
    async function fetchBazaar(itemId, options = {}) {
       await ensurePcOwnUserId();

       const ttl = options.forceFresh ? 0 : 60000;
       const cached = ttl ? getCached(state.bazaarCache, itemId, ttl) : null;
       if (cached) return cached;
 
        const url = `https://weav3r.dev/api/marketplace/${itemId}`;
        const data = await gmGetJson(url);
 
        const listings = (data.listings || [])
            .map(x => {
                const userId =
                    x.user_id ||
                    x.userId ||
                    x.seller_id ||
                    x.sellerId ||
                    x.player_id ||
                    x.playerId ||
                    x.user?.id ||
                    x.user?.user_id ||
                    x.user?.player_id ||
                    x.seller?.id ||
                    x.seller?.user_id ||
                    null;
 
                const directUrl =
                    x.url ||
                    x.link ||
                    x.href ||
                    x.bazaar_url ||
                    x.bazaarUrl ||
                    null;
 
                return {
                    price: Number(x.price),
                    amount: Number(x.amount || x.quantity || 1),
                    source: "bazaar",
                    userId,
                    directUrl,
                    raw: x
                };
            })
            .filter(x => x.price > 0)
            .filter(x => !qlbhIsOwnBazaarListingUser(x.userId))
            .sort((a, b) => a.price - b.price);
 
        setCached(state.bazaarCache, itemId, listings);
        return listings;
    }
 
    function average(list) {
        if (!list.length) return 0;
        return list.reduce((sum, x) => sum + x.price, 0) / list.length;
    }
 
    function isSuspiciousListing(listings, index = 0) {
        const s = state.settings;
 
        if (!listings || listings.length < 2) return false;
 
        const current = listings[index];
        if (!current || !current.price) return false;
 
        const next = listings
            .slice(index + 1, index + 1 + s.compareCount)
            .filter(x => x && x.price > 0);
 
        if (!next.length) return false;
 
        const avgNext = average(next);
        const firstNextPrice = Number(next[0]?.price || 0);
        const scamGapPercent = Number(s.scamGapPercent ?? 15);
        const gapMultiplier = 1 + Math.max(1, Math.min(90, scamGapPercent)) / 100;
        const anomalyMinPrice = Math.max(0, Number(s.anomalyMinPrice || 0));

        // Scam/bait gap must also work on cheap items.
        // Example: Scrap Metal store sell $50, Bazaar #1 $5, Bazaar #2 $200.
        // Old logic ignored this because $5 was below anomalyMinPrice and then clamped to store sell.
        const tooBigGapToNext = firstNextPrice > 0 && firstNextPrice >= current.price * gapMultiplier;

        // Average based protection is kept for expensive items, where market manipulation is more common.
        const tooLowAgainstAverage =
            current.price >= anomalyMinPrice &&
            avgNext > 0 &&
            current.price < avgNext * s.anomalyInternal;

        return tooBigGapToNext || tooLowAgainstAverage;
    }
 
    function detectCrossMarketWarning(itemMarket, bazaar) {
        const s = state.settings;
 
        if (!itemMarket?.length || !bazaar?.length) return null;
 
        const im = itemMarket[0].price;
        const bz = bazaar[0].price;
 
        if (im < s.anomalyMinPrice && bz < s.anomalyMinPrice) return null;
 
        if (bz < im * s.anomalyCross) {
            return `Bazaar cheapest ${money(bz)} is much lower than Item Market ${money(im)}. Could be bait/manipulation.`;
        }
 
        if (im < bz * s.anomalyCross) {
            return `Item Market cheapest ${money(im)} is much lower than Bazaar ${money(bz)}. Check before pricing.`;
        }
 
        return null;
    }
 
    function chooseListing(listings) {
        const s = state.settings;
 
        if (!listings || !listings.length) {
            return { listing: null, warning: "No listings found.", usedFallback: false };
        }

        const choiceMode = s.priceChoice || "firstsafe";
        let index = Math.max(0, Number(s.listingIndex || 1) - 1);

        if (choiceMode === "cheapest") index = 0;
        else if (choiceMode === "second") index = 1;
        else if (choiceMode === "third") index = 2;
        else if (choiceMode === "firstsafe") index = 0;

        index = Math.min(index, listings.length - 1);

        if (!s.avoidScamPrices || choiceMode !== "firstsafe") {
            return { listing: listings[index], warning: null, usedFallback: false };
        }

        const safeIndex = listings.findIndex((_, i) => !isSuspiciousListing(listings, i));

        if (safeIndex >= 0) {
            return {
                listing: listings[safeIndex],
                warning: safeIndex === 0 ? null : "Suspicious low/scam price skipped. First safe listing was used.",
                usedFallback: safeIndex !== 0
            };
        }

        return {
            listing: listings[Math.min(1, listings.length - 1)],
            warning: "Suspicious low/scam price detected, but no fully safe listing was found. Fallback was used.",
            usedFallback: true
        };
    }
 
    function choosePrice(item, itemMarket, bazaar) {
        const s = state.settings;
        let sourceListings;
 
        if (s.primarySource === "itemmarket") {
            sourceListings = itemMarket;
        } else if (s.primarySource === "bestsafe") {
            const bzChoice = chooseListing(bazaar);
            const imChoice = chooseListing(itemMarket);
 
            const bzPrice = bzChoice?.listing?.price || Infinity;
            const imPrice = imChoice?.listing?.price || Infinity;
 
            sourceListings = bzPrice <= imPrice ? bazaar : itemMarket;
        } else {
            sourceListings = bazaar;
        }
 
        const choice = chooseListing(sourceListings);
 
        if (!choice?.listing) {
            return {
                price: null,
                warnings: [choice?.warning || "No valid listing found."]
            };
        }
 
        let suggested = applyMargin(choice.listing.price);
        const warnings = [];
 
        if (choice.warning) warnings.push(choice.warning);
 
        if (s.clampMarketValue && item?.market_value && suggested < item.market_value) {
            warnings.push(`Price clamped to Market Value: ${money(item.market_value)}.`);
            suggested = item.market_value;
        }
 
        if (s.neverBelowStore && item?.sell_price && suggested < item.sell_price) {
            warnings.push(`Suggested price was below store sell price ${money(item.sell_price)}. Clamped to store sell price.`);
            suggested = item.sell_price;
        }
 
        const cross = detectCrossMarketWarning(itemMarket, bazaar);
        if (cross) warnings.push(cross);
 
        return {
            price: suggested,
            source: choice.listing.source,
            basePrice: choice.listing.price,
            warnings
        };
    }
 
    function getPriceColor(price, marketValue) {
        if (!price || !marketValue) return "";
 
        const ratio = price / marketValue;
 
        if (ratio < 0.90) return "#ff6961";
        if (ratio < 0.98) return "#ffb347";
        if (ratio <= 1.05) return "#77dd77";
 
        return "#aec6cf";
    }

    function priceColorStyle(price, marketValue) {
        const color = getPriceColor(price, marketValue);
        return color ? `style="color:${color} !important;"` : "";
    }
 
    function getItemMarketLink(itemId) {
        return `https://www.torn.com/page.php?sid=ItemMarket#/market/view=search&itemID=${itemId}`;
    }
 
    function getProfileLink(userId) {
        return `https://www.torn.com/profiles.php?XID=${userId}`;
    }
 
    function getBazaarUserLink(userId) {
        return `https://www.torn.com/bazaar.php?userId=${userId}#/`;
    }
 
    function getBazaarLink(listing) {
        if (listing.directUrl) return listing.directUrl;
        if (listing.userId) return getBazaarUserLink(listing.userId);
        return "https://www.torn.com/bazaar.php";
    }
 
    function savePopupSize(popup) {
        if (!popup) return;
        localStorage.setItem("qlbh_popup_width", popup.offsetWidth + "px");
        localStorage.setItem("qlbh_popup_height", popup.offsetHeight + "px");
    }
 
    function makePopupDraggableAndResizable(popup) {
        const handle = popup.querySelector(".qlbh-head");
        if (!handle) return;
 
        let dragging = false;
        let startX = 0;
        let startY = 0;
 
        handle.style.cursor = "move";
        handle.style.userSelect = "none";
 
        function start(e) {
            if (e.target.closest(".qlbh-close")) return;
 
            const point = e.touches ? e.touches[0] : e;
 
            dragging = true;
            startX = point.clientX - popup.offsetLeft;
            startY = point.clientY - popup.offsetTop;
 
            e.preventDefault();
        }
 
        function move(e) {
            if (!dragging) return;
 
            const point = e.touches ? e.touches[0] : e;
 
            let left = point.clientX - startX;
            let top = point.clientY - startY;
 
            left = Math.max(5, Math.min(left, window.innerWidth - popup.offsetWidth - 5));
            top = Math.max(5, Math.min(top, window.innerHeight - popup.offsetHeight - 5));
 
            popup.style.left = `${left}px`;
            popup.style.top = `${top}px`;
 
            localStorage.setItem("qlbh_popup_left", popup.style.left);
            localStorage.setItem("qlbh_popup_top", popup.style.top);
        }
 
        function end() {
            if (dragging) savePopupSize(popup);
            dragging = false;
        }
 
        handle.addEventListener("mousedown", start);
        document.addEventListener("mousemove", move);
        document.addEventListener("mouseup", end);
 
        handle.addEventListener("touchstart", start);
        document.addEventListener("touchmove", move);
        document.addEventListener("touchend", end);
 
        popup.addEventListener("mouseup", () => savePopupSize(popup));
        popup.addEventListener("mouseleave", () => savePopupSize(popup));
    }
 
    function getPopupFocusElement(input) {
        if (!input) return null;

        const $input = $(input);
        const $focus = $input
            .closest("li.clearfix, tr, [class*='item___'], [class*='row'], [class*='price'], .items-cont")
            .first();

        return $focus.length ? $focus[0] : input;
    }

    function getScrollParent(el) {
        let node = el ? el.parentElement : null;

        while (node && node !== document.body && node !== document.documentElement) {
            const style = window.getComputedStyle(node);
            const overflowY = style.overflowY || style.overflow;

            if (/(auto|scroll|overlay)/i.test(overflowY) && node.scrollHeight > node.clientHeight + 8) {
                return node;
            }

            node = node.parentElement;
        }

        return document.scrollingElement || document.documentElement;
    }

    function scrollByForPopupElement(el, dy) {
        return;
    }

    function alignInputAbovePopup(input, popup) {
        if (!input || !popup || !document.body.contains(popup)) return;

        const focusEl = getPopupFocusElement(input);
        if (!focusEl || !document.body.contains(focusEl)) return;

        const popupRect = popup.getBoundingClientRect();
        const focusRect = focusEl.getBoundingClientRect();

        if (!popupRect.height || !focusRect.height) return;

        const gap = 10;
        const minTopSafe = 8;
        const targetBottom = Math.max(minTopSafe + focusRect.height, popupRect.top - gap);
        const dy = focusRect.bottom - targetBottom;

        if (Math.abs(dy) > 3) {
            scrollByForPopupElement(focusEl, dy);
        }
    }

    function scheduleInputAbovePopup(input, $popup) {
        if (!input || !$popup || !$popup.length) return;

        const run = () => alignInputAbovePopup(input, $popup[0]);
        requestAnimationFrame(run);
        setTimeout(run, 90);
        setTimeout(run, 220);
        setTimeout(run, 450);
        setTimeout(run, 850);
    }
 
    function getBaitWarningsForPopup(bazaar, itemMarket) {
        const warnings = [];

        if (bazaar && bazaar.length >= 2) {
            const first = bazaar[0].price;
            const second = bazaar[1].price;

            if (first && second && second > first * 1.15) {
                warnings.push("Bazaar #1 is much cheaper than #2. Check before undercutting.");
            }
        }

        if (itemMarket && itemMarket.length >= 2) {
            const first = itemMarket[0].price;
            const second = itemMarket[1].price;

            if (first && second && second > first * 1.15) {
                warnings.push("Item Market #1 is much cheaper than #2. Check before undercutting.");
            }
        }

        return warnings;
    }


    function showPcTopWarnings(warnings) {
        const list = (warnings || []).filter(Boolean);
        $(".qlbh-top-warning-popup").remove();
        if (!list.length) return;

        const html = `
            <div class="qlbh-top-warning-popup" role="alert">
                <div class="qlbh-top-warning-head">
                    <div class="qlbh-top-warning-title">
                        <span aria-hidden="true">!</span>
                        <div><b>Price warning</b><small>Review before using this price</small></div>
                    </div>
                    <button class="qlbh-top-warning-close" type="button" aria-label="Close warning">×</button>
                </div>
                <div class="qlbh-top-warning-body">
                    ${list.map(w => `<div>${escapeHtml(w)}</div>`).join("")}
                </div>
            </div>
        `;

        $("body").append(html);
        $(".qlbh-top-warning-close").last().on("click", () => {
            $(".qlbh-top-warning-popup").remove();
        });
    }

    function getPrimaryPageActionLabel(info) {
        if (info && info.mode === "manage") return "Save changes";
        if (info && info.mode === "add") return "Add to Bazaar";

        if (getBazaarView() === "manage") return "Save changes";
        return "Add to Bazaar";
    }

    function findPrimaryPageActionButton(mode) {
        const wanted = mode === "manage" ? "save changes" : "add to bazaar";

        return $("button, input[type='button'], input[type='submit'], a").filter(function () {
            const $el = $(this);

            if ($el.closest(".qlbh-popup, .qlbh-settings-modal, #qlbh-content-controls").length) return false;

            const text = String(
                $el.text() ||
                $el.val() ||
                $el.attr("aria-label") ||
                $el.attr("title") ||
                ""
            ).trim().toLowerCase();

            return text.includes(wanted);
        }).first();
    }

    function runPrimaryPageActionFromPopup(info) {
        const mode = info && info.mode === "manage" ? "manage" : "add";
        const label = getPrimaryPageActionLabel(info);
        const $button = findPrimaryPageActionButton(mode);

        if (!$button.length) {
            alert("Could not find Torn button: " + label + "\n\nTry scrolling to the top once or refresh the page.");
            return;
        }

        clearActiveRowHighlight();
        $(".qlbh-popup").remove();
        $(".qlbh-top-warning-popup").remove();

        const button = $button[0];
        setTimeout(() => {
            button.style.setProperty("outline", "3px solid #77dd77", "important");
            button.style.setProperty("outline-offset", "3px", "important");
            button.style.setProperty("box-shadow", "0 0 0 6px rgba(119,221,119,.20)", "important");
            setTimeout(() => {
                button.style.removeProperty("outline");
                button.style.removeProperty("outline-offset");
                button.style.removeProperty("box-shadow");
            }, 5000);
        }, 80);
    }

    function clearInsertedValuesForPopup(info, options = {}) {
        if (!info) return false;

        const keepPopup = options.keepPopup === true;

        if (!keepPopup) {
            $(".qlbh-popup").remove();
            $(".qlbh-top-warning-popup").remove();
        }

        if (info.qtyInput) {
            const $qtyInput = $(info.qtyInput);

            if ($qtyInput.data("orig") !== undefined) {
                setReactInputValue(info.qtyInput, $qtyInput.data("orig"));
                $qtyInput.removeData("orig");
            } else {
                setReactInputValue(info.qtyInput, "");
            }
        }

        if (info.priceInput) {
            const $priceInput = $(info.priceInput);

            if ($priceInput.data("orig") !== undefined) {
                setReactInputValue(info.priceInput, $priceInput.data("orig"));
                $priceInput.removeData("orig");
            } else if (info.mode === "add") {
                setReactInputValue(info.priceInput, "");
            }

            info.priceInput.style.color = "";
            info.priceInput.style.backgroundColor = "";
        }

        rememberRowColor(info, null);
        setToggleForInfo(info, false);

        return true;
    }

    function applyPopupManualScale($popup, baseFontSize, manualScalePercent) {
        if (!$popup || !$popup.length) return;

        const popup = $popup[0];
        const manualScale = Math.max(0.01, Math.min(2.5, Number(manualScalePercent || 100) / 100));

        popup.style.setProperty('--qlbh-ui-scale', String(manualScale));
        popup.style.fontSize = Math.max(7, Math.min(32, Number(baseFontSize || 13) * manualScale)) + 'px';
    }

    function applyPopupSettingsLive(options = {}) {
        const $popup = $(".qlbh-popup").last();
        if (!$popup.length) return;

        const width = Math.max(260, Math.min(900, Number(options.width ?? state.settings.popupDefaultWidth ?? 430)));
        const height = Math.max(360, Math.min(1000, Number(options.height ?? state.settings.popupDefaultHeight ?? 640)));
        const fontSize = Math.max(8, Math.min(28, Number(options.fontSize ?? state.settings.popupFontSize ?? 13)));
        const scale = Math.max(1, Math.min(250, Number(options.scale ?? state.settings.popupScale ?? 100)));

        $popup.css({
            width: width + "px",
            height: height + "px"
        });

        applyPopupManualScale($popup, fontSize, scale);
    }

    function installPopupManualScaling($popup, baseFontSize, manualScalePercent) {
        applyPopupManualScale($popup, baseFontSize, manualScalePercent);
    }


    function getHighlightElementForInfo(info) {
        if (!info) return null;

        const priceInput = info.priceInput || null;

        if (priceInput && document.body.contains(priceInput)) {
            const closest = priceInput.closest(
                "li.clearfix, [class*='item___'], [class*='item-row'], [class*='itemRow'], tr"
            );

            if (closest) return closest;
        }

        if (info.row && info.row.length && document.body.contains(info.row[0])) {
            return info.row[0];
        }

        return null;
    }

    function clearActiveRowHighlight() {
        if (state.activeHighlightRow) {
            try {
                state.activeHighlightRow.classList.remove("qlbh-active-row");
            } catch {}
        }

        state.activeHighlightRow = null;
        $(".qlbh-active-row").removeClass("qlbh-active-row");
    }

    function setActiveRowHighlight(info) {
        clearActiveRowHighlight();

        const el = getHighlightElementForInfo(info);
        if (!el) return;

        el.classList.add("qlbh-active-row");
        state.activeHighlightRow = el;
    }

    function showPopup({ item, itemMarket, bazaar, suggestion, input, info }) {
        if (!state.settings.showPopup) return;
 
        clearActiveRowHighlight();
        $(".qlbh-popup").remove();
        $(".qlbh-top-warning-popup").remove();
 
        const tax = 0.95;
        const priceCount = Math.max(1, Math.min(50, Number(state.settings.popupPriceCount || 5)));
        const popupFontSize = Math.max(8, Math.min(28, Number(state.settings.popupFontSize || 13)));
        const popupDefaultWidth = Math.max(260, Math.min(900, Number(state.settings.popupDefaultWidth || 430)));
        const popupDefaultHeight = Math.max(360, Math.min(1000, Number(state.settings.popupDefaultHeight || 640)));
        const popupScalePercent = Math.max(1, Math.min(250, Number(state.settings.popupScale || 100)));
        const bestMarket = itemMarket?.[0] || null;
        const bestBazaar = bazaar?.[0] || null;
        const primaryActionLabel = getPrimaryPageActionLabel(info);
        const popupWarnings = [
            ...(suggestion.warnings || []),
            ...getBaitWarningsForPopup(bazaar, itemMarket)
        ];

        function listingCardHtml(listing, index, source) {
            if (!listing) {
                return `
                    <div class="qlbh-list-row qlbh-list-row-empty">
                        <div class="qlbh-list-rank">#${index + 1}</div>
                        <div class="qlbh-list-main">
                            <b>-</b>
                            <span>No listing found</span>
                        </div>
                    </div>
                `;
            }

            const sourceListings = source === "itemmarket" ? itemMarket : bazaar;
            const suspicious = isSuspiciousListing(sourceListings, index);
            const suggested = applyMargin(listing.price);
            const openLink = source === "itemmarket"
                ? getItemMarketLink(item.id)
                : getBazaarLink(listing);
            const profileLink = source === "bazaar" && listing.userId
                ? getProfileLink(listing.userId)
                : null;
            const afterTax = source === "itemmarket"
                ? `<span>After tax: ${money(Math.round(listing.price * tax))}</span>`
                : "";
            const sourceLabel = source === "itemmarket" ? "Market" : "Bazaar";

            return `
                <div class="qlbh-list-row ${suspicious ? "bad" : ""}" data-price="${escapeHtml(suggested)}" data-base="${escapeHtml(listing.price)}" data-link="${escapeHtml(openLink)}">
                    <div class="qlbh-list-rank">#${index + 1}</div>

                    <div class="qlbh-list-main">
                        <b ${priceColorStyle(listing.price, item.market_value)}>${money(listing.price)}</b>
                        <span>Qty: ${escapeHtml(listing.amount || 1)}</span>
                        ${afterTax}
                        <span>Use price: <b ${priceColorStyle(suggested, item.market_value)}>${money(suggested)}</b></span>
                    </div>

                    <div class="qlbh-list-actions">
                        ${suspicious ? `<b class="qlbh-bad-icon" title="Suspicious price">⚠</b>` : ""}
                        <button class="qlbh-use-listing" type="button">Use</button>
                        <a class="qlbh-open-link" href="${escapeHtml(openLink)}" target="_blank" title="Open ${sourceLabel}" onclick="event.stopPropagation();">${source === "itemmarket" ? "Market" : "Bazaar"} ↗</a>
                        ${profileLink ? `<a class="qlbh-open-link" href="${escapeHtml(profileLink)}" target="_blank" title="Open profile" onclick="event.stopPropagation();">Profile ↗</a>` : ""}
                    </div>
                </div>
            `;
        }

        function pairedPriceRowsHtml() {
            const bazaarList = (bazaar || []).slice(0, priceCount);
            const marketList = (itemMarket || []).slice(0, priceCount);
            const maxRows = Math.max(priceCount, bazaarList.length, marketList.length, 1);

            const bazaarTotalText = (bazaar || []).length > priceCount
                ? `Showing ${priceCount} of ${(bazaar || []).length}`
                : `Showing ${(bazaar || []).length}`;
            const marketTotalText = (itemMarket || []).length > priceCount
                ? `Showing ${priceCount} of ${(itemMarket || []).length}`
                : `Showing ${(itemMarket || []).length}`;

            return `
                <div class="qlbh-paired-price-list">
                    <div class="qlbh-list-header qlbh-list-header-bazaar">
                        <span>Bazaar/weav3r top ${priceCount}</span>
                        <small>${escapeHtml(bazaarTotalText)}</small>
                    </div>
                    <div class="qlbh-list-header qlbh-list-header-market">
                        <span>Item Market top ${priceCount}</span>
                        <small>${escapeHtml(marketTotalText)}</small>
                    </div>

                    ${Array.from({ length: maxRows }, (_, index) => `
                        <div class="qlbh-pair-row">
                            <div class="qlbh-pair-cell qlbh-pair-bazaar">
                                ${listingCardHtml(bazaarList[index], index, "bazaar")}
                            </div>
                            <div class="qlbh-pair-cell qlbh-pair-market">
                                ${listingCardHtml(marketList[index], index, "itemmarket")}
                            </div>
                        </div>
                    `).join("")}
                </div>
            `;
        }

        const html = `
            <div class="qlbh-popup">
                <div class="qlbh-head">
                    <div class="qlbh-grip"></div>
                    <div class="qlbh-head-row">
                        <div>
                            <div class="qlbh-brand">Questionably Legal</div>
                            <div class="qlbh-title">${escapeHtml(item.name)}</div>
                        </div>
                        <button class="qlbh-close" type="button">×</button>
                    </div>
                </div>

                <div class="qlbh-popup-body">
                    <div class="qlbh-suggest">
                        <span>Suggested</span>
                        <b ${suggestion.price ? priceColorStyle(suggestion.price, item.market_value) : ""}>${suggestion.price ? money(suggestion.price) : "No price"}</b>
                    </div>

                    <div class="qlbh-info-grid">
                        <div><span>Base</span><b ${priceColorStyle(suggestion.basePrice, item.market_value)}>${money(suggestion.basePrice)}</b></div>
                        <div><span>Source</span><b>${escapeHtml(suggestion.source || "-")}</b></div>
                        <div><span>Bazaar</span><b ${priceColorStyle(bestBazaar?.price, item.market_value)}>${bestBazaar ? money(bestBazaar.price) : "-"}</b></div>
                        <div><span>Item Market</span><b ${priceColorStyle(bestMarket?.price, item.market_value)}>${bestMarket ? money(bestMarket.price) : "-"}</b></div>
                        <div><span>Market value</span><b>${money(item.market_value)}</b></div>
                        <div><span>Store sell</span><b>${item.sell_price ? money(item.sell_price) : "unknown"}</b></div>
                    </div>

                    <div class="qlbh-popup-tools">
                        <label>Prices shown
                            <select class="qlbh-popup-count">
                                ${[1, 2, 3, 5, 10, 15, 20, 30, 50].map(n => `<option value="${n}" ${n === priceCount ? "selected" : ""}>${n}</option>`).join("")}
                            </select>
                        </label>
                    </div>

                    <div class="qlbh-actions-main">
                        <button class="qlbh-use-suggest" type="button">Use price</button>
                        <button class="qlbh-skip" type="button">Skip</button>
                    </div>

                    <div class="qlbh-actions-main qlbh-actions-submit">
                        <button class="qlbh-submit-page" type="button">Locate Torn ${escapeHtml(primaryActionLabel)}</button>
                    </div>

                    <div class="qlbh-actions-main">
                        <button class="qlbh-open-market" type="button">Market</button>
                        <button class="qlbh-open-bazaar" type="button">Bazaar</button>
                    </div>

                    ${info && info.mode === "add" ? `
                        <div class="qlbh-actions-main qlbh-actions-secondary">
                            <button class="qlbh-close-clear" type="button">Close</button>
                        </div>
                    ` : ""}

                    <div class="qlbh-foot">
                        Use price prepares this item's local quantity, variant and price fields. Torn's final Add/Save action remains manual.
                    </div>

                    <div class="qlbh-price-columns">
                        ${pairedPriceRowsHtml()}
                    </div>

                    <a title="XANAX donations appreciated" class="qlbh-donate-link qlbh-popup-donate" href="https://www.torn.com/profiles.php?XID=4254205" target="_blank" rel="noopener noreferrer">💊 Donation</a>
                </div>
            </div>
        `;
 
        $("body").append(html);
        setActiveRowHighlight(info);
        showPcTopWarnings(popupWarnings);
 
        const $popup = $(".qlbh-popup").last();
 
        const savedLeft = localStorage.getItem("qlbh_popup_left");
        const savedTop = localStorage.getItem("qlbh_popup_top");
        const savedWidth = localStorage.getItem("qlbh_popup_width");
        const savedHeight = localStorage.getItem("qlbh_popup_height");
 
        $popup.css({
            position: "fixed",
            top: savedTop || "84px",
            left: savedLeft || Math.max(12, window.innerWidth - popupDefaultWidth - 26) + "px",
            width: savedWidth || popupDefaultWidth + "px",
            height: savedHeight || popupDefaultHeight + "px",
            fontSize: popupFontSize + "px"
        });

        installPopupManualScaling($popup, popupFontSize, popupScalePercent);
        makePopupDraggableAndResizable($popup[0]);
 
        $popup.find(".qlbh-close").on("click", () => {
            clearActiveRowHighlight();
            $popup.remove();
            $(".qlbh-top-warning-popup").remove();
        });
        $popup.find(".qlbh-close-clear").on("click", () => {
            clearActiveRowHighlight();
            clearInsertedValuesForPopup(info);
            $popup.remove();
            $(".qlbh-top-warning-popup").remove();
        });
 
        $popup.find(".qlbh-popup-count").on("change", function () {
            state.settings.popupPriceCount = Math.max(1, Math.min(50, Number($(this).val() || 5)));
            saveSettings();
            showPopup({ item, itemMarket, bazaar, suggestion, input, info });
        });

        async function useFinalPrice(finalPrice) {
            if (!finalPrice) return;

            let committedInfo = info;
            let targetInput = input;

            if (info && info.mode === "add") {
                committedInfo = await commitAddRowForUse(info);
                targetInput = committedInfo?.priceInput || input;
            }

            setReactInputValue(targetInput, finalPrice.toLocaleString("en-US"));
            targetInput.style.color = getPriceColor(finalPrice, item.market_value);

            if (committedInfo) {
                setToggleForInfo(committedInfo, true);
                await goToNextItemFromPopup(committedInfo);
            }
        }

        $popup.find(".qlbh-use-suggest").on("click", async e => {
            e.preventDefault();
            e.stopPropagation();
            await useFinalPrice(suggestion.price);
        });

        $popup.find(".qlbh-skip").on("click", async e => {
            e.preventDefault();
            e.stopPropagation();

            clearInsertedValuesForPopup(info, { keepPopup: true });

            if (info) {
                await goToNextItemFromPopup(info);
            }
        });

        $popup.find(".qlbh-submit-page").on("click", e => {
            e.preventDefault();
            e.stopPropagation();
            runPrimaryPageActionFromPopup(info);
        });

        $popup.find(".qlbh-open-market").on("click", () => {
            window.open(getItemMarketLink(item.id), "_blank");
        });

        $popup.find(".qlbh-open-bazaar").on("click", () => {
            if (bestBazaar?.userId) window.open(getBazaarUserLink(bestBazaar.userId), "_blank");
            else window.open("https://www.torn.com/bazaar.php", "_blank");
        });

        $popup.find(".qlbh-use-listing").on("click", async function (e) {
            e.preventDefault();
            e.stopPropagation();
            const finalPrice = cleanNumber($(this).closest(".qlbh-list-row").attr("data-price"));
            await useFinalPrice(finalPrice);
        });

        $popup.find(".qlbh-list-row").on("click", async function (e) {
            if ($(e.target).closest("button, a").length) return;

            const link = $(this).attr("data-link");

            if (e.ctrlKey || e.metaKey) {
                window.open(link, "_blank");
                return;
            }

            const finalPrice = cleanNumber($(this).attr("data-price"));
            await useFinalPrice(finalPrice);
        });

        $popup.on("mouseup mouseleave", () => {
            savePopupSize($popup[0]);
        });

        prefetchNextPriceData(info);
    }
 
    function getAddRowInfo($row) {
        // Qty input must not be confused with Torn's hidden checkbox/radio controls.
        // Some PC add rows use a hidden .checkbox-css + visible .marker-css instead of a qty box.
        const $qtyInput = $row.find(".amount input")
            .not("[type='checkbox'], [type='radio'], .checkbox-css, .radio-css, .qlbh-toggle")
            .filter(function () {
                return !$(this).closest(".qlbh-wrapper, .qlbh-manage-wrapper, .qlbh-popup, .qlbh-modal-overlay").length;
            })
            .first();
        const $priceInput = $row.find(".price input").first();
        const itemName = $row.find(".name-wrap span.t-overflow").text().trim();
 
        return {
            mode: "add",
            itemName,
            qtyInput: $qtyInput[0] || null,
            priceInput: $priceInput[0] || null,
            row: $row
        };
    }
 

    function isAddModeInfo(info) {
        return !!(info && info.mode === "add" && info.row && info.row.length);
    }

    function isDisabledOrUnavailableElement(el) {
        if (!el) return true;

        const $el = $(el);
        const cls = String($el.attr("class") || "").toLowerCase();
        const ariaDisabled = String($el.attr("aria-disabled") || "").toLowerCase();

        return (
            el.disabled ||
            $el.prop("disabled") ||
            $el.attr("disabled") !== undefined ||
            ariaDisabled === "true" ||
            cls.includes("disabled") ||
            cls.includes("unavailable") ||
            cls.includes("locked")
        );
    }

    function elementTextAround(el) {
        if (!el) return "";

        const $el = $(el);
        const $variant = $el.closest(
            "li, tr, [class*='variant'], [class*='option'], [class*='row'], [class*='itemRow'], [class*='item-row'], [class*='choice'], .amount"
        );

        const text = $variant.length ? $variant.text() : $el.parent().text();
        return String(text || "").toLowerCase();
    }

    function isBadVariantElement(el) {
        const text = elementTextAround(el);

        return (
            text.includes("equipped") ||
            text.includes("untradeable") ||
            text.includes("untradable") ||
            text.includes("not tradeable") ||
            text.includes("not tradable") ||
            text.includes("cannot be traded") ||
            text.includes("can't be traded")
        );
    }

    function filterGoodChoices($items) {
        return $items.filter(function () {
            return !isDisabledOrUnavailableElement(this) && !isBadVariantElement(this);
        });
    }

    function rowHasChoiceControls(info) {
        if (!isAddModeInfo(info)) return false;

        return info.row.find(
            "input[type='checkbox'], div.amount.choice-container, .choice-container, [class*='choice']"
        ).length > 0;
    }

    function getDisplayedItemCount(info) {
        if (!isAddModeInfo(info)) return 0;

        const text = String(info.row.text() || "");
        const matches = [...text.matchAll(/x\s*([\d,]+)/gi)];

        if (!matches.length) return 0;
        return Math.max(...matches.map(m => cleanNumber(m[1])));
    }

    function rowSaysEquippedOrBlocked(info) {
        if (!info || !info.row || !info.row.length) return false;

        const text = String(info.row.text() || "").toLowerCase();
        return (
            text.includes("equipped") ||
            text.includes("untradeable") ||
            text.includes("untradable") ||
            text.includes("not tradeable") ||
            text.includes("not tradable") ||
            text.includes("cannot be traded") ||
            text.includes("can't be traded")
        );
    }

    function getAddVariantCount(info) {
        if (!isAddModeInfo(info)) return 0;

        const $row = info.row;
        const checkboxCount = $row.find("input[type='checkbox']").length;
        const choiceCount = $row.find("div.amount.choice-container, .choice-container, [class*='choice']").length;
        const displayedCount = getDisplayedItemCount(info);

        return Math.max(checkboxCount, choiceCount, displayedCount || 0);
    }

    function getVisibleChoiceCount($row) {
        const a = $row.find("input[type='checkbox']:visible").length;
        const b = $row.find("div.amount.choice-container:visible, .choice-container:visible, [class*='choice']:visible").length;

        return Math.max(a, b);
    }

    function rowAlreadyLooksExpanded(info) {
        if (!isAddModeInfo(info)) return false;

        const total = getAddVariantCount(info);
        const visible = getVisibleChoiceCount(info.row);

        return total >= 2 && visible >= 2;
    }

    function isKnownEquipableItem(item) {
        if (!item) return false;

        const type = String(item.type || item.category || "").toLowerCase();

        // Torn item types that can show equipped/variant rows.
        // Important: Temporary Weapons are stack-like consumables in Bazaar add flow,
        // so they must NOT be auto-expanded.
        if (type.includes("temporary")) return false;

        // This is the main guard that stops normal stacked items from expanding.
        return (
            type.includes("primary") ||
            type.includes("secondary") ||
            type.includes("melee") ||
            type.includes("defensive") ||
            type.includes("armor") ||
            type.includes("armour") ||
            type.includes("clothing")
        );
    }

    function rowLooksLikeEquipableItem(info) {
        if (!isAddModeInfo(info)) return false;

        const item = getItemByName(info.itemName);
        if (isKnownEquipableItem(item)) return true;

        const text = String(info.row.text() || "").toLowerCase();

        // Text fallback only. Keep this strict.
        // Do NOT expand just because the row has x2 / show more / checkboxes.
        return (
            text.includes("equipped") ||
            /\b(equippable|equip)\b/i.test(text) ||
            /\b(damage|accuracy|armor|armour|defense|defence)\b/i.test(text)
        );
    }

    function shouldAutoExpandAddRow(info) {
        if (!isAddModeInfo(info)) return false;

        // Expand ONLY known equipable/stat rows. Normal item stacks must never expand.
        if (!rowLooksLikeEquipableItem(info)) return false;

        const text = String(info.row.text() || "").toLowerCase();
        const variantCount = getAddVariantCount(info);
        const displayedCount = getDisplayedItemCount(info);

        return (
            variantCount >= 2 ||
            displayedCount >= 2 ||
            /\+\s*\d+/.test(text) ||
            text.includes("show") ||
            text.includes("more") ||
            text.includes("expand")
        );
    }

    function isQlbhOwnInput(el) {
        if (!el) return true;
        const $el = $(el);
        return (
            $el.hasClass("qlbh-toggle") ||
            $el.closest(".qlbh-wrapper, .qlbh-manage-wrapper, .qlbh-popup, .qlbh-modal-overlay, #qlbh-content-controls").length > 0
        );
    }

    function getTornChoiceInputs($row) {
        if (!$row || !$row.length) return $();

        return $row.find([
            "div.amount.choice-container input",
            "input[type='checkbox']",
            "input[type='radio']",
            "input.checkbox-css",
            "input.radio-css"
        ].join(", ")).filter(function () {
            return !isQlbhOwnInput(this) && !isDisabledOrUnavailableElement(this);
        });
    }

    function findUsableChoiceInput($row) {
        const $inputs = getTornChoiceInputs($row);

        const $visibleGood = filterGoodChoices($inputs.filter(":visible")).first();
        if ($visibleGood.length) return $visibleGood;

        // Torn's real checkbox can be hidden off-screen as .checkbox-css + .marker-css,
        // so hidden but valid inputs must still be allowed here.
        const $good = filterGoodChoices($inputs).first();
        if ($good.length) return $good;

        // Important: do not fall back to the first checkbox on equipable rows.
        // That was the bug that made it pick/price already Equipped variants.
        const rowText = String($row.text() || "").toLowerCase();
        if (rowText.includes("equipped") || rowText.includes("untradeable") || rowText.includes("untradable")) {
            return $();
        }

        return $inputs.first();
    }

    function findAllUsableChoiceInputs($row) {
        return filterGoodChoices(getTornChoiceInputs($row));
    }

    function findAllUsableChoiceContainers($row) {
        return filterGoodChoices($row.find("div.amount.choice-container, .choice-container, [class*='choice']"));
    }

    function hasUsableAddChoice(info) {
        if (!isAddModeInfo(info)) return false;

        const $row = info.row;

        if (info.qtyInput && !isDisabledOrUnavailableElement(info.qtyInput) && !isBadVariantElement(info.qtyInput)) {
            return true;
        }

        if (findAllUsableChoiceInputs($row).length) return true;
        if (findAllUsableChoiceContainers($row).length) return true;

        return false;
    }

    function getExpandButtonForRow(info) {
        if (!isAddModeInfo(info)) return $();
        if (!shouldAutoExpandAddRow(info)) return $();

        const $row = info.row;

        return $row.find("button, a, [role='button'], [aria-expanded], [class*='expand'], [class*='toggle'], [class*='arrow'], [class*='more']").filter(function () {
            const $el = $(this);
            const text = String($el.text() || $el.attr("aria-label") || $el.attr("title") || "").toLowerCase();
            const ariaExpanded = String($el.attr("aria-expanded") || "").toLowerCase();
            const cls = String($el.attr("class") || "").toLowerCase();

            if ($el.is("input, select, textarea, label")) return false;
            if ($el.closest(".amount, .price, [class*='amount'], [class*='price'], [class*='choice'], .qlbh-wrapper, .qlbh-popup").length) return false;
            if (cls.includes("qlbh")) return false;
            if (cls.includes("disabled") || cls.includes("locked")) return false;

            const looksAlreadyOpen = ariaExpanded === "true" || cls.includes("open") || cls.includes("expanded");
            if (looksAlreadyOpen) return false;

            const looksLikeDescription =
                text.includes("description") ||
                text.includes("info") ||
                text.includes("details") ||
                cls.includes("desc") ||
                cls.includes("info");

            if (looksLikeDescription) return false;

            return (
                ariaExpanded === "false" ||
                text.includes("expand") ||
                text.includes("show") ||
                text.includes("more") ||
                text.includes("+") ||
                cls.includes("expand") ||
                cls.includes("arrow") ||
                cls.includes("toggle") ||
                cls.includes("more")
            );
        }).first();
    }

    function snapshotAddPageInputs() {
        const checked = new WeakSet();
        const inputValues = new WeakMap();

        $("input").each(function () {
            const input = this;

            if (input.type === "checkbox") {
                if (input.checked) checked.add(input);
                return;
            }

            const $input = $(input);
            if ($input.closest(".amount, .price, [class*='amount'], [class*='price']").length) {
                inputValues.set(input, input.value || "");
            }
        });

        return { checked, inputValues };
    }

    function restoreUnexpectedAutoSelection(snapshot) {
        // Kept as a compatibility stub. Compliance mode never clicks Torn controls.
        return;
    }

    function tryExpandAddRow(info) {
        return false;
    }

    function hasNonBlockedVisibleChoice(info) {
        if (!isAddModeInfo(info)) return false;

        const $row = info.row;

        if (filterGoodChoices($row.find("div.amount.choice-container input:visible, input[type='checkbox']:visible")).length) {
            return true;
        }

        if (filterGoodChoices($row.find("div.amount.choice-container:visible, .choice-container:visible, [class*='choice']:visible")).length) {
            return true;
        }

        return false;
    }


    function getMaxQtyFromAddRow(info) {
        if (!isAddModeInfo(info)) return 0;

        const $row = info.row;

        const directQty = cleanNumber($row.find(".item-amount.qty").first().text());
        if (directQty > 0) return directQty;

        // Fallback for rows where Torn writes the amount in the name, e.g. "Beach Ball x5".
        const nameMatch = String(info.itemName || "").match(/\bx\s*([\d,]+)\s*$/i);
        if (nameMatch) return cleanNumber(nameMatch[1]);

        const rowText = String($row.text() || "");
        const matches = [...rowText.matchAll(/\bx\s*([\d,]+)\b/gi)]
            .map(m => cleanNumber(m[1]))
            .filter(n => n > 0);

        if (matches.length) return Math.max(...matches);
        return 0;
    }

    function setMaxQtyForAddRow(info) {
        if (!isAddModeInfo(info) || !info.qtyInput) return false;

        const qty = getMaxQtyFromAddRow(info);
        if (!qty) return false;

        setReactInputValue(info.qtyInput, String(qty));
        return true;
    }

    function isTornChoiceChecked(input) {
        if (!input) return false;
        const $input = $(input);
        const aria = String($input.attr("aria-checked") || "").toLowerCase();
        return !!(input.checked || $input.prop("checked") || aria === "true");
    }

    function dispatchChoiceEvents(el) {
        return;
    }

    function clickTornChoiceInput(input) {
        if (!input || isQlbhOwnInput(input) || isTornChoiceChecked(input)) return false;
        input.click();
        return isTornChoiceChecked(input);
    }

    async function commitAddRowForUse(info) {
        if (!isAddModeInfo(info) || !info.row || !info.row.length) return info;

        let freshInfo = getAddRowInfo(info.row) || info;
        const $row = freshInfo.row || info.row;
        const $choiceCheckbox = findUsableChoiceInput($row);

        if ($choiceCheckbox.length && !isTornChoiceChecked($choiceCheckbox[0])) {
            clickTornChoiceInput($choiceCheckbox[0]);
            await sleep(120);
            freshInfo = getAddRowInfo($row) || freshInfo;
        }

        setMaxQtyForAddRow(freshInfo);
        return freshInfo;
    }

    function isSingleEquippedOrBlockedAddRow(info) {
        if (!isAddModeInfo(info)) return false;
        if (!rowSaysEquippedOrBlocked(info)) return false;

        const variantCount = getAddVariantCount(info);
        const visibleChoiceCount = getVisibleChoiceCount(info.row);

        // If no real variant selector is visible, the row itself is already equipped/blocked.
        // Skip it instead of pricing it.
        return variantCount <= 1 || visibleChoiceCount <= 1;
    }

    function shouldAutoSkipInfo(info) {
        if (!info || !info.row || !info.row.length) return false;

        if (info.mode === "add") {
            return isSingleEquippedOrBlockedAddRow(info);
        }

        return rowSaysEquippedOrBlocked(info);
    }

    async function prepareAddRowForPricing(info) {
        if (!isAddModeInfo(info)) return { info, skip: false };

        // We need Torn item type data here so we can expand weapons/armor only,
        // instead of expanding every normal stacked item.
        await ensureItemsDbReady({ requireTypeData: true });

        let freshInfo = getAddRowInfo(info.row);

        // Skip single rows that are already Equipped/blocked.
        if (isSingleEquippedOrBlockedAddRow(freshInfo)) {
            return { info: freshInfo, skip: true };
        }

        // Only expand equipable/equipped/stat rows. Normal stack rows must never expand.
        if (shouldAutoExpandAddRow(freshInfo) && !rowAlreadyLooksExpanded(freshInfo)) {
            tryExpandAddRow(freshInfo);
            await sleep(650);
            freshInfo = getAddRowInfo(info.row);
        }

        const saysBlocked = rowSaysEquippedOrBlocked(freshInfo);

        // If the row still only exposes blocked choices after expansion, skip it.
        if (saysBlocked && rowLooksLikeEquipableItem(freshInfo) && !hasNonBlockedVisibleChoice(freshInfo)) {
            return { info: freshInfo, skip: true };
        }

        return { info: freshInfo, skip: false };
    }

    function isAddPage() {
        return location.hash.includes("add");
    }

    function queueDelayedAutoExpandAddRows() {
        return;
    }

    async function runDelayedAutoExpandAddRows() {
        if (!isAddPage() || state.isAutoExpandRunning) return;

        state.isAutoExpandRunning = true;

        try {
            await ensureItemsDbReady({ requireTypeData: true });

            const rows = [];

            $(".items-cont li.clearfix").each(function () {
                const $row = $(this);
                if (!$row.is(":visible")) return;

                const info = getAddRowInfo($row);
                if (info && info.itemName && info.row && info.row.length) rows.push(info);
            });

            for (const info of rows) {
                if (!isAddPage()) break;

                const freshInfo = getAddRowInfo(info.row);
                if (!shouldAutoExpandAddRow(freshInfo)) continue;
                if (rowAlreadyLooksExpanded(freshInfo)) continue;

                tryExpandAddRow(freshInfo);
                await sleep(450);
            }
        } finally {
            state.isAutoExpandRunning = false;
        }
    }

    function getManageRowInfo($row) {
        let $priceInput = $row.find('[class*="price___"] .input-money-group.success input.input-money').first();
 
        if (!$priceInput.length) {
            $priceInput = $row
                .find('[class*="priceMobile___"] .input-money-group.success input.input-money')
                .first();
        }
 
        if (!$priceInput.length) {
            $priceInput = $row.find('input.input-money').first();
        }
 
        let itemName = $row.find('[class*="desc___"] b').first().text().trim();
 
        if (!itemName) {
            itemName = $row.find("b").first().text().trim();
        }
 
        return {
            mode: "manage",
            itemName,
            qtyInput: null,
            priceInput: $priceInput[0] || null,
            row: $row
        };
    }

     function getRowKey(info) {
        if (!info || !info.itemName) return null;
        return `${info.mode}:${info.itemName}`;
    }

    function rememberRowChecked(info, checked) {
        const key = getRowKey(info);
        if (!key) return;

        if (checked) {
            state.checkedRows.add(key);
        } else {
            state.checkedRows.delete(key);
        }
    }

    function isRowRememberedChecked(info) {
        const key = getRowKey(info);
        if (!key) return false;
        return state.checkedRows.has(key);
    }

    function rememberRowColor(info, color) {
        const key = getRowKey(info);
        if (!key) return;

        if (color) {
            state.rowColors.set(key, color);
        } else {
            state.rowColors.delete(key);
        }
    }

    function restoreRowColor(info) {
        const key = getRowKey(info);
        if (!key || !info.priceInput) return;

        const color = state.rowColors.get(key);
        if (color) {
            info.priceInput.style.color = color;
        }
    }

     function getBazaarView() {
        if (location.hash.includes("manage")) return "manage";
        if (location.hash.includes("add")) return "add";

        const pageText = $("body").text().toLowerCase();

        if (pageText.includes("manage your bazaar")) return "manage";
        if (pageText.includes("add items to your bazaar")) return "add";

        return "home";
    }

    function clearRememberedRows() {
        state.checkedRows.clear();
        state.rowColors.clear();
        $(".qlbh-toggle").prop("checked", false);

        $("input.input-money, .price input").each(function () {
            this.style.color = "";
        });
    }

    function resetRememberedRowsOnViewChange() {
        const view = getBazaarView();

        if (!state.currentView) {
            state.currentView = view;
            return;
        }

        if (state.currentView !== view) {
            state.currentView = view;
            clearRememberedRows();
            clearActiveRowHighlight();
            $(".qlbh-popup").remove();
        }
    }

    async function fetchMarketPairWithRetry(item, options = {}) {
        const attempts = options.attempts ?? 3;
        const forceFresh = options.forceFresh ?? false;

        let lastItemMarket = [];
        let lastBazaar = [];

        for (let attempt = 1; attempt <= attempts; attempt++) {
            if (!qlbhPageIsActivelyViewed()) break;

            const [itemMarket, bazaar] = await Promise.all([
                fetchItemMarket(item.id, { forceFresh }).catch(e => {
                    console.warn("Item Market fetch failed", e);
                    return [];
                }),
                fetchBazaar(item.id, { forceFresh }).catch(e => {
                    console.warn("Bazaar fetch failed", e);
                    return [];
                })
            ]);

            lastItemMarket = itemMarket;
            lastBazaar = bazaar;

            if (itemMarket.length || bazaar.length) {
                return { itemMarket, bazaar };
            }

            if (attempt < attempts) {
                await sleep(700 * attempt);
            }
        }

        return {
            itemMarket: lastItemMarket,
            bazaar: lastBazaar
        };
    }

    async function fillRow(info, checked, options = {}) {
        if (!info) return false;

        if (!qlbhPageIsActivelyViewed()) {
            setMarketFetchStatus("qlbh-error", "Paused - return to the Torn tab");
            return false;
        }

        const showThisPopup = options.showPopup ?? true;
        const forceFresh = options.forceFresh ?? false;
        // Interactive popup mode is preview-only: do not write a price into Torn
        // until the user explicitly presses Use price or a listing Use button.
        // Batch/Quick price set still applies immediately because showPopup is false.
        const previewOnly = showThisPopup && options.applyImmediately !== true;

        if (checked && info.mode === "add") {
            const prepared = await prepareAddRowForPricing(info);
            info = prepared.info || info;

            if (prepared.skip) {
                clearInsertedValuesForPopup(info, { keepPopup: true });
                setToggleForInfo(info, false);
                return false;
            }
        }

        const priceInput = info.priceInput;
 
        if (!priceInput) return false;
 
        const $priceInput = $(priceInput);
 
        if (!checked) {
            clearActiveRowHighlight();
            $(".qlbh-popup").remove();
 
            if (info.qtyInput) {
                const $qtyInput = $(info.qtyInput);
 
                if ($qtyInput.data("orig") !== undefined) {
                    setReactInputValue(info.qtyInput, $qtyInput.data("orig"));
                    $qtyInput.removeData("orig");
                } else {
                    setReactInputValue(info.qtyInput, "");
                }
            }
 
            if ($priceInput.data("orig") !== undefined) {
                setReactInputValue(priceInput, $priceInput.data("orig"));
                $priceInput.removeData("orig");
            } else if (info.mode === "add") {
                setReactInputValue(priceInput, "");
            }
 
            priceInput.style.color = "";
            rememberRowColor(info, null);
            return true;
        }
 
        if ($priceInput.data("orig") === undefined) {
            $priceInput.data("orig", $priceInput.val());
        }
 
        if (info.mode === "add" && !previewOnly) {
            await commitAddRowForUse(info);
        }
 
        if (state.settings.blackFriday && !previewOnly) {
            const bfPrice = Math.max(1, Number(state.settings.blackFridayPrice || 1));
            setReactInputValue(priceInput, bfPrice.toLocaleString("en-US"));
            priceInput.style.color = "#77dd77";
            rememberRowColor(info, "#77dd77");
            return true;
        }
 
        if (!await ensureItemsDbReady()) return false;
 
        const itemName = info.itemName;
        const item = getItemByName(itemName);
 
        if (!item) {
            alert(`Item not found in local Torn item DB: ${itemName}\nTry Fetch Latest Prices.`);
            return false;
        }
 
        try {
            priceInput.style.backgroundColor = "#fff3cd";
 
            const { itemMarket, bazaar } = await fetchMarketPairWithRetry(item, {
                forceFresh,
                attempts: 3
            });

            if (!qlbhPageIsActivelyViewed()) {
                setMarketFetchStatus("qlbh-error", "Paused - return to the Torn tab");
                return false;
            }
 
            const suggestion = choosePrice(item, itemMarket, bazaar);
 
            if (suggestion.price) {
                const color = getPriceColor(suggestion.price, item.market_value);

                if (!previewOnly) {
                    setReactInputValue(priceInput, suggestion.price.toLocaleString("en-US"));
                    priceInput.style.color = color;
                    rememberRowColor(info, color);
                }
            } else {
                if (!previewOnly) {
                    priceInput.style.backgroundColor = "#f1c40f";
                }

                if (!state.isCheckingAll) {
                    console.warn("No listings found for", item.name);
                }
            }
 
            if (showThisPopup) {
                showPopup({
                    item,
                    itemMarket,
                    bazaar,
                    suggestion,
                    input: priceInput,
                    info
                });
            }
 
            return true;
        } catch (e) {
            console.error(e);
            alert("Price error: " + e.message);
            return false;
        } finally {
            priceInput.style.backgroundColor = "";
        }
    }
 


    function getVisibleRowInfos(mode) {
        const infos = [];
        const seenRows = new Set();

        function pushInfo($row, getter) {
            if (!$row || !$row.length) return;
            const rowEl = $row[0];
            if (!rowEl || seenRows.has(rowEl)) return;
            if (!$row.is(":visible")) return;

            seenRows.add(rowEl);
            const info = getter($row);
            if (info && info.priceInput && info.itemName) infos.push(info);
        }

        if (!mode || mode === "add") {
            $(".items-cont li.clearfix").each(function () {
                pushInfo($(this), getAddRowInfo);
            });
        }

        if (!mode || mode === "manage") {
            // Main Torn manage rows.
            $('[class*="item___"], tr').each(function () {
                pushInfo($(this), getManageRowInfo);
            });

            // Fallback: find price inputs first, then climb to the nearest useful row.
            // This catches manage layouts where only part of the row has Torn's item___ class.
            $('input.input-money, [class*="price___"] input, [class*="priceMobile___"] input').each(function () {
                const $row = $(this)
                    .closest('[class*="item___"], tr, li, [class*="row___"], [class*="itemRow"], [class*="item-row"], [class*="price___"]')
                    .first();

                pushInfo($row, getManageRowInfo);
            });
        }

        return infos;
    }

    function getNextRowInfo(currentInfo) {
        if (!currentInfo || !currentInfo.row || !currentInfo.row.length) return null;

        const rows = getVisibleRowInfos(currentInfo.mode);
        const currentEl = currentInfo.row[0];
        const currentIndex = rows.findIndex(info => info.row && info.row[0] === currentEl);

        if (currentIndex < 0) return null;

        for (let i = currentIndex + 1; i < rows.length; i++) {
            const next = rows[i];
            if (next && next.priceInput && next.itemName) return next;
        }

        return null;
    }

    function setToggleForInfo(info, checked) {
        if (!info || !info.row || !info.row.length) return;

        const selector = info.mode === "manage"
            ? ".qlbh-manage-wrapper input.qlbh-toggle"
            : ".qlbh-wrapper input.qlbh-toggle";

        const $box = info.row.find(selector).first();
        if ($box.length) $box.prop("checked", checked);

        rememberRowChecked(info, checked);
    }

    async function goToNextItemFromPopup(currentInfo) {
        if (!currentInfo || state.isMovingNext) return;

        state.isMovingNext = true;

        try {
            await sleep(120);

            let cursorInfo = currentInfo;
            let nextInfo = getNextRowInfo(cursorInfo);

            while (nextInfo) {
                if (nextInfo.mode === "add") {
                    const prepared = await prepareAddRowForPricing(nextInfo);
                    nextInfo = prepared.info || nextInfo;

                    if (prepared.skip) {
                        clearInsertedValuesForPopup(nextInfo, { keepPopup: true });
                        setToggleForInfo(nextInfo, false);
                        cursorInfo = nextInfo;
                        nextInfo = getNextRowInfo(cursorInfo);
                        continue;
                    }
                }

                await fillRow(nextInfo, true, { forceFresh: false });
                return;
            }

            const $popup = $(".qlbh-popup").last();
            const $foot = $popup.find(".qlbh-foot");
            if ($foot.length && !$foot.find(".qlbh-done-note").length) {
                $foot.prepend('<span class="qlbh-done-note"><b>Last item</b> = ready to save changes</span>');
            }
        } finally {
            state.isMovingNext = false;
        }
    }

    function addCheckboxesAddPage() {
        $(".items-cont .title-wrap").each(function () {
            const $title = $(this);
 
            if ($title.find(".qlbh-wrapper").length) return;
 
            $title.css("position", "relative");
 
            const $wrap = $('<div class="qlbh-wrapper"></div>');
            const $box = $('<input type="checkbox" class="qlbh-toggle" title="Questionably Legal fill">');
            const initialInfo = getAddRowInfo($title.closest("li.clearfix"));
            $box.prop("checked", isRowRememberedChecked(initialInfo));
            restoreRowColor(initialInfo);
 
            $box.on("click", async function (e) {
                e.stopPropagation();
 
                if (!state.settings.apiKey) {
                    openSettings();
                    $(this).prop("checked", false);
                    return;
                }
 
                const info = getAddRowInfo($(this).closest("li.clearfix"));
                const ok = await fillRow(info, this.checked, { forceFresh: true });

                // Opening the popup is only a preview now. Keep the row unchecked until
                // the user actually presses Use price / Use on a listing.
                $(this).prop("checked", false);
                rememberRowChecked(info, false);

                if (!ok) {
                    rememberRowChecked(info, false);
                }
            });
 
            $wrap.append($box);
            $title.append($wrap);
        });
    }
 
    function findManageCheckboxTarget($row, itemName) {
        const $cells = $row.find("td");
 
        if ($cells.length) {
            const $nameCell = $cells.filter(function () {
                return $(this).text().includes(itemName);
            }).first();
 
            if ($nameCell.length) return $nameCell;
        }
 
        const $desc = $row.find('[class*="desc___"]').first();
        if ($desc.length) return $desc;
 
        const $title = $row.find('[class*="title___"]').first();
        if ($title.length) return $title;
 
        const $first = $row.children().first();
        if ($first.length) return $first;
 
        return $row;
    }
 
    function addCheckboxesManagePage() {
        $('[class*="item___"], tr').each(function () {
            const $row = $(this);
 
            if ($row.find(".qlbh-manage-wrapper").length) return;
 
            const info = getManageRowInfo($row);
            if (!info.priceInput || !info.itemName) return;
 
            const $target = findManageCheckboxTarget($row, info.itemName);
            $target.css("position", "relative");
            $target.css("padding-right", "34px");
 
            const $wrap = $('<div class="qlbh-manage-wrapper"></div>');
            const $box = $('<input type="checkbox" class="qlbh-toggle" title="Update price with Questionably Legal">');
            $box.prop("checked", isRowRememberedChecked(info));
            restoreRowColor(info);
 
            $box.on("click", async function (e) {
                e.stopPropagation();
 
                if (!state.settings.apiKey) {
                    openSettings();
                    $(this).prop("checked", false);
                    return;
                }
 
                const freshInfo = getManageRowInfo($(this).closest('[class*="item___"], tr'));
                const ok = await fillRow(freshInfo, this.checked, { forceFresh: true });

                // Opening the popup is only a preview now. Keep the row unchecked until
                // the user actually presses Use price / Use on a listing.
                $(this).prop("checked", false);
                rememberRowChecked(freshInfo, false);

                if (!ok) {
                    rememberRowChecked(freshInfo, false);
                }
            });
 
            $wrap.append($box);
            $target.append($wrap);
        });
    }

    function getManageRowAmount($row) {
        let text = ($row.text() || "").trim();

        let matches = [...text.matchAll(/x\s*([\d,]+)/gi)]
            .map(m => cleanNumber(m[1]))
            .filter(n => n > 0);

        if (matches.length) {
            return Math.max(...matches);
        }

        const possibleAmount = $row.find('[class*="amount"], [class*="qty"], [class*="quantity"]').filter(function () {
            const t = ($(this).text() || "").trim();
            return /[\d,]+/.test(t);
        }).first().text();

        return cleanNumber(possibleAmount);
    }

    function findManageRemoveInput($row) {
        const info = getManageRowInfo($row);
        const priceInput = info.priceInput;

        const $inputs = $row.find("input").filter(function () {
            if (this === priceInput) return false;

            const type = String($(this).attr("type") || "").toLowerCase();
            if (type === "checkbox" || type === "hidden" || type === "submit" || type === "button") return false;

            if ($(this).hasClass("qlbh-toggle")) return false;
            if ($(this).hasClass("input-money")) return false;

            const cls = String(this.className || "").toLowerCase();
            const parentCls = String($(this).parent().attr("class") || "").toLowerCase();
            const grandParentCls = String($(this).parent().parent().attr("class") || "").toLowerCase();

            const context = `${cls} ${parentCls} ${grandParentCls}`;

            if (
                context.includes("remove") ||
                context.includes("amount") ||
                context.includes("qty") ||
                context.includes("quantity")
            ) {
                return true;
            }

            const val = String($(this).val() || "").trim();
            const placeholder = String($(this).attr("placeholder") || "").trim();

            return /^\d*$/.test(val) || /^\d*$/.test(placeholder);
        });

        return $inputs.first();
    }

    function findManageRemoveColumn($row, $removeInput) {
        const rowEl = $row[0];
        if (!rowEl || !$removeInput || !$removeInput.length) return $();

        const inputEl = $removeInput[0];

        let best = null;
        let el = inputEl.parentElement;

        while (el && el !== rowEl && rowEl.contains(el)) {
            const $el = $(el);
            const rect = el.getBoundingClientRect();
            const text = ($el.text() || "").trim().toLowerCase();
            const cls = String(el.className || "").toLowerCase();

            const looksLikeRemove =
                  cls.includes("remove") ||
                  text.includes("remove") ||
                  $el.find($removeInput).length;

            // We want the visual remove column/container, not only the tiny input wrapper.
            if (looksLikeRemove && rect.width >= 40 && rect.width <= 140) {
                best = el;
            }

            el = el.parentElement;
        }

        return best ? $(best) : $removeInput.parent();
    }

    function addRemoveAllButtonsManagePage() {
        if (!location.hash.includes("manage")) return;

        $('[class*="item___"], tr').each(function () {
            const $row = $(this);

            if ($row.find(".qlbh-remove-all-btn").length) return;

            const info = getManageRowInfo($row);
            if (!info.priceInput || !info.itemName) return;

            const amount = getManageRowAmount($row);
            if (!amount) return;

            const $removeInput = findManageRemoveInput($row);
            if (!$removeInput.length) return;

            const $holder = $removeInput.parent();
            if (!$holder.length) return;

            // Remove old inline styles from previous test versions.
            $holder.css({
                width: "",
                minWidth: "",
                maxWidth: "",
                height: "",
                minHeight: "",
                overflow: "",
                display: "",
                verticalAlign: ""
            });

            $removeInput.css({
                height: "",
                minHeight: "",
                paddingLeft: "",
                paddingRight: "",
                width: "",
                minWidth: "",
                maxWidth: "",
                boxSizing: ""
            });

            // Only add what we actually need.
            $holder.css({
                position: "relative"
            });

            $removeInput.addClass("qlbh-remove-input-with-all");

            const $btn = $('<button type="button" class="qlbh-remove-all-btn" title="Remove all of this item">All</button>');

            $btn.on("click", function (e) {
                e.preventDefault();
                e.stopPropagation();

                const freshAmount = getManageRowAmount($row) || amount;
                setReactInputValue($removeInput[0], String(freshAmount));
            });

            $holder.append($btn);
        });
    }

    function tuneManageRemoveColumnWidth() {
        if (!location.hash.includes("manage")) return;

        $('[class*="item___"], tr').each(function () {
            const $row = $(this);

            const info = getManageRowInfo($row);
            if (!info.priceInput || !info.itemName) return;

            const $removeInput = findManageRemoveInput($row);
            if (!$removeInput.length) return;

            const $removeCell = $removeInput.closest("td");
            const $priceCell = $(info.priceInput).closest("td");

            if ($removeCell.length) {
                $removeCell.css({
                    width: "92px",
                    minWidth: "92px",
                    maxWidth: "92px",
                    overflow: "visible",
                    boxSizing: "border-box"
                });
            }

            if ($priceCell.length) {
                $priceCell.css({
                    width: "132px",
                    minWidth: "132px",
                    maxWidth: "132px",
                    boxSizing: "border-box"
                });
            }
        });

        $("th").filter(function () {
            return ($(this).text() || "").trim().toLowerCase() === "remove";
        }).css({
            width: "92px",
            minWidth: "92px",
            maxWidth: "92px"
        });

        $("th").filter(function () {
            return ($(this).text() || "").trim().toLowerCase().includes("price");
        }).css({
            width: "132px",
            minWidth: "132px",
            maxWidth: "132px"
        });

        $("th").filter(function () {
            return ($(this).text() || "").trim().toLowerCase() === "details";
        }).css({
            width: "150px",
            maxWidth: "150px"
        });
    }

    function markAllVisibleItemsForRemove() {
        if (!location.hash.includes("manage")) {
            const btn = document.getElementById("qlbh-removeall-content");
            if (btn) {
                btn.classList.add("qlbh-error");
                btn.textContent = "Go to Manage";
                setTimeout(() => {
                    btn.classList.remove("qlbh-error");
                    btn.textContent = "Remove All";
                }, 2500);
            }
            return;
        }

        const rows = $('[class*="item___"], tr').toArray();
        let changed = 0;

        rows.forEach(row => {
            const $row = $(row);

            const info = getManageRowInfo($row);
            if (!info.priceInput || !info.itemName) return;

            const amount = getManageRowAmount($row);
            if (!amount) return;

            const $removeInput = findManageRemoveInput($row);
            if (!$removeInput.length) return;

            setReactInputValue($removeInput[0], String(amount));
            changed++;
        });

        const btn = document.getElementById("qlbh-removeall-content");
        if (btn) {
            btn.classList.remove("qlbh-error", "qlbh-loading");
            btn.classList.add(changed ? "qlbh-ok" : "qlbh-error");
            btn.textContent = changed ? `Remove ${changed} ✓` : "None found";

            setTimeout(() => {
                btn.classList.remove("qlbh-ok", "qlbh-error");
                btn.textContent = "Remove All";
            }, 3000);
        }
    }
 
    function getCheckAllRowKey(info) {
        if (!info || !info.row || !info.row.length) return "";

        const name = cleanItemName(info.itemName || "").toLowerCase();
        const amount = getManageRowAmount(info.row) || "";

        // Keep this key stable while Quick Price Set is running.
        // The old key included full row text, so once the script changed a price,
        // the row looked "new" again and scrolling could make the scan restart rows.
        return `${name}|${amount}`;
    }

    function getManageScrollRoot() {
        const firstInfo = getVisibleRowInfos("manage")[0];
        const firstEl = firstInfo?.row?.[0] || document.querySelector('[class*="item___"], input.input-money') || document.body;
        return getScrollParent(firstEl);
    }

    function getScrollTopValue(root) {
        if (!root || root === document.scrollingElement || root === document.documentElement || root === document.body) {
            return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
        }
        return root.scrollTop || 0;
    }

    function getScrollHeightValue(root) {
        if (!root || root === document.scrollingElement || root === document.documentElement || root === document.body) {
            return Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
        }
        return root.scrollHeight || 0;
    }

    function getClientHeightValue(root) {
        if (!root || root === document.scrollingElement || root === document.documentElement || root === document.body) {
            return window.innerHeight || document.documentElement.clientHeight || 0;
        }
        return root.clientHeight || 0;
    }

    function isManageScrollAtBottom(root) {
        return getScrollTopValue(root) + getClientHeightValue(root) >= getScrollHeightValue(root) - 12;
    }

    function scrollManageScanRoot(root) {
        return;
    }

    function getPcQuickFollowElement(info) {
        if (!info) return null;

        const highlighted = getHighlightElementForInfo(info);
        if (highlighted && document.body.contains(highlighted)) return highlighted;

        if (info.row && info.row.length && document.body.contains(info.row[0])) return info.row[0];
        if (info.priceInput && document.body.contains(info.priceInput)) return info.priceInput;

        return null;
    }

    function followPcQuickActiveRow(info, options = {}) {
        return;
    }
 
    function getQuickManageRowInfos() {
        const infos = [];
        const seenRows = new Set();

        function pushInfo($row) {
            if (!$row || !$row.length) return;

            const rowEl = $row[0];
            if (!rowEl || seenRows.has(rowEl)) return;

            const info = getManageRowInfo($row);
            if (!info || !info.priceInput || !info.itemName || !info.row || !info.row.length) return;

            const rowText = String(info.row.text() || "").toLowerCase();
            if (info.itemName && !rowText.includes(String(info.itemName).toLowerCase())) return;

            seenRows.add(rowEl);
            infos.push(info);
        }

        // First use the normal visible scan.
        getVisibleRowInfos("manage").forEach(info => {
            if (info && info.row) pushInfo(info.row);
        });

        // Then include rows/inputs that Torn has in the DOM but jQuery does not count as visible.
        $('[class*="item___"], tr').each(function () {
            pushInfo($(this));
        });

        $('input.input-money, [class*="price___"] input, [class*="priceMobile___"] input').each(function () {
            const $row = $(this)
                .closest('[class*="item___"], tr, li, [class*="row___"], [class*="itemRow"], [class*="item-row"], [class*="price___"]')
                .first();

            pushInfo($row);
        });

        return infos;
    }
 
    async function checkAllManageItems() {
        if (state.isCheckingAll) return;

        clearPriceCaches();
 
        if (!location.hash.includes("manage")) {
            setCheckAllButtonState("qlbh-error", "Go to Manage Items");
            setTimeout(() => setCheckAllButtonState("", "⚡ Quick price set"), 3000);
            return;
        }
 
        if (!state.settings.apiKey) {
            openSettings();
            return;
        }

        state.isCheckingAll = true;
        setCheckAllButtonState("qlbh-loading", "Scanning items...");

        const processed = new Set();
        const processedRowEls = new WeakSet();
        let done = 0;
        let changed = 0;
        let failed = 0;
        let idlePasses = 0;
        let lastAutoScrollAt = 0;

        try {
            // Non-locking dynamic scan:
            // - No restoreScroll(), so the user can scroll while it runs.
            // - Re-scans the DOM while running, so Torn lazy-loaded manage rows can be picked up.
            // - If no new rows appear and the list is not at the bottom, it nudges down once in a while to discover hidden rows.
            while (state.isCheckingAll && location.hash.includes("manage")) {
                addCheckboxesManagePage();

                const scrollRoot = getManageScrollRoot();
                const infos = getQuickManageRowInfos().filter(info => {
                    if (!info || !info.priceInput || !info.itemName || !info.row || !info.row.length) return false;

                    const rowEl = info.row[0];
                    if (rowEl && processedRowEls.has(rowEl)) return false;

                    const key = getCheckAllRowKey(info);
                    if (!key || processed.has(key)) return false;

                    processed.add(key);
                    if (rowEl) processedRowEls.add(rowEl);
                    return true;
                });

                if (!infos.length) {
                    idlePasses++;

                    const atBottom = isManageScrollAtBottom(scrollRoot);
                    const knownRowsNow = getQuickManageRowInfos().length;

                    // If every row currently known in the DOM has been handled, stop instead of
                    // dragging the page all the way to the bottom. More rows can still be picked up
                    // if the user manually scrolls while Quick Price Set is running.
                    if (processed.size > 0 && knownRowsNow > 0 && processed.size >= knownRowsNow) {
                        break;
                    }

                    const canAutoDiscover = !atBottom && Date.now() - lastAutoScrollAt > 1200;

                    if (canAutoDiscover && idlePasses >= 2) {
                        scrollManageScanRoot(scrollRoot);
                        lastAutoScrollAt = Date.now();
                        setCheckAllButtonState("qlbh-loading", `Scanning... ${changed}/${processed.size || "?"}`);
                        await sleep(550);
                        continue;
                    }

                    if (idlePasses >= 7 || atBottom) break;

                    setCheckAllButtonState("qlbh-loading", `Scanning... ${changed}/${processed.size || "?"}`);
                    await sleep(500);
                    continue;
                }

                idlePasses = 0;

                for (const info of infos) {
                    if (!state.isCheckingAll || !location.hash.includes("manage")) break;

                    const freshInfo = getManageRowInfo(info.row);

                    if (!freshInfo || !freshInfo.priceInput || !freshInfo.itemName) {
                        failed++;
                        done++;
                        setCheckAllButtonState("qlbh-loading", `Set ${done}/${processed.size}`);
                        continue;
                    }

                    setToggleForInfo(freshInfo, true);
                    followPcQuickActiveRow(freshInfo, { force: true });

                    const ok = await fillRow(freshInfo, true, { showPopup: false, forceFresh: true });
                    if (ok) {
                        rememberRowChecked(freshInfo, true);
                        changed++;
                    } else {
                        setToggleForInfo(freshInfo, false);
                        failed++;
                    }

                    done++;
                    setCheckAllButtonState("qlbh-loading", `Set ${done}/${processed.size}`);
                    await sleep(180);
                }
            }
        } finally {
            state.isCheckingAll = false;
        }

        if (!done) {
            setCheckAllButtonState("qlbh-error", "No Items Found");
        } else {
            setCheckAllButtonState(
                failed ? "qlbh-error" : "qlbh-ok",
                failed ? `Set ${changed}, ${failed} failed` : `Set ${changed} ✓`
            );
        }
 
        setTimeout(() => setCheckAllButtonState("", "⚡ Quick price set"), 5000);
        clearActiveRowHighlight();
    }
 
    function makeContentButton(id, text, title, onClick) {
        const btn = document.createElement("button");
        btn.id = id;
        btn.type = "button";
        btn.textContent = text;
        btn.className = "qlbh-content-btn";
        btn.title = title || "";
 
        btn.addEventListener("click", function (e) {
            e.preventDefault();
            e.stopPropagation();
            onClick();
        });
 
        return btn;
    }
 
    function findBazaarHeaderParent() {
        const wantedText = location.hash.includes("manage")
            ? "manage your bazaar"
            : "add items to your bazaar";
 
        const $title = $("div, span, h3, h4, h5").filter(function () {
            const $clone = $(this).clone();
            $clone.children().remove();
 
            const ownText = ($clone.text() || "").trim().toLowerCase();
            const fullText = ($(this).text() || "").trim().toLowerCase();
 
            return (
                ownText === wantedText ||
                (ownText.includes(wantedText) && ownText.length <= 80) ||
                (fullText === wantedText && fullText.length <= 80)
            );
        }).first();
 
        if ($title.length) {
            const $parent = $title.is("div") ? $title : $title.closest("div").first();
            if ($parent.length) return $parent[0];
        }
 
        return null;
    }
 
    function findFallbackControlsParent() {
        const $undo = $("a, button, span").filter(function () {
            return ($(this).text() || "").trim().toLowerCase().includes("undo changes");
        }).first();
 
        const $mainButton = $("button, input[type='button'], input[type='submit'], a").filter(function () {
            const text = ($(this).text() || $(this).val() || "").trim().toLowerCase();
            return text.includes("add to bazaar") || text.includes("save changes");
        }).first();
 
        const $anchor = $undo.length ? $undo : $mainButton;
        if (!$anchor.length) return null;
 
        const $container = $anchor.closest(`
            div.items-wrap.view-2,
            div.items-wrap[class*="view-2"],
            div[class*="panel"][class*="items"],
            div[class*="items-wrap"],
            div[class*="items__"],
            div.cont-gray,
            div[class*="cont"]
        `).first();
 
        return ($container.length ? $container[0] : $anchor.parent()[0]) || null;
    }
 
    function addContentControls() {
        const parent = findBazaarHeaderParent() || findFallbackControlsParent();
        if (!parent) return;
 
        const existingControls = document.getElementById("qlbh-content-controls");
        const existingArea = document.getElementById("qlbh-market-fetch-area");
 
        if (existingControls && existingControls.parentElement !== parent) {
            existingControls.remove();
            if (existingArea) existingArea.remove();
 
            $(".qlbh-controls-parent").removeClass("qlbh-controls-parent qlbh-controls-manage qlbh-controls-add");
        } else if (existingControls) {
            updateManageOnlyButtons();
            updateBlackFridayTopLink();
            setReadyStatus();
            return;
        }
 
        parent.style.position = "relative";
        parent.classList.add("qlbh-controls-parent");
        parent.classList.toggle("qlbh-controls-manage", location.hash.includes("manage"));
        parent.classList.toggle("qlbh-controls-add", !location.hash.includes("manage"));
 
        const topArea = document.createElement("div");
        topArea.id = "qlbh-market-fetch-area";
 
        const status = document.createElement("span");
        status.id = "qlbh-market-fetch-status";
        status.textContent = `QL Helper ready · Latest market fetch: ${formatLastFetch()}`;
 
        const fetchBtn = makeContentButton(
            "qlbh-fetch-prices",
            "Fetch Latest Prices",
            "Updates Torn item values and clears cached Item Market/Bazaar prices, so the next item check uses fresh pricing data.",
            () => refreshTornItems({ showErrorAlert: false, showSuccessAlert: false })
        );
 
        const donateLink = document.createElement("a");
        donateLink.id = "qlbh-donate-content";
        donateLink.className = "qlbh-content-btn qlbh-donate-link";
        donateLink.href = "https://www.torn.com/profiles.php?XID=4254205";
        donateLink.target = "_blank";
        donateLink.rel = "noopener noreferrer";
        donateLink.textContent = "💊 Donation";
        donateLink.title = "XANAX donations appreciated - open SlightlyLegal profile.";

        topArea.appendChild(donateLink);
        topArea.appendChild(status);
        topArea.appendChild(fetchBtn);
 
        const controls = document.createElement("span");
        controls.id = "qlbh-content-controls";
 
        const settingsBtn = makeContentButton(
            "qlbh-settings-content",
            "⚙ Settings",
            "Open Questionably Legal Bazaar Helper settings.",
            openSettings
        );

        const checkAllBtn = makeContentButton(
            "qlbh-checkall-content",
            "⚡ Quick price set",
            "Uses APIs and prepares prices for currently loaded Manage rows. Torn Save remains manual.",
            checkAllManageItems
        );

        const removeAllBtn = makeContentButton(
            "qlbh-removeall-content",
            "Remove All",
            "Fills the local remove fields for visible items. Torn Save remains manual.",
            markAllVisibleItemsForRemove
        );
 
        const bfBtn = makeContentButton(
            "qlbh-bf-content",
            "",
            "Black Friday mode sets selected item prices to your chosen Black Friday price.",
            function () {
                state.settings.blackFriday = !state.settings.blackFriday;
                saveSettings();
                updateBlackFridayTopLink();
            }
        );

        controls.appendChild(settingsBtn);
        controls.appendChild(checkAllBtn);
        controls.appendChild(removeAllBtn);
        controls.appendChild(bfBtn);
 
        parent.appendChild(topArea);
        parent.appendChild(controls);
 
        updateManageOnlyButtons();
        updateBlackFridayTopLink();
        setReadyStatus();
    }
 
    function updateManageOnlyButtons() {
        const isManage = location.hash.includes("manage");

        const checkAll = document.getElementById("qlbh-checkall-content");
        if (checkAll) {
            checkAll.style.display = isManage ? "inline-flex" : "none";
        }

        const removeAll = document.getElementById("qlbh-removeall-content");
        if (removeAll) {
            removeAll.style.display = isManage ? "inline-flex" : "none";
        }

    }
 
    function setCheckAllButtonState(mode, text) {
        const btn = document.getElementById("qlbh-checkall-content");
        if (!btn) return;
 
        btn.classList.remove("qlbh-ok", "qlbh-error", "qlbh-loading");
 
        if (mode) btn.classList.add(mode);
        btn.textContent = text;
    }
 
    function updateBlackFridayTopLink() {
        const bfBtn = document.getElementById("qlbh-bf-content");
        if (!bfBtn) return;
 
        bfBtn.textContent = state.settings.blackFriday
            ? `Black Friday: ${money(state.settings.blackFridayPrice || 1)}`
            : "Black Friday: OFF";
 
        bfBtn.classList.toggle("qlbh-bf-on", state.settings.blackFriday);
    }
 

    function escapeHtml(text) {
        return String(text || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }

    function settingTip(html) {
        return `<div class="qlbh-tip">${html}</div>`;
    }
 
    function openSettings() {
        $(".qlbh-modal-overlay").remove();
 
        const s = state.settings;
 
        const lastRefresh = Number(localStorage.getItem("qlbh_torn_items_last_refresh") || 0);
        const lastRefreshText = lastRefresh
            ? new Date(lastRefresh).toLocaleString()
            : "Never";
 
        const html = `
            <div class="qlbh-modal-overlay qlbh-settings-fresh-overlay">
                <div class="qlbh-modal qlbh-settings-fresh" role="dialog" aria-modal="true">
                    <div class="qlbh-settings-head">
                        <div>
                            <div class="qlbh-settings-kicker">PC & PDA · v5.1.0</div>
                            <h2>Bazaar Helper Settings</h2>
                            <p>Clean settings layout. PC uses the stable desktop flow, PDA uses the legacy mobile flow.</p>
                        </div>
                        <button id="qlbh-settings-x" class="qlbh-settings-x" type="button" aria-label="Close settings">×</button>
                    </div>

                    <div class="qlbh-settings-status-card">
                        <div>
                            <span>Latest market fetch</span>
                            <b id="qlbh-refresh-status">${escapeHtml(lastRefreshText)}</b>
                        </div>
                        <button id="qlbh-refresh-items" class="qlbh-settings-accent" type="button">Fetch prices</button>
                    </div>

                    <div class="qlbh-settings-grid">
                        <section class="qlbh-settings-card qlbh-settings-card-wide">
                            <div class="qlbh-section-title">
                                <span>🔑</span>
                                <div>
                                    <b>API</b>
                                    <small>Public Torn API key</small>
                                </div>
                            </div>
                            <label>Torn API key</label>
                            <input id="qlbh-api" type="text" value="${escapeHtml(s.apiKey || "")}" placeholder="Paste public API key">
                            ${settingTip('Use a <b>Public</b> Torn API key. The key and returned Torn data are stored only in this browser. The key is sent only to <b>api.torn.com</b> and is never sent to Weav3r. Public item IDs are automatically sent to Weav3r for Bazaar price results. <a href="https://weav3r.dev/terms-of-service" target="_blank" rel="noopener noreferrer">Terms</a> · <a href="https://weav3r.dev/privacy-policy" target="_blank" rel="noopener noreferrer">Privacy</a>')}
                        </section>

                        <section class="qlbh-settings-card">
                            <div class="qlbh-section-title">
                                <span>💰</span>
                                <div>
                                    <b>Pricing</b>
                                    <small>Source and scam protection</small>
                                </div>
                            </div>

                            <label>Primary source</label>
                            <select id="qlbh-primary">
                                <option value="bazaar">Bazaar/weav3r</option>
                                <option value="itemmarket">Item Market</option>
                                <option value="bestsafe">Best Safe Price</option>
                            </select>

                            <label>Price choice</label>
                            <select id="qlbh-price-choice">
                                <option value="firstsafe">First safe price / avoid scam</option>
                                <option value="cheapest">Cheapest price</option>
                                <option value="second">2nd cheapest</option>
                                <option value="third">3rd cheapest</option>
                            </select>
                            ${settingTip("Recommended: <b>First safe price</b>. If #1 looks like bait/scam-low, it skips to the first listing that does not look suspicious.")}

                            <label class="qlbh-range-label">Scam sensitivity <span id="qlbh-scam-gap-label">${s.scamGapPercent || 15}%</span></label>
                            <input id="qlbh-scam-gap" type="range" min="5" max="60" step="1" value="${s.scamGapPercent || 15}">
                            ${settingTip("Lower = more aggressive. Example: if Bazaar #1 is <b>$5</b> and #2 is <b>$200</b>, #1 is skipped instead of clamping to store sell price.")}
                        </section>

                        <section class="qlbh-settings-card">
                            <div class="qlbh-section-title">
                                <span>🪟</span>
                                <div>
                                    <b>Popup</b>
                                    <small>Size and display</small>
                                </div>
                            </div>

                            <div class="qlbh-two-col">
                                <div>
                                    <label>Prices shown</label>
                                    <input id="qlbh-popup-count" type="number" min="1" max="50" step="1" value="${s.popupPriceCount || 5}">
                                </div>
                                <div>
                                    <label>Text size</label>
                                    <input id="qlbh-popup-font-size" type="number" min="8" max="28" step="1" value="${s.popupFontSize || 13}">
                                </div>
                                <div>
                                    <label>Width</label>
                                    <input id="qlbh-popup-default-width" type="number" min="260" max="900" step="10" value="${s.popupDefaultWidth || 430}">
                                </div>
                                <div>
                                    <label>Height</label>
                                    <input id="qlbh-popup-default-height" type="number" min="360" max="1000" step="10" value="${s.popupDefaultHeight || 640}">
                                </div>
                            </div>

                            <label class="qlbh-range-label">Popup scale <span id="qlbh-popup-scale-label">${s.popupScale || 100}%</span></label>
                            <input id="qlbh-popup-scale" type="range" min="1" max="250" step="1" value="${s.popupScale || 100}">
                            ${settingTip("Live updates the popup if it is open. Scaling changes the whole popup: text, buttons, cards and spacing.")}

                            <button id="qlbh-reset-popup" class="qlbh-settings-small-action" type="button">Reset popup size/location</button>
                        </section>

                        <section class="qlbh-settings-card">
                            <div class="qlbh-section-title">
                                <span>➖</span>
                                <div>
                                    <b>Undercut</b>
                                    <small>Margin and limits</small>
                                </div>
                            </div>

                            <div class="qlbh-two-col">
                                <div>
                                    <label>Margin value</label>
                                    <input id="qlbh-margin" type="number" step="0.1" value="${s.marginValue}">
                                </div>
                                <div>
                                    <label>Margin type</label>
                                    <select id="qlbh-margin-type">
                                        <option value="absolute">Absolute $</option>
                                        <option value="percentage">Percentage %</option>
                                    </select>
                                </div>
                                <div>
                                    <label>Black Friday price</label>
                                    <input id="qlbh-bf-price" type="number" min="1" step="1" value="${s.blackFridayPrice || 1}">
                                </div>
                            </div>
                            ${settingTip("Absolute -1 means $1 under the chosen price. Percentage -1.5 means 1.5% under the chosen price.")}
                        </section>

                        <section class="qlbh-settings-card">
                            <div class="qlbh-section-title">
                                <span>⚙</span>
                                <div>
                                    <b>Pricing profile</b>
                                    <small>Safe presets you can adjust</small>
                                </div>
                            </div>
                            <label>Apply preset</label>
                            <select id="qlbh-profile">
                                <option value="">Custom / unchanged</option>
                                <option value="fast">Fast sale</option>
                                <option value="balanced">Balanced</option>
                                <option value="profit">Maximum profit</option>
                            </select>
                            ${settingTip("A preset only fills the pricing fields. Review them, then press <b>Save settings</b>.")}
                        </section>

                        <section class="qlbh-settings-card">
                            <div class="qlbh-section-title">
                                <span>🔄</span>
                                <div>
                                    <b>Auto fetch</b>
                                    <small>Background item values</small>
                                </div>
                            </div>
                            <label>Fetch interval seconds</label>
                            <input id="qlbh-auto-fetch-seconds" type="number" min="5" max="300" step="1" value="${s.autoFetchSeconds || 10}">
                            ${settingTip("When enabled, the script updates Torn item values quietly in the background about every 10 seconds.")}
                        </section>

                        <section class="qlbh-settings-card qlbh-settings-card-wide">
                            <div class="qlbh-section-title">
                                <span>✅</span>
                                <div>
                                    <b>Modes</b>
                                    <small>Enable or disable features</small>
                                </div>
                            </div>

                            <div class="qlbh-switch-grid">
                                <label class="qlbh-switch"><input id="qlbh-popup-enabled" type="checkbox"><span></span><b>Show price popup</b></label>
                                <label class="qlbh-switch"><input id="qlbh-blackfriday" type="checkbox"><span></span><b>Black Friday mode</b></label>
                                <label class="qlbh-switch"><input id="qlbh-clamp-mv" type="checkbox"><span></span><b>Never below Market Value</b></label>
                                <label class="qlbh-switch"><input id="qlbh-never-store" type="checkbox"><span></span><b>Never below store sell price</b></label>
                                <label class="qlbh-switch"><input id="qlbh-auto-fetch-enabled" type="checkbox"><span></span><b>Auto fetch in background</b></label>
                            </div>
                        </section>

                        <section class="qlbh-settings-card qlbh-settings-card-wide">
                            <div class="qlbh-section-title">
                                <span>🧰</span>
                                <div>
                                    <b>Backup & diagnostics</b>
                                    <small>Move settings or make bug reports</small>
                                </div>
                            </div>
                            <div class="qlbh-two-col">
                                <button id="qlbh-export" class="qlbh-settings-small-action" type="button">Export settings</button>
                                <button id="qlbh-import" class="qlbh-settings-small-action" type="button">Import settings</button>
                            </div>
                            <button id="qlbh-diagnostics" class="qlbh-settings-small-action" type="button">Show diagnostics</button>
                            ${settingTip("Backups and diagnostics never contain your API key.")}
                        </section>
                    </div>

                    <div class="qlbh-settings-donate-row">
                        <a title="XANAX donations appreciated" class="qlbh-donate-link qlbh-settings-donate-link" href="https://www.torn.com/profiles.php?XID=4254205" target="_blank" rel="noopener noreferrer">💊 Donation</a>
                    </div>

                    <div class="qlbh-settings-bottom">
                        <button id="qlbh-save" class="qlbh-settings-save" type="button">Save settings</button>
                        <button id="qlbh-cancel" class="qlbh-settings-cancel" type="button">Cancel</button>
                    </div>
                </div>
            </div>
        `;
 
        $("body").append(html);
 
        $("#qlbh-primary").val(s.primarySource);
        $("#qlbh-margin-type").val(s.marginType);
        $("#qlbh-popup-enabled").prop("checked", s.showPopup);
        $("#qlbh-blackfriday").prop("checked", s.blackFriday);
        $("#qlbh-clamp-mv").prop("checked", s.clampMarketValue);
        $("#qlbh-never-store").prop("checked", s.neverBelowStore);
        $("#qlbh-price-choice").val(s.priceChoice || (s.avoidScamPrices === false ? "cheapest" : "firstsafe"));
        $("#qlbh-auto-fetch-enabled").prop("checked", s.autoFetchEnabled !== false);

        function livePreviewPopupSettings() {
            const scale = Math.max(1, Math.min(250, Number($("#qlbh-popup-scale").val() || 100)));
            const fontSize = Math.max(8, Math.min(28, Number($("#qlbh-popup-font-size").val() || 13)));
            const width = Math.max(260, Math.min(900, Number($("#qlbh-popup-default-width").val() || 430)));
            const height = Math.max(360, Math.min(1000, Number($("#qlbh-popup-default-height").val() || 640)));

            $("#qlbh-popup-scale-label").text(String(scale) + "%");
            applyPopupSettingsLive({ scale, fontSize, width, height });
        }

        $("#qlbh-popup-scale, #qlbh-popup-font-size, #qlbh-popup-default-width, #qlbh-popup-default-height").on("input change", livePreviewPopupSettings);
        $("#qlbh-scam-gap").on("input change", function () {
            $("#qlbh-scam-gap-label").text(String($(this).val() || 15) + "%");
        });
        $("#qlbh-profile").on("change", function () {
            applyPcPricingProfile($(this).val());
        });
        $("#qlbh-export").on("click", exportPcSettings);
        $("#qlbh-import").on("click", () => {
            if (importPcSettings()) {
                $(".qlbh-modal-overlay").remove();
                openSettings();
            }
        });
        $("#qlbh-diagnostics").on("click", showPcDiagnostics);

        $("#qlbh-reset-popup").on("click", () => {
            [
                "qlbh_popup_left",
                "qlbh_popup_top",
                "qlbh_popup_width",
                "qlbh_popup_height"
            ].forEach(key => localStorage.removeItem(key));

            state.settings.showPopup = true;
            $("#qlbh-popup-enabled").prop("checked", true);

            const width = Math.max(260, Math.min(900, Number($("#qlbh-popup-default-width").val() || 430)));
            const height = Math.max(360, Math.min(1000, Number($("#qlbh-popup-default-height").val() || 640)));
            const $popup = $(".qlbh-popup").last();
            if ($popup.length) {
                $popup.css({
                    left: Math.max(20, window.innerWidth - width - 20) + "px",
                    top: "80px",
                    width: width + "px",
                    height: height + "px"
                });
            }
        });
 
        $("#qlbh-refresh-items").on("click", async () => {
            state.settings.apiKey = $("#qlbh-api").val().trim();
            saveSettings();
 
            $("#qlbh-refresh-status").text("Fetching latest prices...");
 
            const ok = await refreshTornItems({
                showErrorAlert: false,
                showSuccessAlert: false
            });
 
            if (ok) {
                const time = new Date().toLocaleString();
                $("#qlbh-refresh-status").text(time + " ✓");
            } else {
                $("#qlbh-refresh-status").text("Fetch failed.");
            }
        });
 
        $("#qlbh-save").on("click", async () => {
            const oldApiKey = state.settings.apiKey;
 
            state.settings.apiKey = $("#qlbh-api").val().trim();
            state.settings.primarySource = $("#qlbh-primary").val();
            state.settings.priceChoice = $("#qlbh-price-choice").val() || "firstsafe";
            state.settings.listingIndex = state.settings.priceChoice === "second" ? 2 : state.settings.priceChoice === "third" ? 3 : 1;
            state.settings.popupPriceCount = Math.max(1, Math.min(50, Number($("#qlbh-popup-count").val() || 5)));
            state.settings.popupFontSize = Math.max(8, Math.min(28, Number($("#qlbh-popup-font-size").val() || 13)));
            state.settings.popupDefaultWidth = Math.max(260, Math.min(900, Number($("#qlbh-popup-default-width").val() || 430)));
            state.settings.popupDefaultHeight = Math.max(360, Math.min(1000, Number($("#qlbh-popup-default-height").val() || 640)));
            state.settings.popupScale = Math.max(1, Math.min(250, Number($("#qlbh-popup-scale").val() || 100)));
            localStorage.setItem("qlbh_popup_width", state.settings.popupDefaultWidth + "px");
            localStorage.setItem("qlbh_popup_height", state.settings.popupDefaultHeight + "px");
            state.settings.marginValue = Number($("#qlbh-margin").val() || -1);
            state.settings.marginType = $("#qlbh-margin-type").val();
            state.settings.badPriceMode = state.settings.priceChoice;
            state.settings.avoidScamPrices = state.settings.priceChoice === "firstsafe";
            state.settings.scamGapPercent = Math.max(5, Math.min(60, Number($("#qlbh-scam-gap").val() || 15)));
            state.settings.blackFridayPrice = Math.max(1, Number($("#qlbh-bf-price").val() || 1));
            state.settings.showPopup = $("#qlbh-popup-enabled").is(":checked");
            state.settings.blackFriday = $("#qlbh-blackfriday").is(":checked");
            state.settings.clampMarketValue = $("#qlbh-clamp-mv").is(":checked");
            state.settings.neverBelowStore = $("#qlbh-never-store").is(":checked");
            state.settings.autoFetchEnabled = $("#qlbh-auto-fetch-enabled").is(":checked");
            state.settings.autoFetchSeconds = Math.max(5, Math.min(300, Number($("#qlbh-auto-fetch-seconds").val() || 10)));
 
            saveSettings();
            updateBlackFridayTopLink();
 
            const apiChanged = oldApiKey !== state.settings.apiKey;
            const needsItems = !hasItemsDb();
 
            if (state.settings.apiKey && (apiChanged || needsItems)) {
                $("#qlbh-save").text("Saving + fetching...");
                await refreshTornItems({
                    showErrorAlert: false,
                    showSuccessAlert: false
                });
            }
 
            $(".qlbh-modal-overlay").remove();
        });
 
        $("#qlbh-cancel, #qlbh-settings-x").on("click", () => $(".qlbh-modal-overlay").remove());
    }
 
    function addStyles() {
        const css = `
            .qlbh-controls-parent {
                min-height: 82px !important;
                padding-top: 42px !important;
                padding-right: 12px !important;
                box-sizing: border-box !important;
                position: relative !important;
                overflow: visible !important;
            }
 
            #qlbh-market-fetch-area {
                position: absolute !important;
                left: 10px !important;
                right: 10px !important;
                top: 7px !important;
                display: flex !important;
                align-items: center !important;
                justify-content: flex-end !important;
                gap: 8px !important;
                white-space: nowrap !important;
                z-index: 25 !important;
                min-width: 0 !important;
                padding: 4px 8px !important;
                border-radius: 8px !important;
                background: linear-gradient(#30343a, #24272c) !important;
                border: 1px solid rgba(255,255,255,.08) !important;
                box-shadow: inset 0 1px 0 rgba(255,255,255,.04) !important;
                box-sizing: border-box !important;
            }
 
            #qlbh-market-fetch-status {
                color: #aaa !important;
                font-size: 11px !important;
                line-height: 20px !important;
                min-width: 0 !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
                white-space: nowrap !important;
            }
 
            #qlbh-market-fetch-status.qlbh-ok {
                color: #79d65c !important;
            }
 
            #qlbh-market-fetch-status.qlbh-error {
                color: #ff6961 !important;
            }
 
            #qlbh-market-fetch-status.qlbh-loading {
                color: #e0c36a !important;
            }
 
            #qlbh-content-controls {
                position: absolute !important;
                right: 10px !important;
                top: 45px !important;
                display: inline-flex !important;
                align-items: center !important;
                justify-content: flex-end !important;
                gap: 7px !important;
                min-height: 30px !important;
                line-height: 20px !important;
                vertical-align: middle !important;
                white-space: nowrap !important;
                z-index: 25 !important;
                padding: 4px 7px !important;
                border-radius: 8px !important;
                background: linear-gradient(#30343a, #24272c) !important;
                border: 1px solid rgba(255,255,255,.08) !important;
                box-shadow: inset 0 1px 0 rgba(255,255,255,.04) !important;
                box-sizing: border-box !important;
            }
 
            .qlbh-content-btn {
                display: inline-flex !important;
                align-items: center !important;
                justify-content: center !important;
                height: 22px !important;
                padding: 2px 8px !important;
                border-radius: 3px !important;
                background: linear-gradient(#3b3f44, #282b30) !important;
                border: 1px solid rgba(255,255,255,.14) !important;
                color: #d8d8d8 !important;
                font-size: 11px !important;
                font-weight: 700 !important;
                cursor: pointer !important;
                text-decoration: none !important;
                box-sizing: border-box !important;
                box-shadow: inset 0 1px 0 rgba(255,255,255,.06) !important;
            }
 
            .qlbh-content-btn:hover {
                color: #fff !important;
                background: linear-gradient(#474c52, #30343a) !important;
                border-color: rgba(255,255,255,.24) !important;
            }
 
            .qlbh-content-btn.qlbh-ok {
                color: #79d65c !important;
                border-color: rgba(121,214,92,.45) !important;
            }
 
            .qlbh-content-btn.qlbh-error {
                color: #ff6961 !important;
                border-color: rgba(255,105,97,.45) !important;
            }
 
            .qlbh-content-btn.qlbh-loading {
                color: #e0c36a !important;
                border-color: rgba(224,195,106,.45) !important;
            }
 
            .qlbh-content-btn.qlbh-bf-on {
                color: #79d65c !important;
                border-color: rgba(121,214,92,.45) !important;
            }

            #qlbh-removeall-content {
                color: #f0c36a !important;
                border-color: rgba(240,195,106,.35) !important;
            }

            #qlbh-removeall-content:hover {
                color: #ffd98a !important;
                border-color: rgba(255,217,138,.5) !important;
            }

            #qlbh-removeall-content.qlbh-ok {
                color: #79d65c !important;
                border-color: rgba(121,214,92,.45) !important;
            }

            @media (max-width: 900px) {
                #qlbh-market-fetch-area {
                    justify-content: flex-start !important;
                    flex-wrap: wrap !important;
                }

                #qlbh-content-controls {
                    left: 10px !important;
                    right: 10px !important;
                    justify-content: flex-start !important;
                    flex-wrap: wrap !important;
                    white-space: normal !important;
                    height: auto !important;
                }

                .qlbh-controls-parent {
                    min-height: 112px !important;
                    padding-top: 76px !important;
                }
            }

            #qlbh-removeall-content.qlbh-error {
                color: #ff6961 !important;
                border-color: rgba(255,105,97,.45) !important;
            }

            .qlbh-wrapper,
            .qlbh-manage-wrapper {
                position: absolute !important;
                top: 50% !important;
                right: 9px !important;
                transform: translateY(-50%) !important;
                width: 18px !important;
                height: 18px !important;
                z-index: 30 !important;
                display: flex !important;
                align-items: center !important;
                justify-content: center !important;
                background: transparent !important;
                border: none !important;
                box-shadow: none !important;
                margin: 0 !important;
                padding: 0 !important;
            }

            .qlbh-manage-wrapper {
                right: 10px !important;
                margin-top: -1px !important;
            }

            .qlbh-toggle {
                width: 18px !important;
                height: 18px !important;
                cursor: pointer !important;
                appearance: none !important;
                -webkit-appearance: none !important;
                border-radius: 5px !important;
                background: linear-gradient(#3b3e42, #25282c) !important;
                border: 1px solid #5b5f66 !important;
                box-shadow:
                    inset 0 1px 0 rgba(255,255,255,.08),
                    0 1px 2px rgba(0,0,0,.45) !important;
                position: relative !important;
                outline: none !important;
                margin: 0 !important;
                padding: 0 !important;
                transition: background .12s ease, border-color .12s ease, box-shadow .12s ease !important;
            }

            .qlbh-toggle:hover {
                border-color: #7a8088 !important;
                background: linear-gradient(#45494f, #2d3035) !important;
            }

            .qlbh-toggle:checked {
                background: linear-gradient(#69717b, #434951) !important;
                border-color: #969da7 !important;
                box-shadow:
                    inset 0 1px 0 rgba(255,255,255,.14),
                    0 0 0 1px rgba(255,255,255,.05),
                    0 1px 2px rgba(0,0,0,.5) !important;
            }

            .qlbh-toggle:checked::after {
                content: "✓" !important;
                position: absolute !important;
                left: 50% !important;
                top: 48% !important;
                transform: translate(-50%, -50%) !important;
                color: #f1f1f1 !important;
                font-size: 14px !important;
                font-weight: 800 !important;
                line-height: 1 !important;
                text-shadow: 0 1px 1px rgba(0,0,0,.6) !important;
            }

            .qlbh-remove-input-with-all {
                width: 64px !important;
                min-width: 64px !important;
                max-width: 64px !important;
                height: 22px !important;
                min-height: 22px !important;
                padding-right: 28px !important;
                padding-left: 6px !important;
                box-sizing: border-box !important;
                border-radius: 5px !important;
            }

            .qlbh-remove-all-btn {
                position: absolute !important;
                right: 4px !important;
                top: 50% !important;
                transform: translateY(-50%) !important;
                width: 25px !important;
                height: 20px !important;
                padding: 0 !important;
                margin: 0 !important;
                border-radius: 4px !important;
                border: 1px solid rgba(255,255,255,.16) !important;
                background: linear-gradient(#3b3f44, #282b30) !important;
                color: #d8d8d8 !important;
                font-size: 9px !important;
                line-height: 16px !important;
                font-weight: 800 !important;
                cursor: pointer !important;
                z-index: 30 !important;
                box-sizing: border-box !important;
                text-align: center !important;
                font-family: Arial, sans-serif !important;
            }

            .qlbh-remove-all-btn:hover {
                color: #fff !important;
                background: linear-gradient(#474c52, #30343a) !important;
                border-color: rgba(255,255,255,.28) !important;
            }

            input.input-money {
                height: 22px !important;
                min-height: 22px !important;
                box-sizing: border-box !important;
            }

            .qlbh-active-row {
                outline: 2px solid rgba(240, 195, 106, .95) !important;
                outline-offset: -2px !important;
                border-radius: 8px !important;
                box-shadow:
                    inset 0 0 0 2px rgba(240, 195, 106, .35),
                    0 0 12px rgba(240, 195, 106, .28) !important;
                background-color: rgba(240, 195, 106, .08) !important;
                transition: outline-color .12s ease, box-shadow .12s ease, background-color .12s ease !important;
            }

            tr.qlbh-active-row > td,
            tr.qlbh-active-row > th {
                background-color: rgba(240, 195, 106, .08) !important;
            }

            [class*="price___"] input.input-money,
            [class*="priceMobile___"] input.input-money {
                height: 22px !important;
                min-height: 22px !important;
            }

            .qlbh-modal-overlay {
                position: fixed !important;
                inset: 0 !important;
                z-index: 1000000 !important;
                display: flex !important;
                align-items: center !important;
                justify-content: center !important;
                padding: 18px !important;
                box-sizing: border-box !important;
                background: rgba(0,0,0,.62) !important;
            }

            .qlbh-modal {
                width: 620px !important;
                max-width: 95vw !important;
                max-height: 92vh !important;
                overflow-y: auto !important;
                background: #2f3237;
                color: #fff;
                border: 1px solid #555;
                border-radius: 8px;
                padding: 18px;
                box-shadow: 0 8px 30px rgba(0,0,0,.5);
                font-family: Arial, sans-serif;
            }
 
            .qlbh-modal h2 {
                margin-top: 0;
                margin-bottom: 12px;
                line-height: 1.25;
            }
 
            .qlbh-modal label {
                display: block;
                margin-top: 12px;
                font-weight: bold;
            }
 
            .qlbh-modal input,
            .qlbh-modal select {
                width: 100%;
                box-sizing: border-box;
                padding: 7px;
                margin-top: 4px;
                background: #3c3f41;
                color: #fff;
                border: 1px solid #666;
            }
 
            .qlbh-modal button {
                margin-top: 12px;
                padding: 7px 10px;
                cursor: pointer;
                background: #555;
                color: #fff;
                border: 1px solid #777;
                border-radius: 3px;
            }
 
            .qlbh-modal button:hover {
                background: #666;
            }
 
            .qlbh-tip {
                margin-top: 5px;
                color: #c5c5c5;
                font-size: 11px;
                line-height: 1.35;
                background: rgba(255,255,255,.05);
                border-left: 3px solid #4e9cff;
                padding: 6px 8px;
                border-radius: 3px;
            }
 
            .qlbh-inline-actions {
                display: flex;
                align-items: center;
                gap: 10px;
                margin-top: 6px;
                flex-wrap: wrap;
            }
 
            .qlbh-inline-actions button {
                margin-top: 6px;
            }
 
            #qlbh-refresh-status {
                font-size: 11px;
                color: #bbb;
                margin-top: 8px;
            }
 
            .qlbh-checks label {
                font-weight: normal;
                display: flex;
                align-items: center;
                gap: 8px;
            }
 
            .qlbh-checks input {
                width: auto;
            }
 
            .qlbh-actions {
                text-align: right;
                margin-top: 14px;
            }
 
            .qlbh-popup {
                position: fixed;
                z-index: 999998;
                min-width: 520px;
                min-height: 380px;
                max-width: calc(100vw - 30px);
                max-height: calc(100vh - 30px);
                background: #24272d;
                color: #fff;
                border: 1px solid rgba(255,255,255,.18);
                border-radius: 14px;
                padding: 12px;
                box-shadow: 0 14px 38px rgba(0,0,0,.55);
                font-family: Arial, sans-serif;
                font-size: 13px;
                resize: both;
                overflow: hidden;
                box-sizing: border-box;
                display: flex;
                flex-direction: column;
            }
 
            .qlbh-head {
                display: flex;
                justify-content: space-between;
                align-items: center;
                font-size: 1.23em;
                line-height: 1.38em;
                margin-bottom: 10px;
                padding: 4px 2px 10px 2px;
                border-bottom: 1px solid rgba(255,255,255,.16);
                min-height: 34px;
                flex: 0 0 auto;
            }
 
            .qlbh-head-title {
                display: flex;
                flex-direction: column;
                gap: 2px;
                min-width: 0;
            }
 
            .qlbh-head-title b {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                max-width: 620px;
            }
 
            .qlbh-head-title span {
                color: #b8beca;
                font-size: .85em;
                font-weight: 400;
            }
 
            .qlbh-close {
                cursor: pointer;
                font-size: 1.85em;
                line-height: 1em;
                padding: 0 6px;
                opacity: .85;
            }
 
            .qlbh-close:hover {
                opacity: 1;
            }
 
            .qlbh-popup-body {
                display: flex;
                flex-direction: column;
                min-height: 0;
                flex: 1 1 auto;
                overflow-y: auto;
                overflow-x: hidden;
                -webkit-overflow-scrolling: touch;
            }
 
            .qlbh-summary-card {
                display: grid;
                grid-template-columns: minmax(230px, 1fr) minmax(260px, 1.4fr);
                gap: 10px;
                padding: 10px;
                border: 1px solid rgba(255,255,255,.14);
                border-radius: 12px;
                background: rgba(0,0,0,.18);
                flex: 0 0 auto;
            }
 
            .qlbh-suggest {
                display: flex;
                flex-direction: column;
                gap: 3px;
                line-height: 18px;
            }
 
            .qlbh-suggest span,
            .qlbh-suggest small {
                color: #b8beca;
                font-size: .85em;
            }
 
            .qlbh-suggest b {
                font-size: 1.7em;
                line-height: 1.2em;
            }
 
            .qlbh-meta {
                display: flex;
                align-items: center;
                justify-content: flex-end;
                flex-wrap: wrap;
                gap: 8px;
                line-height: 18px;
            }
 
            .qlbh-popup-count-label {
                display: inline-flex;
                align-items: center;
                gap: .45em;
                color: #d8dbe2;
                font-size: .92em;
                margin-left: 4px;
            }
 
            .qlbh-popup-count {
                background: #111318;
                color: #fff;
                border: 1px solid rgba(255,255,255,.25);
                border-radius: 7px;
                padding: 4px 8px;
                outline: none;
            }
 
            .qlbh-dot {
                opacity: .5;
                margin: 0 6px;
            }
 
            .qlbh-grid {
                display: grid;
                grid-template-columns: repeat(2, minmax(240px, 1fr));
                gap: 12px;
                margin-top: 12px;
                min-height: 0;
                flex: 1 1 auto;
                overflow: hidden;
            }
 
            .qlbh-col {
                border: 1px solid rgba(255,255,255,.14);
                border-radius: 12px;
                padding: 9px;
                min-width: 0;
                min-height: 0;
                overflow: hidden;
                display: flex;
                flex-direction: column;
                background: rgba(0,0,0,.12);
            }
 
            .qlbh-col-title {
                margin: 0 0 8px 0;
                padding: 0 0 7px 0;
                line-height: 19px;
                min-height: 22px;
                font-size: 1.23em;
                font-weight: 700;
                border-bottom: 1px solid rgba(255,255,255,.12);
                flex: 0 0 auto;
                overflow: visible;
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
            }
 
            .qlbh-col-title small {
                color: #b8beca;
                font-size: .85em;
                font-weight: 400;
                white-space: nowrap;
            }
 
            .qlbh-col-list {
                min-height: 0;
                flex: 1 1 auto;
                overflow-y: auto;
                overflow-x: hidden;
                padding-right: 3px;
            }
 
            .qlbh-price-row {
                padding: 8px;
                margin: 6px 0;
                border-radius: 10px;
                cursor: pointer;
                display: grid;
                grid-template-columns: 38px minmax(0, 1fr) auto;
                align-items: center;
                gap: 9px;
                line-height: 16px;
                background: rgba(255,255,255,.055);
                border: 1px solid rgba(255,255,255,.08);
            }
 
            .qlbh-price-rank {
                width: 34px;
                height: 34px;
                border-radius: 10px;
                display: flex;
                align-items: center;
                justify-content: center;
                background: rgba(255,255,255,.09);
                font-weight: 700;
                color: #d7dbe4;
            }
 
            .qlbh-price-main {
                min-width: 0;
                overflow: hidden;
                display: flex;
                flex-direction: column;
                gap: 2px;
            }
 
            .qlbh-price-main b {
                font-size: 1.15em;
            }
 
            .qlbh-price-main span {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
 
            .qlbh-price-row:hover {
                background: rgba(255,255,255,.12);
                border-color: rgba(255,255,255,.22);
            }
 
            .qlbh-price-row.bad {
                background: rgba(231,76,60,.22);
                border: 1px solid rgba(231,76,60,.6);
            }
 
            .qlbh-right {
                display: inline-flex;
                align-items: center;
                justify-content: flex-end;
                gap: .45em;
                flex-shrink: 0;
                flex-wrap: wrap;
            }
 
            .qlbh-use-price {
                cursor: pointer;
                border: 1px solid rgba(255,255,255,.18);
                border-radius: 8px;
                background: rgba(255,255,255,.12);
                color: #fff;
                padding: 5px 9px;
                font-size: .92em;
                font-weight: 700;
            }
 
            .qlbh-use-price:hover {
                background: rgba(255,255,255,.2);
            }
 
            .qlbh-open-link {
                color: #8fc0ff;
                text-decoration: none;
                font-weight: bold;
                padding: 5px 7px;
                border-radius: 8px;
                background: rgba(125,183,255,.10);
                white-space: nowrap;
            }
 
            .qlbh-open-link:hover {
                text-decoration: underline;
                background: rgba(125,183,255,.18);
            }
 
            .qlbh-warnings {
                margin-top: 10px;
                padding: .62em .78em;
                background: #fff3cd;
                color: #856404;
                border: 1px solid #ffc107;
                border-radius: 10px;
                line-height: 17px;
                flex: 0 0 auto;
            }
 
            .qlbh-foot {
                display: flex;
                flex-wrap: wrap;
                gap: 8px 14px;
                margin-top: 12px;
                padding-top: 9px;
                border-top: 1px solid rgba(255,255,255,.12);
                color: #b8beca;
                font-size: .85em;
                line-height: 1.25em;
                flex: 0 0 auto;
            }
 
            @media (max-width: 740px) {
                .qlbh-summary-card,
                .qlbh-grid {
                    grid-template-columns: 1fr;
                }
 
                .qlbh-meta {
                    justify-content: flex-start;
                }
            }
 

            /* PDA-style PC popup override */
            .qlbh-popup {
                min-width: 260px;
                min-height: 360px;
                max-width: calc(100vw - 24px);
                max-height: calc(100vh - 24px);
                padding: 0;
                border-radius: 12px;
                background: #24282f;
                overflow: hidden;
                resize: both;
            }

            .qlbh-head {
                display: block;
                margin: 0;
                padding: 8px 10px 7px;
                border-bottom: 1px solid rgba(255,255,255,.12);
                min-height: auto;
                flex: 0 0 auto;
                cursor: move;
            }

            .qlbh-grip {
                width: 46px;
                height: 4px;
                border-radius: 999px;
                background: rgba(255,255,255,.25);
                margin: 0 auto 7px;
            }

            .qlbh-head-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
            }

            .qlbh-brand {
                color: #b8beca;
                font-size: .78em;
                line-height: 1.15em;
                font-weight: 700;
            }

            .qlbh-title {
                color: #fff;
                font-size: 1.12em;
                line-height: 1.2em;
                font-weight: 800;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                max-width: 330px;
            }

            .qlbh-close {
                border: 1px solid rgba(255,255,255,.16);
                border-radius: 8px;
                background: rgba(255,255,255,.08);
                color: #fff;
                cursor: pointer;
                font-size: 1.25em;
                line-height: 1em;
                padding: 4px 9px;
            }

            .qlbh-popup-body {
                padding: .75em;
                overflow-y: auto;
                overflow-x: hidden;
                -webkit-overflow-scrolling: touch;
                min-height: 0;
                flex: 1 1 auto;
                display: flex;
                flex-direction: column;
            }

            .qlbh-suggest {
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 10px;
                padding: .75em;
                border-radius: .7em;
                background: rgba(255,255,255,.055);
                border: 1px solid rgba(255,255,255,.10);
                margin-bottom: .6em;
                line-height: 1.15em;
            }

            .qlbh-suggest span {
                color: #b8beca;
                font-size: .86em;
                font-weight: 700;
            }

            .qlbh-suggest b {
                font-size: 1.35em;
                line-height: 1.1em;
            }

            .qlbh-info-grid {
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: .45em;
                margin-bottom: .6em;
            }

            .qlbh-info-grid > div {
                padding: .6em;
                border: 1px solid rgba(255,255,255,.09);
                border-radius: .6em;
                background: rgba(0,0,0,.16);
                min-width: 0;
                display: flex;
                flex-direction: column;
                gap: 2px;
            }

            .qlbh-info-grid span {
                color: #aeb5c2;
                font-size: .78em;
                line-height: 1.1em;
            }

            .qlbh-info-grid b {
                font-size: .95em;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .qlbh-warning {
                margin: .35em 0;
                padding: .65em .75em;
                background: rgba(244,190,70,.075);
                color: #f1e4c5;
                border: 1px solid rgba(244,190,70,.25);
                border-left: 3px solid #f4be46;
                border-radius: 10px;
                line-height: 1.25em;
                font-size: .9em;
                font-weight: 700;
            }

            .qlbh-warning-stack {
                margin-top: .7em;
                max-height: 6.5em;
                overflow-y: auto;
            }


            .qlbh-top-warning-popup {
                position: fixed;
                z-index: 2147483647;
                top: 14px;
                left: 50%;
                transform: translateX(-50%);
                width: min(620px, calc(100vw - 28px));
                background: rgba(22, 26, 32, .985);
                color: #f4f7fb;
                border: 1px solid rgba(244,190,70,.32);
                border-radius: 16px;
                box-shadow: 0 18px 56px rgba(0,0,0,.65), 0 0 0 1px rgba(255,255,255,.025);
                backdrop-filter: blur(14px);
                -webkit-backdrop-filter: blur(14px);
                font-family: Arial, sans-serif;
                font-size: 12px;
                line-height: 16px;
                overflow: hidden;
            }

            .qlbh-top-warning-head {
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 10px;
                padding: 10px 12px;
                border-bottom: 1px solid rgba(255,255,255,.075);
                background: linear-gradient(135deg, rgba(244,190,70,.14), rgba(255,255,255,.02));
            }

            .qlbh-top-warning-title {
                display: flex;
                align-items: center;
                gap: 9px;
                min-width: 0;
            }

            .qlbh-top-warning-title > span {
                display: flex;
                align-items: center;
                justify-content: center;
                width: 27px;
                height: 27px;
                flex: 0 0 27px;
                border-radius: 9px;
                background: rgba(244,190,70,.15);
                border: 1px solid rgba(244,190,70,.34);
                color: #f4be46;
                font-size: 15px;
                font-weight: 900;
            }

            .qlbh-top-warning-title b {
                display: block;
                color: #fff;
                font-size: 12px;
            }

            .qlbh-top-warning-title small {
                display: block;
                margin-top: 1px;
                color: #aeb7c4;
                font-size: 10px;
                font-weight: 400;
            }

            .qlbh-top-warning-close {
                border: 1px solid rgba(255,255,255,.10);
                border-radius: 9px;
                background: rgba(255,255,255,.055);
                color: #dce3ec;
                font-size: 18px;
                line-height: 20px;
                font-weight: 900;
                width: 28px;
                height: 28px;
                cursor: pointer;
            }

            .qlbh-top-warning-close:hover {
                color: #fff;
                background: rgba(255,105,97,.14);
                border-color: rgba(255,105,97,.28);
            }

            .qlbh-top-warning-body {
                padding: 8px 10px 10px;
                max-height: 120px;
                overflow-y: auto;
            }

            .qlbh-top-warning-body div + div {
                margin-top: 4px;
            }

            .qlbh-top-warning-body div {
                position: relative;
                padding: 7px 9px 7px 22px;
                border-radius: 9px;
                background: rgba(244,190,70,.065);
                color: #e8edf4;
            }

            .qlbh-top-warning-body div::before {
                content: "•";
                position: absolute;
                left: 9px;
                color: #f4be46;
                font-weight: 900;
            }

            .qlbh-popup-tools {
                margin: .6em 0;
            }

            .qlbh-popup-tools label {
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 8px;
                color: #d8dbe2;
                font-weight: 700;
            }

            .qlbh-popup-count {
                background: #111318;
                color: #fff;
                border: 1px solid rgba(255,255,255,.25);
                border-radius: 7px;
                padding: 4px 8px;
            }

            .qlbh-actions-main {
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: 7px;
                margin: .6em 0;
            }

            .qlbh-actions-main button {
                border: 1px solid rgba(255,255,255,.16);
                border-radius: 8px;
                background: linear-gradient(#3c414a, #282c33);
                color: #fff;
                padding: .62em .78em;
                cursor: pointer;
                font-weight: 800;
                line-height: 1.1em;
            }

            .qlbh-actions-main button:hover {
                filter: brightness(1.12);
            }

            .qlbh-use-suggest {
                color: #b8ffb8 !important;
            }

            .qlbh-submit-page {
                color: #77dd77 !important;
            }

            .qlbh-actions-submit,
            .qlbh-actions-secondary {
                grid-template-columns: 1fr;
            }

            .qlbh-close-clear {
                color: #ffc8c8 !important;
            }

            .qlbh-price-columns {
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: .75em;
                align-items: start;
                margin-top: .65em;
                min-height: 13em;
                flex: 1 1 13em;
                overflow-y: auto;
                overflow-x: hidden;
                padding-right: 3px;
                overscroll-behavior: contain;
            }

            .qlbh-list-section {
                margin-top: 0;
                padding: .55em;
                border: 1px solid rgba(255,255,255,.12);
                border-radius: .75em;
                background: rgba(0,0,0,.11);
                min-width: 0;
                overflow: visible;
                display: flex;
                flex-direction: column;
            }

            .qlbh-list-title {
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 8px;
                margin-bottom: 6px;
                font-size: .98em;
                font-weight: 800;
            }

            .qlbh-list-title small {
                color: #b8beca;
                font-size: .78em;
                white-space: nowrap;
                font-weight: 500;
            }

            .qlbh-empty {
                color: #b8beca;
                padding: 8px;
                border-radius: 8px;
                background: rgba(0,0,0,.16);
            }

            .qlbh-list-row {
                display: grid;
                grid-template-columns: 36px minmax(0, 1fr);
                gap: .55em;
                padding: .6em;
                margin: .45em 0;
                border-radius: .68em;
                background: rgba(255,255,255,.055);
                border: 1px solid rgba(255,255,255,.08);
                cursor: pointer;
            }

            .qlbh-list-row:hover {
                background: rgba(255,255,255,.11);
                border-color: rgba(255,255,255,.22);
            }

            .qlbh-list-row.bad {
                background: rgba(231,76,60,.22);
                border-color: rgba(231,76,60,.6);
            }

            .qlbh-list-rank {
                width: 2.5em;
                height: 2.5em;
                border-radius: .62em;
                display: flex;
                align-items: center;
                justify-content: center;
                background: rgba(255,255,255,.09);
                color: #d7dbe4;
                font-weight: 800;
                align-self: start;
            }

            .qlbh-list-main {
                display: flex;
                flex-direction: column;
                gap: 2px;
                min-width: 0;
                line-height: 1.18em;
            }

            .qlbh-list-main > b {
                font-size: 1.08em;
            }

            .qlbh-list-main span {
                color: #c5cad4;
                font-size: .82em;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .qlbh-list-actions {
                grid-column: 1 / -1;
                display: flex;
                gap: .45em;
                justify-content: flex-end;
                flex-wrap: wrap;
                margin-top: 2px;
            }

            .qlbh-use-listing {
                border: 1px solid rgba(255,255,255,.18);
                border-radius: 7px;
                background: rgba(255,255,255,.13);
                color: #fff;
                padding: .35em .7em;
                font-size: .88em;
                font-weight: 800;
                cursor: pointer;
            }

            .qlbh-open-link {
                color: #8fc0ff;
                text-decoration: none;
                font-weight: 800;
                padding: .35em .65em;
                border-radius: .55em;
                background: rgba(125,183,255,.10);
                white-space: nowrap;
                font-size: .88em;
            }

            .qlbh-open-link:hover {
                text-decoration: underline;
                background: rgba(125,183,255,.18);
            }

            @media (max-width: 560px) {
                .qlbh-price-columns {
                    grid-template-columns: 1fr;
                }
            }



            .qlbh-suggest,
            .qlbh-info-grid,
            .qlbh-warning,
            .qlbh-popup-tools,
            .qlbh-actions-main,
            .qlbh-foot {
                flex: 0 0 auto;
            }

            .qlbh-foot {
                color: #b8beca;
                font-size: .82em;
                line-height: 1.25em;
                margin-top: 10px;
                padding-top: 8px;
                border-top: 1px solid rgba(255,255,255,.12);
                display: block;
            }

            .qlbh-done-note {
                display: block;
                color: #77dd77;
                margin-bottom: 4px;
            }

            .muted {
                color: #bbb;
                font-size: .85em;
            }

            /* v1.8 PDA-style paired price table: equal boxes, rank aligned across Bazaar + Market */
            .qlbh-actions-main {
                gap: .45em;
                margin: .42em 0;
            }

            .qlbh-actions-main button {
                font-size: .9em;
                padding: .42em .62em;
                min-height: 0;
            }

            .qlbh-price-columns {
                display: block;
                margin-top: .55em;
                min-height: 13em;
                flex: 1 1 13em;
                overflow-y: auto;
                overflow-x: hidden;
                padding-right: 3px;
                overscroll-behavior: contain;
            }

            .qlbh-paired-price-list {
                display: grid;
                grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
                gap: .55em .65em;
                align-items: stretch;
                min-width: 0;
            }

            .qlbh-list-header {
                position: sticky;
                top: 0;
                z-index: 3;
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 8px;
                padding: .5em .55em;
                border: 1px solid rgba(255,255,255,.14);
                border-radius: .65em;
                background: #2b3037;
                font-weight: 800;
                min-width: 0;
            }

            .qlbh-list-header span {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .qlbh-list-header small {
                color: #b8beca;
                font-size: .74em;
                white-space: nowrap;
                font-weight: 500;
            }

            .qlbh-pair-row {
                display: contents;
            }

            .qlbh-pair-cell {
                min-width: 0;
                display: flex;
            }

            .qlbh-pair-cell .qlbh-list-row {
                width: 100%;
                min-height: 7.4em;
                margin: 0;
                box-sizing: border-box;
                display: grid;
                grid-template-columns: 2.7em minmax(0, 1fr);
                grid-template-rows: 1fr auto;
                align-items: start;
            }

            .qlbh-pair-cell .qlbh-list-row-empty {
                opacity: .45;
                cursor: default;
            }

            .qlbh-pair-cell .qlbh-list-actions {
                align-self: end;
            }

            .qlbh-pair-cell .qlbh-list-main {
                min-height: 4.2em;
            }

            @media (max-width: 390px) {
                .qlbh-paired-price-list {
                    grid-template-columns: 1fr;
                }

                .qlbh-list-header-market {
                    grid-row: auto;
                }

                .qlbh-pair-row {
                    display: block;
                }

                .qlbh-pair-cell {
                    margin-bottom: .55em;
                }
            }


            /* Fresh settings UI v4.2 */
            .qlbh-settings-fresh-overlay {
                padding: 16px !important;
                background: radial-gradient(circle at top, rgba(80,112,145,.35), rgba(0,0,0,.76) 55%) !important;
                backdrop-filter: blur(4px) !important;
                -webkit-backdrop-filter: blur(4px) !important;
            }

            .qlbh-settings-fresh {
                width: min(880px, 96vw) !important;
                max-height: min(92vh, 900px) !important;
                padding: 0 !important;
                overflow: hidden !important;
                background: #171a20 !important;
                border: 1px solid rgba(255,255,255,.14) !important;
                border-radius: 18px !important;
                box-shadow: 0 22px 70px rgba(0,0,0,.68) !important;
                color: #f4f7fb !important;
                display: flex !important;
                flex-direction: column !important;
                font-family: Arial, sans-serif !important;
            }

            .qlbh-settings-head {
                display: flex !important;
                align-items: flex-start !important;
                justify-content: space-between !important;
                gap: 14px !important;
                padding: 18px 18px 14px !important;
                border-bottom: 1px solid rgba(255,255,255,.1) !important;
                background: linear-gradient(135deg, rgba(84,106,132,.34), rgba(20,23,28,.96)) !important;
                flex: 0 0 auto !important;
            }

            .qlbh-settings-kicker {
                color: #8fc0ff !important;
                font-size: 11px !important;
                font-weight: 900 !important;
                letter-spacing: .06em !important;
                text-transform: uppercase !important;
                margin-bottom: 4px !important;
            }

            .qlbh-settings-head h2 {
                margin: 0 !important;
                font-size: 22px !important;
                line-height: 1.1 !important;
            }

            .qlbh-settings-head p {
                margin: 6px 0 0 !important;
                color: #b7bfcc !important;
                font-size: 12px !important;
                line-height: 1.35 !important;
            }

            .qlbh-settings-x {
                width: 38px !important;
                height: 38px !important;
                min-width: 38px !important;
                margin: 0 !important;
                padding: 0 !important;
                border-radius: 12px !important;
                border: 1px solid rgba(255,255,255,.13) !important;
                background: rgba(255,255,255,.08) !important;
                color: #fff !important;
                font-size: 24px !important;
                line-height: 34px !important;
                font-weight: 800 !important;
                cursor: pointer !important;
            }

            .qlbh-settings-status-card {
                margin: 14px 18px 0 !important;
                padding: 12px !important;
                display: flex !important;
                align-items: center !important;
                justify-content: space-between !important;
                gap: 12px !important;
                border-radius: 14px !important;
                background: rgba(255,255,255,.055) !important;
                border: 1px solid rgba(255,255,255,.09) !important;
                flex: 0 0 auto !important;
            }

            .qlbh-settings-status-card span {
                display: block !important;
                color: #9ca8b8 !important;
                font-size: 11px !important;
                margin-bottom: 2px !important;
            }

            .qlbh-settings-status-card b {
                color: #fff !important;
                font-size: 12px !important;
                font-weight: 800 !important;
            }

            .qlbh-settings-grid {
                padding: 14px 18px 18px !important;
                overflow-y: auto !important;
                display: grid !important;
                grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                gap: 12px !important;
                min-height: 0 !important;
            }

            .qlbh-settings-card {
                background: rgba(255,255,255,.045) !important;
                border: 1px solid rgba(255,255,255,.10) !important;
                border-radius: 16px !important;
                padding: 13px !important;
                min-width: 0 !important;
            }

            .qlbh-settings-card-wide {
                grid-column: 1 / -1 !important;
            }

            .qlbh-section-title {
                display: flex !important;
                align-items: center !important;
                gap: 10px !important;
                margin-bottom: 10px !important;
            }

            .qlbh-section-title > span {
                width: 34px !important;
                height: 34px !important;
                border-radius: 12px !important;
                display: flex !important;
                align-items: center !important;
                justify-content: center !important;
                background: rgba(143,192,255,.14) !important;
                border: 1px solid rgba(143,192,255,.18) !important;
                flex: 0 0 auto !important;
            }

            .qlbh-section-title b {
                display: block !important;
                color: #fff !important;
                font-size: 14px !important;
                line-height: 1.15 !important;
            }

            .qlbh-section-title small {
                display: block !important;
                color: #9ca8b8 !important;
                font-size: 11px !important;
                margin-top: 2px !important;
            }

            .qlbh-settings-fresh label {
                display: block !important;
                margin: 10px 0 5px !important;
                color: #dce4ef !important;
                font-size: 11px !important;
                font-weight: 900 !important;
                letter-spacing: .02em !important;
            }

            .qlbh-settings-fresh input[type="text"],
            .qlbh-settings-fresh input[type="number"],
            .qlbh-settings-fresh select {
                width: 100% !important;
                box-sizing: border-box !important;
                min-height: 38px !important;
                padding: 8px 10px !important;
                margin: 0 !important;
                border-radius: 12px !important;
                background: #101319 !important;
                color: #fff !important;
                border: 1px solid rgba(255,255,255,.13) !important;
                outline: none !important;
                font-size: 13px !important;
            }

            .qlbh-settings-fresh input[type="range"] {
                width: 100% !important;
                margin: 6px 0 0 !important;
                accent-color: #8fc0ff !important;
            }

            .qlbh-range-label {
                display: flex !important;
                align-items: center !important;
                justify-content: space-between !important;
                gap: 10px !important;
            }

            .qlbh-range-label span {
                color: #8fc0ff !important;
                font-size: 12px !important;
            }

            .qlbh-two-col {
                display: grid !important;
                grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                gap: 8px 10px !important;
            }

            .qlbh-tip {
                margin-top: 8px !important;
                color: #b7bfcc !important;
                font-size: 11px !important;
                line-height: 1.35 !important;
                background: rgba(143,192,255,.07) !important;
                border: 1px solid rgba(143,192,255,.13) !important;
                border-left: 3px solid #8fc0ff !important;
                padding: 7px 9px !important;
                border-radius: 10px !important;
            }

            .qlbh-switch-grid {
                display: grid !important;
                grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                gap: 10px !important;
            }

            .qlbh-switch {
                margin: 0 !important;
                display: grid !important;
                grid-template-columns: 42px minmax(0, 1fr) !important;
                align-items: center !important;
                gap: 10px !important;
                padding: 10px !important;
                border-radius: 14px !important;
                background: rgba(255,255,255,.045) !important;
                border: 1px solid rgba(255,255,255,.09) !important;
                cursor: pointer !important;
            }

            .qlbh-switch input {
                position: absolute !important;
                opacity: 0 !important;
                pointer-events: none !important;
            }

            .qlbh-switch span {
                width: 40px !important;
                height: 22px !important;
                border-radius: 999px !important;
                background: rgba(255,255,255,.14) !important;
                border: 1px solid rgba(255,255,255,.12) !important;
                position: relative !important;
                display: block !important;
            }

            .qlbh-switch span::after {
                content: "" !important;
                position: absolute !important;
                width: 18px !important;
                height: 18px !important;
                left: 2px !important;
                top: 2px !important;
                border-radius: 50% !important;
                background: #dfe8f4 !important;
                transition: left .14s ease, background .14s ease !important;
            }

            .qlbh-switch input:checked + span {
                background: rgba(121,214,92,.25) !important;
                border-color: rgba(121,214,92,.55) !important;
            }

            .qlbh-switch input:checked + span::after {
                left: 20px !important;
                background: #77dd77 !important;
            }

            .qlbh-switch b {
                font-size: 12px !important;
                line-height: 1.25 !important;
                color: #edf3fb !important;
            }

            .qlbh-settings-bottom {
                display: flex !important;
                gap: 10px !important;
                padding: 14px 18px 18px !important;
                border-top: 1px solid rgba(255,255,255,.1) !important;
                background: rgba(0,0,0,.18) !important;
                flex: 0 0 auto !important;
            }

            .qlbh-settings-fresh button {
                min-height: 40px !important;
                margin: 0 !important;
                padding: 9px 14px !important;
                border-radius: 12px !important;
                border: 1px solid rgba(255,255,255,.13) !important;
                background: rgba(255,255,255,.08) !important;
                color: #fff !important;
                font-weight: 900 !important;
                cursor: pointer !important;
                font-size: 12px !important;
            }

            .qlbh-settings-accent,
            .qlbh-settings-save {
                background: linear-gradient(135deg, #397fd9, #285caf) !important;
                border-color: rgba(143,192,255,.35) !important;
            }

            .qlbh-settings-save {
                flex: 1 1 auto !important;
            }

            .qlbh-settings-cancel {
                min-width: 110px !important;
                background: rgba(255,255,255,.07) !important;
            }

            .qlbh-settings-small-action {
                width: 100% !important;
                margin-top: 10px !important;
                background: rgba(255,255,255,.07) !important;
            }

            @media (max-width: 740px) {
                .qlbh-settings-fresh-overlay {
                    align-items: flex-end !important;
                    padding: 0 !important;
                }

                .qlbh-settings-fresh {
                    width: 100vw !important;
                    max-width: 100vw !important;
                    height: min(92vh, 760px) !important;
                    max-height: 92vh !important;
                    border-radius: 22px 22px 0 0 !important;
                    border-left: none !important;
                    border-right: none !important;
                    border-bottom: none !important;
                }

                .qlbh-settings-head {
                    padding: 16px 14px 12px !important;
                }

                .qlbh-settings-head h2 {
                    font-size: 19px !important;
                }

                .qlbh-settings-head p {
                    font-size: 11px !important;
                }

                .qlbh-settings-status-card {
                    margin: 10px 12px 0 !important;
                    padding: 10px !important;
                }

                .qlbh-settings-grid {
                    grid-template-columns: 1fr !important;
                    padding: 12px !important;
                    gap: 10px !important;
                }

                .qlbh-settings-card {
                    border-radius: 14px !important;
                    padding: 12px !important;
                }

                .qlbh-two-col,
                .qlbh-switch-grid {
                    grid-template-columns: 1fr !important;
                }

                .qlbh-settings-bottom {
                    padding: 10px 12px calc(10px + env(safe-area-inset-bottom)) !important;
                }

                .qlbh-settings-save,
                .qlbh-settings-cancel {
                    min-height: 44px !important;
                    font-size: 13px !important;
                }
            }

            .qlbh-donate-link {
                display: inline-flex !important;
                align-items: center !important;
                justify-content: center !important;
                gap: 6px !important;
                padding: 7px 10px !important;
                border-radius: 12px !important;
                border: 1px solid rgba(255, 215, 90, .45) !important;
                background: linear-gradient(135deg, rgba(255, 215, 90, .18), rgba(255,255,255,.06)) !important;
                color: #ffe680 !important;
                font-weight: 800 !important;
                text-decoration: none !important;
                box-shadow: 0 0 14px rgba(255, 215, 90, .16) !important;
                cursor: pointer !important;
                white-space: nowrap !important;
                max-width: 100% !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
                box-sizing: border-box !important;
            }

            .qlbh-donate-link:hover {
                filter: brightness(1.12) !important;
                text-decoration: none !important;
            }

            #qlbh-donate-content {
                font-size: 12px !important;
                padding-left: 12px !important;
                padding-right: 12px !important;
                min-width: max-content !important;
                height: 22px !important;
                flex: 0 0 auto !important;
                order: 0 !important;
            }

            .qlbh-popup-donate,
            .qlbh-settings-donate-link {
                width: 100% !important;
                margin: 10px 0 !important;
                box-sizing: border-box !important;
                font-size: 13px !important;
            }

            .qlbh-settings-donate-row {
                padding: 0 22px 12px !important;
            }

            /* v4.7 modern PC surface */
            #qlbh-market-fetch-area,
            #qlbh-content-controls {
                background: rgba(25, 29, 35, .96) !important;
                border: 1px solid rgba(143,192,255,.13) !important;
                border-radius: 11px !important;
                box-shadow: 0 5px 18px rgba(0,0,0,.28), inset 0 1px 0 rgba(255,255,255,.045) !important;
                backdrop-filter: blur(10px) !important;
                -webkit-backdrop-filter: blur(10px) !important;
            }

            .qlbh-content-btn {
                height: 27px !important;
                padding: 3px 10px !important;
                border-radius: 8px !important;
                background: rgba(255,255,255,.065) !important;
                border: 1px solid rgba(255,255,255,.11) !important;
                color: #dce4ef !important;
                font-size: 10px !important;
                font-weight: 800 !important;
                box-shadow: inset 0 1px 0 rgba(255,255,255,.045) !important;
                transition: background .14s ease, border-color .14s ease, transform .14s ease !important;
            }

            .qlbh-content-btn:hover {
                color: #fff !important;
                background: rgba(143,192,255,.13) !important;
                border-color: rgba(143,192,255,.30) !important;
                transform: translateY(-1px) !important;
            }

            .qlbh-popup {
                background: rgba(22, 26, 32, .985) !important;
                border: 1px solid rgba(143,192,255,.18) !important;
                border-radius: 16px !important;
                box-shadow: 0 24px 70px rgba(0,0,0,.67), 0 0 0 1px rgba(255,255,255,.025) !important;
                backdrop-filter: blur(14px) !important;
                -webkit-backdrop-filter: blur(14px) !important;
            }

            .qlbh-popup .qlbh-head {
                background: linear-gradient(135deg, rgba(70,104,142,.28), rgba(25,29,35,.97)) !important;
                border-bottom: 1px solid rgba(143,192,255,.12) !important;
                padding: 9px 11px 8px !important;
            }

            .qlbh-popup .qlbh-grip {
                width: 38px !important;
                height: 3px !important;
                background: rgba(143,192,255,.34) !important;
                margin-bottom: 6px !important;
            }

            .qlbh-popup .qlbh-brand {
                color: #8fc0ff !important;
                font-size: .72em !important;
                letter-spacing: .035em !important;
                text-transform: uppercase !important;
            }

            .qlbh-popup .qlbh-title {
                font-size: 1.08em !important;
            }

            .qlbh-popup .qlbh-close {
                border-radius: 9px !important;
                background: rgba(255,255,255,.055) !important;
                border-color: rgba(255,255,255,.11) !important;
                transition: background .14s ease !important;
            }

            .qlbh-popup .qlbh-close:hover {
                background: rgba(255,105,97,.14) !important;
                border-color: rgba(255,105,97,.28) !important;
            }

            .qlbh-popup .qlbh-suggest {
                background: linear-gradient(135deg, rgba(143,192,255,.11), rgba(255,255,255,.035)) !important;
                border-color: rgba(143,192,255,.19) !important;
                border-radius: 10px !important;
            }

            .qlbh-popup .qlbh-smart-panel {
                margin: .35em 0 .45em !important;
                padding: .55em !important;
                border: 1px solid rgba(143,192,255,.14) !important;
                border-radius: .75em !important;
                background: rgba(143,192,255,.04) !important;
            }

            .qlbh-popup .qlbh-smart-head {
                display: flex !important;
                align-items: center !important;
                justify-content: space-between !important;
                gap: .5em !important;
                margin-bottom: .45em !important;
            }

            .qlbh-popup .qlbh-smart-head b,
            .qlbh-popup .qlbh-smart-head small { display: block !important; }
            .qlbh-popup .qlbh-smart-head b { color: #fff !important; font-size: .9em !important; }
            .qlbh-popup .qlbh-smart-head small { color: #9ca8b8 !important; font-size: .68em !important; }

            .qlbh-popup .qlbh-smart-favorite {
                width: 2em !important;
                height: 2em !important;
                padding: 0 !important;
                background: rgba(255,255,255,.05) !important;
                border: 1px solid rgba(255,255,255,.11) !important;
                color: #9ca8b8 !important;
                font-size: 1.2em !important;
            }

            .qlbh-popup .qlbh-smart-favorite.active { color: #ffd96a !important; border-color: rgba(255,217,106,.34) !important; }

            .qlbh-popup .qlbh-smart-stats,
            .qlbh-popup .qlbh-smart-fields {
                display: grid !important;
                grid-template-columns: repeat(4, minmax(0, 1fr)) !important;
                gap: .3em !important;
            }

            .qlbh-popup .qlbh-smart-stats > div {
                min-width: 0 !important;
                padding: .4em !important;
                border-radius: .55em !important;
                background: rgba(0,0,0,.16) !important;
            }

            .qlbh-popup .qlbh-smart-stats span,
            .qlbh-popup .qlbh-smart-stats b {
                display: block !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
                white-space: nowrap !important;
            }

            .qlbh-popup .qlbh-smart-stats span { color: #9ca8b8 !important; font-size: .64em !important; }
            .qlbh-popup .qlbh-smart-stats b { color: #e8edf4 !important; font-size: .72em !important; margin-top: .12em !important; }
            .qlbh-popup .qlbh-trend-up { color: #77dd77 !important; }
            .qlbh-popup .qlbh-trend-down { color: #ff8d87 !important; }

            .qlbh-popup .qlbh-smart-fields {
                grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
                margin-top: .35em !important;
            }

            .qlbh-popup .qlbh-smart-fields label { margin: 0 !important; color: #aeb7c4 !important; font-size: .64em !important; }
            .qlbh-popup .qlbh-smart-fields input,
            .qlbh-popup .qlbh-smart-fields select {
                width: 100% !important;
                height: 2.15em !important;
                margin-top: .18em !important;
                padding: .25em .4em !important;
                box-sizing: border-box !important;
                border-radius: .5em !important;
                border: 1px solid rgba(255,255,255,.11) !important;
                background: #101319 !important;
                color: #fff !important;
                font-size: 1em !important;
            }

            .qlbh-popup .qlbh-smart-check {
                display: flex !important;
                align-items: center !important;
                gap: .4em !important;
                margin-top: .4em !important;
                color: #cbd3de !important;
                font-size: .7em !important;
            }

            .qlbh-popup .qlbh-smart-actions { display: flex !important; gap: .35em !important; margin-top: .35em !important; }
            .qlbh-popup .qlbh-smart-actions button { flex: 1 1 0 !important; padding: .35em !important; font-size: .68em !important; }
            .qlbh-popup .qlbh-smart-target-hit { margin-top: .35em !important; padding: .35em !important; border-radius: .55em !important; background: rgba(121,214,92,.10) !important; color: #77dd77 !important; font-size: .7em !important; font-weight: 800 !important; text-align: center !important; }

            .qlbh-popup .qlbh-info-grid > div,
            .qlbh-popup .qlbh-pair-cell .qlbh-list-row {
                background: rgba(255,255,255,.035) !important;
                border-color: rgba(255,255,255,.075) !important;
            }

            .qlbh-popup button,
            .qlbh-popup .qlbh-open-link,
            .qlbh-popup .qlbh-use-listing {
                border-radius: 7px !important;
                transition: background .14s ease, border-color .14s ease, transform .14s ease !important;
            }

            .qlbh-popup button:hover,
            .qlbh-popup .qlbh-open-link:hover,
            .qlbh-popup .qlbh-use-listing:hover {
                transform: translateY(-1px) !important;
            }

            .qlbh-settings-fresh-overlay {
                background: radial-gradient(circle at 50% 0, rgba(68,105,147,.28), rgba(4,6,9,.82) 58%) !important;
                backdrop-filter: blur(12px) !important;
                -webkit-backdrop-filter: blur(12px) !important;
            }

            .qlbh-settings-fresh {
                background: rgba(20, 24, 30, .985) !important;
                border-color: rgba(143,192,255,.16) !important;
                border-radius: 20px !important;
                box-shadow: 0 28px 90px rgba(0,0,0,.72) !important;
            }

            .qlbh-settings-head {
                background: linear-gradient(135deg, rgba(67,101,139,.32), rgba(20,24,30,.98)) !important;
                border-bottom-color: rgba(143,192,255,.11) !important;
            }

            .qlbh-settings-card {
                background: rgba(255,255,255,.032) !important;
                border-color: rgba(143,192,255,.10) !important;
                box-shadow: inset 0 1px 0 rgba(255,255,255,.025) !important;
                transition: border-color .14s ease, background .14s ease !important;
            }

            .qlbh-settings-card:hover {
                background: rgba(143,192,255,.045) !important;
                border-color: rgba(143,192,255,.18) !important;
            }

            .qlbh-settings-fresh input[type="text"],
            .qlbh-settings-fresh input[type="number"],
            .qlbh-settings-fresh select {
                background: rgba(8, 11, 15, .82) !important;
                border-color: rgba(143,192,255,.14) !important;
                border-radius: 10px !important;
            }

            .qlbh-settings-fresh input:focus,
            .qlbh-settings-fresh select:focus {
                border-color: rgba(143,192,255,.52) !important;
                box-shadow: 0 0 0 3px rgba(143,192,255,.09) !important;
            }

            .qlbh-settings-bottom {
                background: rgba(5, 8, 12, .34) !important;
                border-top-color: rgba(143,192,255,.09) !important;
            }

            /* compact PC popup with readable link buttons */
            .qlbh-popup .qlbh-head {
                margin-bottom: 6px !important;
                padding-bottom: 6px !important;
                min-height: 28px !important;
            }

            .qlbh-popup .qlbh-popup-body {
                padding: .55em !important;
            }

            .qlbh-popup .qlbh-suggest {
                padding: .55em .65em !important;
                margin-bottom: .4em !important;
            }

            .qlbh-popup .qlbh-suggest b {
                font-size: 1.18em !important;
            }

            .qlbh-popup .qlbh-info-grid {
                grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
                gap: .32em !important;
                margin-bottom: .38em !important;
            }

            .qlbh-popup .qlbh-info-grid > div {
                padding: .42em .5em !important;
                border-radius: .5em !important;
            }

            .qlbh-popup .qlbh-info-grid span {
                font-size: .72em !important;
            }

            .qlbh-popup .qlbh-info-grid b {
                font-size: .86em !important;
            }

            .qlbh-popup .qlbh-popup-tools {
                margin: .28em 0 !important;
            }

            .qlbh-popup .qlbh-actions-main {
                gap: .32em !important;
                margin: .28em 0 !important;
            }

            .qlbh-popup .qlbh-actions-main button {
                padding: .32em .5em !important;
                font-size: .84em !important;
            }

            .qlbh-popup .qlbh-foot {
                display: none !important;
            }

            .qlbh-popup .qlbh-price-columns {
                margin-top: .35em !important;
                min-height: 18em !important;
                flex: 1 1 18em !important;
            }

            .qlbh-popup .qlbh-paired-price-list {
                gap: .38em .45em !important;
            }

            .qlbh-popup .qlbh-list-header {
                padding: .36em .45em !important;
                border-radius: .55em !important;
            }

            .qlbh-popup .qlbh-list-header span {
                font-size: .86em !important;
            }

            .qlbh-popup .qlbh-list-header small {
                font-size: .66em !important;
            }

            .qlbh-popup .qlbh-pair-cell .qlbh-list-row {
                min-height: 5.35em !important;
                padding: .42em !important;
                gap: .38em !important;
                grid-template-columns: 2.25em minmax(0, 1fr) !important;
                grid-template-rows: auto auto !important;
            }

            .qlbh-popup .qlbh-pair-cell .qlbh-list-main {
                min-height: 3.25em !important;
                line-height: 1.08em !important;
                gap: 1px !important;
            }

            .qlbh-popup .qlbh-list-main > b {
                font-size: .98em !important;
            }

            .qlbh-popup .qlbh-list-main span {
                font-size: .72em !important;
            }

            .qlbh-popup .qlbh-list-rank {
                width: 2.05em !important;
                height: 2.05em !important;
                border-radius: .48em !important;
                font-size: .86em !important;
            }

            .qlbh-popup .qlbh-list-actions {
                gap: .24em !important;
                margin-top: 0 !important;
                flex-wrap: nowrap !important;
                justify-content: flex-end !important;
            }

            .qlbh-popup .qlbh-use-listing,
            .qlbh-popup .qlbh-open-link {
                padding: .25em .46em !important;
                font-size: .72em !important;
                border-radius: .45em !important;
                min-width: 4.1em !important;
                text-align: center !important;
                white-space: nowrap !important;
            }

            .qlbh-popup .qlbh-use-listing {
                min-width: 3.2em !important;
            }

            .qlbh-popup .qlbh-popup-donate {
                margin: 6px 0 2px !important;
                min-height: 22px !important;
                padding-top: 3px !important;
                padding-bottom: 3px !important;
            }

            @media (max-width: 360px) {
                .qlbh-popup .qlbh-info-grid {
                    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                }
            }


        `;
 
        $("<style>").text(css).appendTo("head");
    }
 

    let qlbhPcAutoFetchTimer = null;

    function startPcBackgroundAutoFetch() {
        if (qlbhPcAutoFetchTimer) return;

        qlbhPcAutoFetchTimer = setInterval(async () => {
            try {
                if (state.settings.autoFetchEnabled === false) return;
                if (!state.settings.apiKey || !state.settings.apiKey.trim()) return;

                const seconds = Math.max(5, Math.min(300, Number(state.settings.autoFetchSeconds || 10)));
                if (Date.now() - Number(localStorage.getItem("qlbh_torn_items_last_refresh") || 0) < seconds * 1000 - 500) return;

                await refreshTornItems({ showErrorAlert: false, showSuccessAlert: false, silent: true });
            } catch (e) {
                console.warn("[QLBH PC] background fetch failed", e);
            }
        }, 1000);
    }

    function initLoop() {
        resetRememberedRowsOnViewChange();

        addContentControls();
        addCheckboxesAddPage();
        queueDelayedAutoExpandAddRows();
        addCheckboxesManagePage();
        addRemoveAllButtonsManagePage();
        tuneManageRemoveColumnWidth();
        updateManageOnlyButtons();
        updateBlackFridayTopLink();
    }
 
    GM_registerMenuCommand("Questionably Legal Bazaar Helper Settings", openSettings);
    GM_registerMenuCommand("Fetch Latest Prices", () => refreshTornItems({ showErrorAlert: false, showSuccessAlert: false }));
 
    addStyles();
    startPcBackgroundAutoFetch();
 
    let qlbhScrollRefreshTimer = null;

    function queueScrollRefresh() {
       if (qlbhScrollRefreshTimer) return;

       qlbhScrollRefreshTimer = setTimeout(() => {
           qlbhScrollRefreshTimer = null;
           initLoop();
       }, 120);
   }

    window.addEventListener("scroll", queueScrollRefresh, true);

    setInterval(initLoop, 1000);
    initLoop();
 
})();
})();
