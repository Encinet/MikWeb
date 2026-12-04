import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextIntlClientProvider } from 'next-intl';
import { act, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import translations from '../../messages/en.json';
import type { ChatConnection } from '@/modules/chat/model/chat-connection';
import { ChatComposer } from '@/modules/chat/ui/composer/chat-composer';
import { createBrowserEnvironment } from '../support/browser-environment';

test('a reconnect click keeps the draft when the button immediately becomes a submit control', async () => {
  const browser = createBrowserEnvironment();
  let sends = 0;
  function Harness() {
    const input = useRef<HTMLInputElement>(null);
    const [connection, setConnection] = useState<ChatConnection>({ status: 'reconnecting' });
    return (
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={translations}>
        <ChatComposer
          title="Public"
          draft="Unsent draft"
          inputRef={input}
          available={connection.status === 'online'}
          hint={null}
          error={null}
          connection={connection}
          connectionMessage={null}
          peers={[]}
          history={[]}
          onChange={() => {}}
          onRetry={() => flushSync(() => setConnection({ status: 'online' }))}
          onSend={() => sends++}
        />
      </NextIntlClientProvider>
    );
  }
  try {
    await act(async () => browser.root.render(<Harness />));
    const button = document.querySelector<HTMLButtonElement>('.chat-send');
    assert.ok(button);
    assert.equal(button.type, 'button');
    const click = new Event('click', { bubbles: true, cancelable: true });
    await act(async () => {
      button.dispatchEvent(click);
    });
    assert.equal(button.type, 'submit');
    assert.equal(click.defaultPrevented, true);
    assert.equal(sends, 0);
    assert.equal(document.querySelector('input')?.value, 'Unsent draft');
  } finally {
    await browser.close();
  }
});

test('the private lock becomes unavailable when the recipient leaves web chat', async () => {
  const browser = createBrowserEnvironment();
  let toggles = 0;
  const chat = translations.chat;
  function Harness({ webAvailable }: { webAvailable: boolean }) {
    const input = useRef<HTMLInputElement>(null);
    return (
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={translations}>
        <ChatComposer
          title="Alex"
          draft="Unsent draft"
          inputRef={input}
          available={webAvailable}
          hint={webAvailable ? null : chat.privateWebOffline}
          error={null}
          connection={{ status: 'online' }}
          connectionMessage={null}
          peers={[]}
          history={[]}
          privacy={{
            gameReadable: false,
            webAvailable,
            onToggle: () => toggles++,
          }}
          onChange={() => {}}
          onRetry={() => {}}
          onSend={() => {}}
        />
      </NextIntlClientProvider>
    );
  }
  try {
    await act(async () => browser.root.render(<Harness webAvailable />));
    const lock = document.querySelector<HTMLButtonElement>('.chat-compose-privacy');
    const send = document.querySelector<HTMLButtonElement>('.chat-send');
    assert.ok(lock && send);
    assert.equal(lock.getAttribute('aria-pressed'), 'true');
    assert.equal(send.disabled, false);

    await act(async () => browser.root.render(<Harness webAvailable={false} />));
    const tooltip = document.querySelector('[role="tooltip"]');
    assert.ok(tooltip);
    assert.equal(tooltip.textContent, chat.privateWebOffline);
    assert.equal(lock.getAttribute('aria-describedby'), tooltip.id);
    assert.equal(lock.parentElement?.getAttribute('aria-describedby'), tooltip.id);
    assert.equal(lock.parentElement?.tabIndex, 0);
    assert.equal(document.querySelector('[role="status"]')?.textContent, '');
    assert.notEqual(send.title, chat.privateWebOffline);
    assert.equal(lock.dataset.state, 'unavailable');
    assert.equal(lock.hasAttribute('aria-pressed'), false);
    assert.equal(lock.disabled, true);
    assert.equal(send.disabled, true);
    await act(async () => lock.click());
    assert.equal(toggles, 0);
    assert.equal(document.querySelector('input')?.value, 'Unsent draft');

    await act(async () => browser.root.render(<Harness webAvailable />));
    assert.equal(lock.parentElement?.hasAttribute('tabindex'), false);
    assert.equal(tooltip.textContent, chat.privateEncrypted);
    assert.equal(lock.disabled, false);
    assert.equal(lock.getAttribute('aria-pressed'), 'true');
  } finally {
    await browser.close();
  }
});
