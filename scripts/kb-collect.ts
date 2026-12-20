#!/usr/bin/env node
import 'dotenv/config';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadCompanies, sortCompanies } from './lib/kb-collect/companies';
import { collectCompanyDocuments } from './lib/kb-collect/collect';
import { slugify } from './lib/kb-collect/http';
import type {
  CandidateDocument,
  CollectedDocument,
  CollectedRawFile,
  CollectorCompany,
  CompanyCollectionResult,
  CompanySort,
  RunManifest,
} from './lib/kb-collect/types';

interface CliConfig {
  begin: number;
  end: number;
  sort: CompanySort;
  outDir: string;
  table?: string;
  companiesFile?: string;
  concurrency: number;
  dryRun: boolean;
  help: boolean;
}

const DEFAULT_OUT_DIR = path.resolve(process.cwd(), 'scripts/out/kb-collect');

function parseArgs(argv: string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('-')) continue;
    const stripped = token.replace(/^-+/, '');
    if (!stripped) continue;
    const separator = stripped.search(/[:=]/);
    if (separator > 0) {
      args[stripped.slice(0, separator)] = stripped.slice(separator + 1);
      continue;
    }
    const next = argv[i + 1];
    if (next && !next.startsWith('-')) {
      args[stripped] = next;
      i += 1;
    } else {
      args[stripped] = 'true';
    }
  }
  return args;
}

function numberOption(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseIntOption(value: string | undefined, fallback: number): number {
  const parsed = numberOption(value, fallback);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseCli(argv: string[]): CliConfig {
  const args = parseArgs(argv);
  const begin = parseIntOption(args.begin, 0);
  const endRaw = args.end !== undefined ? parseIntOption(args.end, begin + 10) : begin + 10;
  const sortRaw = args.sort ?? 'name';
  const sort: CompanySort =
    sortRaw === 'recent' || sortRaw === 'wins' || sortRaw === 'value' ? sortRaw : 'name';
  return {
    begin,
    end: Math.max(begin, endRaw),
    sort,
    outDir: args.out ? path.resolve(process.cwd(), args.out) : DEFAULT_OUT_DIR,
    table: args.table,
    companiesFile: args['companies-file'],
    concurrency: Math.min(4, Math.max(1, parseIntOption(args.concurrency, 2))),
    dryRun: args['dry-run'] === 'true',
    help: args.help === 'true' || args.h === 'true',
  };
}

function printHelp(): void {
  const lines = [
    'Hilma Tracker — yritysdokumenttien paikallinen keräin (PRH avoin data)',
    '',
    'Hakee vain PRH:n rajapinnoista: YTJ-perustiedot, XBRL-tilinpäätökset ja KREK-ajankohdat (vain päivämäärät, ei henkilötietoja).',
    'Ei verkkosivujen kaivamista, RSS-hakua eikä uutishakua.',
    '',
    'Käyttö:',
    '  npm run kb:collect -- -begin:10 -end:20',
    '  npm run kb:collect -- --begin 0 --end 5 -sort:recent',
    '',
    'Valinnat:',
    '  -begin:N              Aloitusindeksi (0-pohjainen, oletus 0)',
    '  -end:M                Loppuindeksi (poissulkeva; oletus begin+10)',
    '  -sort:name|recent|wins|value  Yritysten järjestys (oletus name)',
    '  -table:NIMI           DynamoDB Companies -taulu (oletus COMPANIES_TABLE tai automaattinen haku)',
    '  -companies-file:PATH  Lue yritykset JSON-tiedostosta DynamoDB:n sijaan',
    '  -out:PATH             Tuloshakemisto (oletus scripts/out/kb-collect)',
    '  -concurrency:N        Yritysten rinnakkaisuus (1–4, oletus 2)',
    '  -dry-run              Älä kirjoita dokumentteja, vain raportti ja manifesti',
    '  -help                 Näytä tämä ohje',
    '',
    'Huom: indeksiväli on puoliavoin [begin, end). Esim. -begin:10 -end:20 käsittelee',
    'yritykset 10–19 (10 yritystä) valitussa järjestyksessä.',
  ];
  console.log(lines.join('\n'));
}

function safeSegment(value: string): string {
  return value.replace(/[\\/]/g, '_').replace(/\.\./g, '_') || 'yritys';
}

function buildMetadataSidecar(
  company: CollectorCompany,
  doc: CandidateDocument,
): Record<string, unknown> {
  const attributes: Record<string, unknown> = {};
  const addString = (key: string, value: string | undefined, includeForEmbedding: boolean): void => {
    if (!value || !value.trim()) return;
    attributes[key] = {
      value: { type: 'STRING', stringValue: value.trim().slice(0, 500) },
      includeForEmbedding,
    };
  };
  addString('companyId', company.companyId, false);
  addString('businessId', company.normalizedBusinessId ?? company.businessId, false);
  addString('companyName', company.name, true);
  addString('documentType', doc.documentType, false);
  if (doc.publishedDate) {
    const compact = doc.publishedDate.replace(/-/g, '');
    if (/^\d{8}$/.test(compact)) {
      attributes.publishedDate = {
        value: { type: 'NUMBER', numberValue: Number(compact) },
        includeForEmbedding: false,
      };
    }
  }
  addString('title', doc.title, true);
  addString('sourceUrl', doc.sourceUrl, false);
  return { metadataAttributes: attributes };
}

async function writeCandidateDocument(params: {
  outDir: string;
  company: CollectorCompany;
  doc: CandidateDocument;
  usedNames: Set<string>;
  dryRun: boolean;
}): Promise<CollectedDocument> {
  const { outDir, company, doc, usedNames, dryRun } = params;
  const directory = `documents/${safeSegment(company.companyId)}/${doc.documentType}`;
  const extension = doc.format === 'pdf' ? 'pdf' : 'md';
  const datePrefix = doc.publishedDate ? `${doc.publishedDate}-` : '';
  const baseSlug = slugify(doc.title, 70);
  let fileName = `${datePrefix}${baseSlug}.${extension}`;
  let counter = 2;
  while (usedNames.has(`${directory}/${fileName}`)) {
    fileName = `${datePrefix}${baseSlug}-${counter}.${extension}`;
    counter += 1;
  }
  usedNames.add(`${directory}/${fileName}`);
  const localPath = `${directory}/${fileName}`;
  const metadataPath = `${localPath}.metadata.json`;
  const bytes =
    typeof doc.content === 'string'
      ? Buffer.byteLength(doc.content, 'utf8')
      : doc.content.byteLength;
  if (!dryRun) {
    await mkdir(path.join(outDir, directory), { recursive: true });
    await writeFile(path.join(outDir, localPath), doc.content);
    await writeFile(
      path.join(outDir, metadataPath),
      JSON.stringify(buildMetadataSidecar(company, doc), null, 2),
      'utf8',
    );
  }
  return {
    companyId: company.companyId,
    documentType: doc.documentType,
    title: doc.title,
    publishedDate: doc.publishedDate,
    sourceUrl: doc.sourceUrl,
    source: doc.source,
    localPath,
    metadataPath,
    bytes,
    contentType: doc.contentType,
    note: doc.note,
  };
}

const DOCUMENT_TYPE_LABELS: Record<string, string> = {
  financial_statement: 'Tilinpäätös',
  company_dates: 'Yrityksen ajankohdat',
  other: 'Muu',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function buildReport(manifest: RunManifest, source: string): string {
  const results = manifest.results;
  const documents = results.flatMap((result) => result.documents);
  const typeCounts = documents.reduce<Record<string, number>>((acc, doc) => {
    acc[doc.documentType] = (acc[doc.documentType] ?? 0) + 1;
    return acc;
  }, {});
  const errorCount = results.reduce((sum, result) => sum + result.errors.length, 0);
  const lines: string[] = [];

  lines.push('# Yritysdokumenttien keräysraportti (PRH-rajapinnat)', '');
  lines.push(`- Aika: ${manifest.startedAt} → ${manifest.finishedAt}`);
  lines.push(`- Tietokanta: ${source}`);
  lines.push(`- Järjestys: ${manifest.sort}`);
  lines.push(
    `- Indeksit: ${manifest.begin}–${Math.max(manifest.begin, manifest.end - 1)} (loppu ${manifest.end} poissulkeva), valittu ${manifest.selectedCompanies}/${manifest.totalCompaniesInDatabase} yritystä`,
  );
  lines.push(
    `- Dokumentteja: ${documents.length} (${Object.entries(typeCounts)
      .map(([type, count]) => `${DOCUMENT_TYPE_LABELS[type] ?? type}: ${count}`)
      .join(', ') || 'ei yhtään'})`,
  );
  lines.push(`- Virheitä: ${errorCount}`, '');

  for (const result of results) {
    const { company } = result;
    lines.push(
      `## ${result.index}. ${singleLine(company.name)}${company.businessId ? ` (${company.businessId})` : ''} — \`${company.companyId}\``,
    );
    lines.push('');
    if (result.ytjMainBusinessLine) {
      lines.push(`- YTJ-toimiala: ${singleLine(result.ytjMainBusinessLine)}`);
    }
    if (result.ytjWebsite) {
      lines.push(`- YTJ-verkkosivu (tieto): <${result.ytjWebsite}>`);
    }
    if (result.krekDates) {
      const d = result.krekDates;
      const parts: string[] = [];
      if (d.registrationDate) {
        const year = d.registrationYear ? ` (vuosi ${d.registrationYear})` : '';
        parts.push(`rekisteröintipäivä ${d.registrationDate}${year}`);
      }
      if (d.endDate) parts.push(`lakkaamispäivä ${d.endDate}`);
      if (d.latestRegisteredNoticeDate) {
        parts.push(`viimeisin kaupparekisteri-ilmoitus ${d.latestRegisteredNoticeDate}`);
      }
      if (d.lastModifiedDate) parts.push(`tieto päivitetty ${d.lastModifiedDate}`);
      if (parts.length > 0) lines.push(`- PRH KREK -ajankohdat: ${parts.join(', ')}`);
    }
    lines.push(
      `- PRH-tilinpäätökset (XBRL): ${result.prhPeriods.length > 0 ? result.prhPeriods.join(', ') : 'ei saatavilla'}`,
    );
    if (result.documents.length === 0) {
      lines.push('- Dokumentit: ei löytynyt');
    } else {
      lines.push(`- Dokumentit (${result.documents.length}):`);
      for (const doc of result.documents) {
        const label = DOCUMENT_TYPE_LABELS[doc.documentType] ?? doc.documentType;
        const date = doc.publishedDate ? `, ${doc.publishedDate}` : '';
        const note = doc.note ? ` — ${singleLine(doc.note)}` : '';
        lines.push(
          `  - **${label}:** ${singleLine(doc.title)} (${formatBytes(doc.bytes)}${date}) — <${doc.sourceUrl}> — \`${doc.localPath}\`${note}`,
        );
      }
    }
    if (result.rawFiles.length > 0) {
      lines.push(
        `- Raakatiedostot: ${result.rawFiles.map((file) => `\`${file.relativePath}\``).join(', ')}`,
      );
    }
    if (result.notes.length > 0) {
      lines.push(`- Huomiot: ${result.notes.map(singleLine).join(' | ')}`);
    }
    if (result.errors.length > 0) {
      const shown = result.errors.slice(0, 10).map(singleLine).join(' | ');
      const more = result.errors.length > 10 ? ` … (+${result.errors.length - 10})` : '';
      lines.push(`- Virheet: ${shown}${more}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
    while (next < items.length) {
      const current = next;
      next += 1;
      results[current] = await fn(items[current], current);
    }
  });
  await Promise.all(workers);
  return results;
}

async function main(): Promise<void> {
  const config = parseCli(process.argv.slice(2));
  if (config.help) {
    printHelp();
    return;
  }
  const startedAt = new Date().toISOString();
  const { companies, source } = await loadCompanies({
    table: config.table,
    file: config.companiesFile,
  });
  if (companies.length === 0) throw new Error('Yrityksiä ei löytynyt tietokannasta.');
  const sorted = sortCompanies(companies, config.sort);
  const total = sorted.length;
  if (config.begin >= total) {
    throw new Error(`Aloitusindeksi ${config.begin} on suurempi kuin yritysten määrä ${total}.`);
  }
  const end = Math.min(config.end, total);
  const selected = sorted.slice(config.begin, end);
  if (selected.length === 0) throw new Error('Indeksiväli ei sisällä yhtään yritystä.');

  console.log(`Lähde: ${source}`);
  console.log(`Yrityksiä yhteensä: ${total}, järjestys: ${config.sort}`);
  console.log(`Valittu indeksiväli [${config.begin}, ${end}) = ${selected.length} yritystä:`);
  selected.forEach((company, idx) => {
    console.log(
      `  ${config.begin + idx}. ${company.name}${company.businessId ? ` (${company.businessId})` : ''} [${company.companyId}]`,
    );
  });
  if (config.dryRun) console.log('Tila: dry-run (dokumentteja ei kirjoiteta levylle)');
  console.log('Lähteet: PRH/YTJ-perustiedot, PRH XBRL -tilinpäätökset ja PRH KREK -ajankohdat');
  console.log(`Tuloshakemisto: ${config.outDir}`);

  await mkdir(config.outDir, { recursive: true });

  const results = await mapWithConcurrency(selected, config.concurrency, async (company, i) => {
    const index = config.begin + i;
    const discovery = await collectCompanyDocuments(company);
    const usedNames = new Set<string>();
    const documents: CollectedDocument[] = [];
    for (const candidate of discovery.candidates) {
      documents.push(
        await writeCandidateDocument({
          outDir: config.outDir,
          company,
          doc: candidate,
          usedNames,
          dryRun: config.dryRun,
        }),
      );
    }
    const rawFiles: CollectedRawFile[] = [];
    for (const raw of discovery.rawFiles) {
      const bytes =
        typeof raw.content === 'string'
          ? Buffer.byteLength(raw.content, 'utf8')
          : raw.content.byteLength;
      if (!config.dryRun) {
        const target = path.join(config.outDir, raw.relativePath);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, raw.content);
      }
      rawFiles.push({ relativePath: raw.relativePath, bytes });
    }
    const result: CompanyCollectionResult = {
      index,
      company,
      ytjMainBusinessLine: discovery.ytjMainBusinessLine,
      ytjWebsite: discovery.ytjWebsite,
      krekDates: discovery.krekDates,
      prhPeriods: discovery.prhPeriods,
      documents,
      rawFiles,
      errors: discovery.errors,
      notes: discovery.notes,
    };
    console.log(
      `[${index}] ${company.name} — PRH-tilikausia: ${discovery.prhPeriods.length} — KREK-vuosi: ${discovery.krekDates?.registrationYear ?? '–'} — dokumentit: ${documents.length}${result.errors.length ? ` — virheitä ${result.errors.length}` : ''}`,
    );
    return result;
  });

  const finishedAt = new Date().toISOString();
  const manifest: RunManifest = {
    startedAt,
    finishedAt,
    begin: config.begin,
    end,
    sort: config.sort,
    totalCompaniesInDatabase: total,
    selectedCompanies: selected.length,
    outputDir: config.outDir,
    results,
  };
  await writeFile(
    path.join(config.outDir, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
    'utf8',
  );
  await writeFile(
    path.join(config.outDir, 'companies.json'),
    JSON.stringify(
      {
        generatedAt: finishedAt,
        source,
        sort: config.sort,
        begin: config.begin,
        end,
        totalCompaniesInDatabase: total,
        companies: selected,
      },
      null,
      2,
    ),
    'utf8',
  );
  const report = buildReport(manifest, source);
  await writeFile(path.join(config.outDir, 'report.md'), report, 'utf8');

  const totalDocs = results.reduce((sum, result) => sum + result.documents.length, 0);
  const totalErrors = results.reduce((sum, result) => sum + result.errors.length, 0);
  console.log('');
  console.log(`Valmis: ${results.length} yritystä, ${totalDocs} dokumenttia, ${totalErrors} virhettä.`);
  console.log(`Raportti: ${path.join(config.outDir, 'report.md')}`);
  console.log(`Manifesti: ${path.join(config.outDir, 'manifest.json')}`);
}

main().catch((error) => {
  console.error('Keräys epäonnistui:', error);
  process.exit(1);
});
