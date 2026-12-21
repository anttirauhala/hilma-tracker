# Hankinta Tracker

Harrasteprojekti, joka seuraa suomalaisten julkisten hankintojen **IT-alan voittajia** Hilma-rajapinnasta ja tuottaa yrityksille **tekoäly-yhteenvetoja** viimeaikaisista kilpailutusvoitoista.

- **Datavirta:** Hilma search API → SQS → Lambda-parsinta (eForms XML) → DynamoDB + S3-raaka-arkisto → Bedrock-yhteenvedot → HTTP API → React-dashboard.
- **Teknologiat:** TypeScript, AWS CDK, Lambda, DynamoDB, SQS, EventBridge Scheduler, Bedrock, S3, CloudFront, API Gateway HTTP API, React + Vite + Tailwind CSS + TanStack Query.
- **Kustannustaso:** palvelinmalliton (ei VPC:tä, ei OpenSearchia, ei NAT:ia), tyypillisesti muutama euro kuukaudessa harrastuskäytössä.
- **Käyttöliittymä:** React-dashboard, jonka oletusnäkymä on Dashboard: 12 kk sopimusarvot pylväsdiagrammina, toimialajakauma donutina, suurimmat ostajat ja yritykset sekä 30 päivän voittokortit. Lisäksi yrityslista, voittolista, avoimet kilpailutukset ja tietosivu.

## Arkkitehtuuri

```
Hilma search API (POST /avp/eformnotices/docs/search)
        │  (joka 6. tunti, 48 h overlap + asiakaspään IT-CPV-suodatus)
        ▼
  Sync Lambda ──► Notices-taulu (dedupe, contentHash)
        │ uudet / muuttuneet IT-ilmoitukset
        ▼
      SQS (DLQ 3 yrityksen jälkeen)
        │
        ▼
  Worker Lambda (concurrency 2)
        ├─ GET /avp-eforms/external-read/v1/notice/{id} (Base64 eForms XML)
        ├─ eForms-parsinta: LotResult → LotTender → TenderingParty → Tenderer → Organization
        ├─ S3: raw/YYYY/MM/{noticeId}.xml.gz
        ├─ DynamoDB: Awards (voittajat), Notices (tila), Companies (aggregaatit)
        └─ Summary-dirty -merkintä muuttuneille yrityksille

  Summary Lambda (päivittäin 05:00 UTC)
        └─ Bedrock Converse API → yrityksen suomenkielinen yhteenveto (cache inputHashilla)

  OpenSync Lambda (joka 6. tunti)
        └─ Hilma search ContractNotices (12 kk julkaisuikkuna, vain avoimet IT-ilmoitukset)
        └─ DynamoDB OpenNotices (vain avoimet; suljetut/perutut poistetaan)

  Selain (React SPA CloudFrontista)
        └─ /api/* → CloudFront → API Gateway HTTP API → API Lambda → DynamoDB
```

DynamoDB hoitaa kyselyt ja CloudFront jakaa SPA:n sekä proxyaa `/api/*`-pyynnöt samasta originista (ei CORS-säätöä).

## Hakemistorakenne

```
packages/core/      Jaettu logiikka: Hilma-client, eForms-parseri, CPV-säännöt, yritystunnisteet,
                    AI-faktat ja promptit, yksikkötestit (Vitest)
packages/infra/     AWS CDK -sovellus: HilmaBackendStack + HilmaWebStack
apps/backend/       Lambda-handlerit: sync, worker, summary, api + jaetut repositoryt
apps/web/           React + Vite + TypeScript + Tailwind -dashboard (Dashboard, Yritykset, Voitot, Tietoa)
scripts/            probe.ts (API-varmistus), backfill.ts (historian lataus), backfill-open.ts (avoimet kilpailutukset),
                    dev-api.ts (paikallinen dev-API)
docs/               hilma-api.md (rajapintamuistiinpanot ja eForms-polut)
```

## Esivaatimukset

- Node.js >= 22 (kehitetty Node 24:llä) ja npm
- AWS-tili + AWS CLI -profiili (määritä oma profiilisi `.env`-tiedostoon; alue `eu-north-1`)
- Hilma API -tilausavain: [hns-hilma-prod-apim.developer.azure-api.net](https://hns-hilma-prod-apim.developer.azure-api.net/) → **Products → avp-read → Subscribe** → kopioi primary key. Sama avain kattaa sekä haun että eForms-read-endpointin.
- Bedrock-mallin käyttöoikeus alueella `eu-north-1` (oletusmalli `eu.amazon.nova-lite-v1:0` on EU cross-region inference profile; vaihdettavissa esim. `eu.anthropic.claude-haiku-4-5-20251001-v1:0`).

## Käyttöönotto

### 1. Asennus ja ympäristö

```bash
npm install
cp .env.example .env
# lisää .env-tiedostoon HILMA_API_KEY=<oma avain>
```

### 2. Varmista Hilma-rajapinta (paikallinen probe)

```bash
npm run probe
```

Probe tekee muutaman lukukutsun Hilmaan, tulostaa haun osumamäärät (kaikki vs. eForms), testaa natiivin CPV-suodattimen (`search.ismatch`), hakee yhden IT-eForms-jälki-ilmoituksen, parsii sen ja tallentaa XML:n + parsitun JSON:n `scripts/out/`-kansioon.

### 3. Tallenna API-avain SSM:ään (ei koskaan CDK-tilaan)

```bash
aws ssm put-parameter \
  --name /hilma-tracker/hilma-api-key \
  --type SecureString \
  --value "$HILMA_API_KEY" \
  --region eu-north-1 \
  --profile t360
# päivitys: lisää --overwrite
```

Lambda-funktiot lukevat avaimen SSM:stä (SecureString, `WithDecryption`) ja välimuistittavat sen warm-kutsujen ajaksi.

### 4. Deploy AWS:ään

```bash
AWS_PROFILE=t360 npm run deploy
```

`deploy` buildaa web-sovelluksen (`apps/web/dist`) ja deployaa kaksi stackia:

| Stack | Sisältö |
|---|---|
| `HilmaBackendStack` | 5 DynamoDB-taulua + GSI:t, S3-raaka-arkisto, SQS + DLQ, sync/worker/open-sync/summary/api-Lambdat (Node 24), EventBridge Scheduler -ajastukset, HTTP API, CloudWatch-hälytykset + SNS |
| `HilmaWebStack` | S3-sivusto + CloudFront (OAC), `/api/*`-proxy API Gatewayhin, SPA-reititys (403/404 → index.html); valinnainen Basic Auth -portti (CloudFront Function) SPA:lle ja `/api/*`:lle |

Hyödylliset vaihtoehdot:

```bash
# Vain backend tai vain web
AWS_PROFILE=t360 npm run deploy:backend
AWS_PROFILE=t360 npm run deploy:web

# Hälytykset sähköpostiin ja eri Bedrock-malli / natiivimpi CPV-suodatin
cd packages/infra
npx cdk deploy --all --require-approval never \
  -c alarmEmail=sinun@email.fi \
  -c bedrockModelId=eu.anthropic.claude-haiku-4-5-20251001-v1:0 \
  -c cpvFilterMode=native
```

Salasanasuojauksen voi kytkeä web-deployn yhteydessä (HTTP Basic Auth -CloudFront Function suojaa SPA:n ja `/api/*`-proxyn). Aseta käyttäjätunnus ja salasana `.env`-tiedostoon (CDK-appi lukee sen; ympäristömuuttuja tai `-c webAuthPassword=...` ohittaa):

```bash
# .env
# WEB_AUTH_USER=hilma
# WEB_AUTH_PASSWORD=pitkä-satunnainen-salasana
AWS_PROFILE=t360 npm run deploy:web
```

Ilman `WEB_AUTH_PASSWORD`-arvoa porttia ei lisätä (synth tulostaa siitä huomautuksen).

Web-sovelluksen osoite tulostuu deployn lopuksi (`HilmaWebStack.WebUrl`) tai:

```bash
aws cloudformation describe-stacks --stack-name HilmaWebStack --profile t360 --region eu-north-1 \
  --query "Stacks[0].Outputs[?OutputKey=='WebUrl'].OutputValue" --output text
```

### 5. Historian lataus (backfill)

Schedule hakee uudet ilmoitukset 6 tunnin välein. Alkuun kannattaa ladata historiaa backfillilla (kutsuu sync-Lambdaa kuukausi-ikkunoissa, joka enqueueaa työt SQS:ään):

```bash
AWS_PROFILE=t360 npm run backfill -- --days 365
# tai tietty väli:
AWS_PROFILE=t360 npm run backfill -- --from 2025-12-01
```

Backfill **ei** siirrä sync-watermarkia taaksepäin. Työjonon purkaminen kestää hetken (worker concurrency 2, kunnioittaa Hilman pyyntörajoja, 429 → backoff + retry).

Avoimien kilpailutusten 12 kk backfill (julkaisupäivä `datePublished` viimeisten 365 päivän ajalta, vain yhä avoimet IT-ilmoitukset; suljetut/perutut poistetaan):

```bash
AWS_PROFILE=t360 npm run backfill:open
```

Aja tämä deployn jälkeen, jotta `OpenNotices`-taulu täyttyy. Ajastettu `OpenSync` päivittää avoimet kilpailutukset sen jälkeen 6 tunnin välein.

### 6. Ensimmäiset AI-yhteenvedot

Summary-ajo on ajastettu päivittäin klo 05:00 UTC (07:00/08:00 Suomen aikaa). Heti backfillin jälkeen voit ajaa sen käsin (käsittelee enintään `SUMMARY_BATCH_SIZE=40` yritystä per kutsu):

```bash
for i in $(seq 1 5); do
  aws lambda invoke --function-name hilma-tracker-summary \
    --payload '{}' --cli-binary-format raw-in-base64-out /tmp/summary-out.json \
    --profile t360 --region eu-north-1 >/dev/null && cat /tmp/summary-out.json; echo
done
```

### 7. Paikallinen web-kehitys

**Ilman AWS-deployta (oikea Hilma-data):** käynnistä paikallinen dev-API, joka hakee IT-eForms-jälki-ilmoitukset suoraan Hilmasta, parsii voittajat ja tarjoaa samat `/api/*`-endpointit kuin deployed backend. Data välimuistitetaan `scripts/out/local-dev/`-kansioon (gitignoroitu).

```bash
# terminaali 1: paikallinen API (oletus: 30 vrk, max 150 ilmoitusta, portti 8787)
npm run dev:api -- --days 30
# 12 kk data (ensimmäinen lataus kestää useita minuutteja; jatkossa XML:t tulevat välimuistista)
npm run dev:api -- --months 12 --max-notices 1600 --concurrency 6
# vaihtoehdot: --days 30 | --months 12 --max-notices 150 --port 8787 --concurrency 3 --refresh --bedrock

# terminaali 2: React-sovellus, /api-pyynnöt proxyaa paikalliselle API:lle
VITE_API_PROXY_TARGET=http://localhost:8787 npm run dev:web
# avaa http://localhost:5173
```

- Ensimmäinen käynnistys hakee ilmoitusten XML:t Hilmasta (`--concurrency` rinnakkain); seuraavat käynnistykset käyttävät välimuistia. `--refresh` hakee XML:t uudelleen.
- Yhteenvedot ovat oletuksena deterministisiä (`local-fallback`); `--bedrock` generoi ne Amazon Bedrockilla (vaatii AWS-tunnukset ja mallin käyttöoikeuden, käyttää `BEDROCK_MODEL_ID`-mallia).
- Paikallinen API palvelee samat endpointit (`/api/companies`, `/api/companies/{id}`, `/api/awards`, `/api/open-notices`, `/api/dashboard`, `/api/meta`) ja vastausmuodot kuin AWS-toteutus, joten fronttia voi kehittää ilman deployta. Avoimet kilpailutukset haetaan paikallisessa APIssa suoraan Hilmasta 12 kk julkaisuikkunalla.
- React-sovelluksen reitit: `/` = Dashboard (oletusnäkymä), `/yritykset` = yrityslista, `/voitot` = voittolista, `/avoimet` = avoimet kilpailutukset, `/yritys/{id}` = yrityssivu, `/tietoa` = tietosivu.

**Deployed API:a vasten:**

```bash
VITE_API_PROXY_TARGET=https://<api-id>.execute-api.eu-north-1.amazonaws.com npm run dev:web
```

## Komennot

| Komento | Kuvaus |
|---|---|
| `npm test` | Coren yksikkötestit (Vitest) |
| `npm run typecheck` | Tyyppitarkistus kaikille workspacille + skripteille |
| `npm run lint` | ESLint |
| `npm run probe` | Hilma API -varmistus + esimerkkien tallennus `scripts/out/` |
| `npm run dev:api -- --days 30` | Paikallinen dev-API oikealla Hilma-datalla (ei vaadi AWS:ää) |
| `npm run synth` | Buildaa webin ja syntetisoi CDK:n (cdk.out) |
| `npm run deploy` | Buildaa webin ja deployaa molemmat stackit |
| `npm run deploy:backend` / `deploy:web` | Deployaa yksittäisen stackin |
| `npm run backfill -- --days 365` | Historian lataus sync-Lambdan kautta |
| `npm run backfill:open` | Avoimien IT-kilpailutusten 12 kk backfill (julkaisupäivä, vain avoimet) |
| `npm run destroy` | Tuhoaa stackit (data on uudelleenladattavissa Hilmasta) |

## Miten data muodostuu

1. **Haku** (`mainType eq 'ContractAwardNotices' and eFormsId ne null`) hakee eForms-jälki-ilmoitusten metatiedot Hilman Azure Search -indeksistä. Hakuidxissä **ei ole voittajatietoja**, joten jokainen IT-CPV:n täyttävä ilmoitus haetaan erikseen read-rajapinnasta Base64-muotoisena eForms XML:nä. Kansalliset ei-eForms-ilmoitukset (`eFormsId` null) ohitetaan, koska niitä ei voi lukea eForms-read-endpointista (ks. `docs/hilma-api.md`).
2. **Parserin voittajaketju** (eForms SDK 1.13):
   - `efac:LotResult` (`cbc:TenderResultCode = selec-w`) → `efac:LotTender/cbc:ID` (voittava tarjous) ja `efac:SettledContract/cbc:ID`
   - `efac:LotTender` → `efac:TenderingParty/cbc:ID` ja `cac:LegalMonetaryTotal/cbc:PayableAmount` (BT-720)
   - `efac:TenderingParty` → `efac:Tenderer/cbc:ID` (`ORG-*`, `GroupLeadIndicator`)
   - `efac:Organizations/efac:Organization/efac:Company` → `cac:PartyName/cbc:Name` ja `cac:PartyLegalEntity/cbc:CompanyID` (Y-tunnus)
   - `efac:SettledContract` → `AwardDate` (BT-1451), `ContractReference/cbc:ID` (BT-150), `Title`, `URI`
   - `cac:ProcurementProjectLot` → lotin nimi, kuvaus ja CPV-koodit (BT-262/263)
3. **CPV-suodatus:** oletuksena `HILMA_CPV_FILTER=native`, joka lisää hakutulokseen suodattimen `search.ismatch('72*','cpvCodes','full','any') or ...` (prefixit: 72, 48, 302, 324, 325, 642, 503; ks. `packages/core/src/config/watchlist.ts`). Tämä syntaksi on varmistettu toimivaksi Hilman APIa vasten (30 vrk: 128 IT-eForms-osumaa); `cpvCodes/any(c: startswith(c,'72'))` palauttaa HTTP 400. Jos natiivisuodatin ei jonain päivänä toimi, sync putoaa automaattisesti asiakaspään suodatukseen. **IT-relevanssi ratkaistaan kuitenkin aina pääasiallisesta CPV-koodista** (`MainCommodityClassification`): vain ne ilmoitukset ja osa-alueet, joiden pää-CPV kuuluu watchlist-prefixeihin, tallennetaan — pelkkä lisä-CPV ei riitä (esim. raitiovaunuhankinta, jossa on sivussa ohjelmistokoodi, jää pois).
4. **Yritysryhmittely:** ensisijaisesti `fi:<Y-tunnus>` (normalisoi `FI12345678` → `1234567-8`), ulkomainen tuntematon tunniste `org:<id>`, ilman tunnusta `name:<slug>`. Konsortion jokainen jäsen tallennetaan voittajaksi (`role = lead | member`), joten konsortiovoitto näkyy jokaisen jäsenen sivulla.
5. **Idempotenssi ja korjausilmoitukset:** `Notices`-taulun `contentHash` (hakumetatiedot) ja XML:n `xmlHash` tunnistavat muutokset. `replaceNoticeAwards` upserttaa uudet voittorivit ja poistaa vanhentuneet. Raaka-XML arkistoidaan S3:een (`raw/YYYY/MM/<noticeId>.xml.gz`), joten uudelleenparsinta ei vaadi uusia API-kutsuja.
6. **AI-yhteenvedot:** `Summary`-Lambda laskee yrityksen faktat ja `summaryInputHash`in. Jos data ei ole muuttunut ja yhteenveto on olemassa, se vain kuittaa `summaryDue`-lipun ilman uutta mallikutsua. Prompti kieltää keksimästä tietoja ja määrää kohtelemaan ilmoitustekstejä datana; kolmen epäonnistumisen jälkeen käytetään determinististä varatekstiä (`fallbackSummaryFi`).
7. **Puitejärjestelyt ja kansalliset arvot:** eForms-puitejärjestelyissä voittavan tarjouksen arvoa (BT-720) ei yleensä julkaista, ja `PayableAmount` voi olla `0` (`ValueKnownIndicator=false`) — nollat tulkitaan ”arvo ei tiedossa” -tilaksi. Parser poimii erikseen osa-alueen puitejärjestelyn enimmäisarvon (`efac:FrameworkAgreementValues/cbc:MaximumValueAmount` → `frameworkValue`) ja koko hankinnan BT-271-arvon (ensisijaisesti root-tason `RequestedTenderTotal/.../efbc:FrameworkMaximumAmount`, fallback `NoticeResult/OverallMaximumFrameworkContractsAmount` → `noticeFrameworkValue`), jotka näytetään ”Puitejärjestelyn enimmäisarvo” -merkinnällä eikä lasketa sopimusarvoon tai dashboardin summiin. Jos eForms-arvot puuttuvat, sopimuksen arvo otetaan kansallisen lisäosan `NationalExtension/NoticeResult/SettledContracts/SettledContract/ContractValueAmount` -kentästä sopimustunnuksen (`CON-…`) perusteella.
8. **Avoimet kilpailutukset:** `OpenSync`-Lambda hakee Hilman hakuidxistä `mainType eq 'ContractNotices'`, `eFormsId ne null`, `isPlan eq false`, `isCancelled eq false`, julkaisupäivä (`datePublished`) viimeisten 12 kk ajalta ja `expirationDate gt now`. IT-suodatus on sama CPV-prefix-lista kuin tuloksissa. Vain yhä avoimet ilmoitukset tallennetaan `OpenNotices`-tauluun; korjaavat ilmoitukset dedupeataan `procedureId`:n mukaan uusimpaan versioon, ja suljetut/perutut poistetaan prune-vaiheessa (lisäksi TTL varmistaa siivouksen). API tarjoaa listauksen `/api/open-notices`-endpointista (suodattimet `q`, `category`, `cpv`, lajittelu `deadline|published|value`).

## Konfiguraatio (CDK context / env)

| Asetus | Oletus | Kuvaus |
|---|---|---|
| `hilmaApiKeyParamName` / `HILMA_API_KEY_PARAM_NAME` | `/hilma-tracker/hilma-api-key` | SSM SecureString -parametri |
| `bedrockModelId` / `BEDROCK_MODEL_ID` | `eu.amazon.nova-lite-v1:0` | Bedrock-malli tai EU-inference-profiili |
| `cpvFilterMode` / `HILMA_CPV_FILTER` | `native` | `native` = CPV-suodatin myös Hilman hakukyselyssä; `off` = suodatus vain Lambdassa |
| `alarmEmail` / `ALARM_EMAIL` | – | Sähköposti CloudWatch-hälytyksille (DLQ, sync-virheet) |
| `webAuthUser` / `WEB_AUTH_USER` | `hilma` | Basic Auth -käyttäjätunnus web-käyttöliittymän portille |
| `webAuthPassword` / `WEB_AUTH_PASSWORD` | – | Basic Auth -salasana; kun asetettu, SPA ja `/api/*` vaativat kirjautumisen CloudFrontissa |
| `webAuthPublicHosts` / `WEB_AUTH_PUBLIC_HOSTS` | – | Pilkkuerotellut hostit (esim. `example.com` tai `*.example.com`), jotka ohittavat Basic Auth -portin; myös `/api/*` on avoin näillä hosteilla |
| `webDomainNames` / `WEB_DOMAIN_NAMES` | – | Pilkkuerotellut CloudFront-aliakset, esim. `example.com,www.example.com` |
| `webCertificateArn` / `WEB_CERTIFICATE_ARN` | – | ACM-sertifikaatin ARN `us-east-1`-alueelta; vaaditaan, jos domainit on asetettu (aliakset + `TLSv1.2_2021`-politiikka) |
| `apiThrottleRateLimit` / `API_THROTTLE_RATE_LIMIT` | `10` | API Gateway -stagen kestävä pyyntönopeus (req/s) |
| `apiThrottleBurstLimit` / `API_THROTTLE_BURST_LIMIT` | `50` | API Gateway -stagen burst-koko |
| `apiReservedConcurrency` / `API_RESERVED_CONCURRENCY` | `10` | API-Lambdan reserved concurrency (rinnakkaisten kutsujen yläraja) |
| `SUMMARY_BATCH_SIZE` | `40` | Yritysten määrä per summary-ajo |
| `SYNC_OVERLAP_HOURS` | `48` | Hakuikkunan overlap uudelleenyrityksille/korjauksille |

## Kustannukset ja rajoitteet

- **AWS:** DynamoDB on-demand, Lambda, SQS, EventBridge Scheduler, S3 ja CloudFront ovat harrastetasolla käytännössä ilmaisia. Bedrock Nova Litella yritysyhteenvedot maksavat tyypillisesti kymmeniä senttejä kuukaudessa. Suositus: aseta AWS Budgets -hälytys (esim. 10 $/kk).
- **Hilma API:** ilmainen, kaupallinen käyttö sallittu, pyyntömäärät rajoitettuja ja tarkat rajat julkaisemattomia. Tästä syystä: 6 h pollaus, 48 h overlap, worker-concurrency 2, 429/5xx backoff Retry-Afteria kunnioittaen ja raaka-arkisto S3:ssa.
- **Datakattavuus:** vain eForms-jälki-ilmoitukset (n. 95 % jälki-ilmoituksista; 30 vrk: 886/930). Kansalliset ei-eForms-ilmoitukset (`eFormsId` null) ohitetaan, koska niiden read-endpointia ei löytynyt tässä API-tuotteessa. Arvot ovat ilmoitettuja tarjous-/sopimusarvoja (BT-720), eivät toteutuneita kuluja; BT-161 löytyy lisäksi `noticeTotalValue`-kentästä. Osa arvoista voi puuttua. Avoimissa kilpailutuksissa vastaavasti vain eForms-`ContractNotices`, joiden `cpvCodes` osuvat samaan IT-watchlistiin; 12 kk backfill rajataan julkaisupäivän mukaan ja vain yhä avoimet säilytetään.
- **AI:** yhteenvedot ovat generoituja eivätkä virallisia; UI näyttää aina varoituksen ja linkin alkuperäiseen Hilma-ilmoitukseen.

## Tietoturva ja väärinkäytön esto

**Lambda-kutsut:** API-Lambdaa ei voi kutsua suoraan julkisesti — Function URL:ia ei ole eikä Lambdaan ole julkista `lambda:InvokeFunction`-oikeutta. Lambda-permissio on vain API Gatewayn reiteillä (Principal `apigateway.amazonaws.com` + SourceArn per reitti). Sync- ja Summary-Lambdat kutsuvat vain EventBridge Schedulerin IAM-roolista ja Worker vain SQS:n event source mappingin kautta. AWS-tilin sisällä suora kutsu on IAM:n hallinnassa (kuten AWS:ssä aina); ulkopuolisilta tileiltä ei ole oikeuksia.

**Käyttöliittymän salasanasuojaus (valinnainen):**
- Kun `WEB_AUTH_PASSWORD` on asetettu, `HilmaWebStack` lisää CloudFront-jakeluun CloudFront Functionin (`viewer-request`, JS 2.0), joka vaatii HTTP Basic Auth -tunnukset sekä SPA:n että `/api/*`-pyynnöiltä. Selain näyttää salasanadialogin; puuttuvat/väärät tunnukset saavat 401:n suoraan edgestä ennen välimuistia.
- Funktion koodiin upotetaan vain synth-aikana laskettu `sha256("Basic " + base64(user:password))`; selväkielinen salasana ei päädy funktioon, CloudFormation-templateen eikä AWS:ään.
- `WEB_AUTH_PUBLIC_HOSTS`-listalla voi vapauttaa yksittäisiä hosteja portin ulkopuolelle (esim. toinen, julkinen domain): funktio tarkistaa pyynnön `Host`-headerin ja päästää listatut hostit (tarkka nimi tai `*.example.com`) läpi ilman kirjautumista. Muut hostit (mm. `*.cloudfront.net`) pysyvät suojattuina. Huom: listatulla hostilla myös `/api/*` on ilman salasanaa.
- Portti on CloudFront-tasolla, joten suora API Gatewayn `execute-api`-URL ohittaa sen (API on muutenkin read-only-julkinen). Salasanan vaihto: uusi `WEB_AUTH_PASSWORD` ja `npm run deploy:web`; portin saa pois jättämällä muuttujan pois.

**API Gateway edessä ja kutsurajat:**
- Julkinen API on API Gateway HTTP API, jossa vain `GET`-reitit (`/api/companies`, `/api/companies/{id}`, `/api/awards`, `/api/open-notices`, `/api/dashboard`, `/api/meta`). Tuotannossa liikenne kulkee CloudFrontin kautta samasta originista.
- API Gateway -stagen throttlaus: oletuksena **10 req/s** ja **burst 50** (`apiThrottleRateLimit`, `apiThrottleBurstLimit`). Ylimenevät pyynnöt saavat HTTP 429 eivätkä etene Lambdaan.
- API-Lambdan **reserved concurrency = 10** (`apiReservedConcurrency`): rinnakkaisten kutsujen yläraja, estää kustannusten hallitsemattoman kasvun. Riittää hyvin: yksi sivunlataus tekee 1–2 API-kutsua ja CloudFront + React Queryn 60 s välimuisti vähentävät backend-osumia; piikkikäytössä rajoja voi nostaa contextilla.
- CloudFrontin `/api/*`-välimuisti: 30–300 s (origin `Cache-Control` 60 s / 300 s mukaan), kyselyparametrit cache-avaimessa → toistuvat samat kyselyt palvellaan edgeistä eivätkä kuormita API Gatewayta/Lambdaa.
- CloudFront tuo mukanaan AWS Shield Standard -DDoS-suojan.
- `throttles`-hälytys (5 kpl / 5 min) → SNS, jos throttleja alkaa tulla.
- CORS `*` on ok, koska kyse on julkisesta read-only-GET-rajapinnasta; API-avainta ei ole (selainsovelluksen JS ei ole salainen).

**Muut:**
- Hilma-avain SSM SecureStringissä; ei ympäristömuuttujissa tai repossa. Jos käytät SSM:n oletus-KMS-avainta (`alias/aws/ssm`), erillisiä KMS-oikeuksia ei tarvita; asiakkaan hallitsemalla KMS-avaimella lisää Lambda-roolille `kms:Decrypt`.
- S3- ja DynamoDB-kirjoitukset vain Lambda-rooleilla; julkinen API on read-only (GET).
- Raakabucket on yksityinen, salattu ja TLS-pakotettu; säilytys 400 vrk.
- **WAF ei ole oletuksena** (maksullinen, ~5 $/kk + pyyntömaksu). Jos haluat IP-kohtaisen rate limitin tai OWASP-sääntöjä, lisää AWS WAF (rate-based rule) CloudFrontiin tai API Gatewayhin. Suositus: AWS Budgets -hälytys (esim. 10 $/kk).

## Tuhoaminen

```bash
AWS_PROFILE=t360 npm run destroy
```

Stackit on konfiguroitu `RemovalPolicy.DESTROY` (ml. taulut ja raakabucket), joten `cdk destroy` siivoaa kaiken. Data voidaan ladata uudelleen Hilmasta backfillilla.

## Lisenssi

MIT License – ks. [LICENSE](LICENSE). Koodi on vapaasti käytettävissä, muokattavissa ja jaeltavissa, kunhan tekijänoikeus- ja lisenssiteksti säilytetään. Lisenssi koskee tämän repon koodia; Hilma-data noudattaa oman lähteensä ehtoja (ks. lähdemaininta yllä).

## Jatkokehitysideoita

- Viikkokatsaus (AI-digest koko IT-markkinasta) ja sähköpostihälytykset (SES).
- Seurantalista ja käyttäjäkohtaiset hälytykset (Cognito).
- Dashboardin lisävertailut (edellinen vuosi, ostajakohtaiset trendit) ja CSV-vienti. Suodatus myös arvon mukaan.
- Vanhojen ei-eForms-ilmoitusten tuki ja rinnakkaisvertailu TED-dataan.


