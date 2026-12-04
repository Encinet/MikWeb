'use client';

import { Check, CircleAlert, Clock3, Undo2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import type { PendingChatMessage } from '@/modules/chat/model/chat-delivery';
import { CHAT_PROTOCOL_VERSION } from '@/shared/config/service-config';
import { useCopyFeedback } from '@/shared/hooks/use-copy-feedback';
import { hasTranslationKey } from '@/shared/i18n/has-translation-key';
import { ProgressRing } from '@/shared/ui/feedback/loading-state';

function PrivateSendDetails({ requestId, createdAt, diagnostics }: Pick<PendingChatMessage, 'requestId' | 'createdAt'> & {
  diagnostics: NonNullable<PendingChatMessage['diagnostics']>;
}) {
  const t = useTranslations('chat.diagnostics');
  const errors = useTranslations('chat.errors');
  const actions = useTranslations('common.actions');
  const report = [
    t('request', { id: requestId }), t('start', { time: new Date(createdAt).toISOString() }),
    t('connection', { mode: t(diagnostics.via), version: CHAT_PROTOCOL_VERSION }),
    t('browser', { agent: navigator.userAgent }),
    ...diagnostics.steps.map(step => {
      let line = t('elapsed', { ms: Math.max(0, step.at - createdAt), step: t(`stages.${step.stage}`) });
      if (step.endpoints !== undefined) line += ' · ' + t('endpoints', { count: step.endpoints });
      if (step.code !== undefined) {
        const known = typeof step.code === 'number' || step.stage === 'localError' || hasTranslationKey(errors, step.code);
        line += ' · ' + (known ? step.code : t('unrecognized'));
      }
      return line;
    }),
  ].join('\n');
  const clipboard = useCopyFeedback(report);
  return (
    <details className="chat-send-diagnostics">
      <summary>{t('label')}</summary>
      <pre>{report}</pre>
      <button type="button" className="chat-text-button" disabled={clipboard.copying} onClick={() => void clipboard.copy()}>
        {clipboard.status === 'copied' ? actions('copied') : t('copy')}
      </button>
      {clipboard.status === 'error' && <span role="status">{actions('copyHelp')}</span>}
    </details>
  );
}

/** Delivery feedback belongs to the message line, beneath the shared author heading. */
export function ChatDeliveryFeedback({
  message,
  onRestore,
}: {
  message: PendingChatMessage;
  onRestore: (message: PendingChatMessage) => void;
}) {
  const t = useTranslations('chat');
  const problem = message.status === 'failed' || message.status === 'unknown';
  const errorKey = message.error && `errors.${message.error}`;
  const stages = message.diagnostics?.steps;
  const submitted = stages?.some(step => step.stage === 'submitted');
  const waiting = stages?.at(-1)?.stage;
  const confirmed = message.status === 'accepted' || message.status === 'decrypted';
  const label = t(message.status === 'accepted' && message.destination.channel === 'private' ? 'delivery.forwarded'
    : message.status === 'failed' && stages ? (submitted ? 'delivery.notForwarded' : 'delivery.unsent')
    : message.status === 'sending' && stages ? (submitted ? 'delivery.submitting'
      : waiting === 'waitingLocal' ? 'delivery.waitingLocal' : 'delivery.waitingPeer')
    : `delivery.${message.status}`);
  const detail = errorKey
    ? t(hasTranslationKey(t, errorKey) ? errorKey : 'errors.default')
    : message.status === 'unknown'
      ? t('delivery.unknownHint')
      : null;
  return (
    <>
      {problem ? (
        <div className="chat-delivery-feedback" data-state={message.status}>
          <p className="chat-delivery-feedback__copy" role="status">
            {message.status === 'unknown' ? (
              <Clock3 size={14} aria-hidden="true" />
            ) : (
              <CircleAlert size={14} aria-hidden="true" />
            )}
            <strong>{label}</strong>
            {detail ? <span>{detail}</span> : null}
          </p>
          <button
            type="button"
            className="chat-text-button chat-delivery-restore"
            onClick={() => onRestore(message)}
          >
            <Undo2 size={14} aria-hidden="true" />
            {t('restoreDraft')}
          </button>
        </div>
      ) : (
        <>
          <span className="chat-delivery-indicator" title={label} aria-hidden="true">
            {confirmed ? <Check size={12} /> : <ProgressRing size="sm" />}
          </span>
          <span className="sr-only" role="status">{label}</span>
        </>
      )}
      {message.diagnostics && (
        <PrivateSendDetails requestId={message.requestId} createdAt={message.createdAt} diagnostics={message.diagnostics} />
      )}
    </>
  );
}
