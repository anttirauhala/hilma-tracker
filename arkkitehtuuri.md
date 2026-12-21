# Hankinta Tracker – pilvi-infran arkkitehtuuri

Tämä dokumentti kuvaa Hankinta Trackerin AWS-infrastruktuurin rakenteen, tietovirrat, datamallin ja deploy-kytkennät. Infra on määritelty AWS CDK:lla (`packages/infra`) ja koostuu kahdesta stackista: **HilmaBackendStack** ja **HilmaWebStack**. Oletusalue on `eu-north-1`.

## Suunnitteluperiaatteet

- **Palvelinmalliton (serverless)**: ei VPC:tä, NAT-gatewayta, EC2:ta eikä OpenSearchia.
- **Kaksi stackia**: backend omistaa datan, Lambda-funktiot, SQS:n, API:n ja ajastukset; web omistaa SPA-bucketin ja CloudFront-jakelun.
- **Yksi julkinen origin**: CloudFront jakaa SPA:n ja proxyää `/api/*`-pyynnöt samasta originista API Gatewayhin (ei CORS-säätöä selaimessa).
- **Idempotentti ja uudelleenajettava ingestio**: Hilman eForms-ilmoitukset parsitaan ja tallennetaan sekä rakenteisena että raaka-XML:nä.
- **Kustannusten ja väärinkäytön rajat**: API Gatewayn throttlaus, Lambdojen reserved concurrency, CloudFront-välimuisti ja CloudWatch-hälytykset.

## Kokonaisarkkitehtuuri

```mermaid
flowchart LR
    subgraph User["Käyttäjä"]
        Browser["Selain<br/>React SPA"]
    end

    subgraph WebStack["HilmaWebStack"]
        CF["CloudFront-jakelu<br/>HTTPS + AWS Shield Standard"]
        WebBucket["S3 WebBucket<br/>yksityinen, OAC"]
        ApiBehavior["/api/*-behavior<br/>cache 30–300 s<br/>query stringit cache-avaimessa"]
    end

    subgraph External["Ulkoiset palvelut"]
        HilmaSearch["Hilma search API<br/>AVP eForms search"]
        HilmaEForms["Hilma eForms read API<br/>Base64-XML"]
        Bedrock["Amazon Bedrock<br/>Nova Lite -malli"]
    end

    subgraph BackendStack["HilmaBackendStack"]
        SyncSched["EventBridge Scheduler<br/>Sync 0/6 h UTC"]
        OpenSyncSched["EventBridge Scheduler<br/>OpenSync 0/6 h UTC (min 15)"]
        SummarySched["EventBridge Scheduler<br/>Summary 05:00 UTC"]
        Sync["Lambda: hilma-tracker-sync<br/>512 MB, 10 min, concurrency 1"]
        OpenSync["Lambda: hilma-tracker-open-sync<br/>512 MB, 10 min, concurrency 1"]
        Queue["SQS IngestQueue<br/>visibility 6 min"]
        DLQ["SQS IngestDlq<br/>maxReceiveCount 3"]
        Worker["Lambda: hilma-tracker-worker<br/>512 MB, 5 min, concurrency 2"]
        Summary["Lambda: hilma-tracker-summary<br/>512 MB, 10 min, concurrency 1"]
        HttpApi["API Gateway HTTP API<br/>throttle 10 req/s, burst 50"]
        ApiLambda["Lambda: hilma-tracker-api<br/>256 MB, 30 s, concurrency 10"]
        RawBucket["S3 RawNoticeBucket<br/>yksityinen, SSE-S3, 400 vrk"]
        Notices[("DynamoDB Notices")]
        Awards[("DynamoDB Awards<br/>CompanyAwards + AwardsFeed")]
        OpenNotices[("DynamoDB OpenNotices<br/>OpenNoticesFeed, TTL")]
        Companies[("DynamoDB Companies<br/>CompaniesRecent + CompaniesSummaryDue")]
        SyncState[("DynamoDB SyncState")]
        Ssm["SSM SecureString<br/>Hilma API -avain"]
        Alarms["CloudWatch Alarms<br/>DLQ / sync-virheet / API-throttlet"]
        Sns["SNS AlarmTopic<br/>valinnainen sähköposti"]
    end

    Browser --> CF
    CF --> WebBucket
    CF --> ApiBehavior
    ApiBehavior --> HttpApi
    HttpApi --> ApiLambda
    ApiLambda --> Companies
    ApiLambda --> Awards
    ApiLambda --> OpenNotices
    ApiLambda --> SyncState

    SyncSched --> Sync
    OpenSyncSched --> OpenSync
    SummarySched --> Summary
    Sync --> HilmaSearch
    Sync --> Notices
    Sync --> SyncState
    Sync --> Queue
    Sync -.-> Ssm
    OpenSync --> HilmaSearch
    OpenSync --> OpenNotices
    OpenSync -.-> Ssm
    Queue --> Worker
    Queue -.-> DLQ
    Worker --> HilmaEForms
    Worker --> RawBucket
    Worker --> Notices
    Worker --> Awards
    Worker --> Companies
    Worker -.-> Ssm
    Summary --> Awards
    Summary --> Companies
    Summary --> Bedrock
    Alarms --> Sns
    DLQ -.-> Alarms
    Sync -.-> Alarms
    ApiLambda -.-> Alarms
```

## Ingestio- ja yhteenvetovirta

```mermaid
sequenceDiagram
    autonumber
    participant Sched as EventBridge Scheduler
    participant Sync as Sync Lambda
    participant Hilma as Hilma search API
    participant Notices as DynamoDB Notices
    participant State as DynamoDB SyncState
    participant Queue as SQS IngestQueue
    participant Worker as Worker Lambda
    participant XML as Hilma eForms read API
    participant S3 as S3 RawNoticeBucket
    participant Awards as DynamoDB Awards
    participant Companies as DynamoDB Companies
    participant Summary as Summary Lambda
    participant Bedrock as Amazon Bedrock

    Sched->>Sync: Invoke 6 h välein (00/06/12/18 UTC)
    Sync->>Hilma: POST /docs/search<br/>ContractAwardNotices + IT-CPV-suodatin
    Sync->>Notices: Tarkista dedupe (contentHash)
    Sync->>Queue: Lähetä uudet/muuttuneet ilmoitukset
    Sync->>State: Päivitä sync-watermark ja viimeisin ajo
    Queue->>Worker: SQS-event (batch size 1)
    Worker->>XML: GET eForms XML noticeId:llä
    Worker->>S3: Tallenna raw/YYYY/MM/{noticeId}.xml.gz
    Worker->>Notices: Päivitä tila, hashit, metadata
    Worker->>Awards: replaceNoticeAwards (upsert + poistot)
    Worker->>Companies: Recompute-aggregaatit + summaryDue
    Sched->>Summary: Invoke päivittäin 05:00 UTC
    Summary->>Companies: Hae summaryDue = DUE (batch 40)
    Summary->>Awards: Lue yrityksen voittofaktat
    Summary->>Bedrock: InvokeModel / Converse
    Bedrock-->>Summary: Suomenkielinen yhteenveto
    Summary->>Companies: Tallenna summaryFi, nollaa summaryDue
    Note over Queue,Worker: Epäonnistunut viesti päätyy DLQ:hun 3 vastaanottokerran jälkeen
```

### Avoimien kilpailutusten virta

1. `OpenSync` käynnistyy 6 tunnin välein (tai `npm run backfill:open`-komennolla 12 kk julkaisuikkunalla).
2. Se hakee Hilma-hakuidxistä vain `ContractNotices`-ilmoitukset, joilla on `eFormsId`, ei ole suunnitelma (`isPlan=false`) eikä peruttu (`isCancelled=false`), julkaisupäivä (`datePublished`) on 12 kk ikkunassa ja jättöaika (`expirationDate`) on tulevaisuudessa.
3. IT-suodatus käyttää samaa CPV-prefix-listaa kuin tuloksissa; tarvittaessa asiakaspään suodatus, jos natiivi CPV-suodatin hylätään.
4. Korjaavat ilmoitukset dedupeataan `procedureId`:n mukaan uusimpaan versioon. Vain avoimet tallennetaan `OpenNotices`-tauluun; prune poistaa suljetut/perutut ja TTL siivoaa vanhentuneet.
5. Julkinen API lukee `OpenNoticesFeed`-GSI:n kautta tallennetut ilmoitukset ja suodattaa vielä `deadline > now` -ehdolla sekä UI:n hakuehdoilla (`q`, `category`, `cpv`).

## API-pyyntöjen reitti

```mermaid
sequenceDiagram
    autonumber
    participant Client as Selain (React SPA)
    participant CF as CloudFront
    participant S3 as S3 WebBucket
    participant ApiGw as API Gateway HTTP API
    participant Api as API Lambda
    participant DB as DynamoDB

    Client->>CF: GET / (HTML, JS, CSS)
    CF->>S3: OAC-origin haku
    S3-->>CF: SPA-tiedostot
    CF-->>Client: HTTP 200
    Client->>CF: GET /api/dashboard?...
    alt Edge-cache osuma
        CF-->>Client: Välimuistissa oleva JSON
    else Edge-cache ohitus
        CF->>ApiGw: GET /api/* (query stringit eteenpäin)
        ApiGw->>Api: Lambda-integraatio (vain GET-reitit)
        Api->>DB: Query Awards / OpenNotices / Companies / SyncState
        DB-->>Api: Itemit ja aggregaatit
        Api-->>CF: JSON + Cache-Control 60–300 s
        CF-->>Client: JSON
    end
```

## Datamalli

DynamoDB-taulut ovat on-demand-veloituksella ja `RemovalPolicy.DESTROY` -käytännöllä. Alla loogiset pääavaimet, GSI:t ja keskeisimmät kentät; todelliset itemit sisältävät myös parserin tuottamia nested-rakenteita.

```mermaid
erDiagram
    NOTICE ||--o{ AWARD : "noticeId"
    COMPANY ||--o{ AWARD : "companyId"
    NOTICE {
        string noticeId PK
        string status
        string skipReason
        string contentHash
        string xmlHash
        string publicationDate
        string buyerName
        string titleFi
        number awardCount
        string rawS3Key
    }
    AWARD {
        string noticeId PK
        string awardKey PK
        string companyId FK
        string feedKey
        string feedSort
        string publishedDate
        string cpvCategory
        string buyerName
        string companyName
        number valueAmount
        string valueCurrency
        number frameworkValueAmount
        string sourceUrl
    }
    COMPANY {
        string companyId PK
        string name
        string businessId
        number winCount
        number winCount12m
        number totalValue12mEur
        string lastWinAt
        string summaryFi
        boolean summaryDue
    }
    SYNC_STATE {
        string key PK
        string lastSuccessfulAt
        string lastSyncFrom
        string lastSyncTo
        number lastScanned
        number lastEnqueued
    }
```

| Taulu | Pääavain | Hakuindeksit (GSI) | Käyttötarkoitus |
|---|---|---|---|
| `NoticesTable` | `noticeId` (S) | – | Ilmoitusten dedupe (`contentHash`), käsittelytila, metadata, raaka-XML:n S3-avain |
| `AwardsTable` | `noticeId` (S) + `awardKey` (S) | `CompanyAwards`: `companyId` + `publishedDate`; `AwardsFeed`: `feedKey` + `feedSort` | Voittorivit yrityksittäin ja aikajärjestyksessä; dashboard ja listat |
| `OpenNoticesTable` | `noticeId` (S) | `OpenNoticesFeed`: `feedKey` + `feedSort`; TTL `expiresAt` | Tällä hetkellä avoimet IT-kilpailutukset (ContractNotices); `feedKey="open"`, `feedSort="<deadline>#<noticeId>"` |
| `CompaniesTable` | `companyId` (S) | `CompaniesRecent`: `recentKey` + `recentSort`; `CompaniesSummaryDue`: `summaryDueKey` + `companyId` | Yritysaggregaatit, AI-yhteenvedot, `summaryDue`-jono |
| `SyncStateTable` | `key` (S) | – | Sync-watermark ja viimeisimmän ajon tila (`key = "sync"`) |

Huom: ER-kaavio on looginen – DynamoDB:ssä ei ole vierasavaimia eikä transaktioita taulujen välillä. `Awards`-rivin `feedKey` on vakio `"all"` ja `feedSort` muotoa `YYYY-MM-DD#noticeId#awardKey`; `feedKey`/`feedSort` ovat GSI:n avaimia, jotka backend asettaa ennen tallennusta.

## AWS-resurssit ja konfiguraatio

Kaikki resurssit syntetisoidaan `packages/infra`-hakemistosta. Stackien ympäristö on `CDK_DEFAULT_ACCOUNT` ja `CDK_DEFAULT_REGION` (oletus `eu-north-1`).

### Lambda-funktiot

| Funktio | Lähde | Muisti / timeout | Reserved concurrency | Keskeiset ympäristömuuttujat |
|---|---|---|---|---|
| `hilma-tracker-sync` | `apps/backend/src/sync.ts` | 512 MB / 10 min | 1 | `INGEST_QUEUE_URL`, `SYNC_OVERLAP_HOURS=48`, `SYNC_DEFAULT_LOOKBACK_DAYS=7`, `SYNC_MAX_PAGES=200`, `HILMA_CPV_FILTER=native` |
| `hilma-tracker-open-sync` | `apps/backend/src/open-sync.ts` | 512 MB / 10 min | 1 | `OPEN_SYNC_LOOKBACK_DAYS=365`, `OPEN_SYNC_MAX_PAGES=200`, `HILMA_CPV_FILTER=native` |
| `hilma-tracker-worker` | `apps/backend/src/worker.ts` | 512 MB / 5 min | 2 (konfiguroitava) | `RAW_BUCKET` |
| `hilma-tracker-summary` | `apps/backend/src/summary.ts` | 512 MB / 10 min | 1 | `SUMMARY_BATCH_SIZE=40`, `SUMMARY_CONCURRENCY=4` |
| `hilma-tracker-api` | `apps/backend/src/api.ts` | 256 MB / 30 s | 10 (konfiguroitava) | Yhteiset taulunnimet ja `BEDROCK_MODEL_ID` |

Kaikilla funktioilla on yhteiset ympäristömuuttujat: `NOTICES_TABLE`, `AWARDS_TABLE`, `COMPANIES_TABLE`, `OPEN_NOTICES_TABLE`, `SYNC_STATE_TABLE`, `HILMA_API_KEY_PARAM_NAME` ja `BEDROCK_MODEL_ID`. Runtime on `nodejs24.x`, ja jokaisella funktiolla on oma CloudWatch Log Group -ryhmä (14 vrk säilytys).

IAM-oikeudet myönnetään vähimmän oikeuden periaatteella:
- **Sync:** luku/kirjoitus `Notices` ja `SyncState`, `SQS SendMessage` ingest-jonoon, SSM-avaimen luku.
- **OpenSync:** luku/kirjoitus `OpenNotices` (myös prune-poistot), SSM-avaimen luku.
- **Worker:** luku/kirjoitus `Notices`, `Awards` ja `Companies`, `S3 PutObject` raakabucketiin, SSM-avaimen luku; käynnistyy SQS-event source -mappauksesta (batch 1, `reportBatchItemFailures`).
- **Summary:** luku/kirjoitus `Companies`, luku `Awards`, `bedrock:InvokeModel` mallille/inference-profiilille.
- **API:** luku `Companies`, `Awards`, `OpenNotices`, `SyncState`; ei kirjoitusoikeuksia eikä pääsyä `Notices`-tauluun.

### Muut resurssit

| Resurssi | Asetukset |
|---|---|
| **S3 RawNoticeBucket** | Julkinen pääsy estetty, SSE-S3, TLS pakotettu, elinkaari 400 vrk, keskeneräiset multipart-uploadit poistetaan 7 vrk; `DESTROY` + auto-delete |
| **SQS IngestQueue** | Visibility timeout 6 min, säilytys 7 vrk, SQS-managed encryption; DLQ 14 vrk, `maxReceiveCount=3` |
| **API Gateway HTTP API** | Nimi `hilma-tracker-api`; GET-reitit `/api/companies`, `/api/companies/{companyId}`, `/api/awards`, `/api/open-notices`, `/api/dashboard`, `/api/meta`; CORS `*` (GET/OPTIONS, header `content-type`); stage throttle 10 req/s, burst 50 |
| **EventBridge Scheduler** | `SyncSchedule`: cron `minute 0`, `hour 0/6` UTC; `OpenSyncSchedule`: cron `minute 15`, `hour 0/6` UTC; `SummarySchedule`: päivittäin klo 05:00 UTC (retryAttempts 1) |
| **SSM Parameter Store** | `SecureString` `/hilma-tracker/hilma-api-key` (nimi konfiguroitava); Lambdat lukevat sen `WithDecryption` |
| **CloudWatch Alarmit** | DLQ ei tyhjä (>=1 / 5 min), sync-virheet (>=1 / 15 min), open-sync-virheet (>=1 / 15 min), API-Lambda throttlet (>=5 / 5 min) → SNS |
| **SNS AlarmTopic** | Valinnainen sähköpostitilaus `ALARM_EMAIL`-asetuksella |
| **S3 WebBucket** | Yksityinen, SSE-S3, TLS pakotettu, `DESTROY`; CloudFrontin origin access control (OAC) |
| **CloudFront** | Default root `index.html`; S3-origin OAC:lla; `/api/*` → API Gatewayn `apiDomain` (HTTPS-only, GET/HEAD/OPTIONS); API-cache 30/60/300 s, query stringit cache-avaimessa; SPA-fallback 403/404 → `/index.html` (200, TTL 5 min); valinnainen Basic Auth -portti (CloudFront Function, viewer-request) default- ja `/api/*`-behaviorissa, kun `WEB_AUTH_PASSWORD` on asetettu |
| **S3 BucketDeployment** | Julkaisee `apps/web/dist`-buildin WebBucketiin ja invalidoi CloudFrontin polun `/*` (256 MB muisti) |

### Konfiguroitavat CDK-asetukset

| Asetus (CDK context / env) | Oletus | Kuvaus |
|---|---|---|
| `hilmaApiKeyParamName` / `HILMA_API_KEY_PARAM_NAME` | `/hilma-tracker/hilma-api-key` | SSM SecureString -parametrin nimi |
| `bedrockModelId` / `BEDROCK_MODEL_ID` | `eu.amazon.nova-lite-v1:0` | Bedrock-malli tai EU-inference-profiili |
| `cpvFilterMode` / `HILMA_CPV_FILTER` | `native` | CPV-suodatus myös Hilman hakukyselyssä; `off` = suodatus vain Lambdassa |
| `alarmEmail` / `ALARM_EMAIL` | – | Sähköposti CloudWatch-hälytyksille |
| `webAuthUser` / `WEB_AUTH_USER` | `hilma` | Basic Auth -käyttäjätunnus CloudFront-portille |
| `webAuthPassword` / `WEB_AUTH_PASSWORD` | – | Basic Auth -salasana; kun asetettu, SPA ja `/api/*` vaativat kirjautumisen CloudFrontissa |
| `webAuthPublicHosts` / `WEB_AUTH_PUBLIC_HOSTS` | – | Pilkkuerotellut hostit (esim. `example.com` tai `*.example.com`), jotka ohittavat Basic Auth -portin (`Host`-headerin perusteella); myös `/api/*` on avoin näillä hosteilla |
| `webDomainNames` / `WEB_DOMAIN_NAMES` | – | CloudFront-aliakset (pilkkueroteltu lista), esim. `example.com,www.example.com` |
| `webCertificateArn` / `WEB_CERTIFICATE_ARN` | – | ACM-sertifikaatin ARN `us-east-1`:stä; vaaditaan, jos domainit on asetettu |
| `apiThrottleRateLimit` / `API_THROTTLE_RATE_LIMIT` | `10` | API Gatewayn kestävä pyyntönopeus (req/s) |
| `apiThrottleBurstLimit` / `API_THROTTLE_BURST_LIMIT` | `50` | API Gatewayn burst-koko |
| `apiReservedConcurrency` / `API_RESERVED_CONCURRENCY` | `10` | API-Lambdan reserved concurrency |
| `workerReservedConcurrency` / `WORKER_RESERVED_CONCURRENCY` | `2` | Worker-Lambdan reserved concurrency (suuri backfill vaatii nostoa) |

## Stackien riippuvuus ja deploy

```mermaid
flowchart TB
    subgraph Local["Paikallinen ympäristö / CI"]
        Build["npm run build:web<br/>Vite → apps/web/dist"]
        Cdk["npm run deploy<br/>CDK synth + deploy"]
    end

    subgraph AWS["AWS-tili, eu-north-1"]
        SSM["SSM SecureString<br/>Hilma API -avain"]
        Backend["HilmaBackendStack<br/>DynamoDB, S3, SQS, Lambda,<br/>API Gateway, Scheduler, SNS"]
        Web["HilmaWebStack<br/>S3 WebBucket + CloudFront"]
        Bedrock["Amazon Bedrock"]
        Hilma["Hilma API"]
    end

    Build --> Cdk
    SSM -.->|esiehto parametri oltava olemassa| Backend
    Backend -->|apiDomain cross-stack token| Web
    Cdk --> Backend
    Cdk --> Web
    Backend --> Hilma
    Backend --> Bedrock
```

- `HilmaBackendStack` exporttaa sisäisesti `apiDomain`-arvon (`<apiId>.execute-api.<region>.amazonaws.com`), jonka `HilmaWebStack` saa CloudFrontin `/api/*`-originiksi. Cross-stack-arvo välitetään CDK:n tokenina – stackien deploy-järjestys on backend ensin.
- `npm run deploy:web` buildaa webin ja deployaa `HilmaWebStack`in, mutta CDK päivittää tarvittaessa myös riippuvan backend-stackin (esim. `WORKER_RESERVED_CONCURRENCY` kannattaa antaa, ettei workerin concurrency palautuisi oletukseen 2).
- Web-bucketin julkaisu hoituu `BucketDeployment`-custom-resourcen kautta ja CloudFrontin cache invalidoituu `/*`-polulla.
- Backend-stackin outputit: `ApiUrl`, `SyncFunctionName`, `OpenSyncFunctionName`, `SummaryFunctionName`, `WorkerFunctionName`, `RawBucketName`, `IngestQueueUrl`, `AlarmTopicArn`. Web-stackin outputit: `WebUrl`, `DistributionId`.

## Turvallisuus ja rajoitteet

- **Julkinen pinta:** vain CloudFront jakaa webin ja `/api/*`-pyynnöt; API Gateway on HTTP API, jossa vain GET-reitit. Lambda-funktioihin ei ole Function URLeja eikä julkista invoke-oikeutta.
- **Kevyt käyttöportti (valinnainen):** kun `WEB_AUTH_PASSWORD` on asetettu, CloudFrontiin liitetään CloudFront Function (JS 2.0, `viewer-request`), joka vaatii HTTP Basic Auth -tunnukset SPA:lta ja `/api/*`-pyynnöiltä ennen välimuistia. `WEB_AUTH_PUBLIC_HOSTS`-listatut hostit ohittavat portin `Host`-headerin perusteella (esim. julkinen toinen domain; myös `/api/*` avoin niillä). Funktion koodiin upotetaan vain synth-aikana laskettu `sha256`-hash odotetusta `Authorization`-headerin arvosta; salasana itse ei tallennu AWS:ään. Portti on CloudFront-tasolla, joten suora `execute-api`-URL ohittaa sen. Salasanan vaihto = uusi deploy.
- **API-suojaus:** API Gatewayn throttlaus (10 req/s, burst 50) ja API-Lambdan reserved concurrency 10 estävät hallitsemattoman skaalautumisen. CloudFront välimuistittaa API-vastaukset (query stringit huomioiden), joten toistuvat kyselyt eivät kuormita Lambdoja.
- **DDoS:** CloudFront tuo AWS Shield Standard -suojan.
- **Salaisuudet:** Hilma API -avain on SSM SecureStringissä, ei koodissa, repossa tai Lambda-ympäristömuuttujissa. Lambdat lukevat sen IAM-oikeuksilla.
- **Salaus ja yksityisyys:** molemmat S3-bucketit ovat yksityisiä ja palvelinpuolen salattuja (SSE-S3) TLS-pakotuksella; SQS käyttää SQS-managed salausta. DynamoDB-taulut ovat on-demand ja AWS:n hallinnoimia.
- **Hälytykset:** DLQ, sync-virheet ja API-throttlet nousevat CloudWatch-alarmeina SNS-topicille (valinnainen sähköposti).
- **Ei WAF:ää oletuksena:** WAF on erillinen maksullinen lisäosa; tarvittaessa CloudFrontiin voidaan lisätä rate-based-sääntöjä.
- **Kustannusmalli:** palvelinmalliton rakenne (ei VPC/NAT/OpenSearch) pitää peruskustannukset pieninä; mallikutsujen määrää rajaavat summary-batchit ja `summaryInputHash`-välimuisti.




