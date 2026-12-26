import { vi } from 'bun:test';

import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

/** A fresh window for each render, without replacing Bun's networking and stream APIs. */
export function createBrowserEnvironment() {
  const window = new Window({ url: 'https://example.test/zh-CN/chat' });
  vi.stubGlobal('window', window);
  for (const key of [
    'document',
    'navigator',
    'HTMLElement',
    'HTMLSelectElement',
    'Node',
    'Event',
    'EventTarget',
    'CustomEvent',
    'MutationObserver',
    'ResizeObserver',
    'IntersectionObserver',
  ] as const) {
    vi.stubGlobal(key, window[key]);
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  return {
    window,
    root,
    container,
    async close() {
      try {
        await act(async () => root.unmount());
        await window.happyDOM.close();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  };
}
