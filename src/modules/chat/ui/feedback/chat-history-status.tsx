'use client';

import { Check, ChevronDown, CircleAlert, Clock3, Pause, RotateCw } from 'lucide-react';
import { useTranslations } from 'next-intl';

import type { ServerHistory } from '@/modules/chat/model/history/chat-history-sync';
import {
  historyChannels,
  historySyncOverview,
  historySyncStatus,
} from '@/modules/chat/model/history/chat-history-sync';
import { ChatMenuSurface } from '@/modules/chat/ui/menus/chat-menu-surface';
import { useChatMenu } from '@/modules/chat/ui/menus/use-chat-menu';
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
  const menu = useChatMenu(undefined, 'start');
  const channels = historyChannels(staff);
  const overview = historySyncOverview(history, channels, online);
  const label = t(`history.state.${overview}`);
  const triggerLabel = t('history.statusLabel', { state: label });
  const count = channels.reduce((sum, channel) => sum + (history[channel]?.count ?? 0), 0);
  const showCount = online && (count > 0 || overview === 'current');
  const countLabel = showCount ? t('history.countShort', { count }) : null;
  const buttonLabel = countLabel
    ? t('history.statusWithCount', { status: triggerLabel, count: countLabel })
    : triggerLabel;
  const title = showCount
    ? t('history.statusWithCount', { status: triggerLabel, count: t('history.processed', { count }) })
    : triggerLabel;
  const SummaryIcon = overview === 'syncing' ? null : statusIcons[overview];

  return (
    <div className="chat-history-status">
      <span className="sr-only" role="status">
        {overview === 'current' || overview === 'failed' ? triggerLabel : ''}
      </span>
      <button
        ref={menu.setAnchor}
        className="chat-history-status__trigger"
        data-state={overview}
        data-has-count={showCount || undefined}
        type="button"
        aria-label={buttonLabel}
        aria-haspopup="dialog"
        aria-controls={menu.native || menu.open ? menu.id : undefined}
        aria-expanded={menu.open}
        popoverTarget={menu.native ? menu.id : undefined}
        title={title}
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
                  {online && state && (state.count > 0 || status === 'current') ? (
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
    </div>
  );
}
