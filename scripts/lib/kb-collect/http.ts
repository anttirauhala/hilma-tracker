import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Local, read-only document collector helpers for company knowledge base experiments.
 * The user agent identifies the collector; requests are throttled per host.
 */
export const COLLECTOR_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 HilmaTrackerKbCollector/0.1';

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TEXT_BYTES = 2_000_000;
const HOST_MIN_INTERVAL_MS = 350;
const hostLastRequest = new Map<string, number>();

async function waitForHost(url: string): Promise<void> {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return;
  }
  const last = hostLastRequest.get(host);
  if (last !== undefined) {
    const wait = HOST_MIN_INTERVAL_MS - (Date.now() - last);
    if (wait > 0) await sleep(wait);
  }
  hostLastRequest.set(host, Date.now());
}

export interface FetchResult {
  status: number;
  finalUrl: string;
  contentType: string;
  body: Buffer;
}

export interface FetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  accept?: string;
  retries?: number;
}

async function readBodyCapped(response: Response, maxBytes: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Vastauksen koko ylittää rajan ${maxBytes} tavua`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
}

export async function fetchBuffer(url: string, options: FetchOptions = {}): Promise<FetchResult> {
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBytes = MAX_TEXT_BYTES,
    accept = '*/*',
    retries = 2,
  } = options;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      await waitForHost(url);
      const response = await fetch(url, {
        redirect: 'follow',
        headers: {
          'user-agent': COLLECTOR_USER_AGENT,
          accept,
          'accept-language': 'fi-FI,fi;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const declaredLength = Number(response.headers.get('content-length') ?? '0');
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        throw new Error(`Vastauksen koko ${declaredLength} ylittää rajan ${maxBytes} tavua`);
      }
      const body = await readBodyCapped(response, maxBytes);
      if ((response.status === 429 || response.status >= 500) && attempt < retries) {
        await sleep(600 * 2 ** attempt);
        continue;
      }
      return {
        status: response.status,
        finalUrl: response.url || url,
        contentType: response.headers.get('content-type') ?? '',
        body,
      };
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await sleep(600 * 2 ** attempt);
        continue;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function fetchText(
  url: string,
  options: FetchOptions = {},
): Promise<FetchResult & { text: string }> {
  const result = await fetchBuffer(url, options);
  return { ...result, text: decodeBody(result.body, result.contentType) };
}

export function decodeBody(body: Buffer, contentType: string): string {
  const charsetMatch = /charset=([^;]+)/i.exec(contentType);
  const charset = charsetMatch?.[1]?.trim().replace(/["']/g, '').toLowerCase() ?? 'utf-8';
  try {
    return new TextDecoder(charset === 'utf8' ? 'utf-8' : charset).decode(body);
  } catch {
    return body.toString('utf8');
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  auml: 'ä',
  ouml: 'ö',
  aring: 'å',
  Auml: 'Ä',
  Ouml: 'Ö',
  Aring: 'Å',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  euro: '€',
  laquo: '«',
  raquo: '»',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
};

function codePointToString(codePoint: number): string {
  if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return '';
  try {
    return String.fromCodePoint(codePoint);
  } catch {
    return '';
  }
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) =>
      codePointToString(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_match, dec: string) => codePointToString(Number.parseInt(dec, 10)))
    .replace(/&([a-zA-Z]+);/g, (match, name: string) => NAMED_ENTITIES[name] ?? match);
}

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function stripHtml(html: string): string {
  const withoutBlocks = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ');
  return collapseWhitespace(decodeHtmlEntities(withoutBlocks.replace(/<[^>]+>/g, ' ')));
}

export function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(raw)) !== null) {
    const key = (match[1] ?? '').toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    if (key) attrs[key] = decodeHtmlEntities(value);
  }
  return attrs;
}

export function extractTitle(html: string): string | undefined {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? stripHtml(titleMatch[1] ?? '') : '';
  if (title) return title;
  return extractMeta(html, ['og:title', 'twitter:title']);
}

export function extractMeta(html: string, names: string[]): string | undefined {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  const metaRegex = /<meta\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRegex.exec(html)) !== null) {
    const attrs = parseAttributes(match[1] ?? '');
    const key = (attrs.property ?? attrs.name ?? '').toLowerCase();
    if (wanted.has(key) && attrs.content) return attrs.content.trim();
  }
  return undefined;
}

export function resolveUrl(href: string, baseUrl: string): string | undefined {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#')) return undefined;
  if (/^(javascript|mailto|tel|data):/i.test(trimmed)) return undefined;
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return undefined;
    resolved.hash = '';
    return resolved.toString();
  } catch {
    return undefined;
  }
}

export interface PageLink {
  url: string;
  text: string;
}

export function extractLinks(html: string, baseUrl: string): PageLink[] {
  const links: PageLink[] = [];
  const seen = new Set<string>();
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    const attrs = parseAttributes(match[1] ?? '');
    const href = attrs.href;
    if (!href) continue;
    const url = resolveUrl(href, baseUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    links.push({ url, text: stripHtml(match[2] ?? '') });
  }
  return links;
}

export function extractFeedLinks(html: string, baseUrl: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const linkRegex = /<link\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(html)) !== null) {
    const attrs = parseAttributes(match[1] ?? '');
    const href = attrs.href;
    if (!href) continue;
    const rel = (attrs.rel ?? '').toLowerCase();
    const type = (attrs.type ?? '').toLowerCase();
    const isAlternateFeed =
      rel.includes('alternate') && (type.includes('rss') || type.includes('atom'));
    const looksLikeFeed = /(rss|atom|feed)/i.test(href);
    if (!isAlternateFeed && !looksLikeFeed) continue;
    const url = resolveUrl(href, baseUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
  return urls;
}

export function extractMainContent(html: string): string {
  const articleRegex = /<article\b[^>]*>([\s\S]*?)<\/article>/gi;
  let bestArticle = '';
  let match: RegExpExecArray | null;
  while ((match = articleRegex.exec(html)) !== null) {
    const candidate = match[1] ?? '';
    if (candidate.length > bestArticle.length) bestArticle = candidate;
  }
  if (bestArticle && stripHtml(bestArticle).length >= 200) return bestArticle;
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  if (main?.[1] && stripHtml(main[1]).length >= 200) return main[1];
  return html;
}

/** Removes navigation, header, footer and other page chrome but keeps all main content sections. */
export function stripPageChrome(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, ' ');
}

export function htmlToMarkdown(html: string, baseUrl: string, maxLength = 120_000): string {
  let value = extractMainContent(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|form)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, ' ');

  value = value.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_match, rawAttrs: string, inner: string) => {
    const attrs = parseAttributes(rawAttrs);
    const text = stripHtml(inner);
    const href = attrs.href ? resolveUrl(attrs.href, baseUrl) : undefined;
    if (!text) return ' ';
    if (!href) return ` ${text} `;
    return ` [${text}](${href}) `;
  });

  value = value
    .replace(/<h([1-4])[^>]*>([\s\S]*?)<\/h\1>/gi, (_match, level: string, inner: string) => {
      const text = stripHtml(inner);
      return text ? `\n\n${'#'.repeat(Number(level))} ${text}\n\n` : '\n\n';
    })
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|tr|table|ul|ol|blockquote)>/gi, '\n')
    .replace(/<(p|div|section|article|tr|table|ul|ol|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<t[dh]\b[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ');

  const lines = decodeHtmlEntities(value)
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line, index, array) => line.length > 0 || (index > 0 && array[index - 1].length > 0));

  const markdown = lines.join('\n').trim();
  return markdown.length > maxLength ? `${markdown.slice(0, maxLength)}\n…` : markdown;
}

export function normalizeDate(value?: string | number | null): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const raw = String(value).trim();
  const direct = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (direct) return `${direct[1]}-${direct[2]}-${direct[3]}`;
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return undefined;
  const date = new Date(parsed);
  const year = date.getUTCFullYear();
  if (year < 1990 || year > 2100) return undefined;
  return date.toISOString().slice(0, 10);
}

export function slugify(value: string, maxLength = 80): string {
  const ascii = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const slug = ascii
    .toLowerCase()
    .replace(/&/g, ' ja ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
  return slug || 'dokumentti';
}

export function simpleHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

export function isSameSite(url: string, baseUrl: string): boolean {
  const host = simpleHost(url);
  const base = simpleHost(baseUrl);
  if (!host || !base) return false;
  return host === base || host.endsWith(`.${base}`) || base.endsWith(`.${host}`);
}

export function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

export function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1)}…`;
}
