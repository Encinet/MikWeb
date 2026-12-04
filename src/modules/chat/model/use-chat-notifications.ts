'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';

import { registerChatNotificationWorker } from '@/modules/chat/lib/chat-notifications';
import type { ChatDestination } from '@/modules/chat/model/chat-destination';
import { destinationKey, readChatDestination } from '@/modules/chat/model/chat-destination';
import {
  CHAT_NOTIFICATION_PREFERENCES,
  DEFAULT_NOTIFICATION_PREFERENCES,
  chatNotificationWanted,
  loadChatNotificationPreferences,
} from '@/modules/chat/model/chat-notification-preferences';
import type { ChatNotificationPreferences } from '@/modules/chat/model/chat-notification-preferences';
import type { ChatAccess, ChatUserMessage } from '@/modules/chat/model/chat-protocol';
import { messageConversation, messageDestination } from '@/modules/chat/model/chat-protocol';

const PREFERENCE = 'mik-chat-notifications';
let registration: Promise<ServiceWorkerRegistration> | undefined;

function supported() {
  return (
    window.isSecureContext &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'ServiceWorkerRegistration' in window &&
    'showNotification' in ServiceWorkerRegistration.prototype
  );
}

function enabled() {
  try {
    return (
      supported() &&
      Notification.permission === 'granted' &&
      localStorage.getItem(PREFERENCE) === 'on'
    );
  } catch {
    return false;
  }
}

function worker() {
  registration ??= registerChatNotificationWorker()
    .then(async () => navigator.serviceWorker.ready)
    .catch((error: unknown) => {
      registration = undefined;
      throw error;
    });
  return registration;
}

function messagePreview(message: ChatUserMessage): string {
  const text = message.content
    .map((part) => part.text)
    .join('')
    .replace(/\s+/gu, ' ')
    .trim();
  if (text.length <= 256) return text;
  let preview = text.slice(0, 255);
  const last = preview.charCodeAt(preview.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) preview = preview.slice(0, -1);
  return `${preview}…`;
}

function notificationText(
  message: ChatUserMessage,
  preview: ChatNotificationPreferences['preview'],
  t: ReturnType<typeof useTranslations<'chat'>>,
) {
  const generic = t('notifications.newMessage');
  if (preview === 'hidden') return { title: t('title'), body: generic };
  const title =
    message.channel === 'private'
      ? message.sender.name
      : t(message.mentioned ? 'notifications.mentionTitle' : 'notifications.channelTitle', {
          name: message.sender.name,
          channel: t(`channels.${message.channel}`),
        });
  const body = message.encrypted
    ? t('notifications.encryptedBody')
    : preview === 'message'
      ? messagePreview(message) || generic
      : generic;
  return { title, body };
}

export function useChatNotifications(
  owner: string,
  destination: ChatDestination,
  onOpen: (destination: ChatDestination) => void,
  active: boolean,
  staff: boolean,
) {
  const t = useTranslations('chat');
  const [status, setStatus] = useState<'unsupported' | 'off' | 'on' | 'denied' | 'error'>('off');
  const [busy, setBusy] = useState(false);
  const [preferences, setPreferences] = useState(DEFAULT_NOTIFICATION_PREFERENCES);
  const [preferencesError, setPreferencesError] = useState(false);
  const preferencesRef = useRef(preferences);
  const open = useRef(onOpen);
  const token = useRef('');
  const key = destinationKey(destination);

  useEffect(() => {
    open.current = onOpen;
  }, [onOpen]);

  useEffect(() => {
    const currentToken = crypto.randomUUID();
    token.current = currentToken;
    setBusy(false);
    const sync = () => {
      if (!supported()) setStatus('unsupported');
      else if (Notification.permission === 'denied') setStatus('denied');
      else setStatus(enabled() ? 'on' : 'off');
    };
    const syncPreferences = () => {
      const value = loadChatNotificationPreferences();
      preferencesRef.current = value;
      setPreferences(value);
    };
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === CHAT_NOTIFICATION_PREFERENCES) syncPreferences();
      if (event.key === null || event.key === PREFERENCE) sync();
    };
    const focus = () => {
      sync();
      syncPreferences();
    };
    const receive = async (event: MessageEvent<unknown>) => {
      if (
        event.origin !== window.location.origin ||
        !(event.source instanceof ServiceWorker) ||
        !registration ||
        event.source !== (await registration.catch(() => undefined))?.active ||
        token.current !== currentToken
      )
        return;
      const data = event.data as { type?: unknown; owner?: unknown; destination?: unknown } | null;
      if (data?.type !== 'mik-chat-notification-open' || data.owner !== owner) return;
      const destination = readChatDestination(data.destination);
      if (destination) open.current(destination);
    };
    focus();
    window.addEventListener('storage', storage);
    window.addEventListener('focus', focus);
    navigator.serviceWorker?.addEventListener('message', receive);
    // A notification may open a new tab after the previous chat tab was closed.
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const conversation = fragment.get('chat');
    if (fragment.get('owner') === owner && conversation) {
      const destination = readChatDestination(
        conversation.startsWith('private:')
          ? { channel: 'private', targetUuid: conversation.slice(8), name: conversation.slice(8) }
          : { channel: conversation },
      );
      if (destination) open.current(destination);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    return () => {
      if (token.current === currentToken) token.current = '';
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', focus);
      navigator.serviceWorker?.removeEventListener('message', receive);
      if (registration)
        void registration
          .then((value) => {
            value.active?.postMessage({ type: 'release', owner, token: currentToken });
          })
          .catch(() => undefined);
    };
  }, [owner]);

  useEffect(() => {
    const remaining = preferences.pausedUntil - Date.now();
    if (remaining <= 0) return;
    const timeout = window.setTimeout(() => {
      // The absolute deadline is checked on every arrival, even in a suspended tab.
      if (preferencesRef.current.pausedUntil === preferences.pausedUntil) {
        setPreferences({ ...preferencesRef.current, pausedUntil: 0 });
      }
    }, remaining);
    return () => window.clearTimeout(timeout);
  }, [preferences.pausedUntil]);

  useEffect(() => {
    let current = true;
    const request = status === 'on' ? worker() : registration;
    if (!request) return;
    void request
      .then((value) => {
        if (current)
          value.active?.postMessage({
            type: status === 'on' && active ? 'view' : 'release',
            owner,
            token: token.current,
            conversation: key,
            staff,
          });
      })
      .catch(() => {
        if (current) setStatus('error');
      });
    return () => {
      current = false;
    };
  }, [owner, key, status, active, staff]);

  const saveDisabledPreference = () => {
    try {
      localStorage.setItem(PREFERENCE, 'off');
    } catch {
      // The current tab can still update its status without local storage.
    }
  };

  const toggle = async () => {
    if (!supported()) return;
    const currentToken = token.current;
    const current = () => token.current === currentToken && Boolean(currentToken);
    setBusy(true);
    try {
      if (status === 'on') {
        saveDisabledPreference();
        setStatus('off');
        const value = await worker();
        value.active?.postMessage({ type: 'clear', owner });
      } else {
        const permission =
          Notification.permission === 'granted'
            ? 'granted'
            : await Notification.requestPermission();
        if (!current()) return;
        if (permission !== 'granted') {
          saveDisabledPreference();
          setStatus(permission === 'denied' ? 'denied' : 'off');
          return;
        }
        await worker();
        if (!current()) return;
        localStorage.setItem(PREFERENCE, 'on');
        setStatus('on');
      }
    } catch {
      if (current()) setStatus('error');
    } finally {
      if (current()) setBusy(false);
    }
  };

  const updatePreferences = (patch: Partial<ChatNotificationPreferences>) => {
    const previous = loadChatNotificationPreferences();
    const next = { ...previous, ...patch };
    try {
      localStorage.setItem(CHAT_NOTIFICATION_PREFERENCES, JSON.stringify(next));
    } catch {
      setPreferencesError(true);
      return;
    }
    preferencesRef.current = next;
    setPreferences(next);
    setPreferencesError(false);
    if (
      registration &&
      (next.preview !== previous.preview ||
        next.pausedUntil > Date.now() ||
        (previous.private && !next.private) ||
        (previous.mentions && !next.mentions) ||
        (previous.public && !next.public) ||
        (previous.staff && !next.staff))
    ) {
      void registration
        .then((value) => value.active?.postMessage({ type: 'clear', owner }))
        .catch(() => undefined);
    }
  };

  const receive = useCallback(
    (message: ChatUserMessage, access: () => ChatAccess | null) => {
      if (
        status === 'error' ||
        !chatNotificationWanted(preferencesRef.current, message, owner) ||
        !enabled()
      ) return;
      const destination = messageDestination(message, owner);
      if (!destination) return;
      const currentToken = token.current;
      void worker()
        .then((value) => {
          const current = access();
          const preferences = loadChatNotificationPreferences();
          if (
            !currentToken ||
            token.current !== currentToken ||
            current?.owner !== owner ||
            !chatNotificationWanted(preferences, message, owner) ||
            !enabled()
          )
            return;
          value.active?.postMessage({
            type: 'notify',
            owner,
            token: currentToken,
            view: key,
            staff: current.staff,
            id: message.id,
            order: message.order,
            conversation: messageConversation(message, owner),
            destination,
            backgroundOnly: preferences.when === 'background',
            silent: preferences.silent,
            ...notificationText(message, preferences.preview, t),
          });
        })
        .catch(() => {
          if (token.current === currentToken && access()?.owner === owner) setStatus('error');
        });
    },
    [owner, key, status, t],
  );

  return { status, busy, toggle, receive, preferences, preferencesError, updatePreferences };
}
