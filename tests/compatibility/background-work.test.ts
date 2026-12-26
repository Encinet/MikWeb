import { onTestFinished, test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { act } from 'react';

import { scheduleBackgroundWork } from '@/shared/lib/background-work';

import { createBackgroundEnvironment } from '../support/background-environment';

test('background work waits for load, respects network/visibility and resumes without overlapping steps', async () => {
  const env = createBackgroundEnvironment();
  let calls = 0;
  let pauses = 0;
  let resolve: ((more: boolean) => void) | undefined;
  const cancel = scheduleBackgroundWork(
    () => {
      calls++;
      return new Promise<boolean>((done) => {
        resolve = done;
      });
    },
    () => {
      pauses++;
    },
  );
  try {
    assert.equal(env.idle.size, 0);
    env.connection.saveData = true;
    env.state.ready = 'complete';
    window.dispatchEvent(new Event('load'));
    assert.equal(env.idle.size, 0);
    env.connection.saveData = false;
    env.connection.effectiveType = '3g';
    env.connection.dispatchEvent(new Event('change'));
    assert.equal(env.idle.size, 0);
    env.connection.effectiveType = '4g';
    env.connection.dispatchEvent(new Event('change'));
    await env.runIdle();
    assert.equal(calls, 1);
    env.connection.dispatchEvent(new Event('change'));
    assert.equal(env.idle.size, 0);
    env.state.visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    assert.ok(pauses > 0);
    await act(async () => {
      resolve?.(true);
    });
    assert.equal(env.idle.size, 0);
    env.state.visibility = 'visible';
    env.state.online = false;
    document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(env.idle.size, 0);
    env.state.online = true;
    window.dispatchEvent(new Event('online'));
    await env.runIdle();
    assert.equal(calls, 2);
    await act(async () => {
      resolve?.(false);
    });
    const previousPauses = pauses;
    env.state.visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(pauses, previousPauses, 'completed work removes its listeners');
  } finally {
    cancel();
    await env.close();
  }
});

test('background imports use a cancellable timer without idle/network APIs and fail silently', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { readyState: 'complete' }));
  vi.stubGlobal('navigator', { onLine: true });
  const step = vi.fn(async () => {
    throw new Error('Offline chunk');
  });
  const cancel = scheduleBackgroundWork(step);
  assert.equal(vi.getTimerCount(), 1);
  cancel();
  assert.equal(vi.getTimerCount(), 0);
  const stop = scheduleBackgroundWork(step);
  onTestFinished(stop);
  await vi.advanceTimersByTimeAsync(999);
  assert.equal(step.mock.calls.length, 0);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(step.mock.calls.length, 1);
  assert.equal(vi.getTimerCount(), 0);
});
