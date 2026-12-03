'use client';

import { Check, ChevronDown, CircleAlert, Clock3, Pause, RotateCw } from 'lucide-react';
import { useTranslations } from 'next-intl';

import type {
  HistoryChannel,
  HistorySyncStatus,
  ServerHistory,
} from '@/modules/chat/model/history/chat-history-sync';
import {
  historyChannels,
  historySyncOverview,
  historySyncStatus,
} from '@/modules/chat/model/history/chat-history-sync';
import { ChatMenuSurface } from '@/modules/chat/ui/menus/chat-menu-surface';
import { useChatMenu } from '@/modules/chat/ui/menus/use-chat-menu';
import { ProgressRing } from '@/shared/ui/feedback/loading-state';

const statusIcons = { checking: Clock3, current: Check, failed: CircleAlert, paused: Pause };

interface ChatHistoryStatusProps {
  history: ServerHistory;
  online: boolean;
  staff: boolean;
  message: string | null;
  onRetry: () => void;
}

export function ChatHistoryStatus({ staff, ...details }: ChatHistoryStatusProps) {
  const t = useTranslations('chat');
  const channels = historyChannels(staff);
  const overview = historySyncOverview(details.history, channels, details.online);

  return (
    <div className="chat-history-status">
      <span className="sr-only" role="status">
        {overview === 'current' || overview === 'failed'
          ? t('history.statusLabel', { state: t(`history.state.${overview}`) })
          : ''}
      </span>
      {overview === 'current' ? (
        <span className="chat-history-status__badge" data-state="current" aria-hidden="true">
          <Check size={14} aria-hidden="true" />
          <span className="chat-history-status__label">{t('history.state.current')}</span>
        </span>
      ) : (
        <ChatHistoryDetails {...details} channels={channels} overview={overview} />
      )}
    </div>
  );
}

function ChatHistoryDetails({
  history,
  online,
  channels,
  overview,
  message,
  onRetry,
}: Omit<ChatHistoryStatusProps, 'staff'> & {
  channels: HistoryChannel[];
  overview: Exclude<HistorySyncStatus, 'current'>;
}) {
  const t = useTranslations('chat');
  const menu = useChatMenu(undefined, 'start');
  const label = t(`history.state.${overview}`);
  const status = t('history.statusLabel', { state: label });
  const countLabel =
    overview === 'syncing'
      ? t('history.countShort', {
          count: channels.reduce((sum, channel) => sum + (history[channel]?.count ?? 0), 0),
        })
      : null;
  const buttonLabel = countLabel ? t('history.statusWithCount', { status, count: countLabel }) : status;
  const SummaryIcon = overview === 'syncing' ? null : statusIcons[overview];

  return (
    <>
      <button
        ref={menu.setAnchor}
        className="chat-history-status__badge chat-history-status__trigger"
        data-state={overview}
        data-has-count={countLabel !== null || undefined}
        type="button"
        aria-label={buttonLabel}
        aria-haspopup="dialog"
        aria-controls={menu.native || menu.open ? menu.id : undefined}
        aria-expanded={menu.open}
        popoverTarget={menu.native ? menu.id : undefined}
        title={buttonLabel}
        onClick={() => {
          if (menu.native) return;
          if (menu.open) menu.close(true);
          else menu.show();
        }}
      >
        {SummaryIcon ? <SummaryIcon size={14} aria-hidden="true" /> : <ProgressRing size="sm" />}
        <span className="chat-history-status__label">{label}</span>
        {countLabel ? <span className="chat-history-status__count">{countLabel}</span> : null}
        <ChevronDown className="chat-history-status__chevron" size={12} aria-hidden="true" />
      </button>
      <ChatMenuSurface
        menu={menu}
        as="div"
        label={t('history.title')}
        className="chat-history-status__panel"
      >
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
                  {status === 'syncing' && state ? (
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
          <div className="chat-history-status__actions">
            <button
              className="ui-action-button chat-notice-action"
              type="button"
              data-chat-menu-close
              onClick={onRetry}
            >
              <RotateCw size={14} aria-hidden="true" />
              {t('retryHistory')}
            </button>
          </div>
        ) : null}
      </ChatMenuSurface>
    </>
  );
}
