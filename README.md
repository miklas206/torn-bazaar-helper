# Questionably Legal Bazaar Helper PC & PDA

Bazaar Auto-panelet hjælper dig med priser og lagerregler på din egen Torn Bazaar. Åbn **Add items** eller **Manage items**. Genindlæs Torn-fanen efter installation eller opdatering. Kontrollér pris og antal, før du selv indsender formularen.

[Installation på Greasy Fork](https://greasyfork.org/en/scripts/580791) · [Kildekode](bazaar-helper.user.js) · [Brugervejledning](fresh/README.md)

Version 8.0.0 erstatter den tidligere popup med Bazaar Auto-panelet. Ved opgradering fra 5.1.0 med en gemt API-nøgle skal du selv slå **Automatisk pris** til. Hvis du har testudgaven **Torn Bazaar Auto 1.0.0** installeret separat, så slå den fra før brug.

## Udvikling og udgivelse

Ret kildekoden i `fresh/src`, opdatér versionen i metadata ved udgivelse, og byg filen med `python3 fresh/build.py`. Kør `npm ci`, `npx playwright install chromium`, `npm test` og `npm run test:browser`. GitHub Actions kontrollerer build og tests ved push og pull requests.

Den faste synkroniseringsadresse til Greasy Fork er [bazaar-helper.user.js på main](https://raw.githubusercontent.com/miklas206/torn-bazaar-helper/main/bazaar-helper.user.js).
