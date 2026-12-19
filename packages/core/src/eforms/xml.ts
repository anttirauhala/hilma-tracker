// Small, defensive helpers for reading fast-xml-parser output
// (XMLParser is configured with removeNSPrefix: true, parseTagValue: false).

import type { LocalizedText, Money } from '../types';

export type XmlRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is XmlRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): XmlRecord | undefined {
  return isRecord(value) ? value : undefined;
}

export function asArray<T = unknown>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

export function getAttr(value: unknown, name: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const raw = value[`@_${name}`];
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number') return String(raw);
  return undefined;
}

/** Returns text of a node, handling strings, numbers, arrays and {#text, @attr} objects. */
export function textValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = textValue(item);
      if (text) return text;
    }
    return undefined;
  }
  if (isRecord(value) && '#text' in value) return textValue(value['#text']);
  return undefined;
}

/** Collects language-tagged text nodes into {fi, sv, en, default}. */
export function localizedText(value: unknown): LocalizedText {
  const result: LocalizedText = {};
  for (const node of asArray(value)) {
    const text = textValue(node);
    if (!text) continue;
    const lang = (getAttr(node, 'languageID') ?? getAttr(node, 'languageId') ?? '').toUpperCase();
    if (lang.startsWith('FI')) result.fi ??= text;
    else if (lang.startsWith('SV') || lang.startsWith('SW')) result.sv ??= text;
    else if (lang.startsWith('EN')) result.en ??= text;
    else result.default ??= text;
  }
  return result;
}

export function pickLocalized(
  value: LocalizedText | undefined,
  order: readonly (keyof LocalizedText)[] = ['fi', 'sv', 'en', 'default'],
): string | undefined {
  if (!value) return undefined;
  for (const key of order) {
    const text = value[key];
    if (text) return text;
  }
  return undefined;
}

/** Parses cac:PartyName structures (one or many, each with a localized cbc:Name). */
export function parsePartyNames(partyName: unknown): LocalizedText {
  const nodes: unknown[] = [];
  for (const item of asArray(partyName)) {
    const record = asRecord(item);
    if (record && 'Name' in record) nodes.push(...asArray(record.Name));
    else nodes.push(item);
  }
  return localizedText(nodes);
}

/** Extracts IDs and their schemeName from a cac:PartyIdentification node (or array). */
export function idsWithScheme(value: unknown): { value: string; scheme?: string }[] {
  const result: { value: string; scheme?: string }[] = [];
  for (const pi of asArray(value)) {
    const piRecord = asRecord(pi);
    if (!piRecord) continue;
    for (const idNode of asArray(piRecord.ID)) {
      const text = textValue(idNode);
      if (text) result.push({ value: text, scheme: getAttr(idNode, 'schemeName') });
    }
  }
  return result;
}

/** Parses a monetary amount node like <cbc:PayableAmount currencyID="EUR">1234.50</cbc:PayableAmount>. */
export function parseMoney(value: unknown): Money | undefined {
  for (const node of asArray(value)) {
    const text = textValue(node);
    if (!text) continue;
    const normalized = text.replace(/\s/g, '').replace(',', '.');
    const amount = Number(normalized);
    if (!Number.isFinite(amount)) continue;
    const currency = (getAttr(node, 'currencyID') ?? 'EUR').toUpperCase();
    return { amount, currency };
  }
  return undefined;
}
