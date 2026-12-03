# Bazaar Auto on PC and Torn PDA

Install or update the [published script](https://greasyfork.org/en/scripts/580791). For Torn PDA, choose END injection. Reload your Bazaar tab and open **Add items** or **Manage items**. Use the **Bazaar settings** market stall icon beside chat on any Bazaar page. In the settings panel, save a Torn API key with access to the item catalogue and your player profile.

## Pricing

The default undercut is $1 below the cheapest other seller on Weav3r. Set it to $0 to match. Loss protection defaults to 90% of Torn market value, rounded up to the next dollar. The shop sell price and $1 are also minimums. Set the percentage to 0 to disable market-based protection. If a market value is missing while protection is on, enter a manual price. Listings without an identifiable seller and your own listings are excluded. You can override automatic prices manually. The helper does not know your purchase costs.

Manage prices the loaded items. Add requests prices for selected items. **Refresh prices** requests new suggestions while preserving your manual edits. If a source fails or no eligible seller is available, the helper keeps the existing value and lets you enter a price. Check the form and press Torn’s own **Add to Bazaar** or **Save changes** when ready.

## Selecting items

Tick a row to select one unit, or type the desired number in Torn’s quantity field. Untick to clear it. Ticking it again restores that quantity for this visit. **All** selects the available units on that row within your saved reserve. Either action starts pricing. For variants with Torn’s own selection control, use that control. Review your selections and press **Add to Bazaar** once.

## Saved stock rules

Stock rules are visible by default. In **Settings → Add items**, turn off **Show saved stock rules on each row** for a more compact list. Your choice is remembered. Saved rules also apply when their controls are hidden.

- **Choose quantity** lets you enter a quantity for this visit.
- **Use all (remember)** selects all loaded stock for that item, including on future visits.
- **Keep at least (remember)** saves a reserve. For example, 83 units with a reserve of 50 leaves 33 available to list.

A reserve applies across loaded variants with the same item ID, including collapsed rows. Manual edits count toward the reserve and apply for the rest of the visit. Selecting a stock rule again reapplies it. Checkboxes for special variants are selected using Torn’s own controls. The helper does not open inventory groups. It checks quantities and selected prices before passing a submission to Torn.

## Storage and requests

The script stores the key and settings in the userscript manager when available, otherwise in local storage. Stock rules use local storage. On upgrade from the earlier Bazaar Helper, an existing key is reused and automatic pricing starts switched off. PC and PDA have separate local settings.

The item catalogue is cached for up to a day. Market requests are cached and deduplicated. At most two price jobs run concurrently. Torn requests are spaced at least 2.1 seconds apart and Weav3r requests at least 1.1 seconds apart. A rejected key is blocked for the session. The key is sent only to the Torn API.

Pricing pauses when the page loses focus or after 60 seconds without interaction. Interact with the Bazaar page to resume. [Torn rules](https://www.torn.com/rules.php) · [Administrator clarification](https://www.torn.com/forums.php?a=0&b=0&f=1&p=threads&t=16534470)

## Verification

Run the following from the repository root. The browser suite uses simulated Torn forms and API responses and exercises desktop and PDA behaviour.

```sh
python3 fresh/build.py
npm ci
npx playwright install chromium
npm test
npm run test:browser
```

## Your bazaar

The shop overview shows the asking value of the stock in Torn’s shop grid, including off-screen rows. Searching the shop shows the value of the filtered stock. The comparison counts listings whose asking price differs from Torn market value by more than your comparison range (default ±5%). Highlight price outliers labels these listings in the grid and is on by default. Listings without a reference price are shown as unassessed. If the full grid is unavailable, the panel labels the currently loaded rows as a subtotal. No key is required.
