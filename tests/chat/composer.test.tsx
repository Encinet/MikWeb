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
