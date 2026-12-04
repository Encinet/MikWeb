import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextIntlClientProvider } from 'next-intl';
import { act } from 'react';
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
