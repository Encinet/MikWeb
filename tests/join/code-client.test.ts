import { test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { JoinCodeRequestError, requestJoinCode } from '@/modules/join/lib/request-join-code';
import { isJoinCode } from '@/modules/join/model/join-code';

test('join request timeouts cover body consumption and provide a recoverable error', async () => {
  vi.stubGlobal('fetch', async (_url: RequestInfo | URL, options?: RequestInit) => {
    const signal = options?.signal;
    return {
      ok: true,
      json: () =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    } as Response;
  });
  await assert.rejects(
    requestJoinCode('1', 'test-token', {
      signal: new AbortController().signal,
      timeoutMs: 10,
    }),
    (error) => error instanceof JoinCodeRequestError && error.code === 'request_timeout',
  );
});

test('a consumed Cap token is never retried automatically, even after a network failure', async () => {
  let requests = 0;
  vi.stubGlobal('fetch', async () => {
    requests++;
    return Response.json({ error: 'captcha_failed' }, { status: 403 });
  });
  await assert.rejects(
    requestJoinCode('1', 'test-token', { signal: new AbortController().signal }),
    (error) => error instanceof JoinCodeRequestError && error.code === 'captcha_failed',
  );
  assert.equal(requests, 1);
});

test('request time is conservatively subtracted from the QQ acceptance lifetime', async () => {
  let now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('fetch', async () => {
    now += 500;
    return Response.json({
      code: '123456',
      serverTime: 30000,
      expiresAt: 90000,
    });
  });
  const result = await requestJoinCode('1', 'test-token', {
    signal: new AbortController().signal,
  });
  assert.equal(result.deadline - now, 59500);
});

test('a response cannot extend a code beyond the two steps accepted by QQ', () => {
  assert.equal(isJoinCode({ code: '123456', serverTime: 1000, expiresAt: 62000 }), false);
  assert.equal(isJoinCode({ code: '123456', serverTime: 1000, expiresAt: 61000 }), true);
});

test('device sleep during a request cannot preserve an expired code when the monotonic clock pauses', async () => {
  let wallTime = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => wallTime);
  vi.spyOn(performance, 'now').mockReturnValue(1000);
  vi.stubGlobal('fetch', async () => {
    wallTime += 60_000;
    return Response.json({
      code: '123456',
      serverTime: 30000,
      expiresAt: 60000,
    });
  });
  await assert.rejects(
    requestJoinCode('1', 'test-token', { signal: new AbortController().signal }),
    (error) => error instanceof JoinCodeRequestError && error.code === 'code_expired',
  );
});
