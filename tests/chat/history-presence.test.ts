import { test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { hasStoredChatHistory } from '@/modules/chat/lib/history/chat-history-presence';

test('fresh visitors skip history code while existing stores and enumeration failures retain account cleanup', async () => {
  vi.stubGlobal('indexedDB', undefined);
  assert.equal(await hasStoredChatHistory(), false);
  vi.stubGlobal('indexedDB', { databases: async () => [] });
  assert.equal(await hasStoredChatHistory(), false);
  vi.stubGlobal('indexedDB', { databases: async () => [{ name: 'unrelated' }] });
  assert.equal(await hasStoredChatHistory(), false);
  vi.stubGlobal('indexedDB', { databases: async () => [{ name: 'mik-chat', version: 2 }] });
  assert.equal(await hasStoredChatHistory(), true);
  vi.stubGlobal('indexedDB', {});
  assert.equal(await hasStoredChatHistory(), true, 'unsupported enumeration must preserve cleanup');
  vi.stubGlobal('indexedDB', {
    databases: async () => {
      throw new DOMException('Restricted', 'SecurityError');
    },
  });
  assert.equal(await hasStoredChatHistory(), true, 'restricted enumeration must preserve cleanup');
});
