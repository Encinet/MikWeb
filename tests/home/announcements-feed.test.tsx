// @vitest-environment happy-dom

import { expect, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { act, Activity } from 'react';

import type { AnnouncementItem } from '@/modules/announcement/model/announcement-types';
import { useAnnouncementsFeed } from '@/modules/announcement/model/use-announcements-feed';
import { dataApiUrl } from '@/shared/api/data-api-url';
import {
  clearFetchValidatedJsonBrowserCache,
  writeFetchValidatedJsonBrowserCache,
} from '@/shared/api/fetch-validated-json';

import { test as base } from '../support/dom-test';

const older = { timestamp: '2026-11-11T00:00:00Z', content: 'Older announcement' };
const latest = { timestamp: '2026-11-12T00:00:00Z', content: 'Latest announcement' };

function FeedConsumer({
  onState,
}: {
  onState: (state: ReturnType<typeof useAnnouncementsFeed>) => void;
}) {
  onState(useAnnouncementsFeed({ fallbackErrorMessage: 'Unavailable' }));
  return null;
}

const test = base.extend('feed', ({ view }, context) => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  context.onCleanup(() => {
    vi.useRealTimers();
    clearFetchValidatedJsonBrowserCache();
  });
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  let response = async () => Response.json([older]);
  const requests: { url: string; cache: RequestCache | undefined }[] = [];
  let state: ReturnType<typeof useAnnouncementsFeed> | undefined;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), cache: init?.cache });
    return response();
  });

  return {
    requests,
    current() {
      assert.ok(state);
      return state;
    },
    respond(data: AnnouncementItem[] | (() => Promise<Response>)) {
      response = typeof data === 'function' ? data : async () => Response.json(data);
    },
    render: (mode: 'visible' | 'hidden' = 'visible') =>
      view.render(
        <Activity mode={mode}>
          <FeedConsumer
            onState={(value) => {
              state = value;
            }}
          />
        </Activity>,
      ),
    advance: (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      }),
    async visibility(value: 'visible' | 'hidden') {
      visibility.mockReturnValue(value);
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    },
    async online(value: boolean) {
      online.mockReturnValue(value);
      await act(async () => window.dispatchEvent(new Event(value ? 'online' : 'offline')));
    },
  };
});

test('announcement polling bypasses old browser snapshots and updates the mounted feed', async ({
  feed,
}) => {
  writeFetchValidatedJsonBrowserCache({
    key: dataApiUrl('/announcements'),
    data: [{ ...older, content: 'Cached announcement' }],
    ttlMs: 300_000,
  });
  await feed.render();
  expect(feed.current().announcements).toStrictEqual([older]);
  assert.equal(feed.current().isLoading, false);
  feed.respond([older, latest]);
  await feed.advance(30_000);
  expect(feed.current().announcements).toStrictEqual([latest, older]);
  assert.equal(feed.requests.length, 2);
  assert.ok(
    feed.requests.every(
      (request) => request.url === dataApiUrl('/announcements') && request.cache === 'no-store',
    ),
  );
});

test('hidden and offline feeds pause; returning, restoring and reconnecting refresh automatically', async ({
  feed,
}) => {
  await feed.render();
  await feed.visibility('hidden');
  await feed.advance(60_000);
  assert.equal(feed.requests.length, 1);
  assert.equal(vi.getTimerCount(), 0);
  feed.respond([latest]);
  await feed.visibility('visible');
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('pageshow'));
  });
  assert.equal(feed.requests.length, 2, 'paired resume events share one refresh');
  expect(feed.current().announcements).toStrictEqual([latest]);
  await feed.online(false);
  await feed.advance(60_000);
  assert.equal(feed.requests.length, 2);
  await feed.online(true);
  assert.equal(feed.requests.length, 3);
  await feed.advance(5000);
  await act(async () => window.dispatchEvent(new Event('pageshow')));
  assert.equal(feed.requests.length, 4);
  await feed.advance(5000);
  await act(async () => window.dispatchEvent(new Event('focus')));
  assert.equal(feed.requests.length, 5);
});

test('failed refreshes retain readable announcements and the next poll recovers', async ({
  feed,
}) => {
  await feed.render();
  feed.respond(async () => new Response('{}', { status: 503 }));
  await feed.advance(30_000);
  expect(feed.current().announcements).toStrictEqual([older]);
  assert.equal(feed.current().errorMessage, null);
  assert.equal(feed.current().isLoading, false);
  feed.respond([latest]);
  await feed.advance(30_000);
  expect(feed.current().announcements).toStrictEqual([latest]);
  assert.equal(feed.requests.length, 3);
});

test('an initial failure retries automatically and a successful empty feed clears old announcements', async ({
  feed,
}) => {
  feed.respond(async () => new Response('{}', { status: 503 }));
  await feed.render();
  assert.equal(feed.current().errorMessage, 'Unavailable');
  assert.equal(feed.current().isLoading, false);
  feed.respond([older]);
  await feed.advance(30_000);
  expect(feed.current().announcements).toStrictEqual([older]);
  assert.equal(feed.current().errorMessage, null);
  feed.respond([]);
  await feed.advance(30_000);
  expect(feed.current().announcements).toStrictEqual([]);
  assert.equal(feed.current().errorMessage, null);
});

test('opening the feed shares pending work and late responses cannot overwrite a restored page', async ({
  feed,
}) => {
  const pending = Promise.withResolvers<Response>();
  await feed.render();
  feed.respond(() => pending.promise);
  await act(async () => feed.current().refresh());
  await act(async () => feed.current().refresh());
  await feed.advance(60_000);
  assert.equal(feed.requests.length, 2, 'refreshes never overlap');
  expect(feed.current().announcements).toStrictEqual([older]);
  assert.equal(feed.current().isLoading, false);
  await feed.render('hidden');
  assert.equal(vi.getTimerCount(), 0);
  await feed.advance(60_000);
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    feed.current().refresh();
  });
  assert.equal(feed.requests.length, 2, 'inactive pages have no polling or resume listeners');
  feed.respond([latest]);
  await feed.render('visible');
  assert.equal(feed.requests.length, 3);
  await act(async () => {
    pending.resolve(Response.json([older]));
  });
  expect(feed.current().announcements).toStrictEqual([latest]);
  assert.equal(vi.getTimerCount(), 1);
});
