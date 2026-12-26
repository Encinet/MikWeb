import { onTestFinished, test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { authRequest } from '@/modules/auth/lib/auth-request';
import { withRequestTimeout } from '@/shared/lib/request-timeout';

test('authentication works without AbortSignal.any or timeout and releases completed request listeners', async () => {
  vi.stubGlobal(
    'AbortSignal',
    Object.assign(class extends AbortSignal {}, { any: undefined, timeout: undefined }),
  );
  const observed: { signal: AbortSignal | null } = { signal: null };
  vi.stubGlobal('fetch', async (_input: RequestInfo | URL, options?: RequestInit) => {
    observed.signal = options?.signal ?? null;
    return Response.json({ confirmed: true });
  });
  const parent = new AbortController();
  assert.deepEqual(await authRequest('/api/auth/test', { signal: parent.signal }), {
    confirmed: true,
  });
  assert.ok(observed.signal);
  assert.notEqual(observed.signal, parent.signal);
  parent.abort(new Error('Cancelled after completion'));
  assert.equal(observed.signal.aborted, false);
});

test('request timeouts remain active while the response body is being consumed', async () => {
  await assert.rejects(
    withRequestTimeout(10, async (signal) => {
      await Promise.resolve();
      return new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }),
    { name: 'TimeoutError' },
  );
});

test('parent cancellation propagates the original reason, including already cancelled requests', async () => {
  const parent = new AbortController();
  const reason = new Error('Navigation cancelled');
  const pending = withRequestTimeout(
    1000,
    (signal) =>
      new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
    parent.signal,
  );
  parent.abort(reason);
  await assert.rejects(pending, (error) => error === reason);
  await assert.rejects(
    withRequestTimeout(
      1000,
      async (signal) => {
        assert.equal(signal.aborted, true);
        throw signal.reason;
      },
      parent.signal,
    ),
    (error) => error === reason,
  );
});

test('completed requests and failures clear timers and detach cancellation listeners', async () => {
  const parent = new AbortController();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const observed: { completed: AbortSignal | null; failed: AbortSignal | null } = {
    completed: null,
    failed: null,
  };
  await withRequestTimeout(
    5,
    async (signal) => {
      observed.completed = signal;
    },
    parent.signal,
  );
  const failure = new Error('Network failed');
  await assert.rejects(
    withRequestTimeout(
      5,
      async (signal) => {
        observed.failed = signal;
        throw failure;
      },
      parent.signal,
    ),
    (error) => error === failure,
  );
  parent.abort();
  assert.equal(vi.getTimerCount(), 0);
  await vi.advanceTimersByTimeAsync(15);
  assert.ok(observed.completed);
  assert.ok(observed.failed);
  assert.equal(observed.completed.aborted, false);
  assert.equal(observed.failed.aborted, false);
});
