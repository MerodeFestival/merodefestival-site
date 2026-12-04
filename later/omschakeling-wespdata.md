# Omschakeling van Notion naar WESP-data (sites)

Stand 4/12/2026. Alle sites kunnen uit WESP-data lezen. De code is klaar, maar staat nog **uit**: zonder schakelaar werkt alles zoals vandaag met Notion. De agenda is gedeeld door 5 sites, dus alles schakelt **op één dag** om.

## Wat klaar is

| Onderdeel | Schakelaar | Getest |
|---|---|---|
| merodefestival.be (agenda, teksten, beeldbank, producties, Over WESP, vertalingen) | `WESPDATA_URL` (+ `WESPDATA_SLEUTEL` voor vul-teksten) | volledige site gebouwd en vergeleken: gelijk, op witruimte na |
| holsbeeksessies.be | `WESPDATA_URL` (+ `WESPDATA_SLEUTEL`) | agenda, teksten, beeldbank gelijk |
| limburgsessies.be | `WESPDATA_URL` | gelijk, op één spatie na ("Academiezaal ") |
| mandolinman.be (agenda, teksten 4 talen, albums, video's, beeldbank) | `WESPDATA_URL` (+ `WESPDATA_SLEUTEL`) | gelijk; 2 zaalnamen bewust gelijkgetrokken: CC De Muze, ’t Ey |
| andriesboone.com (agenda, teksten EN/NL, beeldbank) | `WESPDATA_URL` (+ `WESPDATA_SLEUTEL`) | gelijk; zaalnamen ’Nouter Club, CC de Borre; try-out staat nu in de titel |
| Winkel andriesboone.com (bestel-worker) | `BRON = "wespdata"` in wrangler.toml | 11 tests WESP-data + 19 tests Notion groen |
| Concertenpagina Andries (concerten-andries) | `BRON = "wespdata"` in wrangler.jsonc | 7 tests groen |
| Facturatie-check (cloudtaak, elke ochtend 7.44 u) | nieuwe taakopdracht in `wesp-data/facturatie-check-opdracht.md` | lezen, bijwerken en logboek via `/fact/` getest; geen echte factuur |

Nieuw in WESP-data (wesp-data.smetsjochen.workers.dev):
- groep **Website**: Teksten (tabblad per site, Tekst NL/EN/FR/DE), Albums, Video's;
- groep **Andries Boone**: Tourplanning, Bestellingen, Producten (winkel), Verzendtarieven;
- groep **Financiën**: Boekingen, Te factureren, Logboek facturatie-check;
- **Naslag → Handleidingen**, groep Websites: overzicht + per site, geschreven voor WESP-data (gelden vanaf de omschakeldag). Bron: `wesp-data/handleidingen/*.md`, laden met `laad-handleidingen.py` (na `laad-rest.py`).

Bestellingen en tourplanning staan enkel achter login, nooit in `/pub`.

## De omschakeldag

1. **Vooraf**: Andries verwittigen. Zijn concertenpagina blijft dezelfde, maar vanaf nu niets meer in Notion aanpassen. Jochen ook niet.
2. **Laatste stand uit Notion halen** (Claude, via de Notion-MCP): agenda, beeldbank, alle teksten, Over WESP, producties, albums, video's, winkel, bestellingen, tourplanning, Te factureren en het facturatielogboek. Daarna `laad-concerten.py`, `laad-website.py`, `laad-sites.py`, `laad-facturatie.py` naar remote.
   Let op: herladen overschrijft wat intussen in de WESP-data-schermen aangepast is.
3. **GitHub-geheim** `WESPDATA_SLEUTEL` (inhoud van ~/.config/wesp-data/site-sleutel) in de repo's merodefestival-site, holsbeeksessies-site, mandolinman-site en andries-boone-winkel. Jochen plakt zelf.
4. **Workflows**: `WESPDATA_URL: https://wesp-data.smetsjochen.workers.dev` als env bij:
   - merodefestival-site, notion.yml: sync-notion, sync-wesp, vul-teksten (+ `WESPDATA_SLEUTEL`);
   - holsbeeksessies-site, notion.yml: sync-notion, vul-teksten;
   - limburgsessies-site, notion.yml: sync-notion;
   - mandolinman-site, notion.yml en agenda.yml: sync-notion (+ vul-teksten);
   - andries-boone-winkel, notion.yml en agenda.yml: sync-notion (+ vul-teksten).
5. **Committen en pushen** van de klaargezette code in de 6 repo's (enkel met OK van Jochen).
6. **Workers deployen**:
   - bestel-worker: `BRON = "wespdata"`;
   - concerten-andries: `"BRON": "wespdata"`.

   Betalingen die nog in Notion gestart zijn, werkt de winkel daarna nog in Notion af (zolang `NOTION_TOKEN` bestaat).
6b. **Facturatie-check omzetten** (Claude): de cloudtaak "Facturatie-check WESP" krijgt de opdracht uit `wesp-data/facturatie-check-opdracht.md`, met de twee sleutels ingevuld (EenvoudigFactureren uit de huidige opdracht, WESP-data uit ~/.config/wesp-data/fact-sleutel). Vóór de taak van de volgende ochtend, en na het herladen van Te factureren en tourplanning (`laad-facturatie.py`, `laad-sites.py`).
7. **Controle**: elke workflow één keer starten, de sites bekijken, en een testbestelling met een kleine betaling (Jochen betaalt zelf).
8. **Na een week zonder problemen**: `NOTION_TOKEN` weghalen (GitHub-geheimen en Worker-geheimen) en Notion opzeggen vóór 28/12.

## Niet omgezet (bewust)

- **agenda-site-basis (podiumkit)**: demo-sjabloon met een eigen Notion-koppeling, niet van WESP. Blijft zoals het is.
- **lennyendewespen-site**: sync-notion.mjs is een overblijfsel; de site draait op beheer.lennyendewespen.be, niet op Notion.
