import { beforeEach, test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { act } from 'react';

import { AuthProvider } from '@/modules/auth/model/auth-provider';
import { useAuth } from '@/modules/auth/model/use-auth';
import { loadMapWorlds } from '@/modules/map/lib/load-map-worlds';
import { fetchValidatedJson } from '@/shared/api/fetch-validated-json';

import { OWNER } from '../chat/fixtures';
import { createBrowserEnvironment } from '../support/browser-environment';

beforeEach(() => {
  vi.stubGlobal('AbortSignal', Object.assign(class extends AbortSignal {}, { timeout: undefined }));
});

test('validated requests support older browsers and time out while reading the body', async () => {
  vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
    assert.ok(init?.signal);
    return new Response(
      new ReadableStream({
        start(controller) {
          init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
            once: true,
          });
        },
      }),
    );
  });
  const options = {
    url: '/test/catalog',
    validate: (value: unknown): value is string[] => Array.isArray(value),
    timeoutMs: 10,
    fallbackErrorMessage: 'unavailable',
  };
  const result = await fetchValidatedJson(options);
  assert.equal(result.status, 'network-error');
  if (result.status === 'network-error') {
    assert.ok(result.cause instanceof DOMException);
    assert.equal(result.cause.name, 'TimeoutError');
  }
  vi.stubGlobal('fetch', async () => Response.json(['recovered']));
  assert.deepEqual(await fetchValidatedJson(options), {
    status: 'success',
    data: ['recovered'],
  });
});

function SessionProbe() {
  const auth = useAuth();
  return (
    <>
      <output>{auth.authenticated ? auth.account?.currentName : 'signed-out'}</output>
      <button type="button" onClick={() => void auth.logout()}>
        Logout
      </button>
    </>
  );
}

test('session verification and logout work without AbortSignal.timeout', async () => {
  const environment = createBrowserEnvironment();
  environment.window.happyDOM.setURL('https://example.test/en/account');
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(String(input));
    assert.equal(init?.method ?? 'GET', input === '/api/auth/me' ? 'GET' : 'POST');
    assert.ok(init?.signal);
    return input === '/api/auth/me'
      ? Response.json({
          authenticated: true,
          account: {
            chatScope: 'a'.repeat(64),
            playerUuid: OWNER,
            currentName: 'Player',
            role: 'default',
            passkeyCount: 0,
          },
        })
      : new Response(null, { status: 204 });
  });
  try {
    await act(async () =>
      environment.root.render(
        <AuthProvider>
          <SessionProbe />
        </AuthProvider>,
      ),
    );
    assert.equal(environment.container.querySelector('output')?.textContent, 'Player');
    await act(async () => environment.container.querySelector('button')?.click());
    assert.equal(environment.container.querySelector('output')?.textContent, 'signed-out');
    assert.deepEqual(requests, ['/api/auth/me', '/api/auth/logout']);
  } finally {
    await environment.close();
  }
});

test('map menus retry failures and share successful requests without newer AbortSignal APIs', async () => {
  const worlds = [{ name: 'world', displayName: 'World', type: 'overworld' }];
  let requests = 0;
  vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
    assert.ok(init?.signal);
    requests++;
    return requests === 1 ? new Response(null, { status: 503 }) : Response.json({ worlds });
  });
  await assert.rejects(loadMapWorlds(), /map_unavailable/);
  assert.deepEqual(await Promise.all([loadMapWorlds(), loadMapWorlds()]), [worlds, worlds]);
  assert.deepEqual(await loadMapWorlds(), worlds);
  assert.equal(requests, 2);
});
