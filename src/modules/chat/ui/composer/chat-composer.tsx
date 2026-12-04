'use client';

import { Clock3, LockKeyhole, LockKeyholeOpen, RotateCw, Send } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { RefObject } from 'react';
import { useId } from 'react';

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
  privacy?: { gameReadable: boolean; onToggle?: () => void };
  onRetry: () => void;
  onChange: (value: string) => void;
  onSend: () => void;
}) {
  const t = useTranslations('chat');
  const composeId = useId();
  const hintId = useId();
  const length = [...draft].length;
  const overLimit = length > CHAT_MESSAGE_MAX_LENGTH;
  const connected = connection.status === 'online';
  const canSend = connected && available && Boolean(draft.trim()) && !overLimit;
  const limited = connection.error === 'rate_limited';
  const status = t(chatConnectionLabel(connection));
  const action = t(connected ? 'send' : limited ? 'connection.limited' : 'connection.retry');
  const Icon = connected ? Send : limited ? Clock3 : RotateCw;
  const gameReadable = privacy?.gameReadable ?? false;
  const PrivacyIcon = gameReadable ? LockKeyholeOpen : LockKeyhole;
  const visibleHint = connected ? hint : null;
  const describedBy = visibleHint || !connected ? hintId : undefined;
  const placeholder = connected
    ? t('composePlaceholder', { channel: title })
    : t('messagePlaceholder');
  const actionError = error ?? (connection.status === 'error' ? connectionMessage : null);
  return (
    <div className="chat-compose-area">
      <form
        className="chat-compose chat-input-surface"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) onSend();
        }}
      >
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
            <button
              type="button"
              className="chat-icon-button chat-compose-privacy"
              aria-label={t('privateEncryption')}
              aria-pressed={!gameReadable}
              aria-describedby={describedBy}
              title={visibleHint ?? (connected ? t('privateEncrypted') : status)}
              disabled={!connected || !privacy.onToggle}
              onClick={privacy.onToggle}
            >
              <PrivacyIcon size={18} aria-hidden="true" />
            </button>
          ) : null}
          <button
            className={connected ? 'chat-send' : 'chat-send chat-connection-action'}
            type={connected ? 'submit' : 'button'}
            aria-label={action}
            aria-describedby={describedBy}
            title={connectionMessage ?? hint ?? action}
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
      <p id={hintId} className={visibleHint ? 'chat-compose-hint' : 'sr-only'} role="status">
        {connected ? visibleHint : (connectionMessage ?? status)}
      </p>
      {actionError ? (
        <p className="chat-compose-error" role="alert">
          {actionError}
        </p>
      ) : null}
    </div>
  );
}
