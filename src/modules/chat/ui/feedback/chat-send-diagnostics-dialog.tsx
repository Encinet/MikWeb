'use client';

import { Bug } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import type { PendingChatMessage } from '@/modules/chat/model/chat-delivery';
import { CHAT_PROTOCOL_VERSION } from '@/shared/config/service-config';
import { hasTranslationKey } from '@/shared/i18n/has-translation-key';
import { CopyButton } from '@/shared/ui/action/copy-button';
import { AppDialog } from '@/shared/ui/dialog/app-dialog';

export function ChatSendDiagnosticsDialog({
  requestId,
  createdAt,
  diagnostics,
  onClose,
}: Pick<PendingChatMessage, 'requestId' | 'createdAt'> & {
  diagnostics: NonNullable<PendingChatMessage['diagnostics']>;
  onClose: () => void;
}) {
  const t = useTranslations('chat.diagnostics');
  const errors = useTranslations('chat.errors');
  const timelineId = useId();
  const fields = [
    { key: 'request', value: requestId },
    { key: 'start', value: new Date(createdAt).toISOString() },
    { key: 'connection', value: t('connectionValue', { mode: t(diagnostics.via), version: CHAT_PROTOCOL_VERSION }) },
    { key: 'browser', value: navigator.userAgent },
  ] as const;
  const steps = diagnostics.steps.map(({ stage, at, endpoints, code }) => {
    const details = [];
    if (endpoints !== undefined) details.push(t('endpoints', { count: endpoints }));
    if (code !== undefined) {
      const known = typeof code === 'number' || stage === 'localError' || hasTranslationKey(errors, code);
      details.push(known ? code : t('unrecognized'));
    }
    return {
      stage,
      elapsed: t('elapsed', { ms: Math.max(0, at - createdAt) }),
      label: t(`stages.${stage}`),
      detail: details.join(' · '),
    };
  });
  const report = [
    ...fields.map(({ key, value }) => `${t(key)}  ${value}`),
    ...steps.map(({ elapsed, label, detail }) => `${elapsed}  ${detail ? `${label} · ${detail}` : label}`),
  ].join('\n');

  return (
    <AppDialog
      isOpen
      onClose={onClose}
      title={t('label')}
      icon={<Bug size={20} aria-hidden="true" />}
      className="chat-diagnostics-dialog"
    >
      <div className="chat-diagnostics-content" role="region" aria-labelledby={timelineId} tabIndex={0}>
        <dl className="chat-diagnostics-metadata">
          {fields.map(({ key, value }) => (
            <div key={key} data-field={key}>
              <dt>{t(key)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <h3 id={timelineId} className="chat-diagnostics-heading">{t('timeline')}</h3>
        <ol className="chat-diagnostics-steps" role="list">
          {steps.map(({ stage, elapsed, label, detail }) => (
            <li key={stage}>
              <span className="chat-diagnostics-elapsed">{elapsed}</span>
              <div>
                <p>{label}</p>
                {detail ? <p className="chat-diagnostics-step-detail">{detail}</p> : null}
              </div>
            </li>
          ))}
        </ol>
      </div>
      <footer className="chat-diagnostics-footer">
        <CopyButton value={report} label={t('copy')} showLabel />
      </footer>
    </AppDialog>
  );
}
