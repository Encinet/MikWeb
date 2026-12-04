import type { ChatDestination } from '@/modules/chat/model/chat-destination';
import type { ChatMessage } from '@/modules/chat/model/chat-protocol';

export interface PrivateSendStep {
  stage: 'started' | 'directorySent' | 'gameKeySent' | 'directoryReceived' | 'directoryRejected' | 'waitingLocal' | 'waitingPeer' | 'prepareTimeout' |
    'encryptBody' | 'wrapKeys' | 'signEnvelope' | 'encryptingGame' |
    'encrypted' | 'submitted' | 'localError' | 'error' | 'accepted' | 'decrypted' | 'timeout' | 'trackingLimit' | 'disconnected';
  endpoints?: number;
  code?: string | number;
}
export type TimedPrivateSendStep = PrivateSendStep & { at: number };
export type PrivateSendObserver = (requestId: string, step: TimedPrivateSendStep) => void;

export interface PendingChatMessage {
  requestId: string;
  destination: ChatDestination;
  text: string;
  createdAt: number;
  status: 'sending' | 'accepted' | 'decrypted' | 'unknown' | 'failed';
  encrypted?: boolean;
  messageId?: string;
  error?: string;
  diagnostics?: { via: 'page' | 'worker'; steps: TimedPrivateSendStep[] };
}

export type ChatSendResult =
  | { ok: true; requestId: string; text: string; via?: 'worker' }
  | { ok: false; error?: string };

export function recordPrivateSendStep(message: PendingChatMessage, step: TimedPrivateSendStep): PendingChatMessage {
  const trace = message.diagnostics;
  if (!trace || trace.steps.some(previous => previous.stage === step.stage)) return message;
  return { ...message, diagnostics: { ...trace, steps: [...trace.steps, step] } };
}

/** An acknowledgement changes delivery state; the local line stays until its full record arrives. */
export function acceptChatDelivery(
  pending: PendingChatMessage[],
  requestId: string,
  messageId: string,
  status: 'accepted' | 'decrypted' = 'accepted',
): PendingChatMessage[] {
  const index = pending.findIndex((message) => message.requestId === requestId);
  if (index < 0) return pending;
  const message = pending[index];
  if (message.status === 'decrypted' || (message.status === status && message.messageId === messageId && !message.error))
    return pending;
  const next = [...pending];
  next[index] = { ...message, status, messageId, error: undefined };
  return next;
}

export function unconfirmedChatDeliveries(
  pending: PendingChatMessage[],
  messages: ChatMessage[],
  owner: string,
  keepPrivateFeedback = false,
): PendingChatMessage[] {
  if (!pending.length) return pending;
  const ids = new Set<string>();
  const requests = new Set<string>();
  for (const message of messages) {
    if (message.kind !== 'user' || message.sender.playerUuid !== owner) continue;
    ids.add(message.id);
    if (message.requestId) requests.add(message.requestId);
  }
  const next = pending.filter(
    (message) =>
      (keepPrivateFeedback && message.encrypted) ||
      (!requests.has(message.requestId) && (!message.messageId || !ids.has(message.messageId))),
  );
  return next.length === pending.length ? pending : next;
}
