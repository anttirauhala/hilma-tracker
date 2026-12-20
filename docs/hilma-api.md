# Hilma API -muistiinpanot

Tämä tiedosto dokumentoi Hilma API:n (hankintailmoitukset.fi) käytännön, jonka päälle projekti on rakennettu. Tarkista ajantasaisuus tarvittaessa virallisesta portaalista: <https://hns-hilma-prod-apim.developer.azure-api.net/>.

## 1. Pääsy ja tunnistautuminen

- Rekisteröidy portaaliin ja luo tilaus tuotteeseen **avp-read** (Products → avp-read → Subscribe). Saat subscription keyn, joka lähetetään headerissa:

```
Ocp-Apim-Subscription-Key: <key>
```

- Sama avain käy sekä hakurajapintaan että eForms-read-rajapintaan.
- API on ilmainen, kaupallinen käyttö sallittu, pyyntömäärät rajoitettuja. **API ei palvele CORS-headereita**, joten selainkutsut on tehtävä oman backendin kautta.
- Base URL: `https://api.hankintailmoitukset.fi`.

## 2. Hakurajapinta (search index)

```
POST https://api.hankintailmoitukset.fi/avp/eformnotices/docs/search
Content-Type: application/json
Ocp-Apim-Subscription-Key: <key>
```

Runko on Azure AI Search -tyylinen (OData):

```json
{
  "search": "*",
  "filter": "mainType eq 'ContractAwardNotices' and eFormsId ne null and datePublished ge 2026-11-01T00:00:00.000Z",
  "orderby": "datePublished asc",
  "top": 100,
  "skip": 0,
  "count": true,
  "searchMode": "any",
  "queryType": "simple",
  "select": "noticeId,eFormsId,titleFi,organisationNameFi,cpvCodes,datePublished,mainType,procedureId"
}
```

Vastaus:

```json
{
  "@odata.count": 123,
  "value": [
    {
      "noticeId": 123456,
      "eFormsId": "2026-123456",
      "titleFi": "...",
      "organisationNameFi": "Helsingin kaupunki",
      "organisationNationalRegistrationNumber": "0201256-6",
      "cpvCodes": "72200000, 72000000",
      "datePublished": "2026-11-06T00:00:00Z",
      "mainType": "ContractAwardNotices",
      "procedureId": 1234,
      "procurementDocumentsUrl": "..."
    }
  ]
}
```

Käytetyt kentät: `noticeId, titleFi/Sv/En, organisationNameFi, organisationNationalRegistrationNumber, descriptionFi, cpvCodes, nutsCodes, datePublished, expirationDate, procedureType, procurementTypeCode, estimatedValue, eFormsId, procedureId, procurementDocumentsUrl, sendingSystem, mainType`.

Huomiot:

- `mainType`-arvot: `ContractNotices` (hankintailmoitus), `ContractAwardNotices` (jälki-ilmoitus), `PlanNotices`. Voittajat löytyvät **vain jälki-ilmoituksista**.
- **Voimassa olevat kilpailutukset (testattu 20.12.2026):** suodatin `mainType eq 'ContractNotices' and isPlan eq false and isCancelled eq false and expirationDate gt 2026-12-20T00:00:00Z` palautti 1501 osumaa. Käytä `expirationDate`-kenttää (sama arvo kuin `deadline` kentässä testatuissa ilmoituksissa). `PlanNotices` / `mainType=ProcurementPlan` ovat ennakkotietoja, `PriorInformationNotices` ennakkoilmoituksia ja `ContractAwardNotices` jälki-ilmoituksia – jätä ne pois, jos haet vain käynnissä olevia kilpailutuksia. Jos tarvitset täyden eForms XML:n, rajaa lisäksi `eFormsId ne null`. Huomioi korjaavat ilmoitukset (`isCorrigendum`) ja dedupe tarvittaessa `procedureId`:n / `datePublished`:n mukaan.
- Hakuidx ei sisällä koko ilmoituksen sisältöä. **Havainto 20.12.2026:** tuotannon indeksi on `eformnotices-v2`, ja siellä näyttää olevan myös kentät `winnerOrganisations`, `lots`, `planId`, `isPlan`, `isEForms`, `isCorrigendum`, `isCancelled` ym. Voittajatietoihin ei silti pidä nojata sokeasti: täysi eForms XML haetaan edelleen read-endpointista, ja kenttien täyttö kannattaa varmistaa testillä ennen kuin XML-lukuja karsitaan.
- `cpvCodes` voi olla merkkijono (pilkku-/välilyöntieroteltu) tai taulukko → normalisoi regexillä `\b\d{8}\b`.
- Päivämäärät OData-suodattimessa ISO-muodossa ilman lainausmerkkejä (esim. `datePublished ge 2026-11-01T00:00:00.000Z`).
- Indeksissä on myös ei-eForms-ilmoituksia (kansalliset ilmoitukset), joiden `eFormsId` on `null`. Ne rajataan haussa pois suodattimella `eFormsId ne null`. Huom: `eFormsId ne ''` EI rajannut `null`-arvoja pois (se palautti myös null-ilmoitukset), joten käytä nimenomaan `ne null` -ehtoa.
- **CPV-suodatin (varmistettu 19.12.2026):** `search.ismatch('72*','cpvCodes','full','any')` toimii `filter`-lauseessa (myös yhdistettynä `eFormsId ne null`- ja päivämääräsuodattimiin). Sen sijaan `cpvCodes/any(c: startswith(c,'72'))` palauttaa HTTP 400 (`Any/All may only be used following a collection`). Projektissa on `HILMA_CPV_FILTER=native` oletuksena; jos API hylkää suodattimen, sync putoaa automaattisesti asiakaspään suodatukseen (`off`).
- Sivutus: `top` + `skip`; `@odata.count` antaa kokonaismäärän. Yli 100 000 skippiä ei kannata käyttää; projektissa hakuikkunat rajataan päivämäärillä.

## 3. Ilmoituksen luku (eForms read)

```
GET https://api.hankintailmoitukset.fi/avp-eforms/external-read/v1/notice/{noticeId}
Ocp-Apim-Subscription-Key: <key>
```

Vastaus (JSON):

```json
{
  "id": 123456,
  "procedureId": 1234,
  "eForm": "<Base64-koodattu eForms XML>"
}
```

- `eForm` dekoodataan: `Buffer.from(detail.eForm, 'base64').toString('utf8')`.
- Vastauksen `detail`-avaimet (probe 19.12.2026): `id, procedureId, eForm, hilmaStatistics, dateCreated, dateModified`.
- `eFormsId` on UUID ja sama kuin XML:n juuren `cbc:ID` (`noticeNumber`). Julkisen ilmoitussivun linkki muodostetaan haun `procedureId`:stä ja `noticeId`:stä: `https://www.hankintailmoitukset.fi/fi/public/procedure/<procedureId>/enotice/<noticeId>` (varmistettu 19.12.2026). Pelkkä `/fi/notice/<eFormsId>` ei ole sivuston reitti, vaan renderöi 404-sivun.
- Ei-eForms-ilmoitukset (`eFormsId` null) palauttavat eForms-read-endpointista HTTP 404. Tässä API-tuotteessa `/api/avp/notices/{id}`-polku ei vastannut (useat polkumuunnelmat palauttivat 404), joten ne rajataan synkissä pois.
- **Muut AVP-read-endpointit (tarkistettu 20.12.2026):**
  - **Batch eForms -luku:** `GET /avp-eforms/external-read/v1/notices` (enintään 50 ilmoitusta kerrallaan). Polku vastasi HTTP 200 (tyhjä lista ilman parametreja); tarkat query-parametrit ovat API-portaalin kirjautuneessa Swaggerissa.
  - **Hankintasuunnitelmat (plans):** hakuidxistä löytyvät `mainType=ProcurementPlan`, `isPlan=true`, `id=PLAN-<planId>` ja `planId` (esim. 1119). Yksittäinen suunnitelma: `GET /avp-eforms/external-read/v1/plan/{planId}` (testattu planId 1119 → HTTP 200). Batch: `GET /avp-eforms/external-read/v1/plans` (enintään 50 kerrallaan; parametrit Swaggerissa).
  - **Hakuidx / index definition:** dokumentaation mukaan index definition -kysely on olemassa (operation `eform-definition`); polku kannattaa tarkistaa Swaggerista. Hakuidx sisältää myös suunnitelmat ja ei-eForms-ilmoitukset (`id=OLD-<noticeId>`, `isEForms=false`).
  - **Ei-eForms-ilmoituksen luku:** dokumentaation operation `get-api-avp-notices-noticeid` viittaa polkuun `/api/avp/notices/{noticeId}`, mutta tämä polku palautti HTTP 404 sekä eForms- että ei-eForms-ID:llä 20.12.2026. Ei-eForms-ilmoituksia (esim. `noticeId` 127155) löytyy kyllä hakuidxistä, mutta täyden sisällön luku kannattaa varmistaa Hanselilta / API-portaalista ennen käyttöä. API-tuotteessa on lisäksi **ETS-Write** ilmoitusten lähettämiseen; se vaatii erillisen hyväksynnän eikä liity tietojen lukemiseen.
- 404 = ilmoitusta ei löydy, 422/tyhjä `eForm` = ilmoituksella ei ole XML-sisältöä; molemmat merkitään `skipped`-tilaan.

## 4. eForms XML:n rakenne (SDK 1.13.0)

Hilma käyttää eForms SDK 1.13.0:aa. Juuri on esim. `ContractAwardNotice`, ja eForms-laajennus löytyy polusta:

```
ext:UBLExtensions/ext:UBLExtension/ext:ExtensionContent/efext:EformsExtension
```

### Voittajaketju (parserin ydintä)

1. **Tulosrivit** `.../EformsExtension/efac:NoticeResult/efac:LotResult`
   - `cbc:ID` = `RES-0001`
   - `cbc:TenderResultCode` (`listName="winner-selection-status"`): `selec-w` = voittaja valittu; `clos-nw` = ei voittajaa
   - `efac:TenderLot/cbc:ID` → `LOT-0001`
   - `efac:LotTender/cbc:ID` → voittava tarjous `TEN-0001` (OPT-320)
   - `efac:SettledContract/cbc:ID` → sopimus `CON-0001` (OPT-315)
2. **Tarjoukset** `.../NoticeResult/efac:LotTender`
   - `cbc:ID` = `TEN-0001`
   - `efac:TenderingParty/cbc:ID` → `TPA-0001`
   - `cac:LegalMonetaryTotal/cbc:PayableAmount` (BT-720, attribuutti `currencyID`)
3. **Tarjoajaryhmät** `.../NoticeResult/efac:TenderingParty`
   - `cbc:ID` = `TPA-0001`, valinnainen `cbc:Name` (OPT-211)
   - `efac:Tenderer/cbc:ID` → `ORG-0001` (voi olla useita = konsortio)
   - `efbc:GroupLeadIndicator` = `true` konsortion johtajalle
4. **Organisaatiot** `.../EformsExtension/efac:Organizations/efac:Organization/efac:Company`
   - `cac:PartyIdentification/cbc:ID[@schemeName='organization']` = `ORG-0001`
   - `cac:PartyName/cbc:Name[@languageID='FIN']` = nimi
   - `cac:PartyLegalEntity/cbc:CompanyID` = Y-tunnus / muu organisaatiotunnus (BT-501)
   - `cac:PostalAddress/cac:Country/cbc:IdentificationCode` = maa
5. **Sopimus** `.../NoticeResult/efac:SettledContract`
   - `cbc:ID` = `CON-0001` (tekninen), `efac:ContractReference/cbc:ID` = sopimusnumero (BT-150)
   - `cbc:AwardDate` (BT-1451), `cbc:IssueDate` (BT-145)
   - `cbc:Title`, `cbc:URI`, `efbc:ContractFrameworkIndicator` (puitesopimus)
6. **Ilmoituksen kokonaisarvo** `.../NoticeResult/cbc:TotalAmount[@currencyID]` (BT-161)
7. **Lotin tiedot** `cac:ProcurementProjectLot` (juuressa)
   - `cbc:ID[@schemeName='Lot']` = `LOT-0001`
   - `cac:ProcurementProject/cbc:Name` ja `cbc:Description` (kielikohtaiset)
   - `cac:ProcurementProject/cbc:ProcurementTypeCode[@listName='contract-nature']` = services/supplies/works
   - `cac:MainCommodityClassification/cbc:ItemClassificationCode[@listName='cpv']` = pää-CPV
   - `cac:AdditionalCommodityClassification/...` = lisä-CPV:t
   - `cac:RealizedLocation/cac:Address` → NUTS (`CountrySubentityCode` / `Region`)
8. **Ilmoituksen metatiedot** (juuressa): `cbc:ID[@schemeName='notice-id']`, `cbc:IssueDate`, `cbc:VersionID`, `cbc:NoticeTypeCode`
9. **Ostaja**: `cac:ContractingParty/cac:Party/cac:PartyIdentification/cbc:ID` → `ORG-*` (viittaus organisaatiolistaan), tai harvemmin suoraan `PartyName`/`PartyLegalEntity`.

Parserin lähdekoodi: `packages/core/src/eforms/parser.ts`. Testifixture: `packages/core/test/fixtures/award-notice.xml` (konsortio, kaksi voittavaa lottia, ei-voitollinen lot, ulkomainen yritys ja puitesopimus).

## 5. Varmistetut havainnot (probe 19.12.2026)

- Jälki-ilmoituksia 30 vrk: **930**, joista eForms-ilmoituksia (`eFormsId ne null`): **886**.
- Natiivi IT-CPV-suodatin (`mainType eq 'ContractAwardNotices' and eFormsId ne null and datePublished ge ... and (search.ismatch('72*','cpvCodes','full','any') or ...)`) palautti **128** osumaa 30 vrk:ssa.
- Oikea ilmoitus 201327 (eFormsId `73b8f211-4556-41af-8cfd-14dc47393413`, fixture `packages/core/test/fixtures/real-award-it.xml`): ostaja Finnish National Agency for Education (2769790-1), 9 voittajaa (mm. CCE Finland Oy, fi:2554931-5, 255 000 EUR), CPV 72212931 ym., lot LOT-0000, sopimusviite OPH-5440-2026, awardDate 2026-11-05, conclusionDate 2026-12-02.
- Oikea ilmoitus 201528 (Lieksan entisen kaupungintalon purku): voittaja Savonlinnan PR-Urakointi Oy (fi:2241407-9), 172 300 EUR, CPV 45000000/45111300, sopimus 2026-201528 (CON-0001), conclusionDate 2026-11-20. `AwardDate` (BT-1451) puuttui tästä ilmoituksesta, mutta `conclusionDate` (BT-145) oli.
- Ilmoitus 201353 ("KESKEYTETTY: ... ITSM SaaS palvelu"): `selec-w`-tulosta ei ole → parseri tuottaa 0 voittoa ja 0 varoitusta (oikea käytös).
- `datePublished`-suodatin toimii ISO-aikaleimalla muodossa `2026-12-18T09:49:43.125Z`.

## 6. Tunnetut rajoitteet

- Hilma ei julkaise tarkkoja pyyntörajoja: käytä konservatiivista pollausta ja backoffia (projektissa 4×/vrk sync + 48 h overlap + worker-concurrency 2).
- Hakuidx ja read-endpoint voivat palauttaa rakenteita, joita parseri ei tunne: parseri kerää `warnings`-listan ja tallentaa raaka-XML:n S3:een uudelleenparsintaa varten. Aja `npm run probe` oikealla avaimella ja tallenna löydökset tähän tiedostoon, jos API muuttuu.
- Ei-eForms-ilmoitukset (eFormsId null) eivät ole mukana: niiden read-endpointia (`/api/avp/notices/{id}`) ei löytynyt tästä API-tuotteesta ja eForms-read palauttaa niille 404.

## 7. Käyttöehdot ja tallentaminen (tarkistettu 20.12.2026)

Lähde: [Hankintailmoitukset.fi -palvelun lukurajapinnan käyttöehdot (PDF)](https://hnshilmaprodsa.blob.core.windows.net/files/hilma-lukurajapinta-kayttoehdot.pdf).

- Lukurajapinta on tarkoitettu tiedon keräämiseen konekielisessä muodossa ja hyödyntämiseen käyttäjän omassa toiminnassa.
- **Kaupallinen käyttö on sallittua vain** lisäarvopalvelujen tuottamiseen julkisista hankinnoista kiinnostuneille yrityksille. Tämä rajaa käyttötarkoitusta: laajempi kaupallinen yritysdata-/RAG-tuote ei välttämättä mahdu ehtoihin sellaisenaan.
- **Tämä projekti on ei-kaupallinen harrasteprojekti**, joten kaupallisen käytön rajaus ei estä käyttöä: tietoja saa hyödyntää omassa toiminnassa. Muut ehdot pätevät silti: API-avainta ei luovuteta, aineiston asiasisältöä ei muokata (esitystapaa saa muuttaa), henkilötietoja ei käytetä suoramarkkinointiin ja aineisto poistetaan / käyttö lopetetaan pyynnöstä. RAG-yhteenvedot kannattaa merkitä AI-generoiduiksi ja liittää alkuperäisiin ilmoituksiin, jotta alkuperäinen asiasisältö säilyy muuttumattomana.
- Käyttäjä ei saa muokata saadun tiedon **asiasisältöä**; esitystavan muuttaminen on sallittua, ellei erikseen kielletä.
- Palvelussa olevia **henkilötietoja** ei saa käyttää muihin tarkoituksiin, kuten suoramarkkinointiin.
- Palveluntuottaja voi vaatia aineiston käytön lopettamista tai poistamista; aineisto on poistettava/ käyttö lopetettava välittömästi vaatimuksesta.
- API-avain on henkilökohtainen: sitä ei saa luovuttaa kolmannelle osapuolelle. Pyyntöjä ei ole dokumentoitu tarkalla kiintiöllä, mutta liiallinen kuormitus voi johtaa käytön rajoittamiseen. Käytä konservatiivista pollausta ja backoffia.
- API on ilmainen; CORS-headereita ei ole, joten selainkutsut on tehtävä oman backendin kautta.
