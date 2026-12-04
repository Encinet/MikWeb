import type { ChatChain, ChatKem, ChatPqc, ChatSigner } from '../../../wasm/chat-pqc';
import { encode, join } from '../chat-keys';
import {
  compareEndpoint,
  decode,
  fields,
  hash,
  hmacKey,
  integer,
  ownerBytes,
  type PeerEndpoint,
  privateEpochMs,
  privateMessagesPerChain,
  privatePrepareMs,
  random,
  type Signal,
  signMac,
  utf8,
  verifyMac,
} from './format';

type Share = Extract<Signal, { kind: 'hello' | 'reply' }>;
type HandshakeMessage = Exclude<Signal, { kind: 'start' | 'receipt' }>;
type StepKeys = ReturnType<ChatChain['step']>;
const receiveGrace = 10_000;
const suite = utf8.encode('ML-KEM-1024 ML-DSA-87 HKDF-SHA-384 HMAC-SHA-384 AES-256-GCM');
const role = (initiator: boolean) => Uint8Array.of(initiator ? 0 : 1);
const wipe = (keys: StepKeys) => {
  keys.wrap.fill(0);
  keys.receipt.fill(0);
};

export type HandshakeIdentity = {
  signer: ChatSigner;
  localRoot: string;
  localManifest: string;
  remoteRoot: string;
  remoteManifest: string;
  remoteKey: Uint8Array<ArrayBuffer>;
};

function peerFields(endpoint: PeerEndpoint, root: string, manifest: string) {
  return [
    ownerBytes(endpoint.playerUuid),
    decode(root),
    decode(endpoint.device),
    decode(endpoint.endpoint),
    decode(manifest),
  ];
}

function shareBytes(share: Omit<Share, 'signature'>, context: Uint8Array, previous?: Uint8Array) {
  return fields(
    share.kind,
    context,
    integer(share.generation),
    ...(previous ? [previous] : []),
    decode(share.nonce),
    decode(share.key),
  );
}

class Direction {
  private at = 0;
  private readonly skipped = new Map<number, StepKeys>();
  private closed = false;

  constructor(
    private chain: ChatChain,
    private readonly transcript: Uint8Array,
    private readonly a: boolean,
  ) {}

  get remaining() {
    return this.closed ? 0 : privateMessagesPerChain - this.at;
  }
  get writable() {
    return !this.closed;
  }

  private derive(chain: ChatChain, sequence: number) {
    return chain.step(fields('chain', this.transcript, role(this.a), integer(sequence)));
  }

  allocate() {
    if (!this.remaining) throw new Error('private_peer_preparing');
    const sequence = this.at++;
    return { sequence, keys: this.derive(this.chain, sequence) };
  }

  async open<T>(
    sequence: number,
    use: (keys: StepKeys) => Promise<T>,
    current: () => boolean,
  ): Promise<T | undefined> {
    if (this.closed || sequence >= privateMessagesPerChain) return undefined;
    if (sequence < this.at) {
      const keys = this.skipped.get(sequence);
      if (!keys) return undefined;
      const result = await use(keys);
      if (this.closed || !current()) return undefined;
      this.skipped.delete(sequence);
      wipe(keys);
      return result;
    }
    const next = this.chain.clone();
    const skipped: StepKeys[] = [];
    let committed = false;
    const start = this.at;
    try {
      for (let i = start; i < sequence; i++) skipped.push(this.derive(next, i));
      const keys = this.derive(next, sequence);
      try {
        const result = await use(keys);
        if (this.closed || !current()) return undefined;
        this.chain.close();
        this.chain = next;
        this.at = sequence + 1;
        skipped.forEach((step, i) => this.skipped.set(start + i, step));
        committed = true;
        return result;
      } finally {
        wipe(keys);
      }
    } finally {
      if (!committed) {
        next.close();
        skipped.forEach(wipe);
      }
    }
  }

  close() {
    this.closed = true;
    this.chain.close();
    for (const keys of this.skipped.values()) wipe(keys);
    this.skipped.clear();
  }
}

class Epoch {
  readonly tx: Direction;
  readonly rx: Direction;
  readonly id: string;
  readonly until: number;
  readUntil: number;

  constructor(
    transcript: Uint8Array<ArrayBuffer>,
    a: boolean,
    send: ChatChain,
    receive: ChatChain,
    readonly remoteKey: Uint8Array<ArrayBuffer>,
    at: number,
  ) {
    this.id = encode(transcript);
    this.until = at + privateEpochMs;
    this.readUntil = this.until + receiveGrace;
    this.tx = new Direction(send, transcript, a);
    this.rx = new Direction(receive, transcript, !a);
  }

  close() {
    this.tx.close();
    this.rx.close();
  }
}

type Attempt = {
  generation: number;
  until: number;
  abort: AbortController;
  phase: 'identity' | 'reply' | 'kem' | 'confirm' | 'open';
  context?: Uint8Array<ArrayBuffer>;
  identity?: HandshakeIdentity;
  localKem?: ChatKem;
  remoteKem?: string;
  hello?: Uint8Array<ArrayBuffer>;
  reply?: Uint8Array<ArrayBuffer>;
  outgoing?: Uint8Array<ArrayBuffer>;
  ciphertext?: string;
  keys?: {
    id: Uint8Array<ArrayBuffer>;
    mine: CryptoKey;
    theirs: CryptoKey;
    send: ChatChain;
    receive: ChatChain;
  };
  replies: Map<string, { request: string; response?: HandshakeMessage }>;
};

interface PairOptions {
  pqc: ChatPqc;
  local: PeerEndpoint;
  remote: PeerEndpoint;
  authorize: (signal: AbortSignal) => Promise<HandshakeIdentity>;
  send: (signal: Signal) => void;
  changed: (error?: string) => void;
  now?: () => number;
}

/** One ordered handshake and two directional chains per pair of live transport endpoints. */
export class PrivatePair {
  private readonly a: boolean;
  private readonly now: () => number;
  private generation = 0;
  private current?: Epoch;
  private previous?: Epoch;
  private attempt?: Attempt;
  private waiting = 0;
  private last = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private work = Promise.resolve();
  private closed = false;

  constructor(private readonly options: PairOptions) {
    this.a = compareEndpoint(options.local, options.remote) < 0;
    this.now = options.now ?? Date.now;
  }

  get remote() {
    return this.options.remote;
  }

  private clock() {
    const at = this.now();
    if (this.last > at) this.discard();
    this.last = at;
    return at;
  }

  private schedule() {
    clearTimeout(this.timer);
    if (this.closed) return;
    const due = [
      this.waiting || undefined,
      this.attempt?.until,
      this.current?.until,
      this.current?.readUntil,
      this.previous?.readUntil,
    ].filter((x): x is number => x !== undefined && x > this.last);
    if (due.length)
      this.timer = setTimeout(() => this.expire(), Math.max(0, Math.min(...due) - this.now()));
  }

  private expire() {
    const at = this.clock();
    let timedOut = false;
    if (this.waiting && at >= this.waiting) {
      this.waiting = 0;
      timedOut = true;
    }
    if (this.attempt && at >= this.attempt.until) {
      timedOut ||= this.attempt.phase !== 'open';
      this.endAttempt();
    }
    if (this.current && at >= this.current.until) this.current.tx.close();
    if (this.current && at >= this.current.readUntil) {
      this.current.close();
      this.current = undefined;
    }
    if (this.previous && at >= this.previous.readUntil) {
      this.previous.close();
      this.previous = undefined;
    }
    this.schedule();
    if (timedOut) this.options.changed('private_peer_timeout');
    return at;
  }

  get ready() {
    this.expire();
    return !!this.current?.tx.remaining && !this.closed;
  }

  ensure() {
    if (
      this.ready ||
      (this.attempt?.phase && this.attempt.phase !== 'open') ||
      this.waiting ||
      this.closed
    )
      return;
    this.waiting = this.last + privatePrepareMs;
    this.schedule();
    if (this.a) {
      this.queue(() => this.begin());
    } else {
      this.options.send({ kind: 'start' });
    }
  }

  allocate() {
    if (!this.ready || !this.current) throw new Error('private_peer_preparing');
    const { sequence, keys } = this.current.tx.allocate();
    return { sequence, keys, session: this.current.id };
  }

  canSubmit(session: string) {
    this.expire();
    return this.current?.id === session && this.current.tx.writable;
  }

  read<T>(
    session: string,
    sequence: number,
    authenticate: (peerKey: Uint8Array<ArrayBuffer>) => void,
    use: (keys: StepKeys) => Promise<T>,
  ) {
    return this.queue(async () => {
      const at = this.expire();
      const epoch =
        this.current?.id === session
          ? this.current
          : this.previous?.id === session
            ? this.previous
            : undefined;
      if (!epoch || epoch.readUntil <= at) return undefined;
      authenticate(epoch.remoteKey);
      return epoch.rx.open(sequence, use, () => {
        const afterDecryption = this.expire();
        return (
          afterDecryption < epoch.readUntil && (this.current === epoch || this.previous === epoch)
        );
      });
    });
  }

  receive(signal: Exclude<Signal, { kind: 'receipt' }>) {
    this.queue(async () => {
      this.expire();
      if (signal.kind === 'start') {
        if (this.a && (!this.attempt || this.attempt.phase === 'open')) await this.begin();
        return;
      }
      if (signal.kind === 'hello' && !this.a && signal.generation > this.generation) {
        await this.respond(signal);
        return;
      }
      const state = this.attempt;
      if (!state || state.generation !== signal.generation) return;
      const request = JSON.stringify(signal);
      const known = state.replies.get(signal.kind);
      if (known) {
        if (known.request === request && known.response) this.options.send(known.response);
        return;
      }
      let response: HandshakeMessage | undefined;
      if (signal.kind === 'reply' && this.a && state.phase === 'reply')
        response = await this.answerReply(state, signal);
      else if (signal.kind === 'kem' && state.phase === 'kem')
        response = await this.answerKem(state, signal);
      else if (signal.kind === 'confirm' && state.phase === 'confirm')
        response = await this.answerConfirm(state, signal);
      else return;
      state.replies.set(signal.kind, { request, response });
      if (response) this.options.send(response);
      if (signal.kind === 'confirm') this.activate(state);
    });
  }

  failed(signal: Signal, code: string) {
    if (
      (signal.kind === 'start' && this.waiting) ||
      ('generation' in signal &&
        signal.generation === this.attempt?.generation &&
        this.attempt.phase !== 'open')
    ) {
      this.waiting = 0;
      this.endAttempt();
      this.options.changed(code);
    }
  }

  invalidate() {
    this.discard();
  }

  close() {
    this.closed = true;
    this.discard();
  }

  private discard() {
    clearTimeout(this.timer);
    this.waiting = 0;
    this.endAttempt();
    this.current?.close();
    this.previous?.close();
    this.current = this.previous = undefined;
  }

  private queue<T>(operation: () => Promise<T>) {
    const result = this.work.then(() => (this.closed ? undefined : operation()));
    this.work = result.then(
      () => undefined,
      (error) => {
        // Application packet failures do not discard a separate in-progress handshake.
        if (!this.closed && error instanceof HandshakeError) {
          this.endAttempt();
          this.options.changed(error.message);
        }
      },
    );
    return result;
  }

  private endAttempt() {
    const state = this.attempt;
    this.attempt = undefined;
    if (!state) return;
    state.abort.abort();
    state.localKem?.close();
    state.outgoing?.fill(0);
    state.keys?.send.close();
    state.keys?.receive.close();
  }

  private state(generation: number) {
    this.endAttempt();
    this.waiting = 0;
    const until = this.clock() + privatePrepareMs;
    const state: Attempt = {
      generation,
      until,
      abort: new AbortController(),
      phase: 'identity',
      replies: new Map(),
    };
    this.attempt = state;
    this.schedule();
    return state;
  }

  private live(state: Attempt) {
    if (this.closed || this.attempt !== state || this.clock() >= state.until)
      throw new HandshakeError('private_peer_timeout');
  }

  private async auth(state: Attempt) {
    try {
      const identity = await this.options.authorize(state.abort.signal);
      this.live(state);
      const { local, remote } = this.options;
      const self = peerFields(local, identity.localRoot, identity.localManifest);
      const peer = peerFields(remote, identity.remoteRoot, identity.remoteManifest);
      state.identity = identity;
      state.context = fields(
        'handshake',
        suite,
        ...(this.a ? [...self, ...peer] : [...peer, ...self]),
      );
    } catch (error) {
      throw new HandshakeError(
        error instanceof Error && error.message.startsWith('private_')
          ? error.message
          : 'private_identity_unavailable',
        { cause: error },
      );
    }
  }

  private async createShare(
    state: Attempt,
    kind: Share['kind'],
    previous?: Uint8Array,
  ): Promise<Share> {
    const kem = this.options.pqc.openKem();
    state.localKem = kem;
    const share = {
      kind,
      generation: state.generation,
      nonce: encode(random(32)),
      key: encode(kem.publicKey),
    };
    const body = shareBytes(share, state.context!, previous);
    const digest = await hash(body);
    this.live(state);
    const signature = state.identity!.signer.sign(digest);
    state[kind] = fields('signed share', body, signature);
    return { ...share, signature: encode(signature) };
  }

  private async verifyShare(state: Attempt, signal: Share, previous?: Uint8Array) {
    const body = shareBytes(signal, state.context!, previous);
    const digest = await hash(body);
    this.live(state);
    const signature = decode(signal.signature);
    if (!this.options.pqc.verifyDigest(state.identity!.remoteKey, signature, digest))
      throw new HandshakeError('private_peer_authentication_failed');
    state[signal.kind] = fields('signed share', body, signature);
    state.remoteKem = signal.key;
  }

  private async begin() {
    try {
      if (this.attempt && this.attempt.phase !== 'open') return;
      const state = this.state(++this.generation);
      this.current?.tx.close();
      await this.auth(state);
      const hello = await this.createShare(state, 'hello');
      state.phase = 'reply';
      this.options.send(hello);
    } catch (error) {
      throw handshakeFailure(error);
    }
  }

  private async respond(hello: Extract<Share, { kind: 'hello' }>) {
    try {
      const state = this.state(hello.generation);
      await this.auth(state);
      await this.verifyShare(state, hello);
      this.generation = hello.generation;
      this.current?.tx.close();
      const reply = await this.createShare(state, 'reply', await hash(state.hello!));
      state.phase = 'kem';
      state.replies.set('hello', { request: JSON.stringify(hello), response: reply });
      this.options.send(reply);
    } catch (error) {
      throw handshakeFailure(error);
    }
  }

  private encapsulate(state: Attempt): Extract<Signal, { kind: 'kem' }> {
    const result = this.options.pqc.encapsulate(decode(state.remoteKem!));
    state.outgoing = new Uint8Array(result.sharedSecret);
    state.ciphertext = encode(new Uint8Array(result.enc));
    return { kind: 'kem', generation: state.generation, ciphertext: state.ciphertext };
  }

  private async answerReply(state: Attempt, reply: Extract<Share, { kind: 'reply' }>) {
    try {
      await this.verifyShare(state, reply, await hash(state.hello!));
      state.phase = 'kem';
      return this.encapsulate(state);
    } catch (error) {
      throw handshakeFailure(error);
    }
  }

  private async answerKem(state: Attempt, input: Extract<Signal, { kind: 'kem' }>) {
    try {
      const incoming = state.localKem!.decapsulate(decode(input.ciphertext));
      let response: HandshakeMessage | undefined;
      try {
        if (!this.a) response = this.encapsulate(state);
        const cA = decode(this.a ? state.ciphertext! : input.ciphertext);
        const cB = decode(this.a ? input.ciphertext : state.ciphertext!);
        const id = await hash(fields('transcript', state.hello!, state.reply!, cA, cB));
        const combined = this.a ? join(state.outgoing!, incoming) : join(incoming, state.outgoing!);
        state.keys = await this.derive(state, id, combined);
      } finally {
        incoming.fill(0);
        state.outgoing?.fill(0);
        state.outgoing = undefined;
      }
      this.live(state);
      state.phase = 'confirm';
      return this.a ? this.confirmation(state) : response;
    } catch (error) {
      throw handshakeFailure(error);
    }
  }

  private async derive(
    state: Attempt,
    transcript: Uint8Array<ArrayBuffer>,
    shared: Uint8Array<ArrayBuffer>,
  ) {
    const raw: Uint8Array<ArrayBuffer>[] = [];
    let send: ChatChain | undefined;
    let receive: ChatChain | undefined;
    try {
      const key = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits']);
      shared.fill(0);
      for (const use of ['confirm', 'initial chain']) {
        for (const side of [this.a, !this.a]) {
          const info = fields(use, transcript, role(side));
          raw.push(
            new Uint8Array(
              await crypto.subtle.deriveBits(
                {
                  name: 'HKDF',
                  hash: 'SHA-384',
                  salt: transcript,
                  info,
                },
                key,
                384,
              ),
            ),
          );
        }
      }
      const mine = await hmacKey(raw[0], ['sign']);
      const theirs = await hmacKey(raw[1], ['verify']);
      this.live(state);
      send = this.options.pqc.openChain(raw[2]);
      receive = this.options.pqc.openChain(raw[3]);
      return { id: transcript, mine, theirs, send, receive };
    } catch (error) {
      send?.close();
      receive?.close();
      throw error;
    } finally {
      shared.fill(0);
      for (const bytes of raw) bytes.fill(0);
    }
  }

  private async confirmation(state: Attempt): Promise<HandshakeMessage> {
    const { id, mine } = state.keys!;
    const mac = await signMac(mine, fields('key confirmation', id, role(this.a)));
    this.live(state);
    return { kind: 'confirm', generation: state.generation, mac };
  }

  private async answerConfirm(state: Attempt, input: Extract<Signal, { kind: 'confirm' }>) {
    try {
      const { id, theirs } = state.keys!;
      if (!(await verifyMac(theirs, input.mac, fields('key confirmation', id, role(!this.a)))))
        throw new HandshakeError('private_peer_authentication_failed');
      this.live(state);
      return this.a ? undefined : await this.confirmation(state);
    } catch (error) {
      throw handshakeFailure(error);
    }
  }

  private activate(state: Attempt) {
    this.live(state);
    const { send, receive, id } = state.keys!;
    state.keys = undefined;
    const at = this.clock();
    this.previous?.close();
    this.previous = this.current;
    if (this.previous) {
      this.previous.tx.close();
      this.previous.readUntil = Math.min(this.previous.readUntil, at + receiveGrace);
    }
    this.current = new Epoch(id, this.a, send, receive, state.identity!.remoteKey, at);
    state.phase = 'open';
    this.schedule();
    this.options.changed();
  }
}

class HandshakeError extends Error {}
function handshakeFailure(error: unknown) {
  return error instanceof HandshakeError
    ? error
    : new HandshakeError('private_peer_authentication_failed', { cause: error });
}
