import { z } from '@/shared/lib/zod';

import { createDeferred } from '@/shared/lib/deferred';
import { isRecord } from '@/shared/lib/is-record';

import type { PrivateSendStep } from '../../model/chat-delivery';
import type { ChatGameDelivery } from '../../model/chat-destination';
import type { ChatMessage } from '../../model/chat-protocol';
import { type ChatPqc, loadChatPqc } from '../../wasm/chat-pqc';
import { encode } from './chat-keys';
import {
  base64,
  directoryChanged,
  directoryEvent,
  endpointId,
  messageEvent,
  type PeerEndpoint,
  privatePrepareMs,
  privateReceiptMs,
  type PrivateRequest,
  random,
  sealGameCopy,
  type Signal,
  signal,
  signalEvent,
  uuid,
  verifyMac,
} from './private/format';
import {
  type IdentityAction,
  type IdentityQuery,
  type IdentityRequest,
  type LocalDevice,
  PrivateIdentities,
  privateIdentityEvent,
} from './private/identity';
import { readMessage, receiptContext, type ReceiptKey, sealMessage } from './private/message';
import { PrivatePair } from './private/pair';

type Wire = (record: PrivateRequest | IdentityRequest, written?: () => void, stillCurrent?: () => boolean) => void;
type PendingIdentity = ReturnType<typeof createDeferred<unknown>> & {
  response: 'privateIdentityRead' | 'privateIdentityPublished';
};
type Pending = {
  target: string;
  name: string;
  text: string;
  game?: ChatGameDelivery;
  report?: (step: PrivateSendStep) => void;
  phase: 'waiting' | 'gameOffer' | 'sealing' | 'submitted';
  until: number;
  timer?: ReturnType<typeof setTimeout>;
  local?: PeerEndpoint;
  targetName?: string;
};
type Directory = { requestId: string; until: number; endpoints?: PeerEndpoint[] };
type PendingProof = {
  target: string;
  digest: string;
  receipts: Map<string, ReceiptKey>;
  until: number;
  timer: ReturnType<typeof setTimeout>;
};

const serverAccept = z.object({
  type: z.literal('accepted'),
  requestId: uuid,
  messageId: z.string().max(128),
  createdAt: z.int().nonnegative(),
  order: z.uuidv7(),
});
const signalFailure = z.object({ endpoint: endpointId, signal, error: z.string().max(64) });
const gameKey = z.object({ requestId: uuid, targetUuid: uuid, key: base64(32) });
const codecFailure = 'private_peer_authentication_failed';

function reason(error: unknown, fallback: string) {
  if (error instanceof Error && /^[a-z_]{1,64}$/.test(error.message)) return error.message;
  return fallback;
}

export class PrivateSession {
  private readonly lifetime = new AbortController();
  private readonly identities: PrivateIdentities;
  private readonly identityRequests = new Map<string, PendingIdentity>();
  private readonly pending = new Map<string, Pending>();
  private readonly proof = new Map<string, PendingProof>();
  private readonly directories = new Map<string, Directory>();
  private readonly pairs = new Map<string, PrivatePair>();
  private readonly checking = new Set<string>();
  private readonly peerFailures = new Map<string, string>();
  private readonly seen = new Set<string>();
  private readonly updates = new BroadcastChannel(privateIdentityEvent);
  private localKey?: LocalDevice;
  private local?: PeerEndpoint;
  private ready = false;
  private preparing?: Promise<void>;
  private refreshLocal = false;
  private localFailure?: string;
  private scheduled = false;
  private incoming = 0;

  constructor(
    owner: string,
    private readonly wire: Wire,
    private readonly emit: (event: unknown) => void,
    private readonly pqc: ChatPqc,
  ) {
    this.identities = new PrivateIdentities(owner, pqc, (query, signal) => this.requestIdentity(query, signal));
  }

  static async open(owner: string, wire: Wire, emit: (event: unknown) => void) {
    const pqc = await loadChatPqc();
    return new PrivateSession(owner, wire, emit, pqc);
  }

  connected() {
    this.updates.onmessage = ({ data }) => {
      if (!uuid.safeParse(data).success) return;
      this.invalidateIdentity(data as string);
    };
    this.prepareLocal();
  }

  async identity(action: IdentityAction, cancel?: AbortSignal) {
    const signal = cancel ? AbortSignal.any([cancel, this.lifetime.signal]) : this.lifetime.signal;
    signal.throwIfAborted();
    if (action.type === 'devices') {
      if (!this.preparing) this.prepareLocal(true);
      await this.preparing;
    }
    return this.identities.manage(action, signal);
  }

  private async requestIdentity(query: IdentityQuery, cancel?: AbortSignal) {
    const signals = [this.lifetime.signal, AbortSignal.timeout(8000)];
    if (cancel) signals.push(cancel);
    const signal = AbortSignal.any(signals);
    if (signal.aborted) throw new Error('private_identity_unavailable');
    if (this.identityRequests.size >= 16) throw new Error('chat_busy');
    const id = crypto.randomUUID();
    const request: PendingIdentity = {
      ...createDeferred<unknown>(),
      response: query.type === 'privateIdentityRead' ? 'privateIdentityRead' : 'privateIdentityPublished',
    };
    const abort = () => request.reject(new Error('private_identity_unavailable'));
    this.identityRequests.set(id, request);
    signal.addEventListener('abort', abort, { once: true });
    try {
      this.wire({ ...query, requestId: id });
      return await request.promise;
    } finally {
      signal.removeEventListener('abort', abort);
      this.identityRequests.delete(id);
    }
  }

  send(
    id: string,
    target: string,
    name: string,
    text: string,
    game?: ChatGameDelivery,
    report?: Pending['report'],
  ) {
    if (this.lifetime.signal.aborted || this.pending.size >= 20 || this.pending.has(id))
      throw new Error('chat_busy');
    const pending: Pending = {
      target,
      name,
      text,
      game,
      report,
      phase: 'waiting',
      until: Date.now() + privatePrepareMs,
    };
    this.pending.set(id, pending);
    pending.timer = setTimeout(() => this.timedOut(id, pending), privatePrepareMs);
    if (!game) {
      for (const [endpoint, pair] of this.pairs) {
        if (pair.remote.playerUuid === target) this.peerFailures.delete(endpoint);
      }
      this.prepareLocal();
    }
    this.pump();
  }

  forget(id: string) {
    const item = this.pending.get(id);
    if (item) {
      clearTimeout(item.timer);
      item.text = '';
      this.pending.delete(id);
      this.pump();
    }
  }

  private active(id: string, item: Pending) {
    return (
      !this.lifetime.signal.aborted && this.pending.get(id) === item && Date.now() < item.until
    );
  }

  private timedOut(id: string, item: Pending) {
    if (this.pending.get(id) !== item) return;
    if (item.phase === 'submitted') {
      this.emit({ type: 'privateTimeout', requestId: id });
      // Keep the local echo available for a late server response during the receipt window.
      item.timer = setTimeout(() => this.forget(id), privateReceiptMs - privatePrepareMs);
      return;
    }
    const code = item.game
      ? 'private_not_submitted'
      : !this.ready
        ? 'private_local_timeout'
        : 'private_peer_timeout';
    this.fail(id, code, 'prepareTimeout');
  }

  private fail(id: string, code: string, stage?: PrivateSendStep['stage']) {
    const p = this.pending.get(id);
    if (!p) return;
    if (stage) p.report?.({ stage, code });
    this.forget(id);
    this.clearProof(id);
    if (!this.lifetime.signal.aborted) this.emit({ type: 'error', requestId: id, error: code });
  }

  private prepareLocal(refresh = false) {
    if (this.lifetime.signal.aborted || (this.local && !refresh)) return;
    if (this.preparing) {
      this.refreshLocal ||= refresh;
      return;
    }
    this.localFailure = undefined;
    this.preparing = this.identities
      .connect(this.lifetime.signal)
      .then((device) => {
        if (this.lifetime.signal.aborted) {
          device.signer.close();
          return;
        }
        if (this.local) {
          device.signer.close();
          return;
        }
        this.localKey = device;
        this.local = {
          playerUuid: this.identities.owner,
          playerName: this.identities.owner,
          endpoint: encode(random(32)),
          device: device.fingerprint,
        };
        this.wire({
          type: 'privateRegister',
          endpoint: this.local.endpoint,
          device: device.fingerprint,
        });
      })
      .catch((error) => {
        if (this.lifetime.signal.aborted) return;
        this.localFailure = reason(error, 'private_identity_unavailable');
        if (this.localFailure !== 'private_identity_unavailable' || !this.ready)
          this.clearLocal(true);
      })
      .finally(() => {
        this.preparing = undefined;
        if (this.refreshLocal) {
          this.refreshLocal = false;
          this.prepareLocal(true);
        }
        this.pump();
      });
  }

  private clearLocal(unregister: boolean) {
    this.ready = false;
    for (const pair of this.pairs.values()) pair.close();
    this.peerFailures.clear();
    this.pairs.clear();
    if (unregister && this.local) {
      try {
        this.wire({ type: 'privateUnregister', endpoint: this.local.endpoint });
      } catch {
        /* A disconnected transport also retires the endpoint. */
      }
    }
    this.local = undefined;
    this.localKey?.signer.close();
    this.localKey = undefined;
    this.directories.clear();
    for (const id of this.proof.keys()) this.clearProof(id);
  }

  private invalidateIdentity(owner: string) {
    for (const [id, pair] of this.pairs) {
      if (owner === this.local?.playerUuid || pair.remote.playerUuid === owner) {
        pair.invalidate();
        this.peerFailures.delete(id);
      }
    }
    this.prepareLocal(owner === this.identities.owner);
    this.pump();
  }

  private identityHint(owner: string) {
    if (owner === this.identities.owner) {
      this.prepareLocal(true);
      return;
    }
    if (
      this.checking.has(owner) ||
      ![...this.pairs.values()].some((pair) => pair.remote.playerUuid === owner)
    )
      return;
    this.checking.add(owner);
    const signal = this.lifetime.signal;
    void this.identities
      .read([owner], signal)
      .then(async (records) => {
        const record = records.get(owner);
        const rootChanged = record && (await this.identities.pin(record)) === 'changed';
        if (signal.aborted) return;
        for (const [id, pair] of this.pairs) {
          if (pair.remote.playerUuid !== owner) continue;
          if (rootChanged || !record?.devices.has(pair.remote.device)) {
            pair.invalidate();
            this.peerFailures.set(
              id,
              rootChanged ? 'private_peer_identity_changed' : 'private_peer_device_unapproved',
            );
            for (const [request, proof] of this.proof) {
              proof.receipts.delete(id);
              if (!proof.receipts.size) this.clearProof(request);
            }
          }
        }
        this.pump();
      })
      .catch(() => undefined)
      .finally(() => this.checking.delete(owner));
  }

  private removePair(id: string) {
    this.pairs.get(id)?.close();
    this.pairs.delete(id);
    this.peerFailures.delete(id);
    for (const [request, proof] of this.proof) {
      proof.receipts.delete(id);
      if (!proof.receipts.size) this.clearProof(request);
    }
  }

  private pair(remote: PeerEndpoint) {
    const local = this.local;
    const signer = this.localKey?.signer;
    if (!this.ready || !local || !signer || remote.endpoint === local.endpoint) return;
    const existing = this.pairs.get(remote.endpoint);
    if (existing) {
      if (
        existing.remote.device !== remote.device ||
        existing.remote.playerUuid !== remote.playerUuid
      )
        return;
      return existing;
    }
    if (this.pairs.size >= 64) return;
    const pair = new PrivatePair({
      pqc: this.pqc,
      local,
      remote,
      authorize: async (abort) => {
        const records = await this.identities.read([local.playerUuid, remote.playerUuid], abort);
        const own = records.get(local.playerUuid);
        const other = records.get(remote.playerUuid);
        if (!own?.devices.has(local.device)) throw new Error('private_device_unapproved');
        if (!other) throw new Error('private_peer_preparing');
        if ((await this.identities.pin(own)) === 'changed')
          throw new Error('private_identity_changed');
        if ((await this.identities.pin(other)) === 'changed')
          throw new Error('private_peer_identity_changed');
        const remoteKey = other.devices.get(remote.device);
        if (!remoteKey) throw new Error('private_peer_device_unapproved');
        return {
          signer,
          localRoot: own.root,
          localManifest: own.digest,
          remoteRoot: other.root,
          remoteManifest: other.digest,
          remoteKey,
        };
      },
      send: (message) => this.signal(remote, message),
      changed: (error) => {
        if (error) this.peerFailures.set(remote.endpoint, error);
        else this.peerFailures.delete(remote.endpoint);
        this.pump();
      },
    });
    this.pairs.set(remote.endpoint, pair);
    return pair;
  }

  private signal(remote: PeerEndpoint, message: Signal) {
    this.wire({
      type: 'privateSignal',
      targetUuid: remote.playerUuid,
      endpoint: remote.endpoint,
      signal: message,
    });
  }

  private lookup(item: Pending) {
    const existing = this.directories.get(item.target);
    if (existing && existing.until > Date.now()) return existing.endpoints;
    const requestId = crypto.randomUUID();
    this.directories.set(item.target, { requestId, until: Date.now() + privatePrepareMs });
    this.wire({ type: 'privateEndpoints', targetUuid: item.target, requestId });
    item.report?.({ stage: 'directorySent' });
  }

  private pump() {
    if (this.scheduled || this.lifetime.signal.aborted) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      for (const [id, item] of this.pending) {
        if (item.phase !== 'waiting' || !this.active(id, item)) continue;
        if (!item.game && [...this.pending.values()].some((p) => !p.game && p.phase === 'sealing'))
          continue;
        try {
          this.advance(id, item);
        } catch (error) {
          this.fail(id, reason(error, 'chat_busy'), 'localError');
        }
      }
    });
  }

  private advance(id: string, item: Pending) {
    if (item.game) {
      item.phase = 'gameOffer';
      this.wire(
        {
          type: 'privateGamePrepare',
          requestId: id,
          targetUuid: item.target,
          sessions: item.game.sessions,
        },
        () => item.report?.({ stage: 'gameKeySent' }),
        () => this.active(id, item),
      );
      return;
    }
    if (!this.ready || !this.local || !this.localKey) {
      if (this.localFailure) this.fail(id, this.localFailure, 'waitingLocal');
      else item.report?.({ stage: 'waitingLocal' });
      return;
    }
    const endpoints = this.lookup(item);
    if (!endpoints) return;
    const source = endpoints.find((endpoint) => endpoint.endpoint === this.local?.endpoint);
    if (!source) {
      this.fail(id, 'private_local_preparing');
      return;
    }
    const target = endpoints.find((endpoint) => endpoint.playerUuid === item.target);
    const possible = endpoints
      .filter((endpoint) => endpoint.endpoint !== source.endpoint)
      .map((endpoint) => this.pair(endpoint))
      .filter((pair) => !!pair);
    for (const pair of possible) {
      if (!this.peerFailures.has(pair.remote.endpoint)) pair.ensure();
    }
    const peers = possible.filter((pair) => pair.ready);
    if (!target || !peers.some((pair) => pair.remote.playerUuid === item.target)) {
      const targets = possible.filter((pair) => pair.remote.playerUuid === item.target);
      const errors = targets.map((pair) => this.peerFailures.get(pair.remote.endpoint));
      if (errors.length && errors.every((error) => !!error)) {
        this.fail(id, errors[0]!, 'waitingPeer');
      } else item.report?.({ stage: 'waitingPeer', endpoints: targets.length });
      return;
    }
    item.phase = 'sealing';
    item.local = source;
    item.targetName = target.playerName;
    const signer = this.localKey.signer;
    void sealMessage(
      signer,
      source,
      item.target,
      target.playerName,
      id,
      item.text,
      peers,
      (step) => {
        if (this.active(id, item)) item.report?.(step);
      },
    )
      .then(({ packet, receipts, digest }) => {
        if (!this.active(id, item)) return;
        item.report?.({ stage: 'encrypted' });
        const valid = () =>
          this.ready &&
          this.local?.endpoint === source.endpoint &&
          packet.wraps.every((wrap) => {
            const peer = this.pairs.get(wrap.endpoint);
            return peer && peers.includes(peer) && peer.canSubmit(wrap.session);
          });
        this.submit(id, item, packet, { receipts, digest }, valid);
      })
      .catch((error) => this.fail(id, reason(error, codecFailure), 'localError'));
  }

  private submit(
    id: string,
    item: Pending,
    request: PrivateRequest,
    keys?: Pick<PendingProof, 'receipts' | 'digest'>,
    valid = () => true,
  ) {
    const current = () => {
      if (!this.active(id, item)) return false;
      if (valid()) return true;
      this.fail(id, 'private_endpoints_changed', 'localError');
      return false;
    };
    if (!current()) return;
    this.wire(
      request,
      () => {
        if (this.pending.get(id) !== item) return;
        clearTimeout(item.timer);
        item.phase = 'submitted';
        item.until = Date.now() + privatePrepareMs;
        item.timer = setTimeout(() => this.timedOut(id, item), privatePrepareMs);
        if (keys) {
          this.proof.set(id, {
            ...keys,
            target: item.target,
            until: Date.now() + privateReceiptMs,
            timer: setTimeout(() => this.clearProof(id), privateReceiptMs),
          });
        }
        item.report?.({ stage: 'submitted' });
        this.pump();
      },
      current,
    );
  }

  private clearProof(id: string) {
    const proof = this.proof.get(id);
    if (proof) clearTimeout(proof.timer);
    this.proof.delete(id);
  }

  private async receipt(source: PeerEndpoint, receipt: Extract<Signal, { kind: 'receipt' }>) {
    const { requestId } = receipt;
    const proof = this.proof.get(requestId);
    const local = this.local;
    const expected = proof?.receipts.get(source.endpoint);
    if (
      !local ||
      !proof ||
      !expected ||
      Date.now() >= proof.until ||
      source.playerUuid !== proof.target ||
      receipt.digest !== proof.digest ||
      receipt.session !== expected.session ||
      receipt.sequence !== expected.sequence
    )
      return;
    const context = receiptContext(local.endpoint, source.endpoint, receipt);
    if (
      !(await verifyMac(expected.key, receipt.mac, context)) ||
      this.proof.get(requestId) !== proof ||
      Date.now() >= proof.until
    )
      return;
    this.clearProof(requestId);
    this.emit({
      type: 'privateReceipt',
      requestId,
      messageId: 'private:' + local.playerUuid + ':' + requestId,
    });
  }

  receive(event: unknown): boolean {
    if (!isRecord(event)) return false;
    switch (event.type) {
      case 'privateIdentityRead':
      case 'privateIdentityPublished': {
        const request = this.identityRequests.get(uuid.parse(event.requestId));
        if (request?.response === event.type) request.resolve(event);
        else request?.reject(new Error('private_identity_invalid'));
        return true;
      }
      case 'privateReady':
        if (this.local && event.endpoint === this.local.endpoint) {
          this.ready = true;
          this.pump();
        }
        return true;
      case 'privateUnregistered':
      case 'privateSignalQueued':
        return true;
      case 'privateSignalRejected': {
        const rejection = signalFailure.parse(event);
        this.pairs.get(rejection.endpoint)?.failed(rejection.signal, rejection.error);
        return true;
      }
      case 'privateIdentityChanged':
        this.identityHint(uuid.parse(event.playerUuid));
        return true;
      case 'privateEndpointsChanged': {
        const changed = directoryChanged.parse(event);
        if (changed.removed && changed.removed === this.local?.endpoint) {
          this.clearLocal(false);
          this.prepareLocal(true);
        } else if (changed.removed) {
          this.removePair(changed.removed);
        }
        if (changed.playerUuid === this.identities.owner) this.directories.clear();
        else this.directories.delete(changed.playerUuid);
        this.pump();
        return true;
      }
      case 'privateEndpoints': {
        const directory = directoryEvent.parse(event);
        const existing = this.directories.get(directory.targetUuid);
        if (existing?.requestId !== directory.requestId) return true;
        existing.endpoints = directory.endpoints;
        existing.until = Date.now() + 600_000;
        for (const item of this.pending.values()) {
          if (item.target === directory.targetUuid && item.phase === 'waiting')
            item.report?.({ stage: 'directoryReceived', endpoints: directory.endpoints.length });
        }
        this.pump();
        return true;
      }
      case 'privateSignal': {
        const { source, signal } = signalEvent.parse(event);
        if (signal.kind === 'receipt') void this.receipt(source, signal).catch(() => undefined);
        else this.pair(source)?.receive(signal);
        return true;
      }
      case 'privateMessage': {
        const packet = messageEvent.parse(event);
        const local = this.local;
        const pair = this.pairs.get(packet.sender.endpoint);
        if (
          pair &&
          local &&
          pair.remote.device === packet.sender.device &&
          pair.remote.playerUuid === packet.sender.playerUuid
        ) {
          const id = packet.sender.playerUuid + ':' + packet.requestId;
          if (this.seen.has(id) || this.incoming >= 16) return true;
          this.incoming++;
          void readMessage(this.pqc, pair, local, packet)
            .then((opened) => {
              if (!opened || this.lifetime.signal.aborted || this.seen.has(id)) return;
              this.seen.add(id);
              this.emit({ type: 'message', message: opened.message });
              if (opened.receipt) {
                try {
                  this.signal(packet.sender, opened.receipt);
                } catch {
                  /* An authenticated local message remains accepted if the return path closes. */
                }
              }
            })
            .catch(() => {
              if (!this.lifetime.signal.aborted)
                this.emit({ type: 'error', requestId: '', error: codecFailure });
            })
            .finally(() => {
              this.incoming--;
            });
        }
        return true;
      }
      case 'privateGameKey': {
        const result = gameKey.parse(event);
        const item = this.pending.get(result.requestId);
        if (item?.game && item.phase === 'gameOffer' && item.target === result.targetUuid) {
          item.phase = 'sealing';
          const sessions = item.game.sessions;
          item.report?.({ stage: 'encryptingGame' });
          void sealGameCopy(result.key, item.text)
            .then((sealed) => {
              if (!this.active(result.requestId, item)) return;
              item.report?.({ stage: 'encrypted' });
              this.submit(result.requestId, item, {
                type: 'privateGameSend',
                requestId: result.requestId,
                targetUuid: item.target,
                sessions,
                sealed,
              });
            })
            .catch((error) =>
              this.fail(result.requestId, reason(error, 'private_required'), 'localError'),
            );
        }
        return true;
      }
      case 'accepted': {
        if (typeof event.requestId !== 'string') return false;
        const item = this.pending.get(event.requestId);
        if (!item?.local || item.game || item.phase !== 'submitted') return false;
        const accepted = serverAccept.parse(event);
        if (accepted.messageId !== 'private:' + this.identities.owner + ':' + accepted.requestId)
          return true;
        const message: ChatMessage = {
          id: accepted.messageId,
          order: accepted.order,
          createdAt: accepted.createdAt,
          kind: 'user',
          channel: 'private',
          source: { kind: 'web' },
          encrypted: true,
          mentioned: false,
          content: [{ text: item.text }],
          requestId: accepted.requestId,
          targetUuid: item.target,
          targetName: item.targetName ?? item.name,
          sender: {
            id: item.local.playerUuid,
            name: item.local.playerName,
            playerUuid: item.local.playerUuid,
            playerName: item.local.playerName,
          },
        };
        this.emit(accepted);
        this.emit({ type: 'message', message });
        return true;
      }
      case 'error': {
        if (typeof event.requestId !== 'string' || typeof event.error !== 'string') return false;
        const identity = this.identityRequests.get(event.requestId);
        if (identity) {
          identity.reject(new Error(event.error));
          return true;
        }
        if (
          event.requestId === '' &&
          ['invalid_endpoint', 'private_device_unapproved', 'private_identity_unavailable'].includes(event.error) &&
          !this.ready &&
          this.local
        ) {
          this.localFailure = event.error === 'invalid_endpoint' ? 'private_local_preparing' : event.error;
          this.clearLocal(false);
          this.pump();
          return true;
        }
        for (const [target, directory] of this.directories) {
          if (directory.requestId !== event.requestId) continue;
          this.directories.delete(target);
          for (const [id, item] of this.pending) {
            if (item.target === target && item.phase === 'waiting')
              this.fail(id, event.error, 'directoryRejected');
          }
          return true;
        }
        if (event.error === 'private_endpoints_changed') {
          const target = this.pending.get(event.requestId)?.target;
          if (target) this.directories.delete(target);
        }
        this.clearProof(event.requestId);
        return false;
      }
      default:
        return false;
    }
  }

  close() {
    this.lifetime.abort();
    this.updates.close();
    this.clearLocal(false);
    for (const id of this.pending.keys()) this.forget(id);
    this.seen.clear();
  }
}
