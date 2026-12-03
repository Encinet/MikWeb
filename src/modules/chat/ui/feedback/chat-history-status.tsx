'use client';

import { Archive, Check, ChevronDown, CircleAlert, Clock3, Pause, RotateCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef } from 'react';

import type { ServerHistory } from '@/modules/chat/model/history/chat-history-sync';
import {
  historyChannels,
  historySyncOverview,
  historySyncStatus,
} from '@/modules/chat/model/history/chat-history-sync';
import { ProgressRing } from '@/shared/ui/feedback/loading-state';

const statusIcons = { checking: Clock3, current: Check, failed: CircleAlert, paused: Pause };

export function ChatHistoryStatus({
  history,
  online,
  staff,
  message,
  onRetry,
}: {
  history: ServerHistory;
  online: boolean;
  staff: boolean;
  message: string | null;
  onRetry: () => void;
}) {
  const t = useTranslations('chat');
  const summary = useRef<HTMLElement>(null);
  const channels = historyChannels(staff);
  const overview = historySyncOverview(history, channels, online);
  const label = t(`history.state.${overview}`);

  return (
    <details className="chat-history-status">
      <summary ref={summary}>
        <Archive size={18} aria-hidden="true" />
        <strong>{t('history.title')}</strong>
        <span className="ui-setting-row__pill chat-history-status__state" data-state={overview}>
          {label}
        </span>
        <ChevronDown className="chat-history-status__chevron" size={16} aria-hidden="true" />
      </summary>
      <div className="chat-history-status__details">
        {message ? <p>{message}</p> : null}
        <ul className="chat-history-status__list" role="list">
          {channels.map((channel) => {
            const state = history[channel];
            const status = historySyncStatus(state, online);
            const Icon = status === 'syncing' ? null : statusIcons[status];
            return (
              <li key={channel}>
                <span className="chat-history-status__channel">
                  <strong>{t(`channels.${channel}`)}</strong>
                  {online && state?.count ? (
                    <small>{t('history.processed', { count: state.count })}</small>
                  ) : null}
                </span>
                <span className="chat-history-status__state" data-state={status}>
                  {Icon ? <Icon size={14} aria-hidden="true" /> : <ProgressRing size="sm" />}
                  {t(`history.state.${status}`)}
                </span>
              </li>
            );
          })}
        </ul>
        {overview === 'failed' ? (
          <button
            className="ui-action-button chat-notice-action"
            type="button"
            onClick={() => {
              summary.current?.focus();
              onRetry();
            }}
          >
            <RotateCw size={14} aria-hidden="true" />
            {t('retryHistory')}
          </button>
        ) : null}
      </div>
    </details>
  );
}
