'use client';

import {
  Archive,
  Check,
  ChevronDown,
  CircleAlert,
  Clock3,
  Hash,
  MessageCircle,
  Pause,
  RotateCw,
  Shield,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef } from 'react';

import type { ServerHistory } from '@/modules/chat/model/history/chat-history-sync';
import {
  historyChannels,
  historySyncOverview,
  historySyncStatus,
} from '@/modules/chat/model/history/chat-history-sync';

const channelIcons = { public: Hash, private: MessageCircle, staff: Shield };
const statusIcons = {
  checking: Clock3,
  syncing: RotateCw,
  current: Check,
  failed: CircleAlert,
  paused: Pause,
};

export function ChatHistoryStatus({
  history,
  online,
  staff,
  onRetry,
}: {
  history: ServerHistory;
  online: boolean;
  staff: boolean;
  onRetry: () => void;
}) {
  const t = useTranslations('chat');
  const summary = useRef<HTMLElement>(null);
  const channels = historyChannels(staff);
  const overview = historySyncOverview(history, channels, online);
  const label = t(`history.overview.${overview}`);
  const Icon = overview === 'current' ? Archive : statusIcons[overview];

  return (
    <>
      <span role="status" className="sr-only">
        {overview === 'failed' || overview === 'current' ? label : ''}
      </span>
      <details
        className="chat-history-status"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !event.currentTarget.open) return;
          event.stopPropagation();
          event.currentTarget.open = false;
          summary.current?.focus();
        }}
      >
        <summary ref={summary} className="chat-history-status__trigger" data-state={overview}>
          <Icon size={15} aria-hidden="true" />
          <span>{label}</span>
          <ChevronDown className="chat-history-status__chevron" size={14} aria-hidden="true" />
        </summary>
        <div className="chat-history-status__panel">
          <ul className="chat-history-status__list" role="list">
            {channels.map((channel) => {
              const state = history[channel];
              const status = historySyncStatus(state, online);
              const ChannelIcon = channelIcons[channel];
              const StatusIcon = statusIcons[status];
              return (
                <li key={channel}>
                  <span className="chat-history-status__channel">
                    <ChannelIcon size={16} aria-hidden="true" />
                    {t(`channels.${channel}`)}
                  </span>
                  <span className="chat-history-status__state" data-state={status}>
                    <StatusIcon size={14} aria-hidden="true" />
                    {t(`history.state.${status}`)}
                  </span>
                  {online && state?.count ? (
                    <small>{t('history.processed', { count: state.count })}</small>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {overview === 'failed' ? (
            <div className="chat-history-status__actions">
              <button
                className="chat-notice-action"
                type="button"
                onClick={() => {
                  summary.current?.focus();
                  onRetry();
                }}
              >
                <RotateCw size={14} aria-hidden="true" />
                {t('retryHistory')}
              </button>
            </div>
          ) : null}
        </div>
      </details>
    </>
  );
}
