'use client';

import { Archive, Check, ChevronDown, CircleAlert, Clock3, Pause, RotateCw, X } from 'lucide-react';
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
  const common = useTranslations('common.actions');
  const menu = useChatMenu(undefined, 'start');
  const channels = historyChannels(staff);
  const overview = historySyncOverview(history, channels, online);
  const label = t(`history.state.${overview}`);
  const triggerLabel = t('history.statusLabel', { state: label });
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
        type="button"
        aria-label={triggerLabel}
        aria-haspopup="dialog"
        aria-controls={menu.native || menu.open ? menu.id : undefined}
        aria-expanded={menu.open}
        popoverTarget={menu.native ? menu.id : undefined}
        title={triggerLabel}
        onClick={() => {
          if (menu.native) return;
          if (menu.open) menu.close(true);
          else menu.show();
        }}
      >
        {SummaryIcon ? <SummaryIcon size={14} aria-hidden="true" /> : <ProgressRing size="sm" />}
        <span className="chat-history-status__label">{label}</span>
        <ChevronDown className="chat-history-status__chevron" size={12} aria-hidden="true" />
      </button>
      <ChatMenuSurface
        menu={menu}
        as="div"
        label={t('history.title')}
        className="chat-history-status__panel"
      >
        <header className="chat-history-status__heading">
          <span className="app-dialog-icon" aria-hidden="true">
            <Archive size={17} />
          </span>
          <h2 className="app-dialog-title">{t('history.title')}</h2>
          <button
            type="button"
            className="app-dialog-close ui-floating-control"
            aria-label={common('close')}
            data-chat-menu-close
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>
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
