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
  privacy?: { webAvailable: boolean; gameReadable: boolean; onToggleGameCopy?: () => void };
  onRetry: () => void;
  onChange: (value: string) => void;
  onSend: () => void;
}) {
  const t = useTranslations('chat');
  const composeId = useId();
  const hintId = useId();
  const length = [...draft].length;
  const overLimit = length > CHAT_MESSAGE_MAX_LENGTH;
  const privateDeliveryAvailable = !privacy || privacy.webAvailable || privacy.gameReadable;
  const canSend = available && privateDeliveryAvailable && Boolean(draft.trim()) && !overLimit;
  const connected = connection.status === 'online';
  const limited = connection.error === 'rate_limited';
  const status = t(chatConnectionLabel(connection));
  const action = t(connected ? 'send' : limited ? 'connection.limited' : 'connection.retry');
  const Icon = connected ? Send : limited ? Clock3 : RotateCw;
  const gameReadable = privacy?.gameReadable ?? false;
  const gameOnly = privacy?.webAvailable === false;
  const PrivacyIcon = gameReadable || gameOnly ? LockKeyholeOpen : LockKeyhole;
  const privacyStatus = privacy
    ? t(gameReadable ? 'privateGameVisible' : gameOnly ? 'privateGameOnly' : 'privateEncrypted')
    : undefined;
  const placeholder = connected
    ? (hint ?? t('composePlaceholder', { channel: title }))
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
        <span id={hintId} className="sr-only" role="status">
          {connected ? (hint ?? status) : (connectionMessage ?? status)}
        </span>
        <ChatMentionInput
          inputRef={inputRef}
          id={composeId}
          value={draft}
          onChange={onChange}
          enabled={available}
          peers={peers}
          history={history}
          describedBy={hint || !connected ? hintId : undefined}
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
          {privacy?.onToggleGameCopy ? (
            <button
              type="button"
              className="chat-icon-button chat-compose-privacy"
              aria-label={t('privateGameCopy')}
              aria-pressed={gameReadable}
              title={privacyStatus}
              onClick={privacy.onToggleGameCopy}
            >
              <PrivacyIcon size={18} aria-hidden="true" />
            </button>
          ) : privacy ? (
            <span
              className="chat-icon-button chat-compose-privacy"
              role="img"
              aria-label={privacyStatus}
              title={privacyStatus}
            >
              <PrivacyIcon size={18} aria-hidden="true" />
            </span>
          ) : null}
          <button
            className={connected ? 'chat-send' : 'chat-send chat-connection-action'}
            type={connected ? 'submit' : 'button'}
            aria-label={action}
            aria-describedby={connected ? undefined : hintId}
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
      {actionError ? (
        <p className="chat-compose-error" role="alert">
          {actionError}
        </p>
      ) : null}
    </div>
  );
}
