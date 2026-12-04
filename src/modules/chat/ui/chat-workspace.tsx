'use client';

import {
  Hash,
  MessageCircle,
  PanelLeft,
  PanelRightClose,
  RotateCw,
  Search,
  Settings2,
  Shield,
  Users,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import type { ReactNode } from 'react';
import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import type { AuthAccount } from '@/modules/auth/model/auth-types';
import { ReauthenticationDialog } from '@/modules/auth/ui/reauthentication-dialog';
import { closeChatActionMenus } from '@/modules/chat/lib/chat-action-menu-events';
import { focusChatConversation } from '@/modules/chat/lib/chat-conversation-focus';
import { keepChatWorkspace } from '@/modules/chat/model/chat-connection';
import type { PendingChatMessage } from '@/modules/chat/model/chat-delivery';
import type { ChatDestination, ChatGameDelivery } from '@/modules/chat/model/chat-destination';
import { destinationKey, gameSessionsFor } from '@/modules/chat/model/chat-destination';
import { chatConnectionLabel, chatWorkspaceFeedback } from '@/modules/chat/model/chat-feedback';
import { chatInputHistory } from '@/modules/chat/model/chat-input-history';
import type { ChatPresenceStatus } from '@/modules/chat/model/chat-presence';
import { channelPlayers } from '@/modules/chat/model/chat-presence';
import type { ChatPeer } from '@/modules/chat/model/chat-protocol';
import { messageConversation } from '@/modules/chat/model/chat-protocol';
import { messageCursor } from '@/modules/chat/model/chat-reading';
import type { ChatSearchCriteria } from '@/modules/chat/model/chat-search';
import { emptyChatSearch } from '@/modules/chat/model/chat-search';
import {
  historyChannels,
  historySyncOverview,
  historySyncStatus,
} from '@/modules/chat/model/history/chat-history-sync';
import { useChatHistoryWindow } from '@/modules/chat/model/history/use-chat-history-window';
import { useChatNotifications } from '@/modules/chat/model/use-chat-notifications';
import { useWebChat } from '@/modules/chat/model/use-web-chat';
import type { ChatPreferences, ChatThread } from '@/modules/chat/model/workspace/chat-workspace';
import { chatThreads } from '@/modules/chat/model/workspace/chat-workspace';
import { useChatWorkspace } from '@/modules/chat/model/workspace/use-chat-workspace';
import { ChatGate } from '@/modules/chat/ui/chat-gate';
import { ChatPanel } from '@/modules/chat/ui/chat-panel';
import { ChatComposer } from '@/modules/chat/ui/composer/chat-composer';
import { ChatHistoryStatus } from '@/modules/chat/ui/feedback/chat-history-status';
import type { ChatMessageJump } from '@/modules/chat/ui/messages/chat-message-list';
import { ChatMessageList } from '@/modules/chat/ui/messages/chat-message-list';
import { useChatScroll } from '@/modules/chat/ui/messages/use-chat-scroll';
import { ChatNavigation } from '@/modules/chat/ui/navigation/chat-navigation';
import { ChatPlayerList, PeerPresence } from '@/modules/chat/ui/navigation/chat-player-list';
import { ChatPlayerPicker } from '@/modules/chat/ui/navigation/chat-player-picker';
import MinecraftAvatar from '@/modules/player/ui/minecraft-avatar';
import { SITE_LOGO_PATH, SITE_SHORT_NAME } from '@/shared/config/site-config';
import { hasTranslationKey } from '@/shared/i18n/has-translation-key';
import { Link } from '@/shared/i18n/navigation';
import { isImeComposing } from '@/shared/lib/keyboard-composition';
import { AppDialog } from '@/shared/ui/dialog/app-dialog';
import { LoadingState } from '@/shared/ui/feedback/loading-state';

const ChatMessageSearch = dynamic(() =>
  import('./chat-message-search').then((mod) => mod.ChatMessageSearch),
);
const ChatSettings = dynamic(() =>
  import('./settings/chat-settings').then((mod) => mod.ChatSettings),
);

const ChatPrivateContact = dynamic(() =>
  import('./settings/chat-private-identities').then(mod => mod.ChatPrivateContact),
);

type IdentityRecovery = {
  owner: string;
  scope: string;
  version: number;
  phase: 'verifying' | 'reconnecting' | 'publishing';
};

type ChatPanelMode = 'search' | 'players' | 'participants';
const NO_PLAYERS: ChatPeer[] = [];

export function ChatWorkspace({
  account,
  appearance,
}: {
  account: AuthAccount;
  appearance: ReactNode;
}) {
  const t = useTranslations('chat');
  const commonT = useTranslations('common');
  const owner = account.playerUuid;
  const chat = useWebChat();
  const [identityRecovery, setIdentityRecovery] = useState<IdentityRecovery>();
  const [identityRecoveryError, setIdentityRecoveryError] = useState<string>();
  const [identityRevision, setIdentityRevision] = useState(0);
  const { identityReady, privateIdentity } = chat;
  useEffect(() => {
    if (
      !identityReady || identityRecovery?.phase !== 'reconnecting' ||
      identityRecovery.owner !== owner || identityRecovery.scope === account.chatScope
    ) return;
    setIdentityRecovery({ ...identityRecovery, phase: 'publishing' });
    void privateIdentity({ type: 'recoverRoot', version: identityRecovery.version })
      .then(() => setIdentityRevision((revision) => revision + 1))
      .catch((error) => setIdentityRecoveryError(error instanceof Error ? error.message : 'private_identity_unavailable'))
      .finally(() => setIdentityRecovery(undefined));
  }, [account.chatScope, owner, identityReady, privateIdentity, identityRecovery]);

  const identityVerification = identityRecovery?.phase === 'verifying' ? (
    <ReauthenticationDialog
      account={account}
      onClose={() => setIdentityRecovery(undefined)}
      onVerified={() => setIdentityRecovery({ ...identityRecovery, phase: 'reconnecting' })}
    />
  ) : null;
  // Keep the verification dialog mounted when the old login is revoked mid-ceremony.
  const withIdentityVerification = (content: ReactNode) => <>{content}{identityVerification}</>;

  const {
    workspace,
    mutate,
    getDraft,
    storageFailed: workspaceStorageFailed,
    restoredCount,
  } = useChatWorkspace(chat.historyLease, chat.staff);
  const preferences = workspace.preferences;
  const [selected, setSelected] = useState<ChatDestination>({ channel: 'public' });
  const [identityContact, setIdentityContact] = useState<{ uuid: string; name: string }>();
  const [gameReadableFor, setGameReadableFor] = useState<string | null>(null);
  const [playerQuery, setPlayerQuery] = useState('');
  const [jump, setJump] = useState<ChatMessageJump | null>(null);
  const jumpSequence = useRef(0);
  const restoredSend = useRef<PendingChatMessage | null>(null);
  const completeJump = useCallback((sequence: number) => {
    setJump((current) => (current?.sequence === sequence ? null : current));
  }, []);
  const [overlay, setOverlay] = useState<'channels' | 'settings' | null>(null);
  const [panel, setPanel] = useState<ChatPanelMode | null>(null);
  const [searchOpened, setSearchOpened] = useState(false);
  const searchOpen = panel === 'search';
  const peopleOpen = panel === 'players' || panel === 'participants';
  const [searchCriteria, setSearchCriteria] = useState<ChatSearchCriteria>(emptyChatSearch);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const navigationTrigger = useRef<HTMLButtonElement>(null);
  const panelOpener = useRef<HTMLElement | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const playerInput = useRef<HTMLInputElement>(null);
  const searchPanelId = useId();
  const playerPanelId = useId();
  const storageIssueId = useId();
  const input = useRef<HTMLInputElement>(null);
  const openPanel = useCallback((mode: ChatPanelMode, trigger: HTMLElement | null) => {
    closeChatActionMenus();
    panelOpener.current = trigger;
    setOverlay(null);
    setPanel(mode);
    if (mode === 'search') {
      setSearchOpened(true);
      return;
    }
    setPlayerQuery('');
    requestAnimationFrame(() => {
      playerInput.current?.focus({ preventScroll: true });
      playerInput.current?.select();
    });
  }, []);
  const openSearch = useCallback(() => {
    if (searchOpen) {
      searchInput.current?.focus({ preventScroll: true });
      searchInput.current?.select();
      return;
    }
    openPanel('search', searchTrigger.current);
  }, [openPanel, searchOpen]);
  const closePanel = useCallback(() => {
    setPanel(null);
    requestAnimationFrame(() => {
      const opener = panelOpener.current;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      if (!opener?.isConnected || document.activeElement !== opener) {
        const fallback = window.matchMedia('(max-width: 820px)').matches
          ? navigationTrigger.current
          : searchTrigger.current;
        fallback?.focus({ preventScroll: true });
      }
    });
  }, []);
  const key = destinationKey(selected);
  const viewKey = `${chat.historyEpoch}:${key}`;
  const scroll = useChatScroll(viewKey);
  const selectConversation = useCallback(
    (destination: ChatDestination, messageId?: string) => {
      setSelected(destination);
      setJump(
        messageId
          ? {
              conversation: destinationKey(destination),
              messageId,
              sequence: ++jumpSequence.current,
            }
          : null,
      );
      setOverlay(null);
      if (destination.channel === 'private') mutate({ type: 'open', destination, at: Date.now() });
    },
    [mutate],
  );
  const choose = useCallback(
    (destination: ChatDestination) => {
      selectConversation(destination);
      setPanel(null);
      requestAnimationFrame(() => focusChatConversation(scroll.log.current, input.current));
    },
    [selectConversation, scroll.log],
  );
  const online = chat.connection.status === 'online';
  const presence = online ? chat.presence : null;
  const presenceStatus: ChatPresenceStatus = presence
    ? 'ready'
    : online
      ? 'loading'
      : 'unavailable';
  const players = presence?.players ?? NO_PLAYERS;
  const participants = useMemo(
    () => (presence ? channelPlayers(presence, selected, owner) : NO_PLAYERS),
    [presence, selected, owner],
  );
  const mentionPlayers = useMemo(
    () => participants.filter((player) => player.playerUuid !== owner),
    [participants, owner],
  );
  const recipients = useMemo(
    () => players.filter((player) => player.playerUuid !== owner),
    [players, owner],
  );
  const notifications = useChatNotifications(
    owner,
    selected,
    choose,
    chat.connection.status === 'online',
    chat.staff,
  );
  useEffect(
    () => chat.subscribeMessages(notifications.receive),
    [chat.subscribeMessages, notifications.receive],
  );
  const draft = workspace.drafts[key]?.text ?? '';
  const changeDraft = useCallback(
    (text: string) => mutate({ type: 'draft', key, text, at: Date.now() }),
    [mutate, key],
  );
  const workspaceVisible = keepChatWorkspace(chat.connection, chat.hasConnected);
  useEffect(() => {
    if (!workspaceVisible || overlay !== null) return;
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposing(event)) return;
      if (event.key === 'Escape' && panel !== null) {
        event.preventDefault();
        closePanel();
        return;
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'f'
      ) {
        event.preventDefault();
        openSearch();
      }
    };
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, [workspaceVisible, overlay, panel, openSearch, closePanel]);
  const isChannel = selected.channel !== 'private';
  const peer =
    selected.channel === 'private'
      ? players.find((player) => player.playerUuid === selected.targetUuid)
      : null;
  const channelAllowed = selected.channel !== 'staff' || chat.staff;
  const webAvailable = Boolean(peer?.webConnections);
  const game = peer && gameSessionsFor(players, owner, peer.playerUuid);
  const consentKey = game ? [key, game.sender, game.target].join(':') : null;
  const gameOnly = !webAvailable && Boolean(game?.target);
  const gameCopy = game && gameReadableFor === consentKey ? game : undefined;
  const gameDelivery: ChatGameDelivery | undefined = gameCopy ? { sessions: gameCopy } : undefined;
  const available = online && channelAllowed && (isChannel || webAvailable || Boolean(gameDelivery));
  useEffect(() => { setGameReadableFor(null); }, [consentKey, online]);
  const conversationSync = selected.channel === 'private' ? 'current' : historySyncStatus(
    chat.serverHistory[selected.channel],
    online && channelAllowed,
  );
  const conversationArchiveRevision = selected.channel === 'private' ? 0 : chat.serverHistory[selected.channel]?.revision ?? 0;
  const title =
    selected.channel === 'private'
      ? (peer?.name ?? selected.name)
      : t(`channels.${selected.channel}`);
  const feedback = chatWorkspaceFeedback({
    connection: chat.connection,
    error: chat.error,
    channel: selected.channel,
    recipientOnline: Boolean(peer),
    presenceStatus,
    staff: chat.staff,
  });
  const composeHint = gameCopy ? 'privateGameVisible' : gameOnly ? 'privateWebOffline' : feedback.composeHint;
  const historyWindow = useChatHistoryWindow({
    owner,
    conversation: key,
    epoch: chat.historyEpoch,
    recent: chat.messages,
    allowed: channelAllowed,
    latest: chat.latestMessages.find((message) => messageConversation(message, owner) === key),
    target: jump?.conversation === key ? jump.messageId : undefined,
    archiveRevision: conversationArchiveRevision,
    read: chat.loadLocalWindow,
  });
  const visible = historyWindow.messages;
  const pending = useMemo(
    () => chat.pending.filter((message) => destinationKey(message.destination) === key),
    [chat.pending, key],
  );
  const inputHistory = useMemo(() => chatInputHistory(visible, owner, key), [visible, owner, key]);
  const threads = useMemo(
    () => chatThreads(chat.latestMessages, players, owner, workspace),
    [chat.latestMessages, players, owner, workspace],
  );
  const unreadCount = [...chat.unread.values()].reduce((total, unread) => total + unread.count, 0);
  const changePreferences = useCallback(
    (value: Partial<ChatPreferences>) => mutate({ type: 'preferences', value }),
    [mutate],
  );
  const closeThread = (thread: ChatThread) => {
    const through = thread.latest ? messageCursor(thread.latest) : null;
    mutate({ type: 'close', destination: thread.destination, through, at: Date.now() });
    if (through) chat.markRead(destinationKey(thread.destination), through);
    if (key === destinationKey(thread.destination)) choose({ channel: 'public' });
    else
      requestAnimationFrame(() => {
        const current = [
          ...document.querySelectorAll<HTMLElement>('.chat-navigation [aria-current="page"]'),
        ].find((element) => element.getClientRects().length > 0);
        current?.focus({ preventScroll: true });
      });
  };
  const mention = useCallback(
    (name: string) => {
      const draft = getDraft(key);
      const caret = input.current?.selectionStart ?? draft.length;
      const before = draft.slice(0, caret);
      const inserted = `${before && !/\s$/.test(before) ? ' ' : ''}@${name} `;
      changeDraft(before + inserted + draft.slice(caret));
      requestAnimationFrame(() => {
        input.current?.focus({ preventScroll: true });
        input.current?.setSelectionRange(caret + inserted.length, caret + inserted.length);
      });
    },
    [getDraft, key, changeDraft],
  );
  const startPrivate = useCallback(
    (uuid: string, name: string) => choose({ channel: 'private', targetUuid: uuid, name }),
    [choose],
  );

  const errorText = (code: string) => {
    const key = `errors.${code}`;
    return hasTranslationKey(t, key) ? t(key) : t('errors.default');
  };
  const send = () => {
    const restored = restoredSend.current;
    const retryId =
      restored && restored.text === draft && destinationKey(restored.destination) === key
        ? restored.requestId
        : undefined;
    if (available && chat.send(selected, draft, retryId, gameDelivery)) {
      restoredSend.current = null;
      setGameReadableFor(null);
      historyWindow.latest();
      setJump({ conversation: key, messageId: null, sequence: ++jumpSequence.current });
      changeDraft('');
    }
  };
  const restoreDraft = useCallback(
    (message: PendingChatMessage) => {
      const restored = [getDraft(key), message.text].filter(Boolean).join(' ');
      restoredSend.current = message.status === 'unknown' && !getDraft(key) ? message : null;
      changeDraft(restored);
      chat.dismissPending(message.requestId);
      input.current?.focus();
    },
    [getDraft, key, changeDraft, chat.dismissPending],
  );
  const chooseSearchResult = (destination: ChatDestination, messageId: string) => {
    selectConversation(destination, messageId);
    // Match the workspace's split-view breakpoint; narrow screens return to the message.
    if (!window.matchMedia('(min-width: 1180px)').matches) setPanel(null);
  };
  const wasmError = chat.connection.error?.startsWith('chat_wasm_') ? chat.connection.error : undefined;
  if (!workspaceVisible) {
    const { connection } = chat;
    const failed = connection.status === 'error';
    const limited = connection.error === 'rate_limited';
    return withIdentityVerification(
      <ChatGate
        state={failed ? 'error' : 'pending'}
        message={
          failed
            ? errorText(connection.error)
            : wasmError ? errorText(wasmError) : t(limited ? 'connection.rateLimited' : chatConnectionLabel(connection))
        }
      >
        {failed || (connection.status === 'reconnecting' && !limited) ? (
          <button
            type="button"
            className="ui-action-button ui-action-button--primary"
            onClick={chat.retry}
          >
            <RotateCw size={15} aria-hidden="true" />
            {commonT('actions.retry')}
          </button>
        ) : null}
      </ChatGate>,
    );
  }
  const navigation = (
    <ChatNavigation
      selected={selected}
      staff={chat.staff}
      threads={threads}
      unread={chat.unread}
      onChoose={choose}
      onNewPrivate={(trigger) =>
        panel === 'players' ? closePanel() : openPanel('players', trigger)
      }
      privatePanelId={playerPanelId}
      privatePanelOpen={panel === 'players'}
      drafts={workspace.drafts}
      presenceStatus={presenceStatus}
      onPin={(thread) =>
        mutate({
          type: 'pin',
          destination: thread.destination,
          pinned: !thread.pinned,
          at: Date.now(),
        })
      }
      onCloseThread={closeThread}
    />
  );
  const RoomIcon =
    selected.channel === 'public' ? Hash : selected.channel === 'staff' ? Shield : MessageCircle;
  const brand = (
    <Link href="/" prefetch={false} className="chat-brand" aria-label={t('backHome')}>
      <Image src={SITE_LOGO_PATH} alt="" width={36} height={36} />
      <span>{SITE_SHORT_NAME}</span>
    </Link>
  );
  const identity = (
    <div className="chat-identity">
      <span aria-hidden="true">
        <MinecraftAvatar uuid={owner} name={account.currentName} size={28} />
      </span>
      <strong>{account.currentName}</strong>
    </div>
  );
  const playersLabel =
    presenceStatus === 'ready'
      ? t('onlinePlayers', { count: participants.length })
      : t('participants');
  const allHistory = searchCriteria.scope === 'all';
  const channels = historyChannels(chat.staff);
  const historyOverview = historySyncOverview(chat.serverHistory, channels, online);
  const storageFailed = chat.storageFailed || workspaceStorageFailed;
  const connectionMessage =
    chat.connection.error === 'rate_limited'
      ? t('connection.rateLimited')
      : wasmError ? errorText(wasmError) : chat.connection.status === 'error'
        ? errorText(chat.connection.error)
        : null;
  const searchArchiveRevision = allHistory
    ? Math.max(...channels.map((channel) => chat.serverHistory[channel]?.revision ?? 0))
    : conversationArchiveRevision;
  const searchSync = allHistory ? historyOverview : conversationSync;

  return withIdentityVerification(
    <section
      className="chat-workspace"
      data-channel={selected.channel}
      data-panel-open={panel !== null || undefined}
      data-members-visible={isChannel && preferences.membersVisible}
      data-density={preferences.density}
      aria-label={t('title')}
    >
      <span className="sr-only" role="status">
        {restoredCount ? t('drafts.restored', { count: restoredCount }) : ''}
      </span>
      <aside className="chat-sidebar">
        {brand}
        {navigation}
        {identity}
      </aside>

      <div className="chat-conversation">
        <header className="chat-topbar">
          <button
            ref={navigationTrigger}
            type="button"
            className="chat-icon-button chat-mobile-menu"
            aria-label={unreadCount ? t('navigationUnread', { count: unreadCount }) : t('title')}
            aria-haspopup="dialog"
            onClick={() => {
              closeChatActionMenus();
              setOverlay('channels');
            }}
          >
            <PanelLeft size={20} aria-hidden="true" />
            {unreadCount ? (
              <span className="chat-mobile-unread" aria-hidden="true">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            ) : null}
          </button>
          <div className="chat-room-title">
            <span className="app-dialog-icon chat-room-mark" aria-hidden="true">
              {selected.channel === 'private' ? (
                <MinecraftAvatar uuid={selected.targetUuid} name={title} size={36} />
              ) : (
                <RoomIcon size={22} />
              )}
            </span>
            <div className="chat-room-copy">
              <div className="chat-room-heading">
                <h1 title={title}>{title}</h1>
                {selected.channel === 'private' && presenceStatus === 'ready' ? (
                  <div className="chat-private-presence">
                    {peer ? <PeerPresence player={peer} /> : t('threads.offline')}
                  </div>
                ) : null}
              </div>
              {isChannel ? (
                <ChatHistoryStatus
                  history={chat.serverHistory}
                  online={online}
                  staff={chat.staff}
                  message={connectionMessage}
                  onRetry={chat.retryServerHistory}
                />
              ) : null}
            </div>
          </div>
          <div className="chat-room-actions">
            {isChannel ? (
              <button
                type="button"
                className="chat-icon-button chat-online-button"
                aria-label={playersLabel}
                title={playersLabel}
                aria-expanded={panel === 'participants'}
                aria-controls={playerPanelId}
                onClick={(event) => {
                  if (
                    window.matchMedia('(min-width: 1180px)').matches &&
                    !preferences.membersVisible
                  ) {
                    changePreferences({ membersVisible: true });
                    setPanel(null);
                  } else if (panel === 'participants') closePanel();
                  else openPanel('participants', event.currentTarget);
                }}
              >
                <Users size={18} aria-hidden="true" />
                {presenceStatus === 'ready' ? <span>{participants.length}</span> : null}
              </button>
            ) : null}
            <button
              ref={searchTrigger}
              type="button"
              className="chat-icon-button"
              aria-label={t('searchMessages')}
              title={t('searchMessages')}
              aria-expanded={panel === 'search'}
              aria-controls={searchPanelId}
              aria-keyshortcuts="Control+f Meta+f"
              onClick={panel === 'search' ? closePanel : openSearch}
            >
              <Search size={19} aria-hidden="true" />
            </button>
            {selected.channel === 'private' && (
              <button
                type="button"
                className="chat-icon-button"
                aria-haspopup="dialog"
                title={t('privateIdentity.security')}
                aria-label={t('privateIdentity.security')}
                onClick={() => setIdentityContact({ uuid: selected.targetUuid, name: title })}
              >
                <Shield size={19} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="chat-icon-button chat-settings-trigger"
              aria-label={t('settings')}
              aria-describedby={storageFailed ? storageIssueId : undefined}
              title={t('settings')}
              aria-haspopup="dialog"
              onClick={() => {
                closeChatActionMenus();
                setOverlay('settings');
              }}
            >
              <Settings2 size={19} aria-hidden="true" />
              {storageFailed ? (
                <span className="chat-settings-indicator" aria-hidden="true" />
              ) : null}
            </button>
          </div>
          <span id={storageIssueId} className="sr-only" role="status">
            {storageFailed ? t('storageFailed') : ''}
          </span>
        </header>

        <ChatMessageList
          key={`messages:${viewKey}`}
          conversation={key}
          destination={selected}
          title={title}
          owner={owner}
          name={account.currentName}
          messages={visible}
          pending={pending}
          unread={chat.unread.get(key)}
          jump={historyWindow.loading || historyWindow.awaitingTarget ? null : jump}
          paused={overlay !== null || panel !== null}
          scroll={scroll}
          onRead={chat.markRead}
          onRestore={restoreDraft}
          onJumpComplete={completeJump}
          showActivity={preferences.showActivity}
          onMention={mention}
          onPrivate={startPrivate}
          historyStatus={conversationSync}
          loadingLocal={historyWindow.loading}
          hasMoreLocal={historyWindow.hasMore}
          onLoadEarlier={historyWindow.earlier}
          hasNewerLocal={historyWindow.hasNewer}
          onLoadLater={historyWindow.later}
          olderWindow={historyWindow.older}
          onLatestWindow={() => {
            historyWindow.latest();
            setJump({ conversation: key, messageId: null, sequence: ++jumpSequence.current });
          }}
          localFailed={historyWindow.failed}
          onRetryLocal={historyWindow.retry}
          onUnreadTarget={(id) =>
            setJump({ conversation: key, messageId: id, sequence: ++jumpSequence.current })
          }
        />
        <ChatComposer
          key={`composer:${viewKey}`}
          title={title}
          draft={draft}
          inputRef={input}
          available={available}
          hint={composeHint ? t(composeHint) : null}
          error={feedback.error ? errorText(feedback.error) : null}
          connection={chat.connection}
          connectionMessage={connectionMessage}
          peers={mentionPlayers}
          history={inputHistory}
          privacy={
            selected.channel === 'private'
              ? {
                  gameReadable: Boolean(gameDelivery),
                  webAvailable,
                  onToggle: consentKey
                    ? () => setGameReadableFor(gameCopy ? null : consentKey)
                    : undefined,
                }
              : undefined
          }
          onRetry={chat.retry}
          onChange={changeDraft}
          onSend={send}
        />
      </div>

      <ChatPanel
        id={searchPanelId}
        inputRef={searchInput}
        open={searchOpen}
        title={t('searchMessages')}
        onClose={closePanel}
      >
        {searchOpened ? (
          <Suspense fallback={<LoadingState message={commonT('states.loading')} />}>
            <ChatMessageSearch
              inputRef={searchInput}
              open={searchOpen}
              history={chat.historyLease}
              staff={chat.staff}
              criteria={searchCriteria}
              onCriteriaChange={setSearchCriteria}
              messages={chat.messages}
              owner={owner}
              conversation={selected}
              historyStatus={searchSync}
              archiveRevision={searchArchiveRevision}
              onChoose={chooseSearchResult}
            />
          </Suspense>
        ) : null}
      </ChatPanel>

      <ChatPlayerPicker
        id={playerPanelId}
        inputRef={playerInput}
        open={peopleOpen}
        title={panel === 'participants' ? t('participants') : t('newPrivate')}
        query={playerQuery}
        onQueryChange={setPlayerQuery}
        players={panel === 'participants' ? participants : recipients}
        presenceStatus={presenceStatus}
        owner={owner}
        onChoose={choose}
        onClose={closePanel}
      />

      {isChannel ? (
        <aside
          className="chat-participants"
          aria-label={t('participants')}
          aria-hidden={panel !== null || !preferences.membersVisible || undefined}
          inert={panel !== null || !preferences.membersVisible}
          data-chat-side-open={(panel === null && preferences.membersVisible) || undefined}
        >
          <div className="chat-participants-heading">
            <h2 aria-label={playersLabel}>
              {t(presenceStatus === 'ready' ? 'presence.online' : 'participants')}
              {presenceStatus === 'ready' ? (
                <span className="ui-setting-row__pill" aria-hidden="true">
                  {participants.length}
                </span>
              ) : null}
            </h2>
            <button
              type="button"
              className="chat-icon-button"
              aria-label={t('preferences.hideMembers')}
              title={t('preferences.hideMembers')}
              onClick={() => changePreferences({ membersVisible: false })}
            >
              <PanelRightClose size={16} aria-hidden="true" />
            </button>
          </div>
          <ChatPlayerList
            players={participants}
            owner={owner}
            onChoose={choose}
            emptyText={t(
              presenceStatus === 'ready' ? 'nobodyOnline' : `presence.${presenceStatus}`,
            )}
            loading={presenceStatus === 'loading'}
          />
        </aside>
      ) : null}

      <AppDialog
        key={overlay}
        isOpen={overlay !== null}
        onClose={() => setOverlay(null)}
        title={overlay === 'channels' ? t('title') : t('settings')}
        icon={overlay === 'channels' ? <MessageCircle size={18} /> : <Settings2 size={18} />}
        className={`chat-dialog${overlay === 'channels' ? ' chat-navigation-dialog' : overlay === 'settings' ? ' chat-settings-dialog' : ''}`}
      >
        {overlay === 'channels' ? (
          <>
            {brand}
            {navigation}
            {identity}
          </>
        ) : null}
        {overlay === 'settings' ? (
          <Suspense fallback={<LoadingState message={commonT('states.loading')} />}>
            <ChatSettings
              identity={{ ready: identityReady, request: privateIdentity }}
              identityRecovery={{
                pending: !!identityRecovery,
                error: identityRecoveryError,
                revision: identityRevision,
                reauthenticate: (version) => {
                  setIdentityRecoveryError(undefined);
                  setIdentityRecovery({ owner, scope: account.chatScope, version, phase: 'verifying' });
                },
              }}
              chat={{
                ...chat,
                storageFailed,
                setPersistence: (enabled) => chat.setPersistence(enabled, workspace),
              }}
              notifications={notifications}
              appearance={appearance}
              initialCategory={identityRecovery || identityRecoveryError ? 'private' : storageFailed ? 'history' : 'display'}
              preferences={preferences}
              onPreferenceChange={changePreferences}
            />
          </Suspense>
        ) : null}
      </AppDialog>
      {identityContact && <ChatPrivateContact contact={identityContact}
        identity={{ ready: chat.identityReady, request: chat.privateIdentity }}
        close={() => setIdentityContact(undefined)} />}
    </section>,
  );
}
