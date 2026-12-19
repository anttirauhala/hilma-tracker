import { describe, expect, it, vi } from 'vitest';
import { HilmaApiError, HilmaClient } from '../src/hilma/client';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('HilmaClient', () => {
  it('sends the search request with the subscription key and body', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ '@odata.count': 1, value: [{ noticeId: 123 }] }),
    );
    const client = new HilmaClient({ apiKey: 'test-key', fetchImpl: fetchMock as unknown as typeof fetch });
    const result = await client.searchNotices({
      filter: "mainType eq 'ContractAwardNotices'",
      top: 5,
    });

    expect(result['@odata.count']).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://api.hankintailmoitukset.fi/avp/eformnotices/docs/search');
    expect(init?.method).toBe('POST');
    const headers = init?.headers as Record<string, string>;
    expect(headers['Ocp-Apim-Subscription-Key']).toBe('test-key');
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      search: '*',
      filter: "mainType eq 'ContractAwardNotices'",
      top: 5,
      count: true,
    });
  });

  it('retries on 429 and respects Retry-After', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
      calls += 1;
      if (calls === 1) return jsonResponse({ message: 'rate limited' }, 429, { 'retry-after': '0' });
      return jsonResponse({ value: [] });
    });
    const sleep = vi.fn(async (_ms: number) => {});
    const client = new HilmaClient({
      apiKey: 'key',
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep,
    });
    const result = await client.searchNotices();
    expect(result.value).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(0);
  });

  it('throws immediately on 401 without retrying', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ message: 'denied' }, 401),
    );
    const client = new HilmaClient({
      apiKey: 'bad',
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
    });
    await expect(client.searchNotices()).rejects.toBeInstanceOf(HilmaApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('decodes base64 eForm XML', async () => {
    const xml = '<ContractAwardNotice/>';
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ id: 42, eForm: Buffer.from(xml, 'utf8').toString('base64') }),
    );
    const client = new HilmaClient({ apiKey: 'key', fetchImpl: fetchMock as unknown as typeof fetch });
    const result = await client.getNoticeXml(42);
    expect(result.xml).toBe(xml);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      'https://api.hankintailmoitukset.fi/avp-eforms/external-read/v1/notice/42',
    );
  });

  it('searchAll paginates until the page is not full', async () => {
    const pages = [
      { '@odata.count': 3, value: [{ noticeId: 1 }, { noticeId: 2 }] },
      { '@odata.count': 3, value: [{ noticeId: 3 }] },
    ];
    let index = 0;
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse(pages[index++]),
    );
    const client = new HilmaClient({ apiKey: 'key', fetchImpl: fetchMock as unknown as typeof fetch });
    const result = await client.searchAll({}, { pageSize: 2 });
    expect(result).toMatchObject({ total: 3, scanned: 3, pages: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
