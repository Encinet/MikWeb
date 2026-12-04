import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextIntlClientProvider } from 'next-intl';
import { act, useState } from 'react';
import type { PendingChatMessage } from '@/modules/chat/model/chat-delivery';
import { destinationKey } from '@/modules/chat/model/chat-destination';
import { ChatMessageList } from '@/modules/chat/ui/messages/chat-message-list';
import { useChatScroll } from '@/modules/chat/ui/messages/use-chat-scroll';
import translations from '../../messages/en.json';
import { createBrowserEnvironment } from '../support/browser-environment';
import { message, order, OWNER, PEER, player } from './fixtures';

test('only groups of encrypted private messages show a lock', async () => {
  const browser = createBrowserEnvironment();
  const destination = { channel: 'private', targetUuid: PEER, name: 'Alex' } as const;
  const conversation = destinationKey(destination);
  const createdAt = Date.now();
  const messages = ([true, true, undefined, undefined, true] as const).map((encrypted, index) =>
    message({
      id: `private-${index}`,
      order: order(index + 1),
      createdAt,
      channel: 'private',
      source: { kind: 'web' },
      sender: player(OWNER, 'Owner'),
      targetUuid: PEER,
      encrypted,
    }),
  );
  function Timeline() {
    return (
      <ChatMessageList
        conversation={conversation}
        destination={destination}
        title="Alex"
        owner={OWNER}
        name="Owner"
        messages={messages}
        pending={[{ requestId: 'pending', destination, text: 'Sending', createdAt, status: 'sending' }]}
        jump={null}
        paused={false}
        scroll={useChatScroll(conversation)}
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
  try {
    await act(async () => browser.root.render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={translations}>
        <Timeline />
      </NextIntlClientProvider>,
    ));
    const encrypted = translations.chat.privateEncryptedLabel;
    assert.deepEqual(
      [...document.querySelectorAll('.chat-message')].map((row) =>
        row.querySelector('.chat-message__privacy')?.textContent,
      ),
      [encrypted, undefined, undefined, undefined, encrypted, undefined],
    );
    assert.deepEqual(
      [...document.querySelectorAll('[data-chat-message]')].map((row) =>
        document.getElementById(row.getAttribute('aria-describedby') ?? '')?.textContent,
      ),
      [encrypted, encrypted, undefined, undefined, encrypted],
    );
    assert.equal(document.querySelector('[data-delivery="sending"]')?.getAttribute('aria-describedby'), null);
  } finally {
    await browser.close();
  }
});

test('a confirmed private send uses the normal message row and still offers debug details', async () => {
  const browser = createBrowserEnvironment();
  const destination = { channel: 'private', targetUuid: PEER, name: 'Alex' } as const;
  const conversation = destinationKey(destination);
  const createdAt = Date.now();
  const send: PendingChatMessage = {
    requestId: 'private-send',
    destination,
    text: 'Hello',
    createdAt,
    encrypted: true,
    status: 'sending',
    diagnostics: { via: 'page', steps: [{ stage: 'started', at: createdAt }] },
  };
  const confirmed = message({
    id: 'confirmed-private',
    requestId: send.requestId,
    createdAt,
    channel: 'private',
    sender: player(OWNER, 'Owner'),
    targetUuid: PEER,
    encrypted: true,
    content: [{ text: send.text }],
  });

  function Timeline({ sent }: { sent: boolean }) {
    return (
      <ChatMessageList
        conversation={conversation}
        destination={destination}
        title={destination.name}
        owner={OWNER}
        name="Owner"
        messages={sent ? [confirmed] : []}
        pending={[sent ? { ...send, messageId: confirmed.id, status: 'decrypted' } : send]}
        jump={null}
        paused={false}
        scroll={useChatScroll(conversation)}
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
  async function render(sent: boolean) {
    await act(async () => browser.root.render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={translations}>
        <Timeline sent={sent} />
      </NextIntlClientProvider>,
    ));
  }

  try {
    await render(false);
    const row = document.querySelector('.chat-message__line');
    assert.ok(row);
    assert.ok(row.querySelector('.chat-delivery-indicator'));

    await render(true);
    assert.equal(document.querySelector('[data-chat-message="confirmed-private"]'), row);
    assert.equal(row.querySelectorAll('.chat-delivery-indicator').length, 0);
    const menuTrigger = row.querySelector<HTMLButtonElement>('[data-chat-context-keyboard]');
    assert.ok(menuTrigger);
    await act(async () => menuTrigger.click());
    assert.equal(
      document.querySelector('[role="menuitem"][aria-haspopup="dialog"]')?.textContent,
      translations.chat.diagnostics.view,
    );
  } finally {
    await browser.close();
  }
});

test('the top marker reveals earlier timeline rows before requesting older local history', async () => {
  const browser = createBrowserEnvironment();
  let enterTop: (() => void) | undefined;
  globalThis.IntersectionObserver = class extends IntersectionObserver {
    constructor(private callback: IntersectionObserverCallback, private options?: IntersectionObserverInit) {
      super(callback, options);
    }

    override observe(target: Element) {
      if (target.classList.contains('chat-history-sentinel')) {
        assert.ok(this.options?.root === document.querySelector('.chat-log'));
        enterTop = () => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this);
      } else super.observe(target);
    }
  };
  const destination = { channel: 'public' } as const;
  const initial = Array.from({ length: 110 }, (_, index) =>
    message({ id: `recent-${index}`, order: order(index + 2) }),
  );
  let archiveReads = 0;
  function Timeline() {
    const [messages, setMessages] = useState(initial);
    return (
      <ChatMessageList
        conversation="public"
        destination={destination}
        title="Public"
        owner={OWNER}
        name="Owner"
        messages={messages}
        pending={[]}
        jump={null}
        paused={false}
        scroll={useChatScroll('public')}
        onRead={() => {}}
        onRestore={() => {}}
        onJumpComplete={() => {}}
        onMention={() => {}}
        onPrivate={() => {}}
        showActivity
        historyStatus="current"
        hasMoreLocal={messages === initial}
        onLoadEarlier={() => {
          archiveReads++;
          setMessages([message({ id: 'earliest', order: order(1) }), ...initial]);
        }}
      />
    );
  }
  const firstId = () => document.querySelector<HTMLElement>('[data-chat-message]')?.dataset.chatMessage;
  try {
    await act(async () => browser.root.render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={translations}>
        <Timeline />
      </NextIntlClientProvider>,
    ));
    assert.equal(firstId(), 'recent-10');
    assert.ok(enterTop);
    await act(async () => enterTop?.());
    assert.equal(firstId(), 'recent-0');
    assert.equal(archiveReads, 0);
    await act(async () => enterTop?.());
    assert.equal(firstId(), 'earliest');
    assert.equal(archiveReads, 1);
    assert.equal(document.querySelector('.chat-history-sentinel'), null);
  } finally {
    await browser.close();
  }
});
