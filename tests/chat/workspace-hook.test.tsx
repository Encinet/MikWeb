// @vitest-environment happy-dom

import 'fake-indexeddb/auto';
import { beforeEach, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { act } from 'react';

import type { HistoryLease } from '@/modules/chat/lib/history/chat-history';
import {
  clearHistoryThrough,
  loadChatWorkspace,
  resetHistory,
  saveChatWorkspace,
  setStaffHistoryPermission,
  syncHistoryAccount,
} from '@/modules/chat/lib/history/chat-history';
import { useChatWorkspace } from '@/modules/chat/model/workspace/use-chat-workspace';

import { test } from '../support/dom-test';
import { until } from '../support/wait-for-react';
import { OTHER, OWNER, PEER } from './fixtures';

let current: ReturnType<typeof useChatWorkspace> | null;

function Harness({ lease, staff = false }: { lease: HistoryLease; staff?: boolean }) {
  current = useChatWorkspace(lease, staff);
  return <output>{JSON.stringify(current.workspace)}</output>;
}

function state() {
  assert.ok(current);
  return current;
}

function simulateFullStorage() {
  const storage = { full: true, successfulWrites: 0 };
  const transaction = IDBDatabase.prototype.transaction;
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
    this: IDBDatabase,
    ...args
  ) {
    if (args[1] === 'readwrite') {
      if (storage.full) throw new Error('Storage is full');
      storage.successfulWrites++;
    }
    return transaction.apply(this, args);
  });
  return storage;
}

beforeEach(async () => {
  current = null;
  await syncHistoryAccount(null);
});

test('rapid edits are saved in order and restored by a fresh hook instance', async ({ view }) => {
  const lease = await syncHistoryAccount(OWNER);
  await view.render(<Harness lease={lease} />);
  await act(async () => {
    for (const text of ['H', 'He', 'Hello'])
      state().mutate({ type: 'draft', key: 'public', text, at: Date.now() });
    state().mutate({ type: 'preferences', value: { density: 'compact' } });
  });
  await until(
    () =>
      state().workspace.drafts.public?.text === 'Hello' &&
      state().workspace.preferences.density === 'compact',
  );
  await until(() => !state().storageFailed);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  assert.equal((await loadChatWorkspace(lease))?.drafts.public.text, 'Hello');
  assert.equal(state().getDraft('public'), 'Hello');
  await view.render(<Harness key="fresh" lease={lease} />);
  await until(() => state().workspace.drafts.public?.text === 'Hello');
  assert.equal(state().restoredCount, 1);
});

test('long-idle drafts and closed conversations survive storage reloads and later preference writes', async ({
  view,
}) => {
  const lease = await syncHistoryAccount(OWNER);
  await saveChatWorkspace(lease, { type: 'preferences', value: { savePrivateDrafts: true } });
  const savedAt = Date.now();
  const privateKey = `private:${PEER}`;
  await saveChatWorkspace(lease, {
    type: 'draft',
    key: 'public',
    text: 'Keep public draft',
    at: savedAt,
  });
  await saveChatWorkspace(lease, {
    type: 'draft',
    key: privateKey,
    text: 'Keep private draft',
    at: savedAt,
  });
  await saveChatWorkspace(lease, {
    type: 'open',
    destination: { channel: 'private', targetUuid: PEER, name: 'Alex' },
    at: savedAt,
  });
  await saveChatWorkspace(lease, {
    type: 'close',
    destination: { channel: 'private', targetUuid: OTHER, name: 'Blair' },
    through: null,
    at: savedAt,
  });
  vi.spyOn(Date, 'now').mockReturnValue(savedAt + 366 * 86_400_000);
  await saveChatWorkspace(lease, { type: 'preferences', value: { density: 'compact' } });
  await view.render(<Harness lease={lease} />);
  await until(() => state().restoredCount === 2);
  assert.equal(state().getDraft('public'), 'Keep public draft');
  assert.equal(state().getDraft(privateKey), 'Keep private draft');
  assert.ok(state().workspace.threads[privateKey]);
  assert.deepEqual(state().workspace.threads[`private:${OTHER}`], {
    name: 'Blair',
    updatedAt: savedAt,
    pinned: false,
    closed: true,
    closedThrough: null,
  });
  assert.equal(state().workspace.preferences.density, 'compact');
  assert.equal((await loadChatWorkspace(lease))?.drafts[privateKey].updatedAt, savedAt);
});

test('a failed storage write keeps the new draft visible and retrying preserves the latest edit', async ({
  view,
}) => {
  const lease = await syncHistoryAccount(OWNER);
  await saveChatWorkspace(lease, { type: 'preferences', value: { savePrivateDrafts: true } });
  await saveChatWorkspace(lease, {
    type: 'draft',
    key: 'public',
    text: 'Old draft',
    at: Date.now(),
  });
  await view.render(<Harness lease={lease} />);
  await until(() => state().workspace.drafts.public?.text === 'Old draft');
  const storage = simulateFullStorage();
  await act(async () =>
    state().mutate({ type: 'draft', key: 'public', text: 'Unsaved new draft', at: Date.now() }),
  );
  await until(() => state().storageFailed);
  await act(async () => {
    window.dispatchEvent(new Event('mik-chat-workspace-change'));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.equal(state().workspace.drafts.public.text, 'Unsaved new draft');
  assert.equal(state().storageFailed, true);
  await act(async () => {
    for (let index = 0; index < 200; index++) {
      state().mutate({ type: 'draft', key: 'public', text: `Unsaved ${index}`, at: Date.now() });
      state().mutate({ type: 'preferences', value: { density: 'compact' } });
    }
    state().mutate({ type: 'draft', key: `private:${PEER}`, text: 'Private', at: Date.now() });
  });
  storage.full = false;
  await act(async () =>
    state().mutate({ type: 'draft', key: 'public', text: 'Latest draft', at: Date.now() }),
  );
  await until(() => !state().storageFailed);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const restored = await loadChatWorkspace(lease);
  assert.equal(restored?.drafts.public.text, 'Latest draft');
  assert.equal(restored?.drafts[`private:${PEER}`].text, 'Private');
  assert.equal(restored?.preferences.density, 'compact');
  assert.ok(storage.successfulWrites <= 3, `Recovered with ${storage.successfulWrites} writes`);
});

test('permission loss removes staff drafts from stable getters and stale edit callbacks', async ({
  view,
}) => {
  const lease = await syncHistoryAccount(OWNER);
  await setStaffHistoryPermission(OWNER, true);
  await saveChatWorkspace(lease, {
    type: 'draft',
    key: 'staff',
    text: 'Staff only',
    at: Date.now(),
  });
  await view.render(<Harness lease={lease} staff />);
  await until(() => state().getDraft('staff') === 'Staff only');
  const previous = state();
  await view.render(<Harness lease={lease} staff={false} />);
  assert.equal(previous.getDraft('staff'), '');
  await act(async () =>
    previous.mutate({ type: 'draft', key: 'staff', text: 'Stale staff edit', at: Date.now() }),
  );
  assert.equal(state().getDraft('staff'), '');
  assert.equal(state().workspace.drafts.staff, undefined);
  await act(async () => {
    assert.equal((await loadChatWorkspace(lease))?.drafts.staff.text, 'Staff only');
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
});

test('staff drafts waiting on a failed write are discarded when permission is lost', async ({
  view,
}) => {
  const lease = await syncHistoryAccount(OWNER);
  await setStaffHistoryPermission(OWNER, true);
  await view.render(<Harness lease={lease} staff />);
  const storage = simulateFullStorage();
  await act(async () =>
    state().mutate({ type: 'draft', key: 'staff', text: 'Do not resurrect', at: Date.now() }),
  );
  await until(() => state().storageFailed);
  await view.render(<Harness lease={lease} staff={false} />);
  storage.full = false;
  await view.render(<Harness lease={lease} staff />);
  await act(async () =>
    state().mutate({ type: 'draft', key: 'public', text: 'Public', at: Date.now() }),
  );
  await until(() => !state().storageFailed);
  assert.equal(state().getDraft('staff'), '');
  assert.equal((await loadChatWorkspace(lease))?.drafts.staff, undefined);
});

test('clearing records in another tab immediately clears the hook when the epoch changes', async ({
  view,
}) => {
  const lease = await syncHistoryAccount(OWNER);
  await saveChatWorkspace(lease, {
    type: 'draft',
    key: 'public',
    text: 'Clear me',
    at: Date.now(),
  });
  await view.render(<Harness lease={lease} />);
  await until(() => Boolean(state().workspace.drafts.public));
  const next = await resetHistory(OWNER);
  assert.ok(next);
  const previousMutate = state().mutate;
  await view.render(<Harness lease={next} />);
  await act(async () =>
    previousMutate({ type: 'draft', key: 'public', text: 'Stale edit', at: Date.now() }),
  );
  assert.deepEqual(state().workspace.drafts, {});
  assert.equal(state().getDraft('public'), '');
});

test('unsaved in-memory drafts survive preference writes while saving is disabled', async ({
  view,
}) => {
  await syncHistoryAccount(OWNER);
  const lease = await resetHistory(OWNER, false);
  assert.ok(lease);
  await view.render(<Harness lease={lease} />);
  await act(async () => {
    state().mutate({ type: 'draft', key: 'public', text: 'Memory only', at: Date.now() });
    state().mutate({ type: 'preferences', value: { membersVisible: false } });
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  assert.equal(state().workspace.drafts.public.text, 'Memory only');
  assert.deepEqual((await loadChatWorkspace(lease))?.drafts, {});
  assert.equal((await loadChatWorkspace(lease))?.preferences.membersVisible, false);
});

test('message-only cleanup preserves unsaved draft mutations while replacing the history write lease', async ({
  view,
}) => {
  const lease = await syncHistoryAccount(OWNER);
  await view.render(<Harness lease={lease} />);
  const storage = simulateFullStorage();
  await act(async () =>
    state().mutate({ type: 'draft', key: 'public', text: 'Keep unsaved draft', at: Date.now() }),
  );
  await until(() => state().storageFailed);
  storage.full = false;
  let next: HistoryLease | null = null;
  await act(async () => {
    next = await clearHistoryThrough(OWNER, { channel: 'private', through: Date.now() });
  });
  assert.ok(next);
  await view.render(<Harness lease={next as HistoryLease} />);
  assert.equal(state().getDraft('public'), 'Keep unsaved draft');
  await act(async () => state().mutate({ type: 'preferences', value: { density: 'compact' } }));
  await until(() => !state().storageFailed);
  assert.equal((await loadChatWorkspace(next))?.drafts.public.text, 'Keep unsaved draft');
});
