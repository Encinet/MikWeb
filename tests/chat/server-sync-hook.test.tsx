import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { HistoryStreams } from './history-stream-fixture';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, test } from 'node:test';
import { act, useState } from 'react';
import type { AuthAccount } from '@/modules/auth/model/auth-types';
import { AuthStateContext } from '@/modules/auth/model/auth-state-context';
import { PrivateSession } from '@/modules/chat/lib/connection/chat-private-session';
import type { PrivateRequest } from '@/modules/chat/lib/connection/private/format';
import { loadChatPqc } from '@/modules/chat/wasm/chat-pqc';
import type {
  ChatHistoryPage,
  ChatHistoryQuery,
  ChatSessionTransport,
} from '@/modules/chat/lib/connection/chat-session';
import { ChatSession } from '@/modules/chat/lib/connection/chat-session';
import type { ChatGameSessions } from '@/modules/chat/model/chat-destination';
import { destinationKey } from '@/modules/chat/model/chat-destination';
import { loadHistory } from '@/modules/chat/lib/history/chat-history';
import {
  deleteChatHistoryDatabase,
  openChatHistoryDatabase,
} from '@/modules/chat/lib/history/chat-history-database';
import type { ChatMessage } from '@/modules/chat/model/chat-protocol';
import { useWebChat } from '@/modules/chat/model/use-web-chat';
import { ChatWorkspace } from '@/modules/chat/ui/chat-workspace';
import { ChatMessageList } from '@/modules/chat/ui/messages/chat-message-list';
import { useChatScroll } from '@/modules/chat/ui/messages/use-chat-scroll';
import translations from '../../messages/en.json';
import { createBrowserEnvironment } from '../support/browser-environment';
import { testPrivateChannel, message, OWNER, order, PEER, player } from './fixtures';

class Socket implements ChatSessionTransport {
  onmessage: ChatSessionTransport['onmessage'] = null;
  onclose: ChatSessionTransport['onclose'] = null;
  onerror: ChatSessionTransport['onerror'] = null;
  readyState: ChatSessionTransport['readyState'] = 'open';
  bufferedAmount = 0;
  channelBinding = 'test-key';
  constructor(readonly server: Server) {}
  send(request: Parameters<ChatSessionTransport['send']>[0], written?: () => void) {
    if (written) queueMicrotask(written);
    if (request.type === 'send') this.server.sends.push({socket:this,requestId:request.requestId,text:request.text});
    else if (request.type === 'privateGamePrepare') {
      this.server.sends.push({ socket: this, requestId: request.requestId, text: '', game: request.sessions });
    } else if (request.type === 'receipts') {
      const items: { requestId: string; messageId: string }[] = [];
      for (const { message } of this.server.rows) {
        if (message.kind === 'user' && message.sender.playerUuid === OWNER &&
            message.requestId && request.requestIds.includes(message.requestId)) {
          items.push({ requestId: message.requestId, messageId: message.id });
        }
      }
      queueMicrotask(() => this.receive({ type: 'receipts', items }));
    }
  }
  confirmAuthorization() {
    return this.server.sendPresence ? [{ type: 'presence', players: [], staffPlayers: [] }] : [];
  }
  private streams = new HistoryStreams();
  history(...[request, signal, receive]: Parameters<ChatSessionTransport['history']>) {
    return this.streams.run(request, signal, receive, () => {
      if (request.type === 'resume') {
        for (const channel of ['public', 'staff'] as const) {
          const since = request.positions[channel];
          if (since) this.server.request(this, { type: 'history', requestId: request.requestId + '-' + channel, channel, since });
        }
      } else this.server.request(this, request);
    });
  }
  receive(event: unknown) {
    if (!this.streams.receive(event)) this.onmessage?.(event);
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.onclose?.();
  }
}

class Server {
  tokens = new Map<string, { after: number; before: number; head: number }>();
  token(value: { after: number; before: number; head: number }) {
    const token = crypto.randomUUID().replaceAll('-', '').padEnd(91, 'a');
    this.tokens.set(token, value);
    return token;
  }
  rows: { cursor: number; message: ChatMessage }[] = [];
  requests: ChatHistoryQuery[] = [];
  sockets: Socket[] = [];
  pending: { socket: Socket; page: ChatHistoryPage }[] = [];
  sends: { socket: Socket; requestId: string; text: string; game?: ChatGameSessions }[] = [];
  hold = true;
  holdBackfill = false;
  sendPresence = true;
  staff = false;
  now = Date.now();
  environment = {
    createTransport: () => {
      const socket = new Socket(this);
      this.sockets.push(socket);
      queueMicrotask(() => {
        socket.receive({ type: 'hello', connectionId: 'a'.repeat(43) });
        socket.receive({
          type: 'authorized',
          playerUuid: OWNER,
          staff: this.staff,
          validForMs: 60_000,
        });
      });
      return socket;
    },
    authorize: async () => ({ ok: true as const }),
    privateSession: testPrivateChannel,
    now: () => this.now,
    schedule: (run: () => void, delay: number) => {
      if (delay > 2000) return () => {};
      const timer = setTimeout(() => {
        this.now += delay;
        run();
      }, 1);
      return () => clearTimeout(timer);
    },
  };
  constructor() {
    for (let index = 1; index <= 205; index++)
      this.add(
        message({ id: `public-${index}`, createdAt: Date.now() - 1000, order: order(index) }),
      );
    this.add(
      message({
        id: 'offline-private',
        channel: 'private',
        sender: player(PEER),
        targetUuid: OWNER,
      }),
    );
    this.add(message({ id: 'staff-secret', channel: 'staff' }));
  }
  add(record: ChatMessage) {
    this.rows.push({
      cursor: this.rows.length + 1,
      message: {
        ...record,
        order: order(this.rows.length + 1),
        expiresAt: Date.now() + 86_400_000,
      },
    });
  }
  request(
    socket: Socket,
    query: ChatHistoryQuery & { requestId: string; type?: string; text?: string },
  ) {
    if (query.type === 'send') {
      this.sends.push({ socket, requestId: query.requestId, text: query.text ?? '' });
      return;
    }
    this.requests.push(query);
    const progress = (query.page && this.tokens.get(query.page)) || {
      after: query.since ? (this.tokens.get(query.since)?.head ?? 0) : 0,
      before: Number.MAX_SAFE_INTEGER,
      head: this.rows.length,
    };
    const eligible = this.rows
      .filter(
        (row) =>
          row.message.channel === query.channel &&
          row.cursor > progress.after &&
          row.cursor < progress.before &&
          row.cursor <= progress.head,
      )
      .reverse();
    const selected = eligible.slice(0, 100);
    const page: ChatHistoryPage = {
      type: 'history',
      requestId: query.requestId,
      channel: query.channel,
      messages: selected.map((row) => row.message).reverse(),
      reset: false,
      checkpoint: this.token({
        after: progress.head,
        before: Number.MAX_SAFE_INTEGER,
        head: progress.head,
      }),
      ...(eligible.length > selected.length
        ? {
            nextPage: this.token({
              ...progress,
              before: selected.at(-1)?.cursor ?? progress.before,
            }),
          }
        : {}),
    };
    if (this.hold || (this.holdBackfill && query.page)) this.pending.push({ socket, page });
    else queueMicrotask(() => socket.receive(page));
  }
  release() {
    this.hold = false;
    this.holdBackfill = false;
    for (const pending of this.pending.splice(0)) pending.socket.receive(pending.page);
  }
  live() {
    const record = message({ id: 'live-new', order: order(this.rows.length + 1) });
    this.add(record);
    this.sockets.at(-1)?.receive({ type: 'message', message: record });
  }
}

let browser: ReturnType<typeof createBrowserEnvironment>;
let server: Server;
let current: ReturnType<typeof useWebChat> | null;
const originalRetry = ChatSession.prototype.retry;
const account = {
  chatScope: 'a'.repeat(64),
  playerUuid: OWNER,
  currentName: 'Owner',
  role: 'member' as const,
  passkeyCount: 0,
};
function Harness() {
  current = useWebChat();
  return null;
}
function state() {
  assert.ok(current);
  return current;
}
async function mount(verified = true, content = <Harness />) {
  await act(async () =>
    browser.root.render(
      <AuthStateContext
        value={{
          account: verified ? account : null,
          authenticated: verified,
          verified,
          isLoading: false,
          refresh: async () => account,
          acceptAuthentication: () => {},
          logout: async () => {},
        }}
      >
        {content}
      </AuthStateContext>,
    ),
  );
}
async function until(check: () => boolean) {
  for (let attempt = 0; attempt < 400 && !check(); attempt++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  assert.ok(check(), 'History synchronization did not settle');
}
function complete() {
  const history = Object.values(state().serverHistory);
  return history.length >= (server.staff ? 2 : 1) && history.every((value) => !value.loading && !value.failed);
}
beforeEach(async () => {
  browser = createBrowserEnvironment();
  await deleteChatHistoryDatabase(() => assert.fail('Blocked test database'));
  server = new Server();
  current = null;
  ChatSession.prototype.retry = function () {
    Object.defineProperty(this, 'environment', { configurable: true, value: server.environment });
    originalRetry.call(this);
  };
});
afterEach(async () => {
  await browser.close();
  ChatSession.prototype.retry = originalRetry;
  await deleteChatHistoryDatabase(() => assert.fail('Leaked test database'));
});

test('syncs archived pages and excludes offline private threads, deduplicates live traffic and resumes incrementally after reload', async () => {
  await mount();
  await until(() => server.pending.length > 0);
  let notifications = 0;
  state().subscribeMessages(() => {
    notifications++;
  });
  await act(async () => {
    server.live();
    server.release();
  });
  await until(complete);
  assert.equal(state().messages.length, 206);
  assert.equal(new Set(state().messages.map((record) => record.id)).size, 206);
  assert.equal(notifications, 1);
  assert.equal(state().unread.get('public')?.count, 1);
  assert.ok(server.requests.some((request) => request.channel === 'public' && request.page));
  assert.ok(
    server.requests.every((request) => request.channel === 'public'),
  );
  const lease = state().historyLease;
  assert.ok(lease);
  let cache: Awaited<ReturnType<typeof loadHistory>> | undefined;
  await act(async () => {
    cache = await loadHistory(lease);
  });
  assert.ok(cache);
  assert.equal(cache.messages.length, 206);
  assert.equal(cache.historicalIds.size, 205);
  const start = server.requests.length;
  await browser.close();
  browser = createBrowserEnvironment();
  current = null;
  await mount();
  await until(complete);
  assert.equal(state().messages.length, 206);
  assert.ok(
    server.requests.slice(start).every((request) => Boolean(request.since) && !request.page),
  );
});

const fixtureManifests = new Map<string, object>();

async function testPrivate(owner: string, wire: ConstructorParameters<typeof PrivateSession>[1],
  emit: (event: unknown) => void) {
  const pqc = await loadChatPqc();
  const session = new PrivateSession(owner, (request, written, current) => {
    if (request.type === 'privateIdentityRead') {
      queueMicrotask(() => session.receive({
        type: 'privateIdentityRead',
        requestId: request.requestId,
        entries: request.owners.map((player) => ({ owner: player, manifest: fixtureManifests.get(player) ?? null })),
      }));
    } else if (request.type === 'privateIdentityPublish') {
      fixtureManifests.set(owner, request.manifest);
      queueMicrotask(() => session.receive({ type: 'privateIdentityPublished', requestId: request.requestId }));
    } else {
      wire(request, written, current);
    }
  }, emit, pqc);
  return session;
}

test('game-only private messages require an explicit readable-send selection', async (t) => {
  const requests: PrivateRequest[] = [];
  server.environment.privateSession = (owner, wire, emit) =>
    testPrivate(owner, (request, written, current) => {
      if (request.type !== 'privateIdentityRead' && request.type !== 'privateIdentityPublish')
        requests.push(request);
      wire(request, written, current);
    }, emit);
  const previousFrame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: browser.window.requestAnimationFrame.bind(browser.window),
  });
  t.after(() => {
    if (previousFrame) Object.defineProperty(globalThis, 'requestAnimationFrame', previousFrame);
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  });
  browser.window.history.replaceState(null, '', '/en/chat');
  await mount(true, (
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={translations}>
      <ChatWorkspace account={account} appearance={null} />
    </NextIntlClientProvider>
  ));
  await until(() => server.pending.length > 0 && requests.some((request) => request.type === 'privateRegister'));
  const socket = server.sockets[0];
  const peer = { playerUuid: PEER, name: 'Alex', gameSession: PEER, webConnections: 2 };
  await act(async () => {
    socket.receive({ type: 'presence', revision: 1, players: [peer], staffPlayers: [] });
    server.release();
  });
  const player = document.querySelector<HTMLButtonElement>('.chat-panel-results [data-chat-panel-result]');
  assert.ok(player);
  await act(async () => player.click());
  const form = document.querySelector<HTMLFormElement>('.chat-compose');
  const input = form?.querySelector('input');
  const send = form?.querySelector<HTMLButtonElement>('.chat-send');
  const lock = form?.querySelector<HTMLButtonElement>('.chat-compose-privacy');
  assert.ok(form && input && send && lock);
  const draft = 'Keep this draft';
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(input, draft);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(send.disabled, false);
  assert.equal(lock.getAttribute('aria-pressed'), 'true');
  assert.equal(lock.dataset.state, 'on');

  let revision = 1;
  const webConnections = (count: number, inGame = true) => act(async () => {
    socket.receive({
      type: 'presenceDelta', base: revision, revision: ++revision, remove: [],
      upsert: [{ index: 0, player: { ...peer, webConnections: count, gameSession: inGame ? peer.gameSession : undefined } }],
    });
  });
  const submit = () => act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await webConnections(1);
  assert.equal(send.disabled, false);

  await webConnections(0);
  assert.equal(send.disabled, true);
  assert.equal(lock.disabled, false);
  assert.equal(lock.dataset.state, 'unavailable');
  const hint = form.querySelector('[role="status"]');
  assert.equal(hint?.textContent, translations.chat.privateWebOffline);
  await submit();
  assert.equal(server.sends.length, 0);
  assert.equal(input.value, draft);

  await act(async () => lock.click());
  assert.equal(lock.getAttribute('aria-pressed'), 'false');
  assert.equal(lock.dataset.state, 'off');
  assert.equal(send.disabled, false);
  await submit();
  assert.equal(server.sends.length, 1);
  assert.equal(requests.at(-1)?.type, 'privateGamePrepare');
  assert.deepEqual(server.sends[0].game, { sender: '', target: peer.gameSession });
  assert.equal(input.value, '');

  await webConnections(1);
  await act(async () => lock.click());
  assert.equal(lock.getAttribute('aria-pressed'), 'false');
  await webConnections(1, false);
  assert.equal(lock.disabled, true);
  assert.equal(lock.dataset.state, 'on');
});

test('identity recovery waits for a newly authorized login after reauthentication', async (t) => {
  const newAccount = { ...account, chatScope: 'b'.repeat(64) };
  const authorizing = Promise.withResolvers<void>();
  const recoveries: { socket: Socket; version: number }[] = [];
  let version = 1;
  server.hold = false;
  server.environment.authorize = async () => {
    if (server.sockets.length > 1) await authorizing.promise;
    return { ok: true };
  };
  server.environment.privateSession = async (...args) => {
    const socket = server.sockets.at(-1)!;
    return {
      ...await testPrivateChannel(...args),
      async identity(action) {
        if (action.type === 'recoverRoot') {
          recoveries.push({ socket, version: action.version });
          if (socket === server.sockets[0]) throw new Error('reauthentication_required');
          version++;
          return { type: 'updated' };
        }
        return {
          type: 'devices',
          record: { root: 'owner fingerprint ' + version, version },
          device: { key: 'device key', fingerprint: 'device fingerprint' },
          devices: [],
          approved: true,
          manage: true,
        };
      },
    };
  };
  const challenge = '/api/auth/challenges/' + 'a'.repeat(24);
  let allowCompletion: () => void = () => {};
  let completing = false;
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path === '/api/auth/challenges')
      return Response.json({ challengeId: 'a'.repeat(24), displayCode: '123456',
        expiresAt: new Date(Date.now() + 60_000).toISOString() });
    if (path === challenge) return Response.json({ status: 'confirmed' });
    assert.equal(path, challenge + '/complete');
    await new Promise<void>((resolve) => { completing = true; allowCompletion = resolve; });
    return Response.json({ authenticated: true, account: newAccount });
  });
  function SignedInWorkspace() {
    const [active, setActive] = useState<AuthAccount>(account);
    return (
      <AuthStateContext value={{
        account: active,
        authenticated: true,
        verified: true,
        isLoading: false,
        refresh: async () => active,
        acceptAuthentication: setActive,
        logout: async () => {},
      }}>
        <NextIntlClientProvider locale="en" timeZone="UTC" messages={translations}>
          <ChatWorkspace account={active} appearance={null} />
        </NextIntlClientProvider>
      </AuthStateContext>
    );
  }
  const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label);
  await act(async () => browser.root.render(<SignedInWorkspace />));
  await until(() => !!document.querySelector('.chat-settings-trigger'));
  await act(async () => document.querySelector<HTMLButtonElement>('.chat-settings-trigger')!.click());
  await until(() => !!button(translations.chat.settingsSections.private));
  await act(async () => button(translations.chat.settingsSections.private)!.click());
  await until(() => !!button(translations.chat.privateIdentity.recover));
  await act(async () => button(translations.chat.privateIdentity.recover)!.click());
  await act(async () => button(translations.chat.privateIdentity.recoverConfirm)!.click());
  const method = () => document.querySelector<HTMLButtonElement>('.auth-flow-method');
  await until(() => !!method());
  await act(async () => method()!.click());
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  await until(() => completing);
  await act(async () => {
    server.sockets[0].receive({ type: 'closed', reason: 'session_revoked' });
    server.sockets[0].close();
    allowCompletion();
  });
  await until(() => server.sockets.length === 2);
  assert.deepEqual(recoveries, [{ socket: server.sockets[0], version: 1 }]);
  await act(async () => authorizing.resolve());
  await until(() => recoveries.length === 2);
  assert.deepEqual(recoveries[1], { socket: server.sockets[1], version: 1 });
});

test('new sends preserve older failed messages and their recoverable text', async () => {
  server.hold = false;
  await mount();
  await until(complete);
  for (let index = 0; index < 25; index++) {
    await act(async () => {
      assert.equal(state().send({ channel: 'public' }, `Unsent ${index}`), true);
    });
    const sent = server.sends.at(-1);
    assert.ok(sent);
    if (index < 24)
      await act(async () => {
        sent.socket.receive({ type: 'error', requestId: sent.requestId, error: 'rejected' });
      });
  }
  assert.equal(state().pending.length, 25);
  assert.equal(state().pending[0].text, 'Unsent 0');
  assert.equal(state().pending[0].status, 'failed');
  assert.equal(state().pending.at(-1)?.status, 'sending');
});

test('resumes an interrupted backfill from the committed page and discards a page arriving after logout', async () => {
  server.hold = false;
  server.holdBackfill = true;
  await mount();
  await until(() => server.pending.length > 0);
  const lease = state().historyLease;
  assert.ok(lease);
  let cached: Awaited<ReturnType<typeof loadHistory>> | undefined;
  await act(async () => {
    cached = await loadHistory(lease);
  });
  assert.ok(cached);
  assert.ok(cached.syncPositions.public?.page);
  const before = cached.syncPositions.public.page;
  const start = server.requests.length;
  await browser.close();
  browser = createBrowserEnvironment();
  current = null;
  server.holdBackfill = false;
  await mount();
  await until(complete);
  assert.equal(
    server.requests.slice(start).find((request) => request.channel === 'public')?.page,
    before,
  );
  assert.equal(state().messages.length, 205);
  server.hold = true;
  await act(async () => {
    void state().loadServerHistory('public');
  });
  await until(() => server.pending.some((pending) => pending.socket === server.sockets.at(-1)));
  await mount(false);
  await act(async () => server.release());
  assert.equal(state().messages.length, 0);
});

test('a new staff grant backfills staff history and revocation clears it from memory and durable cache', async () => {
  server.hold = false;
  await mount();
  await until(complete);
  assert.equal(
    state().messages.some((record) => record.channel === 'staff'),
    false,
  );
  await act(async () => {
    server.staff = true;
    server.sockets.at(-1)?.receive({ type: 'lease', validForMs: 60_000, staff: true });
  });
  await until(
    () =>
      state().messages.some((record) => record.id === 'staff-secret') &&
      !state().serverHistory.staff?.loading,
  );
  await act(async () => {
    server.staff = false;
    server.sockets.at(-1)?.receive({ type: 'lease', validForMs: 60_000, staff: false });
  });
  assert.equal(
    state().messages.some((record) => record.channel === 'staff'),
    false,
  );
  const lease = state().historyLease;
  assert.ok(lease);
  let snapshot: Awaited<ReturnType<typeof loadHistory>> | undefined;
  await act(async () => {
    snapshot = await loadHistory(lease);
  });
  assert.ok(snapshot);
  assert.equal(
    snapshot.messages.some((record) => record.channel === 'staff'),
    false,
  );
  assert.equal(snapshot.syncPositions.staff, undefined);
});

test('manual retry reads the failed history channel without reloading synced channels', async () => {
  server.staff = true;
  await mount();
  await until(() => server.pending.some(({ page }) => page.channel === 'staff'));
  const index = server.pending.findIndex(({ page }) => page.channel === 'staff');
  const [{ socket, page }] = server.pending.splice(index, 1);
  await act(async () => {
    socket.receive({ type: 'error', requestId: page.requestId, error: 'history_unavailable' });
    server.release();
  });
  await until(() => Boolean(state().serverHistory.staff?.failed && state().serverHistory.public?.revision));
  const start = server.requests.length;
  await act(async () => state().retryServerHistory());
  await until(complete);
  assert.deepEqual(server.requests.slice(start).map(({ channel }) => channel), ['staff']);
});

test('an empty player snapshot is distinct from waiting for a fresh snapshot after reconnecting', async () => {
  server.sendPresence = false;
  server.hold = false;
  await mount();
  await until(complete);
  assert.equal(state().presence, null);
  await act(async () =>
    server.sockets[0].receive({ type: 'presence', players: [], staffPlayers: [] }),
  );
  assert.deepEqual(state().presence, { players: [], staffPlayers: [] });
  await act(async () => server.sockets[0].close());
  await until(() => server.sockets.length === 2 && state().connection.status === 'online');
  assert.equal(state().presence, null);
});

test('a missed cache-reset notification renews the lease instead of repeatedly requesting the same page', async () => {
  server.hold = false;
  await mount();
  await until(complete);
  const previous = state().historyLease;
  assert.ok(previous);
  const epoch = crypto.randomUUID();
  const db = await openChatHistoryDatabase();
  // Simulate another tab committing a reset while its localStorage notification is unavailable.
  await act(async () => {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['state', 'messages'], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      const store = tx.objectStore('state');
      const request = store.get('current');
      request.onsuccess = () => {
        store.put(
          { ...request.result, epoch, syncPositions: {}, readPositions: new Map() },
          'current',
        );
        tx.objectStore('messages').clear();
      };
    });
  });
  assert.equal(state().historyLease?.epoch, previous.epoch);
  const start = server.requests.length;
  await act(async () => {
    void state().loadServerHistory('public');
  });
  await until(() => state().historyLease?.epoch === epoch && complete());
  assert.equal(state().messages.length, 205);
  assert.ok(
    server.requests.slice(start).some((query) => query.channel === 'public' && !query.since),
  );
  assert.ok(
    server.requests.length - start < 12,
    'A stale lease must not spin on rejected page writes',
  );
});

test('private cleanup during a backfill survives late pages and reload while public history remains available', async () => {
  await mount();
  await until(() => server.pending.length > 0);
  await act(async () => {
    assert.equal(await state().clearMessages({ channel: 'private', through: Date.now() }), true);
    server.release();
  });
  await until(complete);
  assert.equal(state().messages.length, 205);
  assert.ok(state().messages.every((record) => record.channel === 'public'));
  await browser.close();
  browser = createBrowserEnvironment();
  current = null;
  await mount();
  await until(complete);
  assert.equal(state().messages.length, 205);
  assert.ok(state().messages.every((record) => record.channel === 'public'));
  await act(async () => {
    assert.equal(await state().clearHistory(), true);
  });
  await until(complete);
  assert.deepEqual(state().messages, []);
  await act(async () => server.live());
  await until(() => state().messages.length === 1);
  assert.equal(state().messages[0].id, 'live-new');
});

test('unavailable browser storage keeps live chat and history synchronization usable in memory', async () => {
  const open = indexedDB.open;
  indexedDB.open = () => {
    throw new Error('Storage unavailable');
  };
  try {
    server.hold = false;
    await mount();
    await until(
      () => state().storageFailed && state().connection.status === 'online' && complete(),
    );
    assert.equal(state().messages.length, 205);
    assert.equal(state().historyLease, null);
    await act(async () => server.live());
    assert.equal(state().messages.at(-1)?.id, 'live-new');
  } finally {
    indexedDB.open = open;
  }
});

test('renewing an unchanged lease keeps history quiet; a backend visibility change catches up', async () => {
  server.hold = false;
  await mount();
  await until(complete);
  const count = server.requests.length;
  await act(async () => {
    server.sockets[0].receive({ type: 'lease', validForMs: 60_000 });
  });
  assert.equal(server.requests.length, count);
  server.add(message({id:'recovered', createdAt:Date.now()}));
  await act(async () => server.sockets[0].receive({type:'historyChanged'}));
  await until(() => complete() && state().messages.some(record => record.id === 'recovered'));
  assert.ok(server.requests.length > count);
});

test('a reload requests only offline messages after committed live progress', async () => {
  server.hold = false;
  await mount();
  await until(complete);
  const lease = state().historyLease;
  assert.ok(lease);
  const from = (await loadHistory(lease)).syncPositions.public?.checkpoint;
  assert.ok(from);
  const socket = server.sockets[0];
  let to = '';
  await act(async () => {
    for (let n = 0; n < 32; n++) {
      server.add(message({ id: 'live-' + n }));
      socket.receive({ type: 'message', message: server.rows.at(-1)?.message });
    }
    to = server.token({ head: server.rows.length, after: server.rows.length, before: Number.MAX_SAFE_INTEGER });
    socket.receive({ type: 'checkpoint', channel: 'public', from, to });
  });
  await act(async () => {
    let saved = await loadHistory(lease);
    for (let n = 0; n < 50 && saved.syncPositions.public?.checkpoint !== to; n++)
      saved = await loadHistory(lease);
    assert.equal(saved.syncPositions.public?.checkpoint, to);
    assert.equal(saved.messages.filter(row => row.id.startsWith('live-')).length, 32);
  });
  await browser.close();
  for (let n = 0; n < 3; n++) server.add(message({ id: 'missed-' + n }));
  const start = server.requests.length;
  browser = createBrowserEnvironment();
  current = null;
  await mount();
  await until(complete);
  assert.deepEqual(server.requests.slice(start).filter(q => q.channel === 'public').map(q => q.since), [to]);
  assert.equal(state().serverHistory.public?.count, 3);
});

test('channel-scoped gaps during a history read trigger one more catchup and leave quiet channels alone', async () => {
  server.hold = false;
  await mount();
  await until(complete);
  const count = server.requests.length;
  server.hold = true;
  await act(async () => server.sockets[0].receive({ type: 'historyChanged', channels: ['public'] }));
  await until(() => server.pending.length === 1);
  server.add(message({ id: 'after-first-gap', createdAt: Date.now() }));
  await act(async () => {
    for (let i = 0; i < 3; i++)
      server.sockets[0].receive({ type: 'historyChanged', channels: ['public'] });
    server.release();
  });
  await until(() => complete() && state().messages.some(row => row.id === 'after-first-gap'));
  assert.deepEqual(server.requests.slice(count).map(query => query.channel), ['public', 'public']);
});


test('an unconfirmed private send stays local across reconnect without a history lookup', async () => {
  server.environment.privateSession = testPrivate;
  server.hold = false;
  await mount();
  await until(complete);
  const first = server.sockets[0];
  await act(async () => {
    first.receive({ type: 'presence', players: [{ playerUuid: PEER, name: 'Alex', gameSession: PEER, webConnections: 0 }], staffPlayers: [] });
    assert.ok(state().send({ channel: 'private', targetUuid: PEER, name: 'Alex' }, 'ack lost', undefined, { sessions: { sender: '', target: PEER } }));
  });
  const sent = server.sends.at(-1)!;
  await act(async () => first.receive({ type: 'privateGameKey', requestId: sent.requestId, targetUuid: PEER, key: 'A'.repeat(43) }));
  await until(() => state().pending[0]?.diagnostics?.steps.some(step => step.stage === 'submitted') === true);
  server.add(message({ id: 'committed-private', channel: 'private', sender: player(OWNER), targetUuid: PEER,
    source: { kind: 'web' }, requestId: sent.requestId }));
  server.hold = true;
  await act(async () => first.close());
  await until(() => state().connection.status === 'online' && state().pending.some(item => item.status === 'unknown'));
  assert.equal(server.sends.length, 1);
  await act(async () => server.release());
  await until(complete);
  assert.equal(state().messages.filter(record => record.id === 'committed-private').length, 0);
});

const feedbackDestination = { channel: 'private', targetUuid: PEER, name: 'Peer' } as const;

async function mountPrivateFeedback() {
  const conversation = destinationKey(feedbackDestination);
  function Feedback() {
    current = useWebChat();
    const scroll = useChatScroll(conversation);
    return (
      <ChatMessageList
        conversation={conversation}
        destination={feedbackDestination}
        title={feedbackDestination.name}
        owner={OWNER}
        name={account.currentName}
        messages={[]}
        pending={current.pending}
        jump={null}
        paused={false}
        scroll={scroll}
        onRead={() => {}}
        onRestore={() => {}}
        onJumpComplete={() => {}}
        onMention={() => {}}
        onPrivate={() => {}}
        showActivity
        historyStatus="current"
      />
    );
  }
  const requests: PrivateRequest[] = [];
  server.environment.privateSession = (owner, wire, emit) => testPrivate(owner, (request, written, guard) => {
    if (request.type !== 'privateIdentityRead' && request.type !== 'privateIdentityPublish')
      requests.push(request);
    wire(request, written, guard);
  }, emit);
  server.hold = false;
  await mount(true, <NextIntlClientProvider locale="en" messages={translations}><Feedback /></NextIntlClientProvider>);
  await until(() => complete() && requests.some(request => request.type === 'privateRegister'));
  const registration = requests.find(request => request.type === 'privateRegister')!;
  await act(async () => server.sockets[0].receive({ type: 'privateReady', endpoint: registration.endpoint }));
  return requests;
}

async function openPrivateDebugDetails() {
  const line = document.querySelector('.chat-delivery-line');
  assert.ok(line);
  await act(async () => {
    const event = new browser.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    line.dispatchEvent(event as unknown as MouseEvent);
    assert.equal(event.defaultPrevented, true);
  });
  const option = document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-haspopup="dialog"]');
  assert.equal(option?.textContent, translations.chat.diagnostics.view);
  await act(async () => option!.click());
  const dialog = document.querySelector<HTMLDialogElement>('.chat-diagnostics-dialog[open]');
  assert.ok(dialog);
  return dialog;
}

test('an offline recipient rejection retains the unsent draft and keeps debug reports free of plaintext', async t => {
  const requests = await mountPrivateFeedback();
  const secret = 'keep the message body out of the report';
  await act(async () => { assert.ok(state().send(feedbackDestination, secret)); });
  const lookup = requests.at(-1)!;
  assert.equal(lookup.type, 'privateEndpoints');
  await act(async () => server.sockets[0].receive({
    type: 'error', requestId: lookup.requestId, error: 'private_web_offline',
  }));
  assert.equal(state().pending.at(-1)!.status, 'failed');
  assert.equal(state().pending.at(-1)!.text, secret);
  assert.ok(document.body.textContent?.includes(translations.chat.delivery.unsent));
  assert.doesNotMatch(document.body.textContent ?? '', /mikd rejected the endpoint lookup/);
  const dialog = await openPrivateDebugDetails();
  const report = dialog.textContent!;
  assert.ok(report.includes(state().pending[0].requestId) && !report.includes(secret));
  assert.match(report, /mikd rejected the endpoint lookup/);
  assert.doesNotMatch(report, /Ciphertext handed to WebSocket/);
  let copied = '';
  t.mock.method(navigator.clipboard, 'writeText', async (value: string) => { copied = value; });
  await act(async () => dialog.querySelector<HTMLButtonElement>('.copy-button')!.click());
  assert.ok(copied.includes(state().pending[0].requestId) && !copied.includes(secret));
  assert.match(copied, /mikd rejected the endpoint lookup/);
  assert.doesNotMatch(copied, /Ciphertext handed to WebSocket/);
  assert.ok(requests.every(request => request.type !== 'privateGamePrepare'));
});

test('disconnect before private submission is a definite failure with the last observed phase', async () => {
  await mountPrivateFeedback();
  await act(async () => {
    assert.ok(state().send(feedbackDestination, 'private test message'));
  });
  const dialog = await openPrivateDebugDetails();
  await act(async () => server.sockets[0].close());
  assert.equal(state().pending[0].status, 'failed');
  assert.equal(state().pending[0].error, 'private_not_submitted');
  const report = dialog.textContent!;
  assert.match(report, /Endpoint lookup handed to WebSocket/);
  assert.match(report, /Connection closed before the result arrived/);
  assert.doesNotMatch(report, /Ciphertext handed to WebSocket/);
});
