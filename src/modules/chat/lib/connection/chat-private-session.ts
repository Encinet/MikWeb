import { isRecord } from '@/shared/lib/is-record';

import type { PrivateSendStep } from '../../model/chat-delivery';
import type { ChatGameDelivery } from '../../model/chat-destination';
import {
  privateDelivery,
  privateDirectory,
  PrivateIdentity,
  type PrivateRequest,
  sealGameCopy,
} from './chat-private';

type Pending = {
  target: string;
  name: string;
  text: string;
  game?: ChatGameDelivery;
  sealing: boolean;
  report?: (step: PrivateSendStep) => void;
};

// Browser and HPKE errors can include application input in their message. Report the exception class.
function privateFailureCode(error: unknown) {
  if (!(error instanceof Error)) return 'Error';
  if (['private_key_unverified', 'invalid_chat_key', 'invalid_game_key', 'chat_not_writable', 'invalid_endpoint'].includes(error.message))
    return error.message;
  return /^[A-Za-z]{1,32}Error$/.test(error.name) ? error.name : 'Error';
}

export class PrivateSession {
  private ready = false;
  private closed = false;
  private readonly seen = new Set<string>();
  private readonly pending = new Map<string, Pending>();
  private incoming = Promise.resolve();
  private outstanding = 0;

  constructor(
    private readonly identity: PrivateIdentity,
    private wire: (r: PrivateRequest, written?: () => void) => void,
    private emit: (event: unknown) => void,
  ) {}

  connected() {
    if (!this.closed) {
      this.wire({ ...this.identity.registration(), prekey: this.identity.prekey(0, this.renew) });
    }
  }

  send(id: string, target: string, name: string, text: string, game?: ChatGameDelivery, report?: Pending['report']) {
    if (this.closed || (!game && !this.ready) || this.pending.size >= 8 || this.pending.has(id))
      throw new Error('chat_busy');
    const pending: Pending = { target, name, text, game, sealing: false, report };
    this.pending.set(id, pending);
    try {
      this.write(pending,
        game && !game.onlyWhenWebOffline
          ? { type: 'privateGamePrepare', requestId: id, targetUuid: target, sessions: game.sessions }
          : { type: 'privateEndpoints', requestId: id, targetUuid: target },
      );
    } catch (error) {
      this.forget(id);
      throw error;
    }
  }

  private write(pending: Pending, request: Extract<PrivateRequest, { requestId: string }>) {
    const stage = request.type === 'privateEndpoints' ? 'directorySent' :
      request.type === 'privateGamePrepare' ? 'gameKeySent' : 'submitted';
    this.wire(request, () => {
      if (this.pending.get(request.requestId) === pending) pending.report?.({ stage });
    });
  }

  private readonly renew = () => {
    if (this.closed) return;
    try {
      this.wire({ type: 'privatePrekey', prekey: this.identity.prekey(0, this.renew) });
    } catch {
      this.emit({ type: 'error', requestId: '', error: 'private_key_unverified' });
    }
  };

  forget(id: string) {
    this.pending.delete(id);
  }

  private fail(id: string, error: string, cause: unknown) {
    this.pending.get(id)?.report?.({ stage: 'localError', code: privateFailureCode(cause) });
    this.forget(id);
    if (!this.closed) this.emit({ type: 'error', requestId: id, error });
  }
  receive(event: unknown): boolean {
    if (!isRecord(event)) return false;
    if (event.type === 'privateReady') {
      this.ready = true;
      return true;
    }
    if (event.type === 'privateGameKey') {
      if (typeof event.requestId !== 'string' || typeof event.key !== 'string')
        throw new Error('invalid_game_key');
      const id = event.requestId;
      const p = this.pending.get(id);
      if (!p?.game || p.game.onlyWhenWebOffline || p.target !== event.targetUuid || p.sealing) return true;
      p.sealing = true;
      p.report?.({ stage: 'encryptingGame' });
      const sessions = p.game.sessions;
      void sealGameCopy(event.key, p.text)
        .then((sealed) => {
          if (!this.closed && this.pending.get(id) === p) {
            p.report?.({ stage: 'encrypted' });
            this.write(p, {
              type: 'privateGameSend',
              requestId: id,
              targetUuid: p.target,
              sessions,
              sealed,
            });
          }
        })
        .catch((cause) => {
          if (this.pending.get(id) === p) this.fail(id, 'private_required', cause);
        });
      return true;
    }
    if (event.type === 'privateEndpoints') {
      const dir = privateDirectory.parse(event);
      const p = this.pending.get(dir.requestId);
      if (p?.target !== dir.targetUuid || (p.game && !p.game.onlyWhenWebOffline) || p.sealing) return true;
      p.sealing = true;
      p.report?.({ stage: 'directoryReceived', endpoints: dir.endpoints.length });
      void this.identity
        .seal(dir.requestId, p.target, p.name, p.text, dir.endpoints, step => {
          if (this.pending.get(dir.requestId) === p) p.report?.(step);
        })
        .then((packet) => {
          if (!this.closed && this.pending.get(dir.requestId) === p) {
            p.report?.({ stage: 'encrypted' });
            this.write(p, packet);
          }
        })
        .catch((cause) => {
          if (this.pending.get(dir.requestId) === p)
            this.fail(dir.requestId, 'private_key_unverified', cause);
        });
      return true;
    }
    if (event.type === 'privateKeyPublished') return true;
    if (event.type === 'privateMessage') {
      const packet = privateDelivery.parse(event);
      const id = packet.sender.playerUuid + ':' + packet.requestId;
      if (this.outstanding >= 16) throw new Error('chat_busy');
      this.outstanding++;
      this.incoming = this.incoming
        .then(async () => {
          if (this.closed || this.seen.has(id)) return;
          try {
            const message = await this.identity.read(packet);
            if (this.closed) return;
            if (this.seen.size >= 256) this.seen.delete(this.seen.values().next().value!);
            this.seen.add(id);
            this.emit(message);
          } finally {
            // mikd consumes the advertised offer when it dispatches the packet.
            this.identity.retirePrekey(
              packet.manifest.find(({ fingerprint }) => fingerprint === this.identity.fingerprint)
                ?.keyId,
            );
            this.renew();
          }
        })
        .catch(() => {
          if (!this.closed)
            this.emit({ type: 'error', requestId: '', error: 'private_key_unverified' });
        })
        .finally(() => {
          this.outstanding--;
        });
      return true;
    }
    if (event.type === 'error' && event.error === 'private_web_offline' && typeof event.requestId === 'string') {
      const id = event.requestId;
      const p = this.pending.get(id);
      // A game fallback is selected during recipient lookup, before sealing starts.
      if (p?.game?.onlyWhenWebOffline && !p.sealing) {
        const { sessions } = p.game;
        p.game = { sessions };
        try {
          this.write(p, { type: 'privateGamePrepare', requestId: id, targetUuid: p.target, sessions });
        } catch (cause) {
          this.fail(id, 'chat_busy', cause);
        }
        return true;
      }
    }
    if ((event.type === 'accepted' || event.type === 'error') && typeof event.requestId === 'string')
      this.forget(event.requestId);
    return false;
  }
  close() {
    this.closed = true;
    this.pending.clear();
    this.identity.close();
  }
}
