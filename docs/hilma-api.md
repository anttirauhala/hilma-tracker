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
- Hakuidx ei sisällä voittajia eikä koko ilmoituksen sisältöä.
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
- Myös batch-luku (enintään 50 ilmoitusta kerrallaan) ja procurement plan -luku ovat olemassa samassa API-tuotteessa; tämä projekti käyttää yksittäislukua.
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

