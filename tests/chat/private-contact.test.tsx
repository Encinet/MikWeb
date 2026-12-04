import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextIntlClientProvider } from 'next-intl';
import { act } from 'react';
import { ChatPrivateContact } from '@/modules/chat/ui/settings/chat-private-identities';
import translations from '../../messages/en.json';
import { createBrowserEnvironment } from '../support/browser-environment';
import { PEER } from './fixtures';

for (const [pin, opens, name] of [
  ['unchecked', false, 'keeps fingerprint comparison optional during normal chat'],
  ['changed', true, 'opens fingerprint comparison after the contact identity changes'],
] as const) {
  test(name, async () => {
    const browser = createBrowserEnvironment();
    const own = 'A'.repeat(64);
    const other = 'B'.repeat(64);
    const labels = translations.chat.privateIdentity;
    try {
      await act(async () => browser.root.render(
        <NextIntlClientProvider locale="en" timeZone="UTC" messages={translations}>
          <ChatPrivateContact
            identity={{ ready: true, request: async () => ({ type: 'contact', own, other, pin }) }}
            contact={{ uuid: PEER, name: 'Alex' }}
            close={() => {}}
          />
        </NextIntlClientProvider>,
      ));
      const dialog = document.querySelector('dialog[open]');
      assert.ok(dialog);
      assert.equal(dialog.querySelector('h2')?.textContent, labels.securityTitle.replace('{name}', 'Alex'));
      const details = dialog.querySelector('details');
      assert.ok(details);
      assert.equal(details.open, opens);
      assert.equal(details.querySelector('summary')?.textContent, labels.fingerprints);
      assert.equal(dialog.textContent?.includes(labels.changedInstruction), opens);
      assert.equal(dialog.textContent?.includes(labels.encryptionDescription), !opens);
      assert.equal(details.querySelector('form code')?.textContent, other);
    } finally {
      await browser.close();
    }
  });
}
