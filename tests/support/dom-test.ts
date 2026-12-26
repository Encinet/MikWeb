import { test as base, vi } from 'bun:test';

import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

// Bun owns the Happy DOM window. Each test owns its React tree.
export const test = base.extend('view', ({}, context) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  context.onCleanup(async () => {
    try {
      await act(async () => root.unmount());
    } finally {
      container.remove();
      vi.unstubAllGlobals();
    }
  });
  return {
    container,
    render: (children: ReactNode) => act(async () => root.render(children)),
  };
});
