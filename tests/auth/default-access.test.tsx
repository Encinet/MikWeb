import assert from 'node:assert/strict';
import { test } from 'node:test';

import { NextIntlClientProvider } from 'next-intl';
import { act } from 'react';

import { isMemberRole, isStaffRole } from '@/modules/auth/model/auth-access';
import { AuthProvider } from '@/modules/auth/model/auth-provider';
import type { AuthAccount, AuthSession } from '@/modules/auth/model/auth-types';
import { isAccountSecurityResponse, isAuthMeResponse } from '@/modules/auth/model/auth-validation';
import { useAuth } from '@/modules/auth/model/use-auth';
import { ChatPage } from '@/modules/chat/ui/chat-page';

import messages from '../../messages/en.json';
import { OWNER } from '../chat/fixtures';
import { createBrowserEnvironment } from '../support/browser-environment';

const account: AuthAccount = {
  playerUuid: OWNER,
  currentName: 'Newcomer',
  role: 'default',
  passkeyCount: 0,
};

function AuthStateProbe() {
  const state = useAuth();
  return (
    <output data-authenticated={state.authenticated} data-verified={state.verified}>
      {state.account?.role}
    </output>
  );
}

test('all player roles can verify a website account while member and staff grants stay distinct', () => {
  for (const role of ['default', 'member', 'moderator', 'custodian']) {
    assert.ok(isAuthMeResponse({ authenticated: true, account: { ...account, role } }));
  }
  for (const role of ['', 'admin', null, {}, true]) {
    assert.equal(isAuthMeResponse({ authenticated: true, account: { ...account, role } }), false);
  }
  assert.equal(isMemberRole('default'), false);
  assert.equal(isStaffRole('default'), false);
  assert.equal(isMemberRole('member'), true);
  assert.equal(isStaffRole('member'), false);
  assert.equal(isStaffRole('moderator'), true);
  assert.equal(isStaffRole('custodian'), true);
});

test('newcomers can load their account security response', () => {
  const issuedAt = '2026-11-03T00:00:00.000Z';
  const session: AuthSession = {
    id: 'session',
    current: true,
    issuedAt,
    lastSeenAt: issuedAt,
    idleExpiresAt: '2026-12-03T00:00:00.000Z',
    absoluteExpiresAt: '2027-02-03T00:00:00.000Z',
    authMethod: 'minecraft-challenge',
  };
  assert.ok(isAccountSecurityResponse({ account, session, sessions: [session], passkeys: [] }));
});

test('chat session refresh accepts default accounts and keeps the authenticated navigation state', async () => {
  const environment = createBrowserEnvironment();
  const previousFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(input, '/api/chat/session');
    assert.equal(init?.method ?? 'GET', 'GET');
    requests++;
    return Response.json({
      authenticated: true,
      account: { ...account, chatScope: 'a'.repeat(43) },
    });
  }, previousFetch);
  try {
    await act(async () => {
      environment.root.render(
        <AuthProvider>
          <AuthStateProbe />
        </AuthProvider>,
      );
    });
    const output = environment.container.querySelector('output');
    assert.equal(output?.textContent, 'default');
    assert.equal(output?.dataset.authenticated, 'true');
    assert.equal(output?.dataset.verified, 'true');
    assert.equal(requests, 1);
  } finally {
    await environment.close();
    globalThis.fetch = previousFetch;
  }
});

test('chat session refresh rejects an authenticated response without a chat scope', async () => {
  const environment = createBrowserEnvironment();
  const previousFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    assert.equal(input, '/api/chat/session');
    return Response.json({ authenticated: true, account });
  }, previousFetch);
  try {
    await act(async () => {
      environment.root.render(
        <AuthProvider>
          <AuthStateProbe />
        </AuthProvider>,
      );
    });
    const output = environment.container.querySelector('output');
    assert.equal(output?.dataset.authenticated, 'false');
    assert.equal(output?.dataset.verified, 'false');
  } finally {
    await environment.close();
    globalThis.fetch = previousFetch;
  }
});

test('navigating to chat refreshes a profile without a chat scope', async () => {
  const environment = createBrowserEnvironment();
  const previousFetch = globalThis.fetch;
  const requests: RequestInfo[] = [];
  globalThis.fetch = Object.assign(async (input: RequestInfo) => {
    requests.push(input);
    return input === '/api/chat/session'
      ? Response.json({ authenticated: false })
      : Response.json({ authenticated: true, account });
  }, previousFetch);
  const render = (chat: boolean) =>
    act(async () => {
      environment.root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <AuthProvider>
            <AuthStateProbe />
            {chat && <ChatPage appearance={null} />}
          </AuthProvider>
        </NextIntlClientProvider>,
      );
    });
  try {
    environment.window.history.replaceState(null, '', '/en');
    await render(false);
    assert.equal(environment.container.querySelector('output')?.dataset.authenticated, 'true');
    environment.window.history.pushState(null, '', '/en/chat');
    await render(true);
    assert.deepEqual(requests, ['/api/auth/me', '/api/chat/session']);
    assert.equal(environment.container.querySelector('output')?.dataset.authenticated, 'false');
  } finally {
    await environment.close();
    globalThis.fetch = previousFetch;
  }
});
