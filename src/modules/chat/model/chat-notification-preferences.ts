import { z } from '@/shared/lib/zod';
import type { ChatUserMessage } from '@/modules/chat/model/chat-protocol';

export const CHAT_NOTIFICATION_PREFERENCES = 'mik-chat-notification-preferences';

const preferencesSchema = z.object({
  private: z.boolean(),
  mentions: z.boolean(),
  public: z.boolean(),
  staff: z.boolean(),
  when: z.enum(['away', 'background']),
  preview: z.enum(['hidden', 'sender', 'message']),
  silent: z.boolean(),
  pausedUntil: z.number().int().min(0),
});
export type ChatNotificationPreferences = z.infer<typeof preferencesSchema>;

export const DEFAULT_NOTIFICATION_PREFERENCES: ChatNotificationPreferences = {
  private: true,
  mentions: true,
  public: false,
  staff: false,
  when: 'away',
  preview: 'hidden',
  silent: false,
  pausedUntil: 0,
};

export function loadChatNotificationPreferences(): ChatNotificationPreferences {
  try {
    const stored = localStorage.getItem(CHAT_NOTIFICATION_PREFERENCES);
    if (stored) {
      const result = preferencesSchema.safeParse({
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        ...JSON.parse(stored),
      });
      if (result.success) return result.data;
    }
  } catch {
    // Storage is optional for the chat itself.
  }
  return DEFAULT_NOTIFICATION_PREFERENCES;
}

export function chatNotificationWanted(
  prefs: ChatNotificationPreferences,
  message: ChatUserMessage,
  owner: string,
  now = Date.now(),
): boolean {
  if (message.sender.playerUuid === owner || now < prefs.pausedUntil) return false;
  if (message.channel === 'private') return prefs.private;
  return message.mentioned ? prefs.mentions : prefs[message.channel];
}
