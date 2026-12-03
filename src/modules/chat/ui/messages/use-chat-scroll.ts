'use client';

import type { UIEvent } from 'react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { finishChatRegrouping } from '@/modules/chat/ui/messages/chat-regroup-motion';

interface ScrollPosition {
  top: number;
  atBottom: boolean;
  count: number;
}

/** Conversation positions survive switching rooms and the full-screen connection gate. */
export function useChatScroll(conversation: string) {
  const log = useRef<HTMLDivElement | null>(null);
  const positions = useRef(new Map<string, ScrollPosition>());
  const nearBottom = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [insets, setInsets] = useState({ top: 0, bottom: 0 });

  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      log.current = element;
      const stream = element.parentElement;
      const conversationFrame = element.closest('.chat-conversation');
      const header = conversationFrame?.querySelector<HTMLElement>(':scope > .chat-topbar');
      const composer = conversationFrame?.querySelector<HTMLElement>(':scope > .chat-compose-area');
      let measured: typeof insets | undefined;
      const measureInsets = () => {
        const top = header?.offsetHeight ?? 0;
        const bottom = composer?.offsetHeight ?? 0;
        if (measured?.top === top && measured.bottom === bottom) return;
        stream?.style.setProperty('--chat-top-inset', `${top}px`);
        stream?.style.setProperty('--chat-bottom-inset', `${bottom}px`);
        measured = { top, bottom };
        setInsets(measured);
      };
      measureInsets();
      const previous = positions.current.get(conversation);
      element.scrollTop = previous?.atBottom === false ? previous.top : element.scrollHeight;
      nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
      setAtBottom(nearBottom.current);
      const observer = new ResizeObserver(() => {
        measureInsets();
        if (nearBottom.current) element.scrollTop = element.scrollHeight;
        nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        setAtBottom(nearBottom.current);
      });
      observer.observe(element);
      if (element.firstElementChild) observer.observe(element.firstElementChild);
      if (header) observer.observe(header);
      if (composer) observer.observe(composer);
      return () => {
        observer.disconnect();
        positions.current.set(conversation, {
          top: element.scrollTop,
          atBottom: nearBottom.current,
          count: element.querySelectorAll('[data-chat-message]').length,
        });
        if (log.current === element) log.current = null;
      };
    },
    [conversation],
  );

  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    setAtBottom(nearBottom.current);
  }, []);

  const toLatest = useCallback(() => {
    finishChatRegrouping(log.current);
    nearBottom.current = true;
    setAtBottom(true);
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, []);

  const toMessage = useCallback((id: string, focus = false) => {
    const element = log.current;
    const message = Array.from(
      element?.querySelectorAll<HTMLElement>('[data-chat-message]') ?? [],
    ).find((node) => node.dataset.chatMessage === id);
    if (!element || !message) return;
    const disclosure = message.closest('details');
    if (disclosure) disclosure.open = true;
    finishChatRegrouping(element);
    const inset = parseFloat(getComputedStyle(element).getPropertyValue('--chat-top-inset')) || 0;
    const top =
      element.scrollTop +
      message.getBoundingClientRect().top -
      element.getBoundingClientRect().top -
      element.clientTop -
      inset -
      24;
    element.scrollTop = Math.max(0, Math.min(top, element.scrollHeight - element.clientHeight));
    nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    setAtBottom(nearBottom.current);
    if (focus) message.focus({ preventScroll: true });
  }, []);
  const initialView = useCallback(() => positions.current.get(conversation), [conversation]);

  return useMemo(
    () => ({ attach, atBottom, insets, onScroll, toLatest, toMessage, initialView, log }),
    [attach, atBottom, insets, onScroll, toLatest, toMessage, initialView],
  );
}
