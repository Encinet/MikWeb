'use client';

import { useSelectedLayoutSegment } from 'next/navigation';
import { type ReactNode, useLayoutEffect } from 'react';

/** Mount site navigation on the routes where visitors can use its links. */
export function SiteNavigation({ children }: { children: ReactNode }) {
  return useSelectedLayoutSegment() === 'chat' ? null : children;
}

export function FullscreenPage({ mode }: { mode: 'chat' | 'map' }) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.fullscreenPage = mode;

    // Next keeps the DOM of previously visited routes but disconnects their layout effects.
    return () => {
      if (root.dataset.fullscreenPage === mode) delete root.dataset.fullscreenPage;
    };
  }, [mode]);

  return null;
}
