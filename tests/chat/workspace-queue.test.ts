import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messageCursor } from '@/modules/chat/model/chat-reading';
import type { ChatWorkspaceMutation } from '@/modules/chat/model/workspace/chat-workspace';
import {
  emptyChatWorkspace,
  updateChatWorkspace,
} from '@/modules/chat/model/workspace/chat-workspace';
import { appendWorkspaceMutation } from '@/modules/chat/model/workspace/chat-workspace-queue';
import { message, order, OWNER, PEER } from './fixtures';

test('a prolonged failure queues the latest draft and preserves independent preferences and thread operations', () => {
  const destination = { channel: 'private', targetUuid: PEER, name: 'Alex' } as const;
  const encryptedHistory = [
    message({ channel: 'private', targetUuid: OWNER, source: { kind: 'web' }, encrypted: true }),
  ];
  const mutations: ChatWorkspaceMutation[] = [
    { type: 'preferences', value: { saveEncryptedMessages: true }, encryptedHistory },
  ];
  for (let index = 0; index < 200; index++) {
    mutations.push(
      { type: 'draft', key: 'public', text: `Draft ${index}`, at: index },
      { type: 'draft', key: `private:${PEER}`, text: 'Private draft', at: index },
      { type: 'preferences', value: { density: index % 2 ? 'compact' : 'comfortable' } },
      { type: 'preferences', value: { membersVisible: index % 3 === 0 } },
      { type: 'open', destination, at: index },
      { type: 'pin', destination, pinned: true, at: index },
      {
        type: 'close',
        destination,
        through: messageCursor(message({ id: `id-${index}`, order: order(index + 1) })),
        at: index,
      },
      { type: 'pin', destination, pinned: index % 2 === 0, at: index },
      { type: 'open', destination, at: index },
    );
  }
  mutations.push({ type: 'draft', key: 'public', text: '', at: 200 });
  const pending = mutations.reduce<ChatWorkspaceMutation[]>(appendWorkspaceMutation, []);
  assert.equal(pending.length, 6);
  assert.deepEqual(
    pending.reduce(updateChatWorkspace, emptyChatWorkspace()),
    mutations.reduce(updateChatWorkspace, emptyChatWorkspace()),
  );
  assert.equal(pending.find((mutation) => mutation.type === 'preferences')?.encryptedHistory, encryptedHistory);
  const disabled = appendWorkspaceMutation(pending, { type: 'preferences', value: { saveEncryptedMessages: false } });
  assert.equal(disabled.find((mutation) => mutation.type === 'preferences')?.encryptedHistory, undefined);
});
