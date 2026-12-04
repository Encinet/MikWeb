'use client';

import { Clock3, LockKeyhole, LockKeyholeOpen, RotateCw, Send } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { RefObject } from 'react';
import { useEffect, useId, useRef, useState } from 'react';

import type { ChatConnection } from '@/modules/chat/model/chat-connection';
import { chatConnectionLabel } from '@/modules/chat/model/chat-feedback';
import type { ChatInputHistoryEntry } from '@/modules/chat/model/chat-input-history';
import type { ChatPeer } from '@/modules/chat/model/chat-protocol';
import { CHAT_MESSAGE_MAX_LENGTH } from '@/modules/chat/model/chat-protocol';
import { ChatMentionInput } from '@/modules/chat/ui/composer/chat-mention-input';

export function ChatComposer({
  title,
  draft,
  inputRef,
  available,
  hint,
  error,
  connection,
  connectionMessage,
  peers,
  history,
  privacy,
  onRetry,
  onChange,
  onSend,
}: {
  title: string;
  draft: string;
  inputRef: RefObject<HTMLInputElement | null>;
  available: boolean;
  hint: string | null;
  error: string | null;
  connection: ChatConnection;
  connectionMessage: string | null;
  peers: ChatPeer[];
  history: ChatInputHistoryEntry[];
  privacy?: { gameReadable: boolean; webAvailable: boolean; onToggle?: () => void };
  onRetry: () => void;
  onChange: (value: string) => void;
  onSend: () => void;
}) {
  const t = useTranslations('chat');
  const composeId = useId();
  const hintId = useId();
  const privacyHintId = useId();
  const privacyControl = useRef<HTMLSpanElement>(null);
  const privacySweep = useRef<HTMLSpanElement>(null);
  const [privacyHintDismissed, setPrivacyHintDismissed] = useState(false);
  const connected = connection.status === 'online';
  const hasPrivacy = Boolean(privacy);
  useEffect(() => {
    if (!hasPrivacy) return;
    const dismissHint = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && privacyControl.current?.matches(':hover, :focus-within')) {
        setPrivacyHintDismissed(true);
      }
    };
    document.addEventListener('keydown', dismissHint);
    return () => document.removeEventListener('keydown', dismissHint);
  }, [hasPrivacy]);
  const length = [...draft].length;
  const overLimit = length > CHAT_MESSAGE_MAX_LENGTH;
  const canSend = connected && available && Boolean(draft.trim()) && !overLimit;
  const limited = connection.error === 'rate_limited';
  const status = t(chatConnectionLabel(connection));
  const action = t(connected ? 'send' : limited ? 'connection.limited' : 'connection.retry');
  const Icon = connected ? Send : limited ? Clock3 : RotateCw;
  const gameReadable = privacy?.gameReadable ?? false;
  const privacyState =
    connected && privacy?.webAvailable ? (gameReadable ? 'off' : 'on') : 'unavailable';
  const PrivacyIcon = privacyState === 'off' ? LockKeyholeOpen : LockKeyhole;
  const description = connected ? hint : (connectionMessage ?? status);
  const privacyDisabled = privacyState === 'unavailable' || !privacy?.onToggle;
  const offlineTooltip = connected && privacy && !privacy.webAvailable;
  const composerDescription = offlineTooltip ? null : description;
  const describedBy = composerDescription ? hintId : undefined;
  const placeholder = connected
    ? t('composePlaceholder', { channel: title })
    : t('messagePlaceholder');
  const actionError = error ?? (connection.status === 'error' ? connectionMessage : null);
  return (
    <div className="chat-compose-area">
      <p id={hintId} className="sr-only" role="status">
        {composerDescription}
      </p>
      <form
        className="chat-compose chat-input-surface"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) onSend();
        }}
      >
        {privacy && !privacyDisabled && (
          <span className="chat-privacy-flash" data-game-readable={gameReadable} aria-hidden="true">
            <span ref={privacySweep} />
          </span>
        )}
        <label htmlFor={composeId} className="sr-only">
          {t('composeLabel', { channel: title })}
        </label>
        <ChatMentionInput
          inputRef={inputRef}
          id={composeId}
          value={draft}
          onChange={onChange}
          enabled={available}
          peers={peers}
          history={history}
          describedBy={describedBy}
          placeholder={placeholder}
        />
        {length > CHAT_MESSAGE_MAX_LENGTH * 0.8 ? (
          <span
            className={`chat-character-count${overLimit ? ' is-over-limit' : ''}`}
            aria-live={overLimit ? 'polite' : 'off'}
          >
            {length}/{CHAT_MESSAGE_MAX_LENGTH}
          </span>
        ) : null}
        <div className="chat-compose-actions">
          {privacy ? (
            <span
              ref={privacyControl}
              className="chat-compose-privacy-control"
              data-hint-dismissed={privacyHintDismissed || undefined}
              tabIndex={privacyDisabled ? 0 : undefined}
              role={privacyDisabled ? 'group' : undefined}
              aria-label={privacyDisabled ? t('privateEncryption') : undefined}
              aria-describedby={privacyDisabled ? privacyHintId : undefined}
              onPointerEnter={() => setPrivacyHintDismissed(false)}
              onPointerUp={(event) => {
                if (privacyDisabled && event.pointerType === 'touch') {
                  setPrivacyHintDismissed(false);
                  event.currentTarget.focus({ preventScroll: true });
                }
              }}
              onFocus={() => setPrivacyHintDismissed(false)}
            >
              <button
                type="button"
                className="chat-icon-button chat-compose-privacy"
                data-state={privacyState}
                aria-label={t('privateEncryption')}
                aria-pressed={privacyState === 'unavailable' ? undefined : !gameReadable}
                aria-describedby={privacyHintId}
                disabled={privacyDisabled}
                onClick={() => {
                  privacy.onToggle?.();
                  const sweep = privacySweep.current?.getAnimations()[0];
                  if (sweep) {
                    sweep.currentTime = 0;
                    sweep.play();
                  }
                }}
              >
                <PrivacyIcon size={20} aria-hidden="true" />
              </button>
              <span id={privacyHintId} role="tooltip" className="chat-compose-privacy-hint">
                <span>{description ?? t('privateEncrypted')}</span>
              </span>
            </span>
          ) : null}
          <button
            className={connected ? 'chat-send' : 'chat-send chat-connection-action'}
            type={connected ? 'submit' : 'button'}
            aria-label={action}
            aria-describedby={describedBy}
            title={connectionMessage ?? composerDescription ?? action}
            disabled={connected ? !canSend : limited}
            onClick={
              !connected && !limited
                ? (event) => {
                    // A fast reconnect can turn this control back into a submit button.
                    event.preventDefault();
                    onRetry();
                  }
                : undefined
            }
          >
            <Icon size={connected ? 19 : 16} aria-hidden="true" />
            {connected ? null : <span>{action}</span>}
          </button>
        </div>
      </form>
      {actionError ? (
        <p className="chat-compose-error" role="alert">
          {actionError}
        </p>
      ) : null}
    </div>
  );
}
