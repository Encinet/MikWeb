import { z } from '@/shared/lib/zod';

import { isRecord } from '@/shared/lib/is-record';

import type { PrivateSendStep } from '../../model/chat-delivery';
import type { ChatGameDelivery } from '../../model/chat-destination';
import type { ChatMessage } from '../../model/chat-protocol';
import { type ChatPqc, type ChatSigner, loadChatPqc } from '../../wasm/chat-pqc';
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
import { readMessage, receiptContext, type ReceiptKey, sealMessage } from './private/message';
import { PrivatePair } from './private/pair';

type Wire = (record: PrivateRequest, written?: () => void, stillCurrent?: () => boolean) => void;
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
  private readonly pending = new Map<string, Pending>();
  private readonly proof = new Map<string, PendingProof>();
  private readonly directories = new Map<string, Directory>();
  private readonly pairs = new Map<string, PrivatePair>();
  private readonly peerFailures = new Map<string, string>();
  private readonly seen = new Set<string>();
  private localKey?: ChatSigner;
  private local?: PeerEndpoint;
  private localFailure?: string;
  private scheduled = false;
  private incoming = 0;

  constructor(
    private readonly owner: string,
    private readonly wire: Wire,
    private readonly emit: (event: unknown) => void,
    private readonly pqc: ChatPqc,
  ) {}

  static async open(owner: string, wire: Wire, emit: (event: unknown) => void) {
    const pqc = await loadChatPqc();
    return new PrivateSession(owner, wire, emit, pqc);
  }

  connected() {
    this.prepareLocal();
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
      : !this.local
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

  private prepareLocal() {
    if (this.lifetime.signal.aborted || this.localKey) return;
    this.localFailure = undefined;
    const seed = random(32);
    try {
      this.localKey = this.pqc.openSigner(seed);
      this.wire({ type: 'privateRegister', publicKey: encode(this.localKey.publicKey) });
    } catch (error) {
      this.localKey?.close();
      this.localKey = undefined;
      this.localFailure = reason(error, 'private_local_preparing');
    } finally {
      seed.fill(0);
    }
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
    const signer = this.localKey;
    if (!local || !signer || remote.endpoint === local.endpoint) return;
    const existing = this.pairs.get(remote.endpoint);
    if (existing) {
      if (
        existing.remote.publicKey !== remote.publicKey ||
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
      signer,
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
    if (!this.local || !this.localKey) {
      if (this.localFailure) this.fail(id, this.localFailure, 'waitingLocal');
      else item.report?.({ stage: 'waitingLocal' });
      return;
    }
    const endpoints = this.lookup(item);
    if (!endpoints) return;
    const source = endpoints.find((endpoint) => endpoint.endpoint === this.local?.endpoint);
    if (!source || source.playerUuid !== this.owner || source.publicKey !== this.local.publicKey) {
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
    const signer = this.localKey;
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
      case 'privateReady':
        if (!this.local && this.localKey) {
          this.local = {
            playerUuid: this.owner,
            playerName: this.owner,
            endpoint: endpointId.parse(event.endpoint),
            publicKey: encode(this.localKey.publicKey),
          };
          this.pump();
        }
        return true;
      case 'privateSignalQueued':
        return true;
      case 'privateSignalRejected': {
        const rejection = signalFailure.parse(event);
        this.pairs.get(rejection.endpoint)?.failed(rejection.signal, rejection.error);
        return true;
      }
      case 'privateEndpointsChanged': {
        const changed = directoryChanged.parse(event);
        if (changed.removed) this.removePair(changed.removed);
        if (changed.playerUuid === this.owner) this.directories.clear();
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
          pair.remote.publicKey === packet.sender.publicKey &&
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
        if (accepted.messageId !== 'private:' + this.owner + ':' + accepted.requestId)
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
        if (event.requestId === '' && event.error === 'invalid_endpoint' && !this.local && this.localKey) {
          this.localFailure = 'private_local_preparing';
          this.localKey.close();
          this.localKey = undefined;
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
    this.local = undefined;
    this.localKey?.close();
    this.localKey = undefined;
    for (const pair of this.pairs.values()) pair.close();
    this.pairs.clear();
    this.peerFailures.clear();
    this.directories.clear();
    for (const id of this.proof.keys()) this.clearProof(id);
    for (const id of this.pending.keys()) this.forget(id);
    this.seen.clear();
  }
}
