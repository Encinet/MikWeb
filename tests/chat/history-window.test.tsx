// @vitest-environment happy-dom

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { act } from 'react';

import type { HistoryLease } from '@/modules/chat/lib/history/chat-history';
import {
  loadHistory,
  readHistoryWindow,
  saveHistorySync,
  setStaffHistoryPermission,
  syncHistoryAccount,
} from '@/modules/chat/lib/history/chat-history';
import { deleteChatHistoryDatabase } from '@/modules/chat/lib/history/chat-history-database';
import type { HistorySearchQuery } from '@/modules/chat/lib/history/chat-history-search';
import type { ChatMessage } from '@/modules/chat/model/chat-protocol';
import { emptyChatSearch } from '@/modules/chat/model/chat-search';
import { useChatHistorySearch } from '@/modules/chat/model/history/use-chat-history-search';
import { useChatHistoryWindow } from '@/modules/chat/model/history/use-chat-history-window';

import { test } from '../support/dom-test';
import { until } from '../support/wait-for-react';
import { message, order, OWNER } from './fixtures';

let lease: HistoryLease;
let current: ReturnType<typeof useChatHistoryWindow>;
const read = (conversation: string, before?: string, target?: string, after?: string) =>
  readHistoryWindow(lease, conversation, before, target, after);
function Harness({
  conversation = 'public',
  target,
  allowed = true,
  recent = [],
  archiveRevision,
}: {
  conversation?: string;
  target?: string;
  allowed?: boolean;
  recent?: ChatMessage[];
  archiveRevision?: number;
}) {
  current = useChatHistoryWindow({
    owner: OWNER,
    conversation,
    epoch: lease.epoch,
    recent,
    allowed,
    target,
    archiveRevision,
    read,
  });
  return null;
}
beforeEach(async () => {
  lease = await syncHistoryAccount(OWNER);
  const records = Array.from({ length: 1205 }, (_, index) =>
    message({ id: `record-${index}`, order: order(index + 1) }),
  );
  await saveHistorySync(
    lease,
    'public',
    records,
    undefined,
    { checkpoint: 'a'.repeat(91) },
    new Set(records.map((record) => record.id)),
  );
});
afterEach(async () => {
  await deleteChatHistoryDatabase(() => assert.fail('Leaked connection'));
});
test('conversation windows page into older history, jump beyond the initial cache, and return to latest', async ({
  view,
}) => {
  await view.render(<Harness />);
  await until(() => !current.loading && current.messages.length === 256);
  assert.equal(current.messages[0].id, 'record-949');
  await act(async () => current.earlier());
  await until(() => !current.loading && current.older);
  assert.equal(current.messages.length, 512);
  assert.equal(current.messages[0].id, 'record-693');
  await view.render(<Harness target="record-0" />);
  await until(
    () => !current.loading && !current.awaitingTarget && current.messages[0]?.id === 'record-0',
  );
  assert.equal(
    (await loadHistory(lease)).messages.some((record) => record.id === 'record-0'),
    false,
  );
  await view.render(<Harness />);
  await act(async () => current.latest());
  await until(() => !current.loading && !current.older);
  assert.equal(current.messages.at(-1)?.id, 'record-1204');
});
test('switching conversations and revoking staff never displays a retained window from another scope', async ({
  view,
}) => {
  await setStaffHistoryPermission(OWNER, true);
  await saveHistorySync(
    lease,
    'staff',
    [message({ id: 'secret', channel: 'staff', order: order(2000) })],
    undefined,
    { checkpoint: 'b'.repeat(91) },
    new Set(['secret']),
  );
  await view.render(<Harness conversation="staff" target="secret" />);
  await until(() => current.messages.some((record) => record.id === 'secret'));
  await view.render(<Harness conversation="public" />);
  assert.ok(current.messages.every((record) => record.channel === 'public'));
  await until(() => !current.loading);
  await view.render(<Harness conversation="staff" allowed={false} />);
  assert.deepEqual(current.messages, []);
});

test('paging from a recent memory window has no gaps and can move forward without skipping the middle', async ({
  view,
}) => {
  const snapshot = await loadHistory(lease);
  await view.render(<Harness recent={snapshot.messages} />);
  await until(() => !current.loading && current.messages.length === 512);
  const contiguous = () => {
    const indexes = current.messages.map((record) => Number(record.id.split('-')[1]));
    assert.ok(indexes.every((value, index) => index === 0 || value === indexes[index - 1] + 1));
  };
  assert.equal(current.messages[0].id, 'record-693');
  await act(async () => current.earlier());
  await until(() => !current.loading && current.messages[0]?.id === 'record-437');
  contiguous();
  assert.equal(current.hasNewer, true);
  await act(async () => current.earlier());
  await until(() => !current.loading && current.messages[0]?.id === 'record-181');
  contiguous();
  await act(async () => current.later());
  await until(() => !current.loading && current.messages[0]?.id === 'record-437');
  contiguous();
  await act(async () => current.later());
  await until(() => !current.loading && current.messages.at(-1)?.id === 'record-1204');
  contiguous();
  assert.equal(current.hasNewer, false);
});

test('a backfill makes saved earlier pages available without resetting an open older window', async ({
  view,
}) => {
  await setStaffHistoryPermission(OWNER, true);
  const conversation = 'staff';
  await view.render(<Harness conversation={conversation} />);
  await until(() => !current.loading);
  assert.equal(current.hasMore, false);

  const records = Array.from({ length: 640 }, (_, index) =>
    message({
      id: `private-${index}`,
      channel: 'staff',
      order: order(index + 1),
    }),
  );
  await saveHistorySync(
    lease,
    'staff',
    records,
    undefined,
    { checkpoint: 'c'.repeat(91) },
    new Set(records.map((record) => record.id)),
  );
  await view.render(<Harness conversation={conversation} recent={records} archiveRevision={1} />);
  await until(() => !current.loading && current.hasMore);
  await act(async () => current.earlier());
  await until(() => current.older && !current.loading);
  const oldest = current.messages[0].id;
  assert.equal(current.hasMore, false);
  const lateRecord = message({
    id: 'private-earliest',
    channel: 'staff',
    order: order(0),
  });
  await saveHistorySync(
    lease,
    'staff',
    [lateRecord],
    { checkpoint: 'c'.repeat(91) },
    { checkpoint: 'e'.repeat(91) },
    new Set([lateRecord.id]),
  );
  await view.render(<Harness conversation={conversation} recent={records} archiveRevision={2} />);
  await until(() => current.hasMore);
  assert.equal(current.older, true);
  assert.equal(current.messages[0].id, oldest);
});

test('an open search sees newly synced archive records without changing the query', async ({
  view,
}) => {
  const query: HistorySearchQuery = {
    lease,
    criteria: { ...emptyChatSearch('all'), query: 'archive match' },
    conversation: 'public',
    staff: false,
    templates: {},
  };
  let search!: ReturnType<typeof useChatHistorySearch>;
  function Search({ revision }: { revision: number }) {
    search = useChatHistorySearch(query, revision);
    return null;
  }
  // The fake IndexedDB instance belongs to this test context.
  vi.stubGlobal('Worker', undefined);
  await view.render(<Search revision={0} />);
  await until(() => !search.loading);
  assert.equal(search.failed, false);
  assert.equal(search.page.messages.length, 0);
  const incoming = message({
    id: 'archive-match',
    order: order(2000),
    content: [{ text: 'New archive match' }],
  });
  const saved = await saveHistorySync(
    lease,
    'public',
    [incoming],
    { checkpoint: 'a'.repeat(91) },
    { checkpoint: 'd'.repeat(91) },
    new Set([incoming.id]),
  );
  assert.equal(saved, 'saved');
  await view.render(<Search revision={1} />);
  await until(() => !search.loading && search.page.messages.length === 1);
  assert.equal(search.page.messages[0].id, incoming.id);
});
