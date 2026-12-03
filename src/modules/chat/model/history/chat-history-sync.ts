import { z } from 'zod';
import type { ChatServerEvent } from '@/modules/chat/model/chat-protocol';
import { historyToken } from '@/modules/chat/model/chat-protocol';
export type HistoryChannel = 'public' | 'staff' | 'private';

export interface ServerHistoryState {
  attempts?: number;
  retryAt?: number;
  loading: boolean;
  failed: boolean;
  count: number;
  backfilling: boolean;
  revision?: number;
}

export type ServerHistory = Partial<Record<HistoryChannel, ServerHistoryState>>;
export type HistorySyncStatus = 'checking' | 'syncing' | 'current' | 'failed' | 'paused';

export function historyChannels(staff: boolean): HistoryChannel[] {
  return staff ? ['public', 'private', 'staff'] : ['public', 'private'];
}

export function historySyncStatus(
  state: ServerHistoryState | undefined,
  online: boolean,
): HistorySyncStatus {
  if (!online) return 'paused';
  if (!state) return 'checking';
  if (state.failed) return 'failed';
  if (!state.loading) return 'current';
  return state.backfilling || state.count > 0 ? 'syncing' : 'checking';
}

export function historySyncOverview(
  history: ServerHistory,
  channels: HistoryChannel[],
  online: boolean,
): HistorySyncStatus {
  if (!online) return 'paused';
  const states = channels.map((channel) => historySyncStatus(history[channel], true));
  if (states.includes('failed')) return 'failed';
  if (states.includes('syncing')) return 'syncing';
  return states.includes('checking') ? 'checking' : 'current';
}

const positionSchema = z.strictObject({
  checkpoint: historyToken.optional(),
  page: historyToken.optional(),
});
export type HistorySyncPosition = z.infer<typeof positionSchema>;
export type HistorySyncPositions = Partial<Record<HistoryChannel, HistorySyncPosition>>;
export function readHistorySyncPositions(value: unknown): HistorySyncPositions {
  const parsed = z
    .object({
      public: positionSchema.optional(),
      private: positionSchema.optional(),
      staff: positionSchema.optional(),
    })
    .safeParse(value);
  return parsed.success ? parsed.data : {};
}
export function advanceHistorySync(
  previous: HistorySyncPosition | undefined,
  page: Extract<ChatServerEvent, { type: 'history' }>,
): HistorySyncPosition {
  if (page.nextPage) return {
    ...(!page.reset && previous?.checkpoint ? { checkpoint: previous.checkpoint } : {}),
    page: page.nextPage,
  };
  if (!page.checkpoint) throw new Error('missing_history_checkpoint');
  return { checkpoint: page.checkpoint };
}
