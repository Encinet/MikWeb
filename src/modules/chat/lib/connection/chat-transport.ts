import type { SenderContext } from '@hpke/core';

import { CHAT_PROTOCOL_VERSION, CHAT_TRANSPORT_URL } from '@/shared/config/service-config';
import { combineAbortSignals } from '@/shared/lib/combine-abort-signals';
import { createDeferred } from '@/shared/lib/deferred';
import { isRecord } from '@/shared/lib/is-record';
import { loadChatPqc } from '../../wasm/chat-pqc';
import {
  compressChatRequest,
  COMPRESSED_APPLICATION_RECORD_TYPE,
  decompressChatPacket,
  MAX_CHAT_BYTES,
  MAX_CHAT_REQUEST_BYTES,
  supportsChatDecompression,
} from './chat-compression';
import type { ChatAdmissionResult, ChatDenial } from './chat-authorization';
import type { ChatHistoryQuery } from './chat-history-requests';
import type { beginChatKeys } from './chat-keys';
import { chatIdentity, chatOpening, CHAT_TAG_BYTES } from './chat-opening';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const HISTORY = 2;
const HISTORY_DONE = 4;
const HISTORY_ABORT = 5;
const MAX_RECORDS = 16_384;
const MAX_PRIVATE_REQUEST_BYTES = 32 * 1024 - 32;
const MAX_IDENTITY_REQUEST_BYTES = 40 * 1024;
const MAX_PENDING_BYTES = MAX_IDENTITY_REQUEST_BYTES + 32;

export type ChatLiveRequest =
  | import('./private/format').PrivateRequest
  | import('./private/identity').IdentityRequest
  | {
      type: 'send';
      requestId: string;
      text: string;
      channel: 'public' | 'staff';
    }
  | { type: 'receipts'; requestIds: string[] };

export type ChatHistoryRequest =
  | {
      type: 'resume';
      requestId: string;
      positions: Partial<Record<ChatHistoryQuery['channel'], string>>;
    }
  | ({ type: 'history'; requestId: string } & ChatHistoryQuery);

export type ChatTransportFailure = 'network' | 'protocol' | 'chat_wasm_load' | 'chat_wasm_compile' | 'chat_wasm_instantiate' | ChatDenial;

type HistoryExchange = {
  signal: AbortSignal;
  receive: (record: unknown) => void;
  complete: ReturnType<typeof createDeferred<void>>;
  pending: Promise<void>;
  sent: boolean;
};

export class UnsupportedChatTransport extends Error {
  constructor(readonly code: 'websocket_required' | 'chat_wasm_unsupported' = 'websocket_required') { super(code); }
}
export class UnconfiguredChatTransport extends Error {}

export class ChatTransport {
  onmessage: ((record: unknown) => void) | null = null;
  onclose: ((code?: number) => void) | null = null;
  onerror: ((failure: ChatTransportFailure) => void) | null = null;
  private state: 'connecting' | 'open' | 'closed' = 'connecting';
  channelBinding = '';

  private socket?: WebSocket;
  private readonly identity: Uint8Array<ArrayBuffer>;
  private readonly deflate = supportsChatDecompression();
  private readonly lifetime = new AbortController();
  private readonly exchanges = new Map<number, HistoryExchange>();
  private exchangeId = 0;
  private finishKeys?: Awaited<ReturnType<typeof beginChatKeys>>['finish'];
  private startKeys?: (hello: ArrayBuffer) => ReturnType<typeof beginChatKeys>;
  private incoming?: { open(data: ArrayBuffer): Promise<ArrayBuffer> };
  private outgoing?: SenderContext;
  private reading = Promise.resolve();
  private writing = Promise.resolve();
  private pendingBytes = 0;
  private received = 0;
  private sent = 0;
  private queued = 0;
  private queuedBytes = 0;
  private pendingAuthorization?: { event: Record<string, unknown>; release: () => void }[];
  private authorized = false;

  constructor(admit: (signal: AbortSignal) => Promise<ChatAdmissionResult>, identity = process.env.NEXT_PUBLIC_WEB_CHAT_PUBLIC_KEY ?? '') {
    if (typeof WebSocket === 'undefined' || !globalThis.crypto?.subtle) throw new UnsupportedChatTransport();
    if (typeof globalThis.WebAssembly?.instantiateStreaming !== 'function')
      throw new UnsupportedChatTransport('chat_wasm_unsupported');
    try {
      this.identity = chatIdentity(identity);
    } catch {
      throw new UnconfiguredChatTransport();
    }
    void this.connect(admit).catch(() => this.fail('network'));
  }

  private async connect(admit: (signal: AbortSignal) => Promise<ChatAdmissionResult>) {
    // Load PQC only in the socket owner, before the single-use ticket starts expiring.
    const [{ beginChatKeys }, pqc] = await Promise.all([import('./chat-keys'), loadChatPqc().catch(error => {
      if (error instanceof WebAssembly.CompileError) this.fail('chat_wasm_compile');
      else if (error instanceof WebAssembly.LinkError || error instanceof WebAssembly.RuntimeError) this.fail('chat_wasm_instantiate');
      else this.fail('chat_wasm_load');
      return null;
    })]);
    if (!pqc || this.lifetime.signal.aborted) return;
    const result = await admit(this.lifetime.signal);
    if (this.lifetime.signal.aborted) return;
    if (!result.ok) return this.fail(result);
    const opening = chatOpening(result.ticket);
    const socket = new WebSocket(CHAT_TRANSPORT_URL, CHAT_PROTOCOL_VERSION);
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      if (socket.protocol !== CHAT_PROTOCOL_VERSION) return this.fail('protocol');
      try {
        this.startKeys = (hello) => beginChatKeys(pqc, hello, opening, this.identity, this.deflate, this.lifetime.signal);
        socket.send(opening);
      } catch {
        this.fail('network');
      }
    };
    socket.onmessage = (event: MessageEvent<unknown>) => this.queue(event.data);
    socket.onerror = () => this.fail('network');
    socket.onclose = event => {
      // A terminal authorization record can already be queued for asynchronous decryption.
      void this.reading.then(() => this.close(event.code));
    };
  }

  get bufferedAmount() {
    return (this.socket?.bufferedAmount ?? 0) + this.pendingBytes;
  }

  get readyState() {
    // A close can already be known while the last authenticated records are being decoded.
    return this.socket && this.socket.readyState >= WebSocket.CLOSING ? 'closed' : this.state;
  }

  /** Enable writes and hand the session the live events received while its HTTP grant was pending. */
  confirmAuthorization(): unknown[] {
    if (!this.pendingAuthorization || this.readyState !== 'open') throw new Error('chat_not_writable');
    const pending = this.pendingAuthorization;
    this.pendingAuthorization = undefined;
    this.authorized = true;
    return pending.map(({ event, release }) => {
      release();
      return event;
    });
  }

  private queue(data: unknown) {
    if (this.lifetime.signal.aborted) return;
    const size = data instanceof ArrayBuffer ? data.byteLength : Infinity;
    if (size > MAX_CHAT_BYTES + 5 + CHAT_TAG_BYTES || this.queued >= 32 || this.queuedBytes + size > 1024 * 1024) {
      this.fail('protocol');
      return;
    }
    this.queued++;
    this.queuedBytes += size;
    const release = () => {
      this.queued--;
      this.queuedBytes -= size;
    };
    this.reading = this.reading.then(async () => {
      let retained = false;
      try {
        if (!this.lifetime.signal.aborted) retained = await this.receive(data, release);
      } catch {
        this.fail('protocol');
      } finally {
        if (!retained) release();
      }
    });
  }

  private async receive(data: unknown, release: () => void): Promise<boolean> {
    const signal = this.lifetime.signal;
    if (!(data instanceof ArrayBuffer)) throw new Error('encrypted_chat_required');
    if (this.startKeys && this.socket) {
      const keys = await this.startKeys(data);
      this.startKeys = undefined;
      this.socket.send(keys.reply);
      this.finishKeys = keys.finish;
      return false;
    }
    if (this.finishKeys) {
      const { incoming, outgoing, connectionId, channelBinding } = await this.finishKeys(data);
      signal.throwIfAborted();
      this.finishKeys = undefined;
      this.incoming = incoming;
      this.outgoing = outgoing;
      this.channelBinding = channelBinding;
      this.state = 'open';
      this.onmessage?.({ type: 'hello', connectionId });
      return false;
    }
    if (!this.incoming || this.received >= MAX_RECORDS) throw new Error('invalid_chat_sequence');
    const clear = new Uint8Array(await this.incoming.open(data));
    this.received++;
    let retained = false;
    try {
      signal.throwIfAborted();
      if (!clear.length) throw new Error('invalid_chat_record_length');
      const kind = clear[0];
      if (kind === 0 || kind === COMPRESSED_APPLICATION_RECORD_TYPE) {
        const event = await this.decode(kind, clear.subarray(1), signal);
        if (event.type === 'hello' || event.type === 'history' || event.type === 'historyCurrent')
          throw new Error('invalid_live_event');
        if (event.type === 'authorized') {
          if (this.pendingAuthorization || this.authorized) throw new Error('invalid_live_event');
          this.pendingAuthorization = [];
        } else if (this.pendingAuthorization && event.type !== 'closed' && event.type !== 'lease') {
          // Charge held events to the same record and byte limits until the session accepts both grants.
          this.pendingAuthorization.push({ event, release });
          return true;
        }
        this.onmessage?.(event);
      } else {
        retained = this.queueHistory(kind, clear, release);
      }
      return retained;
    } finally {
      if (!retained) clear.fill(0);
    }
  }

  private queueHistory(kind: number, clear: Uint8Array<ArrayBuffer>, release: () => void) {
    if (!this.authorized || kind < HISTORY || kind > HISTORY_ABORT
      || clear.length < 5 || (kind >= HISTORY_DONE && clear.length !== 5))
      throw new Error('invalid_history_record');
    const id = new DataView(clear.buffer).getUint32(1);
    if (!id || id > this.exchangeId) throw new Error('invalid_history_id');
    const job = this.exchanges.get(id);
    if (!job) return false; // A reply can cross the client's cancellation.
    job.pending = job.pending.then(async () => {
      job.signal.throwIfAborted();
      if (this.exchanges.get(id) !== job) return;
      if (kind >= HISTORY_DONE) {
        this.exchanges.delete(id);
        if (kind === HISTORY_DONE) job.complete.resolve();
        else job.complete.reject(new Error('history_unavailable'));
        return;
      }
      const event = await this.decode(kind - HISTORY, clear.subarray(5), job.signal);
      if (event.type !== 'history' && event.type !== 'historyCurrent' && event.type !== 'error')
        throw new Error('invalid_response');
      job.receive(event);
    }).catch((error) => job.complete.reject(error)).finally(() => {
      clear.fill(0);
      release();
    });
    return true;
  }

  private async decode(kind: number, payload: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
    if (!payload.length || payload.length > MAX_CHAT_BYTES) throw new Error('invalid_chat_record_length');
    const compressed = kind === COMPRESSED_APPLICATION_RECORD_TYPE;
    if (compressed && (!this.deflate || (!this.authorized && !this.pendingAuthorization))) throw new Error('invalid_record_kind');
    const expanded = compressed ? await decompressChatPacket(payload, signal) : payload;
    try {
      signal.throwIfAborted();
      const event: unknown = JSON.parse(decoder.decode(expanded));
      if (!isRecord(event)) throw new Error('invalid_event');
      if (compressed && !['history', 'message', 'presence', 'presenceDelta'].includes(String(event.type)))
        throw new Error('invalid_compressed_event');
      return event;
    } finally {
      if (compressed) expanded.fill(0);
    }
  }

  private encode(request: ChatLiveRequest | ChatHistoryRequest) {
    const bytes = encoder.encode(JSON.stringify(request));
    const largePrivateRequest =
      request.type === 'privateSignal' ||
      request.type === 'privateSend';
    const limit = request.type === 'privateIdentityPublish'
      ? MAX_IDENTITY_REQUEST_BYTES
      : largePrivateRequest ? MAX_PRIVATE_REQUEST_BYTES : MAX_CHAT_REQUEST_BYTES;
    if (!this.authorized || this.readyState !== 'open' || bytes.length > limit) {
      bytes.fill(0);
      throw new Error('chat_not_writable');
    }
    return bytes;
  }

  private write(
    kind: number,
    bytes: Uint8Array<ArrayBuffer>,
    id?: number,
    job?: HistoryExchange,
    compress = false,
    written?: () => void,
    stillCurrent?: () => boolean,
  ): void {
    const total = bytes.length + (id === undefined ? 1 : 5) + CHAT_TAG_BYTES;
    const socket = this.socket;
    if (this.bufferedAmount + total > MAX_PENDING_BYTES || !this.outgoing || !socket) {
      bytes.fill(0);
      throw new Error('chat_not_writable');
    }
    this.pendingBytes += total;
    const signal = this.lifetime.signal;
    const outgoing = this.outgoing;
    this.writing = this.writing.then(async () => {
      if (signal.aborted || job?.signal.aborted || stillCurrent?.() === false) return;
      if (this.sent >= MAX_RECORDS) throw new Error('chat_key_exhausted');
      const compressed = compress ? await compressChatRequest(bytes, signal) : null;
      const payload = compressed ?? bytes;
      const prefix = id === undefined ? 1 : 5;
      const clear = new Uint8Array(prefix + payload.length);
      try {
        clear[0] = compressed ? COMPRESSED_APPLICATION_RECORD_TYPE : kind;
        if (id !== undefined) new DataView(clear.buffer).setUint32(1, id);
        clear.set(payload, prefix);
        if (job) job.sent = true;
        const encrypted = await outgoing.seal(clear);
        signal.throwIfAborted();
        // Sealing consumed the record number. A cancelled write at this point ends this transport.
        if (stillCurrent?.() === false) {
          this.close();
          return;
        }
        this.sent++;
        socket.send(encrypted);
        written?.();
      } finally {
        clear.fill(0);
        compressed?.fill(0);
      }
    }).catch(() => this.fail('network')).finally(() => {
      bytes.fill(0);
      this.pendingBytes -= total;
    });
  }

  send(request: ChatLiveRequest, written?: () => void, stillCurrent?: () => boolean): void {
    this.write(0, this.encode(request), undefined, undefined, this.deflate && request.type === 'send', written, stillCurrent);
  }

  async history(
    request: ChatHistoryRequest,
    cancel: AbortSignal,
    receive: (record: unknown) => void,
  ): Promise<void> {
    cancel.throwIfAborted();
    this.lifetime.signal.throwIfAborted();
    const bytes = this.encode(request);
    const { signal, dispose } = combineAbortSignals([cancel, this.lifetime.signal]);
    const id = ++this.exchangeId;
    const job: HistoryExchange = { signal, receive, complete: createDeferred(), pending: Promise.resolve(), sent: false };
    const abort = () => job.complete.reject(signal.reason);
    this.exchanges.set(id, job);
    signal.addEventListener('abort', abort, { once: true });
    try {
      this.write(HISTORY, bytes, id, job);
      await job.complete.promise;
    } finally {
      signal.removeEventListener('abort', abort);
      dispose();
      if (this.exchanges.delete(id) && job.sent && !this.lifetime.signal.aborted) {
        try {
          this.write(HISTORY_ABORT, new Uint8Array(), id);
        } catch {
          this.fail('network');
        }
      }
    }
  }

  private fail(reason: ChatTransportFailure) {
    if (this.lifetime.signal.aborted) return;
    this.onerror?.(reason);
    this.close();
  }

  close(code?: number): void {
    if (this.lifetime.signal.aborted) return;
    this.state = 'closed';
    this.lifetime.abort();
    this.pendingAuthorization = undefined;
    this.finishKeys = undefined;
    this.incoming = undefined;
    this.outgoing = undefined;
    this.channelBinding = '';
    this.startKeys = undefined;
    if (this.socket) {
      this.socket.onopen = null;
      this.socket.onmessage = null;
      this.socket.onerror = null;
      this.socket.onclose = null;
      this.socket.close();
      this.socket = undefined;
    }
    this.onclose?.(code);
  }
}
