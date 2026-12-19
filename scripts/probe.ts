import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  HILMA_SEARCH_SELECT,
  HilmaApiError,
  HilmaClient,
  IT_CPV_PREFIXES,
  buildItCpvSearchFilter,
  matchesCpvPrefixes,
  parseCpvField,
  parseEFormsNotice,
} from '@hilma/core';

/**
 * Local probe for the Hilma API.
 * Verifies the endpoints, the verified search filter syntax and eForms parsing with a real API key.
 * Usage: HILMA_API_KEY=... npm run probe (or put the key in .env)
 */

function section(title: string): void {
  console.log(`\n=== ${title} ===`);
}

function describeError(error: unknown): string {
  if (error instanceof HilmaApiError) {
    return `HTTP ${error.status}: ${(error.body ?? '').slice(0, 250)}`;
  }
  return error instanceof Error ? error.message : String(error);
}

async function main(): Promise<void> {
  const apiKey = process.env.HILMA_API_KEY;
  if (!apiKey) {
    console.error('Aseta HILMA_API_KEY .env-tiedostoon tai ympäristömuuttujaan.');
    process.exit(1);
  }

  const client = new HilmaClient({ apiKey });
  const outDir = path.resolve(process.cwd(), 'scripts/out');
  mkdirSync(outDir, { recursive: true });
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
  const baseFilter = `mainType eq 'ContractAwardNotices' and datePublished ge ${since}`;
  const eformsFilter = `${baseFilter} and eFormsId ne null`;

  section('1) Haku: jälki-ilmoitukset 30 vrk (kaikki vs. eForms)');
  const allResult = await client.searchNotices({ filter: baseFilter, top: 1, count: true, select: 'noticeId' });
  const eformsResult = await client.searchNotices({
    filter: eformsFilter,
    orderby: 'datePublished desc',
    top: 5,
    select: HILMA_SEARCH_SELECT,
    count: true,
  });
  console.log(`Kaikki jälki-ilmoitukset: ${allResult['@odata.count'] ?? '?'}`);
  console.log(`eForms-jälki-ilmoitukset (eFormsId ne null): ${eformsResult['@odata.count'] ?? '?'}`);
  for (const notice of eformsResult.value) {
    const cpv = parseCpvField(notice.cpvCodes).join(' ') || '-';
    console.log(
      `- noticeId=${notice.noticeId} eFormsId=${notice.eFormsId ?? '-'} pvm=${notice.datePublished} CPV=${cpv} | ${(notice.titleFi ?? '').slice(0, 70)}`,
    );
  }

  section('2) CPV-suodatin: search.ismatch + eFormsId ne null');
  const itFilter = `${eformsFilter} and (${buildItCpvSearchFilter()})`;
  try {
    const itResult = await client.searchNotices({
      filter: itFilter,
      orderby: 'datePublished desc',
      top: 3,
      select: HILMA_SEARCH_SELECT,
      count: true,
    });
    console.log(`OK   search.ismatch -> ${itResult['@odata.count'] ?? '?'} IT-osumaa 30 vrk`);
    for (const notice of itResult.value) {
      console.log(
        `  - noticeId=${notice.noticeId} eFormsId=${notice.eFormsId ?? '-'} CPV=${parseCpvField(notice.cpvCodes).join(' ')} | ${(notice.titleFi ?? '').slice(0, 60)}`,
      );
    }
  } catch (error) {
    console.log(`FAIL search.ismatch -> ${describeError(error)}`);
  }
  console.log(`Seuratut CPV-prefixit: ${IT_CPV_PREFIXES.join(', ')}`);

  section('3) Paikallinen CPV-suodatus näytteestä');
  const itCount = eformsResult.value.filter((notice) =>
    matchesCpvPrefixes(parseCpvField(notice.cpvCodes)),
  ).length;
  console.log(`IT-osumia näytteessä: ${itCount}/${eformsResult.value.length}`);

  section('4) Haetaan IT-eForms-ilmoitus ja parsitaan XML');
  let target = eformsResult.value.find((notice) =>
    matchesCpvPrefixes(parseCpvField(notice.cpvCodes)),
  );
  if (!target) {
    const extra = await client.searchNotices({
      filter: itFilter,
      orderby: 'datePublished desc',
      top: 1,
      select: HILMA_SEARCH_SELECT,
    });
    target = extra.value[0];
  }
  if (!target || typeof target.eFormsId !== 'string') {
    console.log('Ei IT-eForms-näytettä, lopetetaan.');
    return;
  }

  console.log(`Haetaan noticeId=${target.noticeId} (eFormsId=${target.eFormsId})...`);
  const { detail, xml } = await client.getNoticeXml(target.noticeId);
  console.log(`XML pituus: ${xml.length} merkkiä; detail-avaimet: ${Object.keys(detail).join(', ')}`);
  const xmlPath = path.join(outDir, `notice-${target.noticeId}.xml`);
  writeFileSync(xmlPath, xml, 'utf8');
  console.log(`Tallennettu: ${xmlPath}`);

  const parsed = parseEFormsNotice(xml, {
    noticeId: String(target.noticeId),
    eFormsId: target.eFormsId,
    procedureId: target.procedureId != null ? String(target.procedureId) : undefined,
    publicationDate: target.datePublished?.slice(0, 10),
    searchTitle: target.titleFi,
  });
  console.log(`Ilmoitusnumero: ${parsed.noticeNumber ?? '-'} | tyyppi: ${parsed.noticeType ?? '-'}`);
  console.log(`Otsikko: ${parsed.title ?? '-'}`);
  console.log(
    `Ostaja: ${parsed.buyer?.name ?? '-'} (${parsed.buyer?.normalizedBusinessId ?? parsed.buyer?.businessId ?? '-'})`,
  );
  console.log(`Lotteja: ${parsed.lots.length}; voittoja: ${parsed.awards.length}; varoituksia: ${parsed.warnings.length}`);
  for (const award of parsed.awards) {
    const value = award.value ? `${award.value.amount} ${award.value.currency}` : 'arvo ?';
    console.log(
      `  * ${award.awardKey} | ${award.company.name ?? '?'} (${award.companyId}) | ${value} | ${award.cpvCodes.join(',')} | lot ${award.lotId}`,
    );
    console.log(`    linkki: ${award.sourceUrl}`);
  }
  if (parsed.warnings.length > 0) console.log('Varoitukset:', parsed.warnings.slice(0, 10));
  const parsedPath = path.join(outDir, `notice-${target.noticeId}.parsed.json`);
  writeFileSync(parsedPath, JSON.stringify(parsed, null, 2), 'utf8');
  console.log(`Parsittu JSON: ${parsedPath}`);

  section('5) Hakukentät (select)');
  console.log(HILMA_SEARCH_SELECT);
}

main().catch((error) => {
  console.error('Probe epäonnistui:', error);
  process.exit(1);
});
