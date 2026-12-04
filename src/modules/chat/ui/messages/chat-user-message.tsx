'use client';

import { Bug, Gamepad2, Globe, LockKeyhole } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { memo, useCallback, useId, useState } from 'react';
import type { PendingChatMessage } from '@/modules/chat/model/chat-delivery';
import type { ChatUserMessage } from '@/modules/chat/model/chat-protocol';
import { messageCursor } from '@/modules/chat/model/chat-reading';
import type { ChatPendingEntry } from '@/modules/chat/model/chat-timeline';
import { isEncryptedChatMessage } from '@/modules/chat/model/chat-timeline';
import { ChatDeliveryFeedback } from '@/modules/chat/ui/feedback/chat-delivery-feedback';
import { ChatSendDiagnosticsDialog } from '@/modules/chat/ui/feedback/chat-send-diagnostics-dialog';
import { ChatContextMenu } from '@/modules/chat/ui/menus/chat-context-menu';
import { ChatAuthorAvatar } from '@/modules/chat/ui/messages/chat-author-avatar';
import type { ChatMessageActionHandlers } from '@/modules/chat/ui/messages/chat-message-actions';
import { ChatMessageActions } from '@/modules/chat/ui/messages/chat-message-actions';
import { ChatMessageContent } from '@/modules/chat/ui/messages/chat-message-content';
import { ChatMessageTextDialog } from '@/modules/chat/ui/messages/chat-message-text-dialog';
import { ChatTranslationSource } from '@/modules/chat/ui/messages/chat-translation-source';
import { useChatMessageTranslation } from '@/modules/chat/ui/messages/use-chat-message-translation';
import type { useChatReadTracker } from '@/modules/chat/ui/messages/use-chat-read-tracker';

/** A message keeps its DOM identity when grouping changes around it. */
export const ChatUserMessageRow = memo(function ChatUserMessageRow({
  message,
  feedback,
  startsGroup,
  time,
  title,
  highlight,
  track,
  owner,
  onMention,
  onPrivate,
  onRestore,
}: ChatMessageActionHandlers & {
  message: ChatUserMessage | ChatPendingEntry;
  feedback?: PendingChatMessage;
  startsGroup: boolean;
  time: string;
  title: string;
  highlight: boolean;
  track: ReturnType<typeof useChatReadTracker>;
  owner: string;
  onRestore: (message: PendingChatMessage) => void;
}) {
  const t = useTranslations('chat');
  const contentId = useId();
  const privacyId = useId();
  const [textToSelect, setTextToSelect] = useState<string | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const { locale, translation, toggleTranslation, translateFrom } = useChatMessageTranslation(
    message.kind === 'user' ? message.content : null,
  );
  const attach = useCallback(
    (element: HTMLSpanElement | null) =>
      message.kind === 'user' ? track(element, messageCursor(message)) : undefined,
    [track, message],
  );
  const sourceLabel =
    message.source.kind === 'social'
      ? message.source.platformName
      : t(`source.${message.source.kind}`);
  const localSend = message.kind === 'pending' ? message : feedback;
  const diagnostics = localSend?.diagnostics;
  const hasMenu = message.kind === 'user' || Boolean(diagnostics);
  const privacyLabel = isEncryptedChatMessage(message) ? t('privateEncryptedLabel') : null;
  const SourceIcon = message.source.kind === 'game' ? Gamepad2 : Globe;
  return (
    <>
      <article
        className={`chat-message${message.sender.playerUuid === owner ? ' is-own' : ''}${startsGroup ? '' : ' is-continuation'}`}
        aria-label={message.sender.name}
      >
        <div className="chat-message__avatar" aria-hidden="true">
          <ChatAuthorAvatar sender={message.sender} size={40} />
        </div>
        <div className="chat-message__content">
          <div
            className="chat-message__author"
            aria-hidden={!startsGroup || undefined}
            inert={!startsGroup}
          >
            <div className="chat-message__meta">
              <strong>{message.sender.name}</strong>
              <span className="chat-message__source" title={sourceLabel}>
                <SourceIcon size={13} aria-hidden="true" />
                {message.source.kind === 'social' ? <span>{sourceLabel}</span> : null}
                {message.source.kind !== 'social' ? (
                  <span className="sr-only">{sourceLabel}</span>
                ) : null}
              </span>
              <time dateTime={new Date(message.createdAt).toISOString()} title={title}>
                {time}
              </time>
              {startsGroup && privacyLabel ? (
                <span className="chat-message__privacy" role="img" aria-labelledby={privacyId}>
                  <LockKeyhole size={12} aria-hidden="true" />
                  <span id={privacyId} className="chat-message__privacy-label">{privacyLabel}</span>
                </span>
              ) : null}
            </div>
          </div>
          <ChatContextMenu
            disabled={!hasMenu}
            label={t('messageActions.label', { name: message.sender.name })}
            actions={(close) => (
              <>
                {message.kind === 'user' ? (
                  <ChatMessageActions
                    message={message}
                    owner={owner}
                    onMention={onMention}
                    onPrivate={onPrivate}
                    onCopied={close}
                    onSelectText={setTextToSelect}
                    translationLabel={t(
                      translation?.kind === 'translated'
                        ? 'translation.hide'
                        : translation?.kind === 'working' || translation?.kind === 'chooseSource'
                          ? 'translation.cancel'
                          : translation?.kind === 'continue'
                            ? 'translation.continue'
                            : 'translation.translate',
                    )}
                    onTranslate={toggleTranslation}
                  />
                ) : null}
                {diagnostics ? (
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className="chat-popover-action"
                    aria-haspopup="dialog"
                    data-chat-menu-close
                    onClick={() => setShowDiagnostics(true)}
                  >
                    <Bug size={16} aria-hidden="true" />
                    {t('diagnostics.view')}
                  </button>
                ) : null}
              </>
            )}
          >
            {(target, keyboard) => (
              <div
                {...target}
                className={`chat-message__line chat-message-entry${message.kind === 'pending' ? ' chat-delivery-line' : ''}${highlight ? ' is-highlighted' : ''}${message.kind === 'user' && message.mentioned && message.sender.playerUuid !== owner ? ' is-mentioned' : ''}`}
                data-chat-message={message.kind === 'user' ? message.id : undefined}
                data-delivery={message.kind === 'pending' ? message.status : undefined}
                aria-describedby={privacyLabel ? privacyId : undefined}
                aria-busy={
                  (message.kind === 'pending' && message.status === 'sending') || undefined
                }
                tabIndex={-1}
                title={title}
              >
                {hasMenu ? (
                  <button
                    {...keyboard}
                    className="chat-context-keyboard"
                    aria-describedby={privacyLabel ? `${contentId} ${privacyId}` : contentId}
                  />
                ) : null}
                {!startsGroup && privacyLabel ? (
                  <span id={privacyId} className="sr-only">{privacyLabel}</span>
                ) : null}
                <p className="chat-message__text" id={contentId}>
                  <ChatMessageContent
                    content={message.kind === 'user' ? message.content : [{ text: message.text }]}
                  />
                  <span ref={attach} className="chat-read-sentinel" aria-hidden="true" />
                </p>
                {translation?.kind === 'translated' ? (
                  <p className="chat-message__translation">
                    <span className="sr-only">{t('translation.result')} </span>
                    <span lang={locale} dir="auto">{translation.text}</span>
                  </p>
                ) : translation?.kind === 'chooseSource' ? (
                  <ChatTranslationSource onTranslate={translateFrom} />
                ) : translation?.kind === 'continue' ? (
                  <button type="button" className="chat-text-button" onClick={toggleTranslation}>
                    {t('translation.continue')}
                  </button>
                ) : translation ? (
                  <p className="chat-message__translation">
                    {translation.kind === 'working' && translation.progress !== undefined
                      ? t('translation.downloading', { progress: translation.progress })
                      : t(`translation.${translation.kind}`)}
                  </p>
                ) : null}
                {message.kind === 'pending' ? (
                  <ChatDeliveryFeedback message={message} onRestore={onRestore} />
                ) : null}
              </div>
            )}
          </ChatContextMenu>
        </div>
      </article>
      {textToSelect !== null ? (
        <ChatMessageTextDialog text={textToSelect} onClose={() => setTextToSelect(null)} />
      ) : null}
      {showDiagnostics && localSend && diagnostics ? (
        <ChatSendDiagnosticsDialog
          requestId={localSend.requestId}
          createdAt={localSend.createdAt}
          diagnostics={diagnostics}
          onClose={() => setShowDiagnostics(false)}
        />
      ) : null}
    </>
  );
});
