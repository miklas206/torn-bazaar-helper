# Questionably Legal Bazaar Helper PC & PDA

Open **Add items** or **Manage items** in your Torn Bazaar. The Bazaar Auto panel suggests prices and remembers stock rules. Reload Torn after installing an update. Review the prices and quantities before submitting the form yourself.

[Install on Greasy Fork](https://greasyfork.org/en/scripts/580791) · [Script source](bazaar-helper.user.js) · [User guide](fresh/README.md)

Version 8 replaces the old popup with an inline panel. When upgrading from 5.1.0 with a saved API key, turn on **Automatic pricing** when you are ready to use the new pricing rule. Disable the separate **Torn Bazaar Auto 1.0.0** test copy if installed.

## Development

Edit the sources in `fresh/src`, update the release version, then run `python3 fresh/build.py`. Run `npm ci`, `npx playwright install chromium`, `npm test` and `npm run test:browser`. GitHub Actions checks the generated script and tests on pushes and pull requests.

Greasy Fork syncs the [userscript on main](https://raw.githubusercontent.com/miklas206/torn-bazaar-helper/main/bazaar-helper.user.js).
