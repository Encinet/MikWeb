'use client';

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { isStaffRole } from '@/modules/auth/model/auth-access';
import { useAuth } from '@/modules/auth/model/use-auth';
import type { ChatHistoryQuery, ChatHistoryPage } from '@/modules/chat/lib/connection/chat-session';
import { createPageChat } from '@/modules/chat/lib/connection/shared-chat-client';
import type { IdentityAction } from '@/modules/chat/lib/connection/private/identity';
import type { PageChatSession } from '@/modules/chat/lib/connection/chat-port';
import type { HistoryCleanup, HistoryLease } from '@/modules/chat/lib/history/chat-history';
import {
  announceHistoryChange,
  clearHistoryThrough,
  clearRevokedHistory,
  currentHistoryLease,
  enableHistory,
  historyAllowsMessage,
  loadHistory,
  onHistoryChange,
  readHistoryWindow,
  readUnreadSummary,
  resetHistory,
  saveHistory,
  saveHistorySync,
  saveReadPosition,
  storedHistoryPosition,
  setStaffHistoryPermission,
  syncHistoryAccount,
} from '@/modules/chat/lib/history/chat-history';
import type { ChatConnection } from '@/modules/chat/model/chat-connection';
import { isTerminalChatClose } from '@/modules/chat/model/chat-connection';
import type { PendingChatMessage } from '@/modules/chat/model/chat-delivery';
import { acceptChatDelivery, recordPrivateSendStep, unconfirmedChatDeliveries } from '@/modules/chat/model/chat-delivery';
import type { ChatDestination, ChatGameDelivery } from '@/modules/chat/model/chat-destination';
import type {
  ChatAccess,
  ChatMessage,
  ChatPresence,
  ChatUserMessage,
} from '@/modules/chat/model/chat-protocol';
import {
  isPassiveMessage,
  mayReadMessage,
  messageConversation,
} from '@/modules/chat/model/chat-protocol';
import type {
  ChatReadCursor,
  ChatReadPositions,
  ChatUnread,
} from '@/modules/chat/model/chat-reading';
import {
  advanceReadPosition,
  compareCursors,
  messageCursor,
  unreadMessages,
} from '@/modules/chat/model/chat-reading';
import { ChatLiveProgress } from '@/modules/chat/model/history/chat-live-progress';
import { ChatHistoryRunner } from '@/modules/chat/model/history/chat-history-runner';
import type {
  HistoryChannel,
  HistorySyncPositions,
  ServerHistory,
} from '@/modules/chat/model/history/chat-history-sync';
import { historyChannels } from '@/modules/chat/model/history/chat-history-sync';
import type { ChatWorkspaceState } from '@/modules/chat/model/workspace/chat-workspace';

function mergeMessages(
  existing: ChatMessage[],
  incoming: ChatMessage[],
  history: HistoryLease | null,
): ChatMessage[] {
  const updates = new Map(
    incoming
      .filter((message) => historyAllowsMessage(history, message))
      .map((message) => [message.id, message]),
  );
  const left = existing.filter(
    (message) => !updates.has(message.id) && historyAllowsMessage(history, message),
  );
  const right = [...updates.values()].sort((a, b) =>
    compareCursors(messageCursor(a), messageCursor(b)),
  );
  const result: ChatMessage[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (
      j >= right.length ||
      (i < left.length && compareCursors(messageCursor(left[i]), messageCursor(right[j])) < 0)
    )
      result.push(left[i++]);
    else result.push(right[j++]);
  }
  return result.slice(-1000);
}
function mergeLatest(
  existing: ChatMessage[],
  incoming: ChatMessage[],
  owner: string,
  history: HistoryLease | null,
) {
  const latest = new Map(
    existing
      .filter((message) => historyAllowsMessage(history, message))
      .map((message) => [messageConversation(message, owner), message]),
  );
  for (const message of incoming) {
    if (!historyAllowsMessage(history, message)) continue;
    const key = messageConversation(message, owner);
    const previous = latest.get(key);
    if (!previous || compareCursors(messageCursor(message), messageCursor(previous)) > 0)
      latest.set(key, message);
  }
  return [...latest.values()];
}

type LiveMessageListener = (message: ChatUserMessage, access: () => ChatAccess | null) => void;

export function useWebChat() {
  const { account, verified, refresh } = useAuth();
  const owner = account?.playerUuid ?? null;
  const chatScope = account?.chatScope;
  const accountStaff = isStaffRole(account?.role);
  const [connection, setConnection] = useState<ChatConnection>({ status: 'idle' });
  const [hasConnected, setHasConnected] = useState(false);
  const [identityScope, setIdentityScope] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [presence, setPresence] = useState<ChatPresence | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [latestMessages, setLatestMessages] = useState<ChatMessage[]>([]);
  const [storedUnread, setStoredUnread] = useState<Map<string, ChatUnread>>(new Map());
  const unreadVersion = useRef(new Map<string, number>());
  const [readPositions, setReadPositions] = useState<ChatReadPositions>(new Map());
  const [historyEpoch, setHistoryEpoch] = useState('');
  const [historyLease, setHistoryLease] = useState<HistoryLease | null>(null);
  const [pending, setPending] = useState<PendingChatMessage[]>([]);
  const [staff, setStaff] = useState(accountStaff);
  const [persist, setPersist] = useState(true);
  const [storageFailed, setStorageFailed] = useState(false);
  const [serverHistory, setServerHistory] = useState<ServerHistory>({});
  const serverPages = useRef<ServerHistory>({});
  const archiveRevision = useRef(0);
  const serverGeneration = useRef(0);
  const historyReads = useRef<AbortController | null>(null);
  const invalidateHistoryReads = useCallback(() => {
    serverGeneration.current++;
    historyReads.current?.abort();
    historyReads.current = null;
  }, []);
  const resyncAfterPage = useRef(new Set<HistoryChannel>());
  const historicalIds = useRef(new Set<string>());
  const liveIds = useRef(new Set<string>());
  const syncPositions = useRef<HistorySyncPositions>({});
  const liveProgress = useRef<Partial<Record<HistoryChannel, ChatLiveProgress>>>({});
  const storageFailures = useRef(new Set<HistoryChannel>());
  const displayedIds = useRef(new Set<string>());
  const historyScope = useMemo(() => ({ owner, verified }), [owner, verified]);
  const historyAccess = useRef<'loading' | 'ready'>('loading');
  const session = useRef<PageChatSession | null>(null);
  const sessionScope = useRef<string | undefined>(undefined);
  const lease = useRef<HistoryLease | null>(null);
  const reading = useRef<ChatReadPositions>(new Map());
  const historyOwner = useRef<string | null>(null);
  const allowedStaff = useRef(accountStaff);
  const liveMessage = useRef<LiveMessageListener | undefined>(undefined);
  displayedIds.current = new Set(messages.map((message) => message.id));
  const refreshAccount = useEffectEvent(() => {
    void refresh().catch(() => undefined);
  });
  const updateReading = useCallback(
    (update: (previous: ChatReadPositions) => ChatReadPositions) => {
      const next = update(reading.current);
      if (next === reading.current) return;
      reading.current = next;
      setReadPositions(next);
    },
    [],
  );
  const subscribeMessages = useCallback((listener: LiveMessageListener) => {
    liveMessage.current = listener;
    return () => {
      if (liveMessage.current === listener) liveMessage.current = undefined;
    };
  }, []);

  const releaseConnection = useCallback((code?: number, error?: string) => {
    invalidateHistoryReads();
    liveProgress.current = {};
    resyncAfterPage.current.clear();
    serverPages.current = {};
    setServerHistory({});
    setPresence(null);
    const at = Date.now();
    setPending((current) =>
      current.map(message => {
        if (message.status !== 'sending') return message;
        const unsent = message.destination.channel === 'private' &&
          !message.diagnostics?.steps.some(step => step.stage === 'submitted');
        return recordPrivateSendStep({ ...message, status: unsent ? 'failed' : 'unknown',
          error: unsent ? 'private_not_submitted' : undefined }, { stage: 'disconnected', at, code: code ?? error });
      }),
    );
  }, [invalidateHistoryReads]);

  const stop = useCallback(() => session.current?.stop(), []);
  const retry = useCallback(() => {
    if (historyAccess.current === 'ready') session.current?.retry();
  }, []);
  const privateIdentity = useCallback((action: IdentityAction, signal?: AbortSignal) => {
    const active = session.current;
    if (!active || !chatScope || sessionScope.current !== chatScope)
      return Promise.reject(new Error('private_identity_unavailable'));
    return active.privateIdentity(action, signal);
  }, [chatScope]);
  const historyError = useCallback((_error: unknown, current: () => boolean) => {
    if (current()) setStorageFailed(true);
  }, []);
  const refreshUnread = useCallback(async (history: HistoryLease, conversation: string) => {
    const version = (unreadVersion.current.get(conversation) ?? 0) + 1;
    unreadVersion.current.set(conversation, version);
    const value = await readUnreadSummary(history, conversation);
    if (
      lease.current?.epoch !== history.epoch ||
      historyOwner.current !== history.owner ||
      unreadVersion.current.get(conversation) !== version ||
      (conversation === 'staff' && !allowedStaff.current)
    )
      return;
    setStoredUnread((previous) => {
      const next = new Map(previous);
      if (value) next.set(conversation, value);
      else next.delete(conversation);
      return next;
    });
  }, []);
  const loadServerHistory = useCallback(
    async (channel: HistoryChannel, read?: (query: ChatHistoryQuery) => Promise<ChatHistoryPage>): Promise<void> => {
      const activeSession = session.current;
      if (!activeSession?.hasHistory || serverPages.current[channel]?.loading) return;
      const signal = (historyReads.current ??= new AbortController()).signal;
      storageFailures.current.delete(channel);
      const generation = serverGeneration.current;
      const progress = liveProgress.current[channel] ??= new ChatLiveProgress();
      const epoch = lease.current?.epoch;
      const current = () =>
        generation === serverGeneration.current &&
        liveProgress.current[channel] === progress &&
        session.current === activeSession &&
        lease.current?.epoch === epoch &&
        (channel !== 'staff' || allowedStaff.current);
      let initial = syncPositions.current[channel];
      let loadedSharedHistory = false;
      const attempts = serverPages.current[channel]?.attempts ?? 0;
      const update = (loading: boolean, failed = false, count = 0) => {
        const revision =
          !loading && lease.current?.persist && (count > 0 || loadedSharedHistory)
            ? ++archiveRevision.current
            : serverPages.current[channel]?.revision;
        serverPages.current = {
          ...serverPages.current,
          [channel]: {
            loading, failed, count, revision, backfilling: !initial || Boolean(initial.page),
            ...(failed && {
              attempts: attempts + 1,
              retryAt: Date.now() + Math.min(60_000, 5000 * 2 ** Math.min(attempts, 4)) + Math.random() * 1000,
            }),
          },
        };
        setServerHistory(serverPages.current);
      };
      update(true);
      try {
        if (channel === 'staff' && lease.current?.owner)
          await setStaffHistoryPermission(lease.current.owner, allowedStaff.current);
        if (!current()) return;
        const reload = async () => {
          const history = lease.current;
          if (!history) return;
          const snapshot = await loadHistory(history);
          if (!current()) return;
          loadedSharedHistory = true;
          if (owner) {
            setLatestMessages(existing => mergeLatest(existing, snapshot.latest.filter(message => activeSession.accessFor(message)), owner, history));
            setStoredUnread(new Map([...snapshot.unread].filter(([key]) => key !== 'staff' || allowedStaff.current)));
          }
          for (const id of snapshot.historicalIds)
            if (!liveIds.current.has(id)) historicalIds.current.add(id);
          setMessages((existing) =>
            mergeMessages(
              existing,
              snapshot.messages.filter((message) => activeSession.accessFor(message)),
              lease.current,
            ),
          );
          return snapshot.syncPositions[channel];
        };
        const history = lease.current;
        if (history?.persist) {
          const shared = await storedHistoryPosition(history, channel);
          if (initial?.checkpoint !== shared?.checkpoint || initial?.page !== shared?.page)
            initial = await reload();
        }
        if (!current()) return;
        progress.history = new ChatHistoryRunner({
          position: initial,
          current,
          state: update,
          stale: announceHistoryChange,
          read: (position) =>
            (read ?? ((query) => activeSession.readHistory(query, signal)))({
              channel,
              since: position?.checkpoint,
              page: position?.page,
            }),
          accept: (page) => {
            if (!page.messages.length) return [];
            const records = page.messages.filter(
              (message) =>
                activeSession.accessFor(message) && historyAllowsMessage(lease.current, message),
            );
            for (const message of records) {
              if (!displayedIds.current.has(message.id) && !liveIds.current.has(message.id))
                historicalIds.current.add(message.id);
              displayedIds.current.add(message.id);
            }
            setMessages((existing) => mergeMessages(existing, records, lease.current));
            if (owner) {
              setLatestMessages((existing) => mergeLatest(existing, records, owner, lease.current));
              setPending((existing) => unconfirmedChatDeliveries(existing, records, owner, true));
            }
            return records;
          },
          commit: async (records, expected, next) => {
            const history = lease.current;
            if (!history?.persist) return 'saved';
            try {
              return await saveHistorySync(
                history,
                channel,
                records,
                expected,
                next,
                historicalIds.current,
              );
            } catch (error) {
              storageFailures.current.add(channel);
              historyError(error, current);
              throw error;
            }
          },
          reload,
          advanced: (position) => {
            syncPositions.current[channel] = position;
          },
        }).run();
        await progress.history;
      } catch {
        if (current()) update(false, true);
      } finally {
        if (current() && resyncAfterPage.current.delete(channel)) void loadServerHistory(channel);
      }
    },
    [owner, historyError],
  );

  // Cursor lookup and staff permission checks may finish in different IndexedDB tasks.
  // Collect each runner's first read, including runners that exit before issuing a query.
  const loadServerHistories = useCallback((channels: HistoryChannel[]) => {
    const active = session.current;
    if (!active || !channels.length) return;
    const generation = serverGeneration.current;
    const signal = (historyReads.current ??= new AbortController()).signal;
    const epoch = lease.current?.epoch;
    const current = () => generation === serverGeneration.current && session.current === active && epoch === lease.current?.epoch;
    const run = async () => {
      if (!current()) return;
      const waiting = new Set(channels);
      const ready: { query: ChatHistoryQuery; resolve: (page: Promise<ChatHistoryPage>) => void }[] = [];
      const arrived = (channel: HistoryChannel) => {
        if (!waiting.delete(channel) || waiting.size) return;
        const pages = current() ? active.readHistories(ready.map(item => item.query), signal)
          : ready.map(() => Promise.reject(new Error('connection_failed')));
        ready.forEach((item, index) => item.resolve(pages[index]));
      };
      await Promise.all(channels.map(channel => loadServerHistory(channel, query => {
        if (!waiting.has(channel)) return active.readHistory(query, signal);
        return new Promise(resolve => {
          ready.push({ query, resolve });
          arrived(channel);
        });
      }).finally(() => arrived(channel))));
    };
    const history = lease.current;
    const backfill = channels.some(channel => !syncPositions.current[channel]?.checkpoint || syncPositions.current[channel]?.page);
    if (!backfill || !history?.persist) {
      void run();
      return;
    }
    // The next tab reads the newly committed cursor after acquiring the lock. A
    // suspended owner must not indefinitely block an independent authorized reader.
    const name = `mik-chat-backfill-${history.owner}-${epoch}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    let acquired = false;
    const coordinate = async () => {
      try {
        if (navigator.locks) {
          await navigator.locks.request(name, { signal: controller.signal }, () => {
            acquired = true;
            clearTimeout(timer);
            return run();
          });
        }
      } catch {
        // Restricted storage contexts and a timed-out lock can still use a direct read.
      } finally {
        clearTimeout(timer);
      }
      if (!acquired) await run();
    };
    void coordinate();
  }, [loadServerHistory]);

  const retryServerHistory = useCallback(() => {
    loadServerHistories(
      historyChannels(allowedStaff.current).filter((channel) => serverPages.current[channel]?.failed),
    );
  }, [loadServerHistories]);

  const applyPermissions = useCallback(
    (staff: boolean, current: () => boolean) => {
      if (!current() || !owner) return;
      const gainedStaff = staff && !allowedStaff.current;
      if (!staff) {
        setPending(existing => existing.filter(item => item.destination.channel !== 'staff'));
        resyncAfterPage.current.delete('staff');
        delete liveProgress.current.staff;
        syncPositions.current.staff = undefined;
        delete serverPages.current.staff;
        setServerHistory({ ...serverPages.current });
      }
      allowedStaff.current = staff;
      setStaff(staff);
      if (!staff) setPresence((current) => current && { ...current, staffPlayers: [] });
      if (!staff)
        updateReading((positions) => {
          if (!positions.has('staff')) return positions;
          const next = new Map(positions);
          next.delete('staff');
          return next;
        });
      setMessages((records) => records.filter((record) => mayReadMessage(record, owner, staff)));
      setLatestMessages((records) =>
        records.filter((record) => mayReadMessage(record, owner, staff)),
      );
      if (!staff)
        setStoredUnread((previous) => {
          const next = new Map(previous);
          next.delete('staff');
          return next;
        });
      const history = lease.current;
      void setStaffHistoryPermission(owner, staff)
        .then(async () => {
          if (!gainedStaff || !history || !current() || !allowedStaff.current) return;
          const snapshot = await loadHistory(history);
          if (!current() || !allowedStaff.current || lease.current?.epoch !== history.epoch) return;
          setLatestMessages((records) =>
            mergeLatest(
              records,
              snapshot.latest.filter((message) => message.channel === 'staff'),
              owner,
              lease.current,
            ),
          );
          setStoredUnread((previous) => new Map([...previous, ...snapshot.unread]));
          for (const id of snapshot.historicalIds)
            if (!liveIds.current.has(id)) historicalIds.current.add(id);
          setMessages((records) =>
            mergeMessages(
              records,
              snapshot.messages.filter((message) => message.channel === 'staff'),
              lease.current,
            ),
          );
        })
        .catch((error) => historyError(error, current));
    },
    [owner, updateReading, historyError],
  );

  useEffect(() => {
    if (connection.status !== 'online') return;
    const failed = historyChannels(staff).filter(channel =>
      serverHistory[channel]?.failed && !storageFailures.current.has(channel));
    if (!failed.length) return;
    const next = Math.min(...failed.map(channel => serverHistory[channel]?.retryAt ?? 0));
    const timer = setTimeout(() => {
      loadServerHistories(failed.filter(channel => (serverHistory[channel]?.retryAt ?? 0) <= Date.now()));
    }, Math.max(0, Math.ceil(next - Date.now())));
    return () => clearTimeout(timer);
  }, [connection.status, staff, serverHistory, loadServerHistories]);

  useEffect(() => {
    const recover = () => {
      if (historyAccess.current === 'ready') session.current?.recover();
    };
    const visible = () => {
      if (document.visibilityState === 'visible') recover();
    };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pageshow', visible);
    window.addEventListener('focus', visible);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pageshow', visible);
      window.removeEventListener('focus', visible);
    };
  }, []);

  useEffect(() => {
    const { owner, verified } = historyScope;
    stop();
    historyOwner.current = null;
    lease.current = null;
    setHistoryLease(null);
    setMessages([]);
    setLatestMessages([]);
    setStoredUnread(new Map());
    invalidateHistoryReads();
    liveProgress.current = {};
    serverPages.current = {};
    setServerHistory({});
    historicalIds.current.clear();
    liveIds.current.clear();
    syncPositions.current = {};
    storageFailures.current.clear();
    displayedIds.current.clear();
    updateReading(() => new Map());
    setHistoryEpoch('');
    setHasConnected(false);
    setIdentityScope(undefined);
    setPending([]);
    setError(null);
    historyAccess.current = 'loading';
    setStorageFailed(false);
    allowedStaff.current = false;
    setStaff(false);
    if (!owner || !verified || !chatScope) return;
    historyOwner.current = owner;
    const activeSession = createPageChat(owner, chatScope, {
      onConnection: (state) => {
        setConnection(state);
        if (state.status !== 'online') setIdentityScope(undefined);
      },
      onDisconnect: releaseConnection,
      onRefreshAccount: refreshAccount,
      onPrivateSendStep: (requestId, step) => setPending(existing =>
        existing.map(item => item.requestId === requestId ? recordPrivateSendStep(item, step) : item)),
      onDeliveryTimeout: (requestId, cause = 'timeout') => {
        const at = Date.now();
        setPending((existing) =>
          existing.map((item) =>
            item.requestId === requestId && item.status === 'sending'
              ? recordPrivateSendStep({ ...item, status: 'unknown' }, { stage: cause, at })
              : item,
          ),
        );
      },
      onEvent: (event, current) => {
        switch (event.type) {
          case 'authorized':
            setIdentityScope(chatScope);
            applyPermissions(event.staff, current);
            setHasConnected(true);
            setError(null);
            loadServerHistories(historyChannels(event.staff));
            break;
          case 'historyChanged':
            loadServerHistories(historyChannels(allowedStaff.current).filter(channel => {
              if (event.channels && !event.channels.includes(channel)) return false;
              if (!serverPages.current[channel]?.loading) return true;
              resyncAfterPage.current.add(channel);
              return false;
            }));
            break;
          case 'permissions':
            applyPermissions(event.staff, current);
            if (event.staff) void loadServerHistory('staff');
            break;
          case 'presence':
            setPresence({
              players: event.players,
              staffPlayers: allowedStaff.current ? event.staffPlayers : [],
            });
            break;
          case 'checkpoint': {
            const { channel, from, to } = event;
            const progress = liveProgress.current[channel];
            const history = lease.current;
            const valid = () => current() && liveProgress.current[channel] === progress &&
              lease.current?.epoch === history?.epoch && (channel !== 'staff' || allowedStaff.current);
            if (progress && valid()) progress.checkpoint(async () => {
              const position = syncPositions.current[channel];
              if (!valid() || position?.page || serverPages.current[channel]?.loading) return;
              const next = { checkpoint: to };
              if (position?.checkpoint !== from ||
                  (history?.persist && await saveHistorySync(history, channel, [], position, next, new Set()) !== 'saved')) {
                if (history?.persist && await progress.needsCatchup(async () =>
                  (await storedHistoryPosition(history, channel))?.checkpoint) && valid())
                  void loadServerHistory(channel);
                return;
              }
              if (valid() && syncPositions.current[channel]?.checkpoint === from)
                syncPositions.current[channel] = next;
            }, error => historyError(error, valid));
            break;
          }
          case 'message': {
            const record = event.message;
            if (!historyAllowsMessage(lease.current, record)) break;
            historicalIds.current.delete(record.id);
            liveIds.current.add(record.id);
            displayedIds.current.add(record.id);
            if (!isPassiveMessage(record))
              updateReading((positions) =>
                advanceReadPosition(positions, messageConversation(record, owner), null),
              );
            setMessages((existing) => mergeMessages(existing, [record], lease.current));
            setLatestMessages((existing) => mergeLatest(existing, [record], owner, lease.current));
            if (record.kind === 'user')
              liveMessage.current?.(record, () =>
                current() ? activeSession.accessFor(record) : null,
              );
            if (record.kind === 'user' && record.sender.playerUuid === owner)
              setPending((existing) => unconfirmedChatDeliveries(existing, [record], owner, true));
            const history = lease.current;
            if (history?.persist) {
              const write = activeSession.persistLive?.(history, record) ?? saveHistory(history, record);
              if (record.channel !== 'private') (liveProgress.current[record.channel] ??= new ChatLiveProgress()).track(write);
              void write
                .then(() => refreshUnread(history, messageConversation(record, owner)))
                .catch((error) => historyError(error, current));
            }
            break;
          }
          case 'privateReceipt':
          case 'accepted': {
            const decrypted = event.type === 'privateReceipt';
            const at = Date.now();
            setPending((existing) =>
              acceptChatDelivery(existing, event.requestId, event.messageId, decrypted ? 'decrypted' : 'accepted').map(item =>
                item.requestId === event.requestId ? recordPrivateSendStep(item, { stage: decrypted ? 'decrypted' : 'accepted', at }) : item),
            );
            break;
          }
          case 'error': {
            const at = Date.now();
            setPending((existing) =>
              existing.map((item) =>
                item.requestId === event.requestId && item.status !== 'decrypted' && item.status !== 'accepted'
                  ? recordPrivateSendStep({ ...item, status: 'failed', error: event.error },
                    { stage: 'error', code: event.error, at })
                  : item,
              ),
            );
            if (!event.requestId) setError(event.error);
            break;
          }
          case 'closed':
            if (isTerminalChatClose(event.reason)) {
              setMessages([]);
              setLatestMessages([]);
              setStoredUnread(new Map());
              updateReading(() => new Map());
              setPending([]);
              const revoked = lease.current;
              allowedStaff.current = false;
              setStaff(false);
              lease.current = null;
              setHistoryLease(null);
              if (revoked) void clearRevokedHistory(revoked).catch(error => historyError(error, current));
              refreshAccount();
            }
            break;
        }
      },
    });
    session.current = activeSession;
    sessionScope.current = chatScope;
    setConnection({ status: 'connecting' });
    let current = true;
    const load = async (initialize: boolean) => {
      try {
        const next = initialize
          ? await syncHistoryAccount(owner, () => current)
          : await currentHistoryLease(owner);
        if (!current) return;
        const epochChanged = Boolean(lease.current && lease.current.epoch !== next?.epoch);
        if (epochChanged) {
          invalidateHistoryReads();
          liveProgress.current = {};
          serverPages.current = {};
          setServerHistory({});
          syncPositions.current = {};
          storageFailures.current.clear();
          historicalIds.current.clear();
          liveIds.current.clear();
          displayedIds.current.clear();
          setMessages([]);
          setLatestMessages([]);
          setStoredUnread(new Map());
          updateReading(() => new Map());
        }
        lease.current = next;
        setHistoryLease(next);
        setHistoryEpoch(next?.epoch ?? '');
        if (!next) {
          stop();
          setMessages([]);
          setLatestMessages([]);
          setStoredUnread(new Map());
          updateReading(() => new Map());
          return;
        }
        setPersist(next.persist);
        const snapshot = await loadHistory(next);
        if (!current || lease.current?.epoch !== next.epoch) return;
        setLatestMessages(
          snapshot.latest.filter((message) => mayReadMessage(message, owner, allowedStaff.current)),
        );
        setStoredUnread(
          new Map([...snapshot.unread].filter(([key]) => key !== 'staff' || allowedStaff.current)),
        );
        setMessages((existing) =>
          mergeMessages(snapshot.messages, existing, next).filter((message) =>
            mayReadMessage(message, owner, allowedStaff.current),
          ),
        );
        for (const message of snapshot.messages) {
          displayedIds.current.add(message.id);
          if (snapshot.historicalIds.has(message.id) && !liveIds.current.has(message.id))
            historicalIds.current.add(message.id);
          else historicalIds.current.delete(message.id);
        }
        for (const channel of ['public', 'staff'] as const) {
          if (!serverPages.current[channel]?.loading)
            syncPositions.current[channel] = snapshot.syncPositions[channel];
        }
        setPending((existing) => unconfirmedChatDeliveries(existing, snapshot.messages, owner, true));
        updateReading((positions) => {
          let merged = positions;
          for (const [key, cursor] of snapshot.readPositions) {
            if (key !== 'staff' || allowedStaff.current)
              merged = advanceReadPosition(merged, key, cursor);
          }
          return merged;
        });
        if (epochChanged && !initialize) {
          loadServerHistories(historyChannels(allowedStaff.current));
        }
      } catch (error) {
        historyError(error, () => current);
      } finally {
        if (initialize && current) {
          historyAccess.current = 'ready';
          retry();
        }
      }
    };
    void load(true);
    const unsubscribe = onHistoryChange((reading) => {
      if (!reading) {
        void load(false);
        return;
      }
      if (
        reading.owner === owner &&
        reading.epoch === lease.current?.epoch &&
        (reading.conversation !== 'staff' || allowedStaff.current)
      ) {
        updateReading((positions) =>
          advanceReadPosition(positions, reading.conversation, reading.cursor),
        );
        const history = lease.current;
        if (history)
          void refreshUnread(history, reading.conversation).catch((error) =>
            historyError(error, () => current),
          );
      }
    });
    return () => {
      current = false;
      unsubscribe();
      historyOwner.current = null;
      lease.current = null;
      activeSession.stop();
      if (session.current === activeSession) {
        session.current = null;
        sessionScope.current = undefined;
      }
    };
  }, [
    historyScope,
    chatScope,
    invalidateHistoryReads,
    retry,
    stop,
    updateReading,
    applyPermissions,
    releaseConnection,
    historyError,
    loadServerHistory,
    loadServerHistories,
    refreshUnread,
  ]);

  useEffect(() => {
    let current = true;
    // Account metadata initializes history access; an active connection owns its live permissions.
    if (owner && verified && !session.current?.hasConnection)
      applyPermissions(accountStaff, () => current && !session.current?.hasConnection);
    return () => {
      current = false;
    };
  }, [owner, verified, accountStaff, applyPermissions]);

  const send = useCallback(
    (destination: ChatDestination, text: string, retryId?: string, game?: ChatGameDelivery): boolean => {
      if (historyAccess.current !== 'ready') return false;
      const createdAt = Date.now();
      const encrypted = destination.channel === 'private' && !game;
      const result = session.current?.send(destination, text, encrypted ? undefined : retryId, game);
      if (!result?.ok) {
        if (result?.error) setError(result.error);
        return false;
      }
      setError(null);
      setPending((existing) => [
        ...existing.filter(message => message.requestId !== result.requestId && message.status !== 'accepted' && message.status !== 'decrypted'),
        ...existing.filter(message => message.requestId !== result.requestId && (message.status === 'accepted' || message.status === 'decrypted')).slice(-64),
        {
          requestId: result.requestId,
          destination,
          text: result.text,
          createdAt,
          status: 'sending',
          encrypted,
          ...(destination.channel === 'private' && {
            diagnostics: { via: result.via ?? 'page', steps: [{ stage: 'started', at: createdAt }] },
          }),
        },
      ]);
      return true;
    },
    [],
  );

  const applyHistoryLease = useCallback(
    async (next: HistoryLease | null, clear: boolean) => {
      if (!next?.owner || next.owner !== historyOwner.current) return;
      const owner = next.owner;
      lease.current = next;
      setHistoryLease(next);
      setHistoryEpoch(next.epoch);
      setPersist(next.persist);
      invalidateHistoryReads();
      liveProgress.current = {};
      serverPages.current = {};
      setServerHistory({});
      syncPositions.current = {};
      storageFailures.current.clear();
      if (clear) {
        historicalIds.current.clear();
        liveIds.current.clear();
        displayedIds.current.clear();
        setMessages([]);
        setLatestMessages([]);
        setStoredUnread(new Map());
        updateReading(() => new Map());
      }
      const snapshot = await loadHistory(next);
      if (lease.current?.epoch !== next.epoch || historyOwner.current !== next.owner) return;
      setLatestMessages(
        snapshot.latest.filter((message) => mayReadMessage(message, owner, allowedStaff.current)),
      );
      setStoredUnread(
        new Map([...snapshot.unread].filter(([key]) => key !== 'staff' || allowedStaff.current)),
      );
      syncPositions.current = snapshot.syncPositions;
      for (const id of snapshot.historicalIds) historicalIds.current.add(id);
      setMessages((existing) =>
        mergeMessages(existing, snapshot.messages, next).filter((message) =>
          mayReadMessage(message, owner, allowedStaff.current),
        ),
      );
      updateReading((positions) => {
        let merged = positions;
        for (const [key, cursor] of snapshot.readPositions)
          if (key !== 'staff' || allowedStaff.current)
            merged = advanceReadPosition(merged, key, cursor);
        return merged;
      });
      setStorageFailed(false);
      loadServerHistories(historyChannels(allowedStaff.current));
    },
    [updateReading, loadServerHistories, invalidateHistoryReads],
  );

  const clearHistory = useCallback(async () => {
    if (!owner) return;
    try {
      await applyHistoryLease(await resetHistory(owner), true);
      return true;
    } catch (error) {
      historyError(error, () => historyOwner.current === owner);
      return false;
    }
  }, [owner, applyHistoryLease, historyError]);

  const clearMessages = useCallback(
    async (cleanup: HistoryCleanup) => {
      if (!owner) return false;
      try {
        await applyHistoryLease(await clearHistoryThrough(owner, cleanup), true);
        return true;
      } catch (error) {
        historyError(error, () => historyOwner.current === owner);
        return false;
      }
    },
    [owner, applyHistoryLease, historyError],
  );

  const setPersistence = useCallback(
    async (enabled: boolean, workspace?: ChatWorkspaceState) => {
      if (!owner) return;
      try {
        const next = enabled
          ? await enableHistory(owner, messages, reading.current, workspace, historicalIds.current)
          : await resetHistory(owner, false);
        await applyHistoryLease(next, !enabled);
        return true;
      } catch (error) {
        historyError(error, () => historyOwner.current === owner);
        return false;
      }
    },
    [owner, messages, applyHistoryLease, historyError],
  );

  const dismissPending = useCallback(
    (requestId: string) =>
      setPending((existing) => existing.filter((item) => item.requestId !== requestId)),
    [],
  );

  const markRead = useCallback(
    (conversation: string, cursor: ChatReadCursor) => {
      if (!owner || (conversation === 'staff' && !allowedStaff.current)) return;
      const next = advanceReadPosition(reading.current, conversation, cursor);
      if (next === reading.current) return;
      updateReading(() => next);
      setStoredUnread((previous) => {
        const copy = new Map(previous);
        copy.delete(conversation);
        return copy;
      });
      const history = lease.current;
      if (history)
        void saveReadPosition(history, conversation, cursor)
          .then(() => refreshUnread(history, conversation))
          .catch((error) => historyError(error, () => lease.current === history));
    },
    [owner, updateReading, historyError, refreshUnread],
  );
  const unread = useMemo(() => {
    const result = owner
      ? unreadMessages(
          messages.filter((message) => !historicalIds.current.has(message.id)),
          owner,
          readPositions,
        )
      : new Map<string, ChatUnread>();
    for (const [key, value] of storedUnread)
      if (value.count > (result.get(key)?.count ?? 0)) result.set(key, value);
    return result;
  }, [messages, owner, readPositions, storedUnread]);
  const loadLocalWindow = useCallback(
    async (conversation: string, before?: string, targetId?: string, after?: string) => {
      const history = lease.current;
      const empty = {
        messages: [] as ChatMessage[],
        historicalIds: new Set<string>(),
        hasMore: false,
      };
      if (!history || (conversation === 'staff' && !allowedStaff.current)) return empty;
      const result = await readHistoryWindow(history, conversation, before, targetId, after);
      if (
        lease.current?.epoch !== history.epoch ||
        historyOwner.current !== history.owner ||
        (conversation === 'staff' && !allowedStaff.current)
      )
        return empty;
      for (const id of result.historicalIds) historicalIds.current.add(id);
      return result;
    },
    [],
  );

  return {
    connection,
    hasConnected,
    privateIdentity,
    identityReady: !!chatScope && identityScope === chatScope && connection.status === 'online',
    error,
    presence,
    messages,
    historyEpoch,
    historyLease,
    serverHistory,
    loadServerHistory,
    retryServerHistory,
    unread,
    markRead,
    pending,
    staff,
    persist,
    storageFailed,
    latestMessages,
    loadLocalWindow,
    retry,
    send,
    clearHistory,
    clearMessages,
    setPersistence,
    dismissPending,
    subscribeMessages,
  };
}
