import type { ChatConnection } from '@/modules/chat/model/chat-connection';
import type { ChatDestination } from '@/modules/chat/model/chat-destination';
import type { ChatPresenceStatus } from '@/modules/chat/model/chat-presence';

interface ChatFeedbackContext {
  connection: ChatConnection;
  error: string | null;
  channel: ChatDestination['channel'];
  recipientOnline: boolean;
  presenceStatus: ChatPresenceStatus;
  staff: boolean;
}

interface ChatWorkspaceFeedback {
  error: string | null;
  composeHint: 'presence.loading' | 'privateOffline' | 'staffUnavailable' | null;
}

export function chatConnectionLabel(connection: ChatConnection) {
  if (connection.status === 'online') return 'connection.live';
  if (connection.error === 'rate_limited') return 'connection.limited';
  return `status.${connection.status === 'idle' ? 'connecting' : connection.status}` as const;
}

/** Each cause is explained by its connection notice, composer hint, or action error once. */
export function chatWorkspaceFeedback({
  connection,
  error,
  channel,
  recipientOnline,
  presenceStatus,
  staff,
}: ChatFeedbackContext): ChatWorkspaceFeedback {
  const composeHint =
    connection.status !== 'online'
      ? null
      : channel === 'private' && !recipientOnline
        ? presenceStatus === 'ready'
          ? 'privateOffline'
          : 'presence.loading'
        : channel === 'staff' && !staff
          ? 'staffUnavailable'
          : null;
  const hintError =
    composeHint === 'privateOffline'
      ? 'recipient_unavailable'
      : composeHint === 'staffUnavailable'
        ? 'staff_required'
        : null;
  return {
    error: error === connection.error || error === hintError ? null : error,
    composeHint,
  };
}
