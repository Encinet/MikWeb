import { onTestFinished, test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { CHAT_SIGNING_KEY_BYTES } from '@/modules/chat/lib/connection/chat-opening';
import {
  ChatTransport,
  type ChatTransportFailure,
  UnsupportedChatTransport,
} from '@/modules/chat/lib/connection/chat-transport';

const pin = Buffer.alloc(CHAT_SIGNING_KEY_BYTES).toString('base64url');

test('a required WASM stream must compile before admission and can be retried', async () => {
  const fetchAsset = globalThis.fetch;
  const firstResponse = Promise.withResolvers<Response>();
  const requested = Promise.withResolvers<void>();
  let requests = 0;
  vi.stubGlobal('fetch', (url: URL, options: RequestInit) => {
    assert.ok(url.pathname.endsWith('/chat-pqc.wasm'));
    assert.equal(options.credentials, 'omit');
    requests++;
    requested.resolve();
    return requests === 1 ? firstResponse.promise : fetchAsset(url, options);
  });

  let admissions = 0;
  const denied = { ok: false as const, error: 'rate_limited', status: 429 };
  const connect = () => {
    const failed = Promise.withResolvers<ChatTransportFailure>();
    const transport = new ChatTransport(async () => {
      admissions++;
      return denied;
    }, pin);
    transport.onerror = failed.resolve;
    return failed.promise;
  };

  const concurrent = Promise.all([connect(), connect()]);
  await requested.promise;
  assert.equal(admissions, 0);
  firstResponse.resolve(
    new Response('invalid module', { headers: { 'Content-Type': 'application/wasm' } }),
  );
  assert.deepEqual(await concurrent, ['chat_wasm_compile', 'chat_wasm_compile']);
  assert.equal(admissions, 0);
  assert.equal(requests, 1);

  assert.deepEqual(await Promise.all([connect(), connect()]), [denied, denied]);
  assert.deepEqual(await connect(), denied);
  assert.equal(admissions, 3);
  assert.equal(requests, 2);
});

test('a browser without streaming WebAssembly cannot start a chat transport', () => {
  const original = Object.getOwnPropertyDescriptor(WebAssembly, 'instantiateStreaming')!;
  Object.defineProperty(WebAssembly, 'instantiateStreaming', { ...original, value: undefined });
  onTestFinished(() => {
    Object.defineProperty(WebAssembly, 'instantiateStreaming', original);
  });
  assert.throws(
    () => new ChatTransport(async () => assert.fail('unexpected admission'), pin),
    UnsupportedChatTransport,
  );
});
