'use client';

import { CircleAlert, HardDrive, RotateCw, WifiOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

import type { ChatConnection } from '@/modules/chat/model/chat-connection';
import { chatConnectionLabel } from '@/modules/chat/model/chat-feedback';
import type { ServerHistory } from '@/modules/chat/model/history/chat-history-sync';
import { ChatHistoryStatus } from '@/modules/chat/ui/feedback/chat-history-status';
import { ChatNotice } from '@/modules/chat/ui/feedback/chat-notice';

const CONNECTION_NOTICE_DELAY_MS = 1500;

export function ChatWorkspaceStatus({
  connection,
  history,
  staff,
  error,
  storageFailed,
  errorText,
  onRetryConnection,
  onRetryHistory,
}: {
  connection: ChatConnection;
  history: ServerHistory;
  staff: boolean;
  error: string | null;
  storageFailed: boolean;
  errorText: (code: string) => string;
  onRetryConnection: () => void;
  onRetryHistory: () => void;
}) {
  const t = useTranslations('chat');
  const online = connection.status === 'online';
  return (
    <div className="chat-status">
      <div className="chat-status__bar">
        <span role="status" className="chat-status__connection" data-state={connection.status}>
          <span className="chat-connection-dot" aria-hidden="true" />
          {t(chatConnectionLabel(connection))}
        </span>
        <ChatHistoryStatus
          history={history}
          online={online}
          staff={staff}
          onRetry={onRetryHistory}
        />
      </div>
      {online ? null : (
        <ChatConnectionNotice
          connection={connection}
          errorText={errorText}
          onRetry={onRetryConnection}
        />
      )}
      {error ? (
        <ChatNotice icon={CircleAlert} tone="error" message={errorText(error)} role="alert" />
      ) : null}
      {storageFailed ? (
        <ChatNotice icon={HardDrive} message={t('storageFailed')} role="status" />
      ) : null}
    </div>
  );
}

function ChatConnectionNotice({
  connection,
  errorText,
  onRetry,
}: {
  connection: ChatConnection;
  errorText: (code: string) => string;
  onRetry: () => void;
}) {
  const t = useTranslations('chat');
  const [visible, setVisible] = useState(false);
  // A single timer spans all attempts during one outage.
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), CONNECTION_NOTICE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);
  const failed = connection.status === 'error';
  const limited = connection.error === 'rate_limited';
  if (!visible && !failed && !limited) return null;

  return (
    <ChatNotice
      icon={WifiOff}
      tone={failed ? 'error' : 'warning'}
      role={failed ? 'alert' : undefined}
      message={
        failed
          ? errorText(connection.error)
          : t(limited ? 'connection.rateLimited' : 'connection.recovering')
      }
    >
      {limited ? null : (
        <button type="button" className="chat-notice-action" onClick={onRetry}>
          <RotateCw size={14} aria-hidden="true" />
          {t('connection.retry')}
        </button>
      )}
    </ChatNotice>
  );
}
