'use client';

import type { RefObject } from 'react';
import { useLayoutEffect } from 'react';

import { captureFocusReturn } from '@/shared/lib/focus-return';
import { anchoredSurfacePosition, readSafeViewportBounds } from '@/shared/lib/viewport-bounds';

export function useAppearancePanel(
  ref: RefObject<HTMLDialogElement | null>,
  anchorRef: RefObject<HTMLButtonElement | null>,
  onClose: () => void,
) {
  useLayoutEffect(() => {
    const dialog = ref.current;
    const opener = anchorRef.current;
    if (!dialog || !opener) return;
    const sheetQuery = window.matchMedia('(max-width: 639px)');
    const shortQuery = window.matchMedia('(max-height: 480px)');
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    const focusReturn = captureFocusReturn(opener);
    let modal = false;

    const position = () => {
      const viewport = readSafeViewportBounds();
      dialog.style.setProperty('--appearance-viewport-width', `${viewport.width}px`);
      dialog.style.setProperty('--appearance-viewport-height', `${viewport.height}px`);
      if (modal) return;
      const { top, left } = anchoredSurfacePosition(
        opener.getBoundingClientRect(),
        { width: dialog.offsetWidth, height: dialog.offsetHeight },
        viewport,
        12,
      );
      dialog.style.setProperty('--appearance-panel-top', `${top}px`);
      dialog.style.setProperty('--appearance-panel-left', `${left}px`);
    };
    const present = () => {
      if (dialog.open) dialog.close();
      modal = sheetQuery.matches || shortQuery.matches;
      root.style.overflow = modal ? 'hidden' : previousOverflow;
      if (modal) dialog.showModal();
      else dialog.show();
      position();
      dialog
        .querySelector<HTMLInputElement>('input[name$="-mode"]:checked')
        ?.focus({ preventScroll: true });
    };
    present();

    const cancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancel(event);
    };
    const isInside = (target: EventTarget | null) =>
      target instanceof Node && (dialog.contains(target) || opener.contains(target));
    const pointerdown = (event: PointerEvent) => {
      if (!modal && !isInside(event.target)) onClose();
      if (modal && event.target === dialog) {
        const rect = dialog.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onClose();
      }
    };
    const focusin = (event: FocusEvent) => {
      if (!modal && !isInside(event.target)) onClose();
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position);
    observer?.observe(dialog);
    observer?.observe(opener);
    const listeners = new AbortController();
    const { signal } = listeners;
    dialog.addEventListener('cancel', cancel, { signal });
    document.addEventListener('keydown', keydown, { signal });
    document.addEventListener('pointerdown', pointerdown, { signal });
    document.addEventListener('focusin', focusin, { signal });
    window.addEventListener('scroll', position, { capture: true, signal });
    window.addEventListener('resize', position, { signal });
    window.visualViewport?.addEventListener('resize', position, { signal });
    window.visualViewport?.addEventListener('scroll', position, { signal });
    sheetQuery.addEventListener('change', present, { signal });
    shortQuery.addEventListener('change', present, { signal });
    return () => {
      observer?.disconnect();
      listeners.abort();
      const shouldRestoreFocus =
        dialog.contains(document.activeElement) || document.activeElement === opener;
      if (dialog.open) dialog.close();
      root.style.overflow = previousOverflow;
      if (shouldRestoreFocus) focusReturn.restore();
      else focusReturn.dispose();
    };
  }, [anchorRef, onClose, ref]);
}
