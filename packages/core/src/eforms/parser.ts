import { XMLParser } from 'fast-xml-parser';
import { deriveCompanyIdentity, toIsoDate } from '../companies';
import { primaryItCategory } from '../config/watchlist';
import type {
  AwardContractInfo,
  AwardRecord,
  LocalizedText,
  Money,
  ParsedLot,
  ParsedNotice,
  PartyRef,
} from '../types';
import {
  asArray,
  asRecord,
  getAttr,
  idsWithScheme,
  localizedText,
  parseMoney,
  parsePartyNames,
  pickLocalized,
  textValue,
  type XmlRecord,
} from './xml';

export const PARSER_VERSION = '1.4.0';
export const NOTICE_SOURCE_BASE_URL = 'https://www.hankintailmoitukset.fi';

const NOTICE_TYPE_PREFIX = /^\s*(?:JÄLKI[-\s]?ILMOITUS|Jälki[-\s]?ilmoitus)\s*[:\-–]?\s*/i;

/** Normalises a notice title and strips common notice-type prefixes like "JÄLKI-ILMOITUS ". */
export function cleanNoticeTitle(title: string | undefined): string | undefined {
  if (!title) return undefined;
  const normalized = title.replace(/\s+/g, ' ').trim();
  const cleaned = normalized.replace(NOTICE_TYPE_PREFIX, '').trim();
  return cleaned || normalized;
}

export interface NoticeSourceUrlInput {
  /** Hilma numeric notice id (primary key). */
  noticeId?: string | number;
  /** Hilma numeric procedure id from the search index. */
  procedureId?: string | number;
  /** eForms notice UUID, used only for the search fallback. */
  eFormsId?: string | number;
}

/**
 * Builds the public Hilma UI link for an eForms notice.
 * Verified Dec 2026: https://www.hankintailmoitukset.fi/fi/public/procedure/{procedureId}/enotice/{noticeId}
 * The site has no /fi/notice/<eFormsId> route (it renders its 404 page), so both
 * the numeric procedureId and noticeId are required for a working link.
 */
export function buildNoticeSourceUrl(input: NoticeSourceUrlInput): string {
  const noticeId = input.noticeId != null ? String(input.noticeId).trim() : '';
  const procedureId = input.procedureId != null ? String(input.procedureId).trim() : '';
  if (noticeId && procedureId) {
    return (
      `${NOTICE_SOURCE_BASE_URL}/fi/public/procedure/${encodeURIComponent(procedureId)}` +
      `/enotice/${encodeURIComponent(noticeId)}`
    );
  }
  const fallbackTerm = input.eFormsId != null ? String(input.eFormsId) : noticeId;
  return `${NOTICE_SOURCE_BASE_URL}/fi/search?q=${encodeURIComponent(fallbackTerm)}`;
}

export interface ParseEFormsOptions {
  /** Hilma numeric notice id (used as our primary key). */
  noticeId: string;
  /** Hilma eForms id (UUID, same as noticeNumber in XML). */
  eFormsId?: string;
  /** Hilma numeric procedure id from the search index (used in public URLs). */
  procedureId?: string;
  /** Fallback publication date from the search index (YYYY-MM-DD). */
  publicationDate?: string;
  /** Fallback title from the search index. */
  searchTitle?: string;
  sourceUrl?: string;
  parsedAt?: string;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
});

interface OrgInfo {
  orgId: string;
  name?: string;
  names?: LocalizedText;
  businessId?: string;
  normalizedBusinessId?: string;
  country?: string;
  companyId: string;
}

function partyRefFromOrg(org: OrgInfo, role?: PartyRef['role']): PartyRef {
  return {
    orgId: org.orgId,
    name: org.name,
    businessId: org.businessId,
    normalizedBusinessId: org.normalizedBusinessId,
    country: org.country,
    role,
  };
}

function findRoot(document: XmlRecord): { rootName: string; root: XmlRecord } | undefined {
  for (const [key, value] of Object.entries(document)) {
    const record = asRecord(value);
    if (!record) continue;
    if ('UBLExtensions' in record || 'ContractFolderID' in record || 'IssueDate' in record) {
      return { rootName: key, root: record };
    }
  }
  return undefined;
}

function findNestedEformsExtension(node: XmlRecord | undefined): XmlRecord | undefined {
  if (!node) return undefined;
  for (const extension of asArray(node.UBLExtensions)) {
    const extRecord = asRecord(extension);
    if (!extRecord) continue;
    for (const ublExtension of asArray(extRecord.UBLExtension)) {
      const content = asRecord(asRecord(ublExtension)?.ExtensionContent);
      const eformsExtension = asRecord(content?.EformsExtension);
      if (eformsExtension) return eformsExtension;
    }
  }
  return undefined;
}

function findEformsExtension(root: XmlRecord): XmlRecord | undefined {
  return findNestedEformsExtension(root);
}

function extractBusinessId(node: XmlRecord): string | undefined {
  for (const legal of asArray(node.PartyLegalEntity)) {
    const legalRecord = asRecord(legal);
    if (!legalRecord) continue;
    for (const companyIdNode of asArray(legalRecord.CompanyID)) {
      const value = textValue(companyIdNode);
      if (value) return value;
    }
  }
  return undefined;
}

function extractCountry(node: XmlRecord): string | undefined {
  for (const address of asArray(node.PostalAddress)) {
    const addressRecord = asRecord(address);
    const country = asRecord(addressRecord?.Country);
    const code = textValue(country?.IdentificationCode);
    if (code) return code;
  }
  return undefined;
}

function parseOrganizations(eformsExtension: XmlRecord | undefined): Map<string, OrgInfo> {
  const orgs = new Map<string, OrgInfo>();
  const organizationsNode = asRecord(eformsExtension?.Organizations);
  if (!organizationsNode) return orgs;

  for (const orgNode of asArray(organizationsNode.Organization)) {
    const orgRecord = asRecord(orgNode);
    if (!orgRecord) continue;
    for (const companyNode of asArray(orgRecord.Company)) {
      const company = asRecord(companyNode);
      if (!company) continue;
      const ids = idsWithScheme(company.PartyIdentification);
      const primaryId = ids.find((id) => id.scheme === 'organization' || /^ORG-/i.test(id.value)) ?? ids[0];
      const names = parsePartyNames(company.PartyName);
      const name = pickLocalized(names);
      const businessId = extractBusinessId(company);
      const country = extractCountry(company);
      const identity = deriveCompanyIdentity({ name, businessId, fallbackId: primaryId?.value });
      const orgId = primaryId?.value ?? identity.companyId;
      const info: OrgInfo = {
        orgId,
        name,
        names,
        businessId,
        normalizedBusinessId: identity.normalizedBusinessId,
        country,
        companyId: identity.companyId,
      };
      orgs.set(orgId, info);
      if (primaryId && primaryId.value !== orgId) orgs.set(primaryId.value, info);
    }
  }
  return orgs;
}

function parseBuyer(root: XmlRecord, orgs: Map<string, OrgInfo>): PartyRef | undefined {
  for (const contractingPartyNode of asArray(root.ContractingParty)) {
    const contractingParty = asRecord(contractingPartyNode);
    if (!contractingParty) continue;

    for (const partyNode of asArray(contractingParty.Party)) {
      const party = asRecord(partyNode);
      if (!party) continue;
      const ids = idsWithScheme(party.PartyIdentification);
      for (const id of ids) {
        const org = orgs.get(id.value);
        if (org) return partyRefFromOrg(org);
      }
      const names = parsePartyNames(party.PartyName);
      const name = pickLocalized(names);
      if (name) {
        const businessId = extractBusinessId(party);
        const identity = deriveCompanyIdentity({ name, businessId, fallbackId: ids[0]?.value });
        return {
          orgId: ids[0]?.value,
          name,
          businessId,
          normalizedBusinessId: identity.normalizedBusinessId,
          country: extractCountry(party),
        };
      }
    }

    // Some documents put PartyIdentification directly under ContractingParty.
    for (const id of idsWithScheme(contractingParty.PartyIdentification)) {
      const org = orgs.get(id.value);
      if (org) return partyRefFromOrg(org);
    }
  }
  return undefined;
}

function cpvFromClassification(value: unknown): string | undefined {
  for (const node of asArray(value)) {
    const record = asRecord(node);
    if (!record) continue;
    const listName = getAttr(record.ItemClassificationCode, 'listName');
    if (listName && listName.toLowerCase() !== 'cpv') continue;
    const code = textValue(record.ItemClassificationCode);
    if (code) return code;
  }
  return undefined;
}

function parseLots(root: XmlRecord): Map<string, ParsedLot> {
  const lots = new Map<string, ParsedLot>();
  for (const lotNode of asArray(root.ProcurementProjectLot)) {
    const lotRecord = asRecord(lotNode);
    if (!lotRecord) continue;
    const idEntries: { value: string; scheme?: string }[] = [];
    for (const node of asArray(lotRecord.ID)) {
      const value = textValue(node);
      if (value) idEntries.push({ value, scheme: getAttr(node, 'schemeName') });
    }
    const lotIdEntry =
      idEntries.find((entry) => entry.scheme?.toLowerCase() === 'lot') ??
      idEntries.find((entry) => !entry.scheme) ??
      idEntries[0];
    if (!lotIdEntry) continue;
    if (lotIdEntry.scheme && lotIdEntry.scheme.toLowerCase() !== 'lot') continue;

    const project = asRecord(lotRecord.ProcurementProject) ?? {};
    const titles = localizedText(project.Name);
    const description = pickLocalized(localizedText(project.Description));
    const cpvCodes: string[] = [];
    const mainCpv = cpvFromClassification(project.MainCommodityClassification);
    if (mainCpv) cpvCodes.push(mainCpv);
    for (const additional of asArray(project.AdditionalCommodityClassification)) {
      const code = cpvFromClassification(additional);
      if (code) cpvCodes.push(code);
    }
    const nuts: string[] = [];
    for (const location of asArray(project.RealizedLocation)) {
      const address = asRecord(asRecord(location)?.Address);
      const code = textValue(address?.CountrySubentityCode) ?? textValue(address?.Region);
      if (code) nuts.push(code);
    }
    const frameworkValue = positiveMoney(
      findNestedEformsExtension(asRecord(project.RequestedTenderTotal))?.FrameworkMaximumAmount,
    );
    const lot: ParsedLot = {
      lotId: lotIdEntry.value,
      title: pickLocalized(titles),
      titles,
      description,
      cpvCodes: Array.from(new Set(cpvCodes)),
      procurementType: textValue(project.ProcurementTypeCode),
    };
    if (mainCpv) lot.mainCpv = mainCpv;
    if (nuts.length > 0) lot.nuts = Array.from(new Set(nuts));
    if (frameworkValue) lot.frameworkValue = frameworkValue;
    lots.set(lotIdEntry.value, lot);
  }
  return lots;
}

function firstRefId(value: unknown): string | undefined {
  for (const node of asArray(value)) {
    const record = asRecord(node);
    const id = record ? textValue(record.ID) : undefined;
    if (id) return id;
  }
  return undefined;
}

function allRefIds(value: unknown): string[] {
  const ids: string[] = [];
  for (const node of asArray(value)) {
    const record = asRecord(node);
    const id = record ? textValue(record.ID) : undefined;
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function indexById(nodes: unknown[]): Map<string, XmlRecord> {
  const map = new Map<string, XmlRecord>();
  for (const node of nodes) {
    const record = asRecord(node);
    if (!record) continue;
    const id = textValue(record.ID);
    if (id) map.set(id, record);
  }
  return map;
}

function positiveMoney(value: unknown): Money | undefined {
  const money = parseMoney(value);
  return money && money.amount > 0 ? money : undefined;
}

/**
 * National extension (NationalExtension/NoticeResult/SettledContracts) carries
 * the national "contract value" (ContractValueAmount) keyed by contract ID.
 * Many Finnish award notices omit the eForms winning tender value (BT-720) but
 * publish this value instead, so it is used as a fallback for `value`.
 */
function parseNationalContractValues(root: XmlRecord): Map<string, Money> {
  const values = new Map<string, Money>();
  const nationalNoticeResult = asRecord(asRecord(root.NationalExtension)?.NoticeResult);
  const settledContracts = asArray(
    asRecord(nationalNoticeResult?.SettledContracts)?.SettledContract,
  );
  for (const node of settledContracts) {
    const record = asRecord(node);
    if (!record) continue;
    const id = textValue(record.ID);
    const amount = positiveMoney(record.ContractValueAmount);
    if (id && amount) values.set(id, amount);
  }
  return values;
}

function parseContractInfo(
  contract: XmlRecord | undefined,
  fallbackId: string | undefined,
): AwardContractInfo | undefined {
  if (!contract) return fallbackId ? { id: fallbackId } : undefined;
  const info: AwardContractInfo = {};
  const id = textValue(contract.ID) ?? fallbackId;
  if (id) info.id = id;
  const referenceId = textValue(asRecord(contract.ContractReference)?.ID);
  if (referenceId) info.referenceId = referenceId;
  const title = pickLocalized(localizedText(contract.Title));
  if (title) info.title = title;
  const uri = textValue(contract.URI);
  if (uri) info.uri = uri;
  const framework = textValue(contract.ContractFrameworkIndicator);
  if (framework !== undefined) info.framework = framework.toLowerCase() === 'true';
  info.awardDate = toIsoDate(textValue(contract.AwardDate));
  info.conclusionDate = toIsoDate(textValue(contract.IssueDate));
  return info;
}

export function parseEFormsNotice(xml: string, options: ParseEFormsOptions): ParsedNotice {
  const parsedAt = options.parsedAt ?? new Date().toISOString();
  const warnings: string[] = [];

  let document: XmlRecord;
  try {
    document = xmlParser.parse(xml) as XmlRecord;
  } catch (error) {
    throw new Error(
      `eForms XML:n parsinta epäonnistui: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  const found = findRoot(document);
  if (!found) throw new Error('XML ei näytä eForms-ilmoitukselta (juurielementtiä ei löytynyt).');
  const root = found.root;

  const eformsExtension = findEformsExtension(root);
  const orgs = parseOrganizations(eformsExtension);
  const buyer = parseBuyer(root, orgs);
  const lots = parseLots(root);

  const issueDate = toIsoDate(textValue(root.IssueDate));
  const noticeNumber = textValue(root.ID);
  const noticeType = textValue(root.NoticeTypeCode);
  const version = textValue(root.VersionID);

  const firstLot = Array.from(lots.values())[0];
  const titles = firstLot?.titles;
  const rootProject = asRecord(root.ProcurementProject);
  const rootNoticeTitle = pickLocalized(localizedText(rootProject?.Name));
  const title =
    cleanNoticeTitle(rootNoticeTitle) ??
    cleanNoticeTitle(options.searchTitle) ??
    firstLot?.title;
  const effectiveEFormsId = options.eFormsId ?? noticeNumber;
  const sourceUrl =
    options.sourceUrl ??
    buildNoticeSourceUrl({
      noticeId: options.noticeId,
      procedureId: options.procedureId,
      eFormsId: effectiveEFormsId,
    });

  const noticeResult = asRecord(eformsExtension?.NoticeResult);
  const noticeTotalValue = parseMoney(noticeResult?.TotalAmount);
  const awards: AwardRecord[] = [];
  const seenAwardKeys = new Set<string>();

  if (!eformsExtension || !noticeResult) {
    warnings.push('EformsExtension/NoticeResult-osiota ei löytynyt; voittotietoja ei voitu lukea.');
  } else {
    const lotResults = asArray(noticeResult.LotResult);
    const lotTenders = indexById(asArray(noticeResult.LotTender));
    const tenderingParties = indexById(asArray(noticeResult.TenderingParty));
    const settledContracts = indexById(asArray(noticeResult.SettledContract));
    const nationalContractValues = parseNationalContractValues(root);
    // BT-271 (framework agreement maximum value) lives in the root procurement
    // project's RequestedTenderTotal eForms extension; the NoticeResult total is
    // only a fallback (it can differ from what Hilma shows as BT-271).
    const rootRequestedTenderTotal = asRecord(asRecord(root.ProcurementProject)?.RequestedTenderTotal);
    const noticeFrameworkValue =
      positiveMoney(findNestedEformsExtension(rootRequestedTenderTotal)?.FrameworkMaximumAmount) ??
      positiveMoney(noticeResult.OverallMaximumFrameworkContractsAmount) ??
      positiveMoney(noticeResult.OverallApproximateFrameworkContractsAmount);

    for (const lotResultNode of lotResults) {
      const lotResult = asRecord(lotResultNode);
      if (!lotResult) continue;
      const lotResultId = textValue(lotResult.ID) ?? `RES-${awards.length + 1}`;
      const resultCode = textValue(lotResult.TenderResultCode);
      if (resultCode && resultCode.toLowerCase() !== 'selec-w') continue;

      const lotId = firstRefId(lotResult.TenderLot) ?? '';
      const lot = lotId ? lots.get(lotId) : undefined;
      const tenderIds = allRefIds(lotResult.LotTender);
      if (tenderIds.length === 0) {
        warnings.push(`LotResult ${lotResultId}: voittavaa tarjousta (LotTender) ei löytynyt.`);
        continue;
      }

      const contractRefIds = allRefIds(lotResult.SettledContract);
      const contractRecord = contractRefIds
        .map((id) => settledContracts.get(id))
        .find((record): record is XmlRecord => !!record);
      const contractInfo = parseContractInfo(contractRecord, contractRefIds[0]);
      const contractValue =
        (contractInfo?.id ? nationalContractValues.get(contractInfo.id) : undefined) ??
        (contractRefIds[0] ? nationalContractValues.get(contractRefIds[0]) : undefined);
      const frameworkValues = asRecord(lotResult.FrameworkAgreementValues);
      const lotFrameworkValue = frameworkValues
        ? (positiveMoney(frameworkValues.MaximumValueAmount) ??
          positiveMoney(frameworkValues.ReestimatedValueAmount))
        : lot?.frameworkValue;

      for (const tenderId of tenderIds) {
        const tender = lotTenders.get(tenderId);
        if (!tender) {
          warnings.push(`LotResult ${lotResultId}: LotTender ${tenderId} puuttuu.`);
          continue;
        }
        const partyId = firstRefId(tender.TenderingParty);
        const tenderParty = partyId ? tenderingParties.get(partyId) : undefined;
        if (!tenderParty) {
          warnings.push(`LotResult ${lotResultId}: TenderingParty ${partyId ?? '(puuttuu)'} puuttuu.`);
          continue;
        }

        const tendererEntries: { orgId: string; lead: boolean }[] = [];
        for (const tendererNode of asArray(tenderParty.Tenderer)) {
          const tenderer = asRecord(tendererNode);
          if (!tenderer) continue;
          const orgId = textValue(tenderer.ID);
          if (!orgId) continue;
          tendererEntries.push({
            orgId,
            lead: (textValue(tenderer.GroupLeadIndicator) ?? '').toLowerCase() === 'true',
          });
        }
        if (tendererEntries.length === 0) {
          warnings.push(`LotResult ${lotResultId}: tendering partylla ei ole Tenderer-viittauksia.`);
          continue;
        }

        // PayableAmount = 0 with ValueKnownIndicator=false means "value not known" (e.g. framework notices).
        const tenderValue = positiveMoney(asRecord(tender.LegalMonetaryTotal)?.PayableAmount);
        const partyName = pickLocalized(parsePartyNames(tenderParty.Name));

        const resolved = tendererEntries.map((entry) => {
          const role: 'lead' | 'member' = entry.lead || tendererEntries.length === 1 ? 'lead' : 'member';
          const org = orgs.get(entry.orgId);
          if (org) return { org, party: partyRefFromOrg(org, role) };
          warnings.push(`Organisaatiota ${entry.orgId} ei löytynyt Organizations-osiosta.`);
          const identity = deriveCompanyIdentity({ name: partyName, fallbackId: entry.orgId });
          const fallbackOrg: OrgInfo = {
            orgId: entry.orgId,
            name: partyName,
            companyId: identity.companyId,
          };
          return { org: fallbackOrg, party: partyRefFromOrg(fallbackOrg, role) };
        });
        const coWinners = resolved.map((entry) => ({ ...entry.party }));

        for (const entry of resolved) {
          const awardKey = `${lotResultId}#${entry.org.orgId}`;
          if (seenAwardKeys.has(awardKey)) continue;
          seenAwardKeys.add(awardKey);
          const cpvCodes = lot?.cpvCodes ?? [];

          awards.push({
            noticeId: options.noticeId,
            awardKey,
            eFormsId: effectiveEFormsId,
            procedureId: options.procedureId,
            noticeNumber,
            noticeType,
            publicationDate: issueDate ?? options.publicationDate,
            awardDate: contractInfo?.awardDate,
            lotId: lotId || lot?.lotId || '',
            lotResultId,
            noticeTitle: title,
            lotTitle: lot?.title,
            lotDescription: lot?.description,
            cpvCodes,
            cpvCategory: primaryItCategory(lot?.mainCpv ? [lot.mainCpv] : cpvCodes),
            buyer,
            companyId: entry.org.companyId,
            company: { ...entry.party, companyId: entry.org.companyId },
            coWinners,
            value: tenderValue ?? contractValue,
            noticeTotalValue,
            frameworkValue: lotFrameworkValue,
            noticeFrameworkValue,
            contract: contractInfo,
            sourceUrl,
            parserVersion: PARSER_VERSION,
            parsedAt,
          });
        }
      }
    }
  }

  return {
    noticeId: options.noticeId,
    eFormsId: effectiveEFormsId,
    procedureId: options.procedureId,
    noticeNumber,
    noticeType,
    version,
    issueDate,
    title,
    titles,
    buyer,
    lots: Array.from(lots.values()),
    awards,
    warnings,
    parserVersion: PARSER_VERSION,
  };
}



