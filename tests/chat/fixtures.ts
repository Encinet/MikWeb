import type { ChatSessionEnvironment } from '@/modules/chat/lib/connection/chat-session';
import type { ChatUserMessage } from '@/modules/chat/model/chat-protocol';

export const OWNER = '11111111-1111-4111-8111-111111111111';
export const PEER = '22222222-2222-4222-8222-222222222222';
export const OTHER = '33333333-3333-4333-8333-333333333333';
export const order = (value: number) =>
  `00000000-0000-7000-8000-${value.toString(16).padStart(12, '0')}`;

export function message(overrides: Partial<ChatUserMessage> = {}): ChatUserMessage {
  return {
    id: 'message-1',
    kind: 'user',
    channel: 'public',
    sender: player(PEER, 'Alex'),
    content: [{ text: 'Meet at 120, 64, -300' }],
    mentioned: false,
    source: { kind: overrides.requestId ? 'web' : 'game' },
    createdAt: Date.now(),
    order: order(1),
    ...overrides,
  };
}

export function player(uuid: string, name = 'Alex') {
  return { id: uuid, playerUuid: uuid, playerName: name, name };
}

// Session tests inject only the key exchange boundary. The real WASM exchange is exercised separately.
export const testPrivateChannel: ChatSessionEnvironment['privateSession'] = async (_owner, wire) => ({
  connected() {}, forget() {}, receive() { return false; }, close() {},
  async identity() { throw new Error('private_identity_unavailable'); },
  send(id, target, _name, _text, game) {
    wire(game
      ? { type: 'privateGamePrepare', requestId: id, targetUuid: target, sessions: game.sessions }
      : { type: 'privateEndpoints', requestId: id, targetUuid: target });
  },
});
