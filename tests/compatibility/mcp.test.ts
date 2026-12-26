import { test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { GET, POST } from '@/app/api/mcp/route';

await vi.mock('server-only', () => ({}));
await vi.mock('next/cache', () => ({ cacheLife() {} }));

const endpoint = 'https://example.test/api/mcp';
const version = '2026-07-28';

function post(body: string, headers: Record<string, string> = {}) {
  return POST(
    new Request(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...headers,
      },
      body,
    }),
  );
}

async function request(method: string) {
  const response = await post(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': version,
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
    { 'MCP-Protocol-Version': version, 'Mcp-Method': method },
  );
  assert.equal(response.status, 200);
  return (await response.json()).result;
}

test('MCP discovers the supported protocol and five read-only public tools', async () => {
  const { supportedVersions } = await request('server/discover');
  assert.deepEqual(supportedVersions, [version]);
  const { tools } = await request('tools/list');
  const names = [];
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    names.push(tool.name);
  }
  assert.deepEqual(names.sort(), [
    'get_announcements',
    'get_bans',
    'get_buildings',
    'get_players',
    'search_wiki',
  ]);
});

test('2025 clients can initialize and discover the same tools over stateless HTTP', async () => {
  const protocolVersion = '2025-11-25';
  async function exchange(method: string, params = {}) {
    const response = await post(JSON.stringify({ jsonrpc: '2.0', id: 2, method, params }), {
      'MCP-Protocol-Version': protocolVersion,
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.has('Mcp-Session-Id'), false);
    const data = (await response.text()).split('\n').find((line) => line.startsWith('data: '));
    assert.ok(data);
    const { id, result } = JSON.parse(data.slice(6));
    assert.equal(id, 2);
    return result;
  }
  const initialized = await exchange('initialize', {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  });
  assert.equal(initialized.protocolVersion, protocolVersion);
  const { tools } = await exchange('tools/list');
  assert.deepEqual(tools, (await request('tools/list')).tools);
  assert.equal((await GET(new Request(endpoint))).status, 405);
});

test('MCP rejects non-object bodies and limits bytes before dispatch', async () => {
  for (const body of ['{', 'null', '[]']) {
    const response = await post(body);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'invalid_request' });
  }
  const oversized = await post(JSON.stringify({ text: '界'.repeat(6000) }));
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), { error: 'request_body_too_large' });
});
