import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

import { act } from 'react';

// Keep the entire delay inside act so IndexedDB updates flush before each check.
export async function until(check: () => boolean) {
  const deadline = performance.now() + 2000;
  while (!check() && performance.now() < deadline) await act(() => delay(5));
  assert.ok(check(), 'React updates did not settle');
}
