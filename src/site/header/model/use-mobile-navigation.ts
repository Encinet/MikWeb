'use client';

import type { RefObject } from 'react';
import { useEffectEvent, useLayoutEffect } from 'react';

import { captureFocusReturn } from '@/shared/lib/focus-return';
import { isImeComposing } from '@/shared/lib/keyboard-composition';
import { readSafeViewportBounds } from '@/shared/lib/viewport-bounds';

export function useMobileNavigation(
  surfaceRef: RefObject<HTMLElement | null>,
  openerRef: RefObject<HTMLButtonElement | null>,
  isOpen: boolean,
  onClose: () => void,
) {
  const close = useEffectEvent(onClose);
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    const opener = openerRef.current;
    if (!surface || !opener || !isOpen) return;
    const focusReturn = captureFocusReturn(opener);
    let restoreFocus = true;
    const desktop = window.matchMedia('(min-width: 1280px)');
    const position = () => {
      const anchor = opener.getBoundingClientRect();
      const viewport = readSafeViewportBounds();
      const gutter = 16;
      const top = anchor.bottom + 8;
      surface.style.setProperty(
        '--mobile-menu-max-width',
        `${Math.max(0, viewport.width - gutter * 2)}px`,
      );
      surface.style.setProperty(
        '--mobile-menu-max-height',
        `${Math.max(0, viewport.top + viewport.height - top - gutter)}px`,
      );
      const left = Math.max(
        viewport.left + gutter,
        Math.min(anchor.left, viewport.left + viewport.width - surface.offsetWidth - gutter),
      );
      surface.style.setProperty('--mobile-menu-top', `${top}px`);
      surface.style.setProperty('--mobile-menu-left', `${left}px`);
    };
    const resize = () => {
      if (desktop.matches) close();
      else position();
    };
    const scroll = (event: Event) => {
      if (event.target instanceof Node && surface.contains(event.target)) return;
      position();
    };
    const isInside = (target: EventTarget | null) =>
      target instanceof Node && (surface.contains(target) || opener.contains(target));
    const leave = (event: Event) => {
      if (isInside(event.target)) return;
      restoreFocus = false;
      close();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposing(event) || event.key !== 'Escape') return;
      event.preventDefault();
      close();
    };
    surface.querySelector<HTMLElement>('a[href], button')?.focus({ preventScroll: true });
    const listeners = new AbortController();
    const { signal } = listeners;
    document.addEventListener('keydown', keydown, { signal });
    document.addEventListener('pointerdown', leave, { signal });
    document.addEventListener('focusin', leave, { signal });
    desktop.addEventListener('change', resize, { signal });
    window.addEventListener('resize', resize, { signal });
    window.addEventListener('scroll', scroll, { capture: true, signal });
    window.visualViewport?.addEventListener('resize', position, { signal });
    window.visualViewport?.addEventListener('scroll', position, { signal });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position);
    observer?.observe(surface);
    observer?.observe(opener);
    if (opener.parentElement) observer?.observe(opener.parentElement);
    resize();
    return () => {
      observer?.disconnect();
      listeners.abort();
      if (
        restoreFocus &&
        (surface.contains(document.activeElement) ||
          document.activeElement === document.body ||
          document.activeElement === opener)
      )
        focusReturn.restore();
      else focusReturn.dispose();
    };
  }, [isOpen, openerRef, surfaceRef]);
}
