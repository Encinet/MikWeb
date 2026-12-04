import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  chatNotificationWanted,
} from '@/modules/chat/model/chat-notification-preferences';
import { message, order, OWNER, PEER, player } from './fixtures';

test('desktop notification scopes distinguish mentions from ordinary messages and respect pause expiry', () => {
  const defaults = DEFAULT_NOTIFICATION_PREFERENCES;
  const ordinary = message();
  const mention = message({ mentioned: true });
  const direct = message({ channel: 'private', targetUuid: OWNER, mentioned: true });
  assert.equal(chatNotificationWanted(defaults, ordinary, OWNER), false);
  assert.equal(chatNotificationWanted(defaults, mention, OWNER), true);
  assert.equal(chatNotificationWanted({ ...defaults, private: false }, direct, OWNER), false);
  assert.equal(chatNotificationWanted({ ...defaults, public: true, mentions: false }, mention, OWNER), false);
  assert.equal(chatNotificationWanted(defaults, message({ sender: player(OWNER), mentioned: true }), OWNER), false);
  const paused = { ...defaults, pausedUntil: 200 };
  assert.equal(chatNotificationWanted(paused, direct, OWNER, 199), false);
  assert.equal(chatNotificationWanted(paused, direct, OWNER, 200), true);
});

test('the notification worker suppresses focused views and groups only the latest message per conversation', async () => {
  type Client = {
    id: string;
    type: 'window';
    url: string;
    focused: boolean;
    visibilityState: 'visible' | 'hidden';
  };
  type StoredNotice = NotificationOptions & { title: string; close: () => void };
  type MessageHandler = (event: {
    data: unknown;
    source: Client;
    waitUntil: (promise: Promise<unknown>) => void;
  }) => void;
  const first: Client = {
    id: 'first',
    type: 'window',
    url: 'https://example.test/en/chat',
    focused: true,
    visibilityState: 'visible',
  };
  const second: Client = { ...first, id: 'second', focused: false, visibilityState: 'hidden' };
  const notices = new Map<string, StoredNotice>();
  const shown: string[] = [];
  const listeners = new Map<string, MessageHandler>();
  let clearDelay: Promise<void> | undefined;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {
    configurable: true,
    value: {
      location: new URL(first.url),
      clients: { async matchAll() { return [first, second]; } },
      registration: {
        async getNotifications({ tag }: { tag?: string } = {}) {
          if (!tag && clearDelay) await clearDelay;
          return [...notices.values()].filter((notice) => !tag || notice.tag === tag);
        },
        async showNotification(title: string, options: NotificationOptions) {
          assert.ok(options.tag);
          const tag = options.tag;
          shown.push(title);
          notices.set(tag, { ...options, title, close: () => notices.delete(tag) });
        },
      },
      addEventListener(type: string, listener: MessageHandler) { listeners.set(type, listener); },
    },
  });
  try {
    await import('@/modules/chat/worker/chat-notifications.worker');
    const send = async (source: Client, data: unknown) => {
      const pending: Promise<unknown>[] = [];
      listeners.get('message')!({ source, data, waitUntil: (promise) => { pending.push(promise); } });
      await Promise.all(pending);
    };
    const tokenA = crypto.randomUUID();
    const tokenB = crypto.randomUUID();
    const publicView = { owner: OWNER, staff: false, conversation: 'public' };
    await send(first, { ...publicView, type: 'view', token: tokenA });
    await send(second, { ...publicView, type: 'view', token: tokenB });
    const notify = (n: number, backgroundOnly: boolean, token: string, channel = 'private') => ({
      ...publicView,
      type: 'notify',
      token,
      id: `message-${n}`,
      order: order(n),
      conversation: channel === 'private' ? `private:${PEER}` : channel,
      view: 'public',
      destination: channel === 'private' ? { channel, targetUuid: PEER, name: 'Alex' } : { channel },
      title: `Message ${n}`,
      body: '',
      backgroundOnly,
      silent: true,
    });

    await send(second, notify(1, true, tokenB));
    await send(second, notify(2, false, tokenB, 'public'));
    assert.equal(shown.length, 0);

    await Promise.all([
      send(first, notify(3, false, tokenA)),
      send(second, notify(3, false, tokenB)),
      send(second, notify(5, false, tokenB)),
      send(first, notify(4, false, tokenA)),
    ]);
    assert.deepEqual(shown, ['Message 3', 'Message 5']);
    assert.equal(notices.size, 1);
    const [notice] = notices.values();
    assert.equal(notice.title, 'Message 5');
    assert.equal(notice.silent, true);

    const clear = Promise.withResolvers<void>();
    clearDelay = clear.promise;
    const clearing = send(first, { owner: OWNER, type: 'clear' });
    const following = send(second, notify(6, false, tokenB));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(notices.values().next().value?.title, 'Message 5');
    clear.resolve();
    await Promise.all([clearing, following]);
    assert.equal(notices.values().next().value?.title, 'Message 6');
    await send(first, { owner: OWNER, type: 'clear' });
    assert.equal(notices.size, 0);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'self', descriptor);
    else Reflect.deleteProperty(globalThis, 'self');
  }
});
