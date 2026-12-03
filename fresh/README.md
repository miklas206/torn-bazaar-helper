# Questionably Legal Bazaar Helper 8.0.0

Ny, selvstændig grundversion bygget fra bunden. Det tidligere script er kun brugt som reference til Torns formularfelter og API-forbindelser. Ingen jQuery, popup, varegennemgang, profiler eller afhængighed af v6/v7.

Installationsfil: [bazaar-helper.user.js](../bazaar-helper.user.js).

## Kom i gang

1. Opdatér den eksisterende Greasy Fork-installation. Slå en eventuel separat **Torn Bazaar Auto 1.0.0**-testkopi fra.
2. Installér filen. I Torn PDA vælges indlæsning ved END.
3. Åbn din Bazaar → Manage eller Add. Gem din Torn API-nøgle under Indstillinger. Scriptet bruger Torn API-valgene `items` og `profile` til varenavne og din spiller-ID.
4. Brug siden normalt. Priser udfyldes automatisk i de indlæste formularfelter. Dine egne prisrettelser bevares, også mens et opslag er i gang.
5. Kontrollér formularen og tryk selv på Torns Save changes eller Add to Bazaar. Scriptet indsender ikke formularen.

## Priser

Prisen er **$1 under den billigste anden sælger på Weav3rs Bazaar-marked**, dog mindst $1 og mindst varens salgspris til Torn-butikken. Dine egne annoncer og annoncer uden en identificerbar sælger frasorteres. Der foretages ingen sammenligning med Item Market i denne første version, og reglen garanterer ikke fortjeneste.

Manage prissætter de indlæste felter automatisk ved besøg. Add henter kun priser til valgte varer. Opdater priser henter nye forslag uden at overskrive dine manuelle priser. Der kører ingen løbende markeds-polling. Hvis en kilde fejler eller ingen anden sælger findes, beholdes den eksisterende pris; du kan indtaste din egen pris.

## Antal på Add-siden

Brug Torns eksisterende antalsfelt. Vælg en af tre regler ved varen:

- **Vælg antal:** du skriver selv antallet. Dette konkrete antal huskes ikke til næste besøg.
- **Alle — husk:** hele den indlæste beholdning vælges automatisk ved kommende besøg.
- **Behold mindst — husk:** angiv dit minimumslager. Med 83 på lager og en reserve på 50 vælges 33.

En reserve beregnes samlet over indlæste varianter af samme vare-ID, også hvis en indlæst variant er foldet sammen. Dine manuelle antalændringer gælder resten af dette besøg og tæller med i budgettet. Et eksplicit nyt valg af lagerregel anvender reglen igen på varen. Indsendelse stoppes lokalt, hvis et manuelt antal overskrider reserven, eller hvis valgte varer stadig mangler en pris.

Ikke indlæste beholdninger medregnes ikke; beregningen er derfor konservativ. Scriptet åbner ikke grupper, henter ikke private lager-sider og klikker ikke på Torns variantkontroller. Særlige varianter med en checkbox skal vælges i Torn; prisen udfyldes derefter. Regeldropdownen for sådanne varianter er deaktiveret med en forklaring.

## Data og indlæsning

Indstillinger og API-nøgle gemmes under `tba_settings_v1` i scriptmanagerens lager, hvis det findes, ellers browserens localStorage. Lagerregler gemmes under `tba_stock_rules_v1` i localStorage. Ved opgradering genbruges en eksisterende API-nøgle fra den tidligere Bazaar Helper. Automatisk pris er slået fra ved denne migrering, så du selv kan aktivere den nye prisregel. De gamle data bevares. PC og PDA har hver deres lokale indstillinger.

Varekataloget gemmes lokalt i op til et døgn. Markedsopslag deduplikeres, caches og behandles med højst to igangværende prisjobs. Torn-kald sendes med mindst 2,1 sekunders mellemrum og Weav3r-kald med mindst 1,1 sekund. En afvist nøgle låses i sessionen; der sendes ingen automatiske genforsøg. Nøglen sendes kun til api.torn.com.

Arbejdet bruger den aktive Bazaar-side og API'er. Det stopper ved tab af fokus eller efter 60 sekunder uden interaktion og fortsætter, når du bruger siden igen. Implementationens afgrænsning følger [Torns scripting-regler](https://www.torn.com/rules.php) og [administratorens præcisering](https://www.torn.com/forums.php?a=0&b=0&f=1&p=threads&t=16534470). Det er ikke en individuel godkendelse fra Torn.

## Verifikation

13 automatiske tests af prisberegning, lagerfordeling, caching, transport, rate limits og afviste nøgler. Chromium-tests på PC- og mobilbredde med simulerede Torn-formularer og API-svar dækker frisk installation, gemte regler efter genindlæsning, manuelle ændringer under indlæsning, sammenfoldede varianter, genbrugte DOM-rækker og én indsendelse via den normale Torn-knap. Simuleret tab af fokus kontrollerer, at et sent API-svar ikke skriver i baggrunden, og at nye felter genbruger pris-cachen.

Browserpakken bruger simulerede formularer og API-svar.

```sh
python3 fresh/build.py
node --check bazaar-helper.user.js
npm ci
npx playwright install chromium
npm test
npm run test:browser
```

Browser-testene kræver Playwright og Chromium. Scriptet selv har ingen eksterne JavaScript-afhængigheder.
