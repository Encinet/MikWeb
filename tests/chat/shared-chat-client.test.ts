import { onTestFinished, test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { CHAT_SIGNING_KEY_BYTES } from '@/modules/chat/lib/connection/chat-opening';
import type { PageCommand, WorkerUpdate } from '@/modules/chat/lib/connection/chat-port';
import type { ChatHistoryPage } from '@/modules/chat/lib/connection/chat-session';
import { createPageChat } from '@/modules/chat/lib/connection/shared-chat-client';

import { message, OWNER } from './fixtures';

test('the shared chat client reads history and persists live messages without Promise.withResolvers', async () => {
  const commands: PageCommand[] = [];
  const port = Object.assign(new EventTarget(), {
    onmessage: null as ((event: MessageEvent<WorkerUpdate>) => void) | null,
    postMessage(command: PageCommand) {
      commands.push(command);
    },
    close() {},
  });
  class Worker {
    readonly port = port;
  }
  const scope = 'a'.repeat(64);
  const promiseDescriptor = Object.getOwnPropertyDescriptor(Promise, 'withResolvers')!;
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('SharedWorker', Worker);
  Object.defineProperty(Promise, 'withResolvers', { ...promiseDescriptor, value: undefined });

  const tab = createPageChat(OWNER, scope, {
    onConnection() {},
    onEvent() {},
    onDisconnect() {},
    onRefreshAccount() {},
    onDeliveryTimeout() {},
  });
  const update = (data: WorkerUpdate) => {
    assert.ok(port.onmessage);
    port.onmessage(new MessageEvent('message', { data }));
  };
  try {
    tab.retry();
    assert.deepEqual(commands.shift(), { type: 'attach', owner: OWNER, scope });
    update({ type: 'connection', state: { status: 'online' } });
    update({ type: 'event', event: { type: 'permissions', staff: false } });
    update({ type: 'lease', deadline: Date.now() + 60_000 });

    const pending = tab.readHistory({ channel: 'public' });
    const read = commands.shift();
    assert.equal(read?.type, 'read');
    const page: ChatHistoryPage = {
      type: 'history',
      requestId: 'history-request',
      channel: 'public',
      messages: [],
      reset: false,
    };
    update({ type: 'page', id: read.id, index: 0, page });
    assert.deepEqual(await pending, page);

    const record = message();
    assert.ok(tab.persistLive);
    const save = tab.persistLive({ owner: OWNER, epoch: 'test-epoch', persist: true }, record);
    const write = commands.shift();
    assert.equal(write?.type, 'persist');
    update({ type: 'stored', id: write.id, saved: true });
    assert.equal(await save, true);
  } finally {
    tab.stop();
    Object.defineProperty(Promise, 'withResolvers', promiseDescriptor);
  }
});

test('a tab keeps a responsive shared worker and redials locally when it stops answering during reconnect', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 0 });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const commands: PageCommand[] = [];
  let portClosed = false;
  let dials = 0;
  const dialed = Promise.withResolvers<void>();
  const fetchAsset = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
    if (input instanceof URL && input.pathname.endsWith('.wasm')) return fetchAsset(input, options);
    assert.equal(input, '/api/chat/connect');
    assert.deepEqual(JSON.parse(String(options?.body)), {
      type: 'admit',
      chatScope: 'a'.repeat(64),
    });
    return Response.json({ ticket: 'A'.repeat(43) });
  });
  const port = Object.assign(new EventTarget(), {
    onmessage: null as ((event: MessageEvent<WorkerUpdate>) => void) | null,
    postMessage(command: PageCommand) {
      commands.push(command);
    },
    close() {
      portClosed = true;
    },
  });
  const globals = {
    window: new EventTarget(),
    SharedWorker: class {
      readonly port = port;
    },
    WebSocket: class {
      constructor() {
        dials++;
        dialed.resolve();
      }
      close() {}
    },
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  vi.stubEnv(
    'NEXT_PUBLIC_WEB_CHAT_PUBLIC_KEY',
    Buffer.alloc(CHAT_SIGNING_KEY_BYTES).toString('base64url'),
  );
  const states: string[] = [];
  const tab = createPageChat(OWNER, 'a'.repeat(64), {
    onConnection(state) {
      states.push(state.status);
    },
    onDisconnect() {},
    onEvent() {},
    onRefreshAccount() {},
    onDeliveryTimeout() {},
  });
  onTestFinished(() => tab.stop());

  tab.retry();
  const update = port.onmessage!;
  update(
    new MessageEvent('message', {
      data: { type: 'connection', state: { status: 'reconnecting' } },
    }),
  );
  vi.advanceTimersByTime(15_000);
  assert.deepEqual(commands.at(-1), { type: 'probe' });
  update(new MessageEvent('message', { data: { type: 'probe' } }));

  const beforeOnline = commands.length;
  globals.window.dispatchEvent(new Event('online'));
  assert.deepEqual(commands.slice(beforeOnline), [{ type: 'probe' }]);
  update(new MessageEvent('message', { data: { type: 'probe' } }));

  vi.advanceTimersByTime(15_000);
  assert.equal(dials, 0);
  assert.deepEqual(commands.at(-1), { type: 'probe' });

  vi.advanceTimersByTime(5000);
  assert.equal(portClosed, true);
  await dialed.promise;
  assert.equal(dials, 1);
  assert.equal(states.at(-1), 'connecting');
  update(
    new MessageEvent('message', { data: { type: 'connection', state: { status: 'online' } } }),
  );
  assert.equal(states.at(-1), 'connecting');
  tab.stop();
  vi.advanceTimersByTime(60_000);
  assert.equal(dials, 1);
});
