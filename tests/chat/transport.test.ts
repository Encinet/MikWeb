import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { Aes256Gcm, CipherSuite, HkdfSha384 } from '@hpke/core';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { MlKem1024 } from '@hpke/ml-kem';

import {
  ChatTransport,
  UnconfiguredChatTransport,
} from '@/modules/chat/lib/connection/chat-transport';
import { loadChatPqc } from '@/modules/chat/wasm/chat-pqc';
import { CHAT_PROTOCOL_VERSION, CHAT_TRANSPORT_URL } from '@/shared/config/service-config';

const websocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket')!;
const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
const origin = 'https://mcmik.top';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const suite = new CipherSuite({
  kem: new MlKem1024(),
  kdf: new HkdfSha384(),
  aead: new Aes256Gcm(),
});
const rawId = new Uint8Array(32).fill(7);
const id = Buffer.from(rawId).toString('base64url');

class Socket {
  static readonly CLOSING = 2;
  static instance: Socket;
  static created = Promise.withResolvers<Socket>();
  binaryType = 'blob';
  protocol = CHAT_PROTOCOL_VERSION;
  bufferedAmount = 0;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  writes: Uint8Array<ArrayBuffer>[] = [];
  private changed = Promise.withResolvers<void>();

  constructor(readonly url: string, readonly version: string) {
    Socket.instance = this;
    Socket.created.resolve(this);
    Socket.created = Promise.withResolvers<Socket>();
  }

  async next() {
    while (!this.writes.length) await this.changed.promise;
    return this.writes.shift()!;
  }

  send(value: ArrayBuffer | Uint8Array<ArrayBuffer>) {
    this.writes.push(value instanceof ArrayBuffer ? new Uint8Array(value) : value);
    this.changed.resolve();
    this.changed = Promise.withResolvers();
  }

  receive(data: string | ArrayBuffer) {
    this.onmessage?.(new MessageEvent('message', { data }));
  }

  close() {}
}

function encode(bytes: Uint8Array) {
  return Buffer.from(bytes).toString('base64url');
}

function record(kind: number, body: unknown, exchange?: number) {
  const bytes = body === undefined ? new Uint8Array() : encoder.encode(JSON.stringify(body));
  const prefix = exchange === undefined ? 1 : 5;
  const frame = new Uint8Array(prefix + bytes.length);
  frame[0] = kind;
  if (exchange !== undefined) new DataView(frame.buffer).setUint32(1, exchange);
  frame.set(bytes, prefix);
  return frame;
}

const ticket = encode(new Uint8Array(32).fill(91));
const admit = async () => ({ ok: true as const, ticket });

async function connect(signer = ml_dsa87.keygen()) {
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: Socket });
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin } });
  const created = Socket.created.promise;
  const transport = new ChatTransport(admit, encode(signer.publicKey));
  const socket = await created;
  socket.onopen!();
  const challenge = await socket.next();
  assert.equal(challenge.length, 64);
  assert.equal(encode(challenge.subarray(0, 32)), ticket);
  const kem = await suite.kem.generateKeyPair();
  const publicKey = new Uint8Array(await suite.kem.serializePublicKey(kem.publicKey));
  const transcript = Buffer.concat([
    encoder.encode(['MIK Web Chat', CHAT_PROTOCOL_VERSION, '/ws', origin, ''].join('\0')),
    challenge, signer.publicKey, publicKey,
  ]);
  const hello = publicKey.buffer;
  const info = await crypto.subtle.digest('SHA-384', transcript);
  return { transport, socket, hello, kem, info, signer };
}

async function accept(peer: Awaited<ReturnType<typeof connect>>) {
  peer.socket.receive(peer.hello);
  const proof = await peer.socket.next();
  assert.equal(proof.length, 1568 + 17);
  const enc = proof.slice(0, 1568);
  const incoming = await suite.createRecipientContext({ recipientKey: peer.kem, enc, info: peer.info });
  assert.ok([0, 1].includes(new Uint8Array(await incoming.open(proof.slice(1568)))[0]));
  const derive = (label: string, length: number) => incoming.export(
    Buffer.concat([Buffer.from(label + '\0'), enc]), length,
  );
  const key = await crypto.subtle.importKey('raw', await derive('response key', 32), 'AES-GCM', false, ['encrypt']);
  const baseNonce = new Uint8Array(await derive('response nonce', 12));
  const binding = encode(new Uint8Array(await derive('account binding', 48)));
  let seq = 0;
  const seal = (clear: Uint8Array<ArrayBuffer>) => {
    const iv = Buffer.from(baseNonce);
    iv.writeUInt32BE((iv.readUInt32BE(8) ^ seq++) >>> 0, 8);
    return crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, clear);
  };
  const sign = (encryptedId: ArrayBuffer, secret = peer.signer.secretKey) => {
    const finished = Buffer.concat([encoder.encode('MIK Web Chat server finished\0'), new Uint8Array(peer.info), proof, new Uint8Array(encryptedId)]);
    return new Uint8Array([...ml_dsa87.sign(finished, secret), ...new Uint8Array(encryptedId)]).buffer;
  };
  return { incoming, seal, binding, sign };
}

async function rejectsFrame(transport: ChatTransport, socket: Socket, frame: string | ArrayBuffer) {
  const failed = Promise.withResolvers<string>();
  transport.onerror = failure => failed.resolve(String(failure));
  socket.receive(frame);
  assert.equal(await failed.promise, 'protocol');
  assert.equal(transport.readyState, 'closed');
  assert.deepEqual(socket.writes, []);
  assert.equal(transport.channelBinding, '');
}

afterEach(() => {
  Object.defineProperty(globalThis, 'WebSocket', websocket);
  if (location) Object.defineProperty(globalThis, 'location', location);
  else Reflect.deleteProperty(globalThis, 'location');
});

test('authenticates both directions and multiplexes history without the newer Promise or AbortSignal APIs', async () => {
  const peer = await connect();
  const { transport, socket } = peer;
  const ready = Promise.withResolvers<void>();
  const events: unknown[] = [];
  transport.onmessage = (event) => {
    events.push(event);
    if (events.length === 2) ready.resolve();
  };
  try {
    assert.equal(socket.url, CHAT_TRANSPORT_URL);
    assert.equal(socket.version, CHAT_PROTOCOL_VERSION);
    assert.equal(socket.binaryType, 'arraybuffer');
    const { incoming, seal, binding, sign } = await accept(peer);
    assert.equal(transport.channelBinding, '');
    assert.deepEqual(events, []);
    socket.receive(sign(await seal(rawId)));
    const deliver = async (frame: Uint8Array<ArrayBuffer>) => socket.receive(await seal(frame));
    await deliver(record(0, { type: 'authorized' }));
    await ready.promise;
    assert.equal(transport.channelBinding, binding);
    assert.deepEqual(events, [{ type: 'hello', connectionId: id }, { type: 'authorized' }]);
    assert.deepEqual(transport.confirmAuthorization(), []);

    const replies: unknown[] = [];
    const cancel = new AbortController();
    const withResolvers = Object.getOwnPropertyDescriptor(Promise, 'withResolvers')!;
    const any = Object.getOwnPropertyDescriptor(AbortSignal, 'any')!;
    let first: Promise<void>;
    let second: Promise<void>;
    try {
      Object.defineProperty(Promise, 'withResolvers', { ...withResolvers, value: undefined });
      Object.defineProperty(AbortSignal, 'any', { ...any, value: undefined });
      first = transport.history({ type: 'history', requestId: 'one', channel: 'public' }, cancel.signal, () => {
        throw new Error('Cancelled history delivered a response');
      });
      second = transport.history(
        { type: 'history', requestId: 'two', channel: 'staff' }, new AbortController().signal,
        (event) => replies.push(event),
      );
    } finally {
      Object.defineProperty(Promise, 'withResolvers', withResolvers);
      Object.defineProperty(AbortSignal, 'any', any);
    }
    const result = first.catch((e: Error) => e.message);
    const a = new Uint8Array(await incoming.open(await socket.next()));
    const b = new Uint8Array(await incoming.open(await socket.next()));
    assert.deepEqual([...a.slice(0, 5)], [2, 0, 0, 0, 1]);
    assert.deepEqual([...b.slice(0, 5)], [2, 0, 0, 0, 2]);
    assert.equal(JSON.parse(decoder.decode(b.subarray(5))).requestId, 'two');

    cancel.abort(new Error('cancelled'));
    assert.equal(await result, 'cancelled');
    assert.deepEqual([...new Uint8Array(await incoming.open(await socket.next()))], [5, 0, 0, 0, 1]);
    await deliver(record(2, { type: 'history', requestId: 'one' }, 1));
    await deliver(record(0, { type: 'presence', players: [] }));
    await deliver(record(2, { type: 'history', requestId: 'two' }, 2));
    await deliver(record(4, undefined, 2));
    await second;
    assert.deepEqual(replies, [{ type: 'history', requestId: 'two' }]);
    assert.deepEqual(events[2], { type: 'presence', players: [] });

    const last = transport.history({ type: 'history', requestId: 'three', channel: 'public' }, new AbortController().signal, () => {});
    const closed = assert.rejects(last, { name: 'AbortError' });
    transport.close();
    await closed;
  } finally {
    transport.close();
  }
});

test('provisional traffic stays ordered and bounded while authorization controls remain observable', async () => {
  for (const limit of ['accept', 'records', 'bytes', 'socket close'] as const) {
    const peer = await connect();
    const { transport, socket } = peer;
    try {
      const server = await accept(peer);
      const events: unknown[] = [];
      const grant = Promise.withResolvers<void>();
      const lease = Promise.withResolvers<void>();
      const closed = Promise.withResolvers<void>();
      transport.onclose = code => {
        if (limit === 'socket close') assert.equal(code, 1001);
        closed.resolve();
      };
      transport.onmessage = event => {
        events.push(event);
        if (events.length === 2) grant.resolve();
        if ((event as { type: string }).type === 'lease') lease.resolve();
      };
      const deliver = async (event: unknown) => socket.receive(await server.seal(record(0, event)));
      socket.receive(server.sign(await server.seal(rawId)));
      await deliver({ type: 'authorized' });
      await grant.promise;
      assert.throws(() => transport.send({ type: 'receipts', requestIds: ['early'] }), /chat_not_writable/);
      await assert.rejects(transport.history({ type: 'history', requestId: 'early', channel: 'public' },
        new AbortController().signal, () => {}), /chat_not_writable/);
      const snapshot = { type: 'presence', revision: 1 };
      const delta = { type: 'presenceDelta', base: 1, revision: 2 };
      if (limit === 'accept' || limit === 'socket close') {
        await deliver(snapshot);
        await deliver(delta);
        await deliver({ type: 'lease', validForMs: 500 });
        await lease.promise;
        assert.deepEqual(events, [{ type: 'hello', connectionId: id }, { type: 'authorized' }, { type: 'lease', validForMs: 500 }]);
        if (limit === 'accept') {
          assert.deepEqual(transport.confirmAuthorization(), [snapshot, delta]);
          assert.throws(() => transport.confirmAuthorization());
        } else {
          socket.readyState = Socket.CLOSING;
          assert.equal(transport.readyState, 'closed');
          assert.throws(() => transport.confirmAuthorization());
          await deliver({ type: 'closed', reason: 'session_revoked' });
          socket.onclose!(new CloseEvent('close', { code: 1001 }));
          await closed.promise;
          assert.deepEqual(events.at(-1), { type: 'closed', reason: 'session_revoked' });
        }
      } else {
        const failures: unknown[] = [];
        transport.onerror = failure => failures.push(failure);
        const event = limit === 'records' ? snapshot : { type: 'message', text: 'x'.repeat(120 * 1024) };
        for (let i = 0; i < (limit === 'records' ? 33 : 9); i++) await deliver(event);
        await closed.promise;
        assert.deepEqual(failures, ['protocol']);
        assert.equal(events.length, 2);
        assert.throws(() => transport.confirmAuthorization());
      }
    } finally {
      transport.close();
    }
  }
});

test('requires the pinned signature before exposing the channel even with a valid encrypted ID', async () => {
  const peer = await connect();
  const server = await accept(peer);
  const frame = server.sign(await server.seal(rawId), ml_dsa87.keygen().secretKey);
  await rejectsFrame(peer.transport, peer.socket, frame);
});

test('rejects a correctly sized ML-KEM key with a noncanonical coefficient before sending a proof', async () => {
  const peer = await connect();
  new Uint8Array(peer.hello).set([0xff, 0x0f]);
  await rejectsFrame(peer.transport, peer.socket, peer.hello);
});

test('each WASM encapsulation consumes fresh browser entropy and clears the shared frame slot', async (t) => {
  const pqc = await loadChatPqc();
  const { publicKey } = await suite.kem.generateKeyPair();
  const encoded = new Uint8Array(await suite.kem.serializePublicKey(publicKey));
  const seeds = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
  const expected = await Promise.all(seeds.map(ekm => suite.kem.encap({ recipientPublicKey: publicKey, ekm })));
  let draws = 0;
  let slot: Uint8Array | undefined;
  t.mock.method(crypto, 'getRandomValues', (target: Uint8Array) => {
    slot = target;
    const seed = seeds[draws++];
    if (!seed) throw new Error('entropy unavailable');
    target.set(seed);
    return target;
  });
  for (const result of expected) {
    assert.deepEqual(pqc.encapsulate(encoded), result);
    assert.ok(slot?.every(byte => byte === 0));
  }
  assert.throws(() => pqc.encapsulate(encoded), /entropy unavailable/);
});

test('rejects a server finished from another connection under the same pin', async () => {
  const first = await connect();
  const server = await accept(first);
  const signed = server.sign(await server.seal(rawId));
  first.transport.close();
  const second = await connect(first.signer);
  await accept(second);
  await rejectsFrame(second.transport, second.socket, signed);
});

test('rejects obsolete pins, text handshakes and earlier subprotocols', async () => {
  const first = await connect();
  for (const size of [65, 1952, 2017]) {
    assert.throws(() => new ChatTransport(admit, encode(new Uint8Array(size))), UnconfiguredChatTransport);
  }
  await rejectsFrame(first.transport, first.socket, JSON.stringify({ type: 'hello' }));
  const signer = ml_dsa87.keygen();
  const created = Socket.created.promise;
  const transport = new ChatTransport(admit, encode(signer.publicKey));
  const socket = await created;
  socket.protocol = '2026-12-03-3';
  socket.onopen!();
  assert.equal(transport.readyState, 'closed');
  assert.deepEqual(socket.writes, []);
});

test('releases no connection ID or channel binding on a damaged server confirmation', async () => {
  const peer = await connect();
  const ready = await accept(peer);
  const confirmation = await ready.seal(rawId);
  new Uint8Array(confirmation)[0] ^= 1;
  const events: unknown[] = [];
  peer.transport.onmessage = event => events.push(event);
  await rejectsFrame(peer.transport, peer.socket, ready.sign(confirmation));
  assert.deepEqual(events, []);
});

test('rejects a replayed downstream record', async () => {
  const peer = await connect();
  const ready = await accept(peer);
  const confirmation = await ready.seal(rawId);
  const connected = Promise.withResolvers<void>();
  peer.transport.onmessage = () => connected.resolve();
  peer.socket.receive(ready.sign(confirmation));
  await connected.promise;
  const delivered = Promise.withResolvers<void>();
  peer.transport.onmessage = () => delivered.resolve();
  const event = await ready.seal(record(0, { type: 'authorized' }));
  peer.socket.receive(event);
  await delivered.promise;
  await rejectsFrame(peer.transport, peer.socket, event);
});

test('denied and cancelled admissions open no WebSocket', async () => {
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: Socket });
  const previous = Socket.instance;
  const pin = encode(ml_dsa87.keygen().publicKey);
  const reason = { ok: false as const, status: 429, error: 'rate_limited', retryAfterMs: 60_000 };
  let tickets = 0;
  const early = new ChatTransport(async () => { tickets++; return admit(); }, pin);
  early.close();
  const denied = new ChatTransport(async () => reason, pin);
  const closed = Promise.withResolvers<void>();
  denied.onclose = () => closed.resolve();
  denied.onerror = failure => assert.deepEqual(failure, reason);
  await closed.promise;
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof admit>>>();
  assert.equal(tickets, 0);
  const started = Promise.withResolvers<AbortSignal>();
  const stopped = new ChatTransport(requestSignal => { started.resolve(requestSignal); return pending.promise; }, pin);
  const signal = await started.promise;
  stopped.close();
  assert.equal(signal.aborted, true);
  pending.resolve(await admit());
  await Promise.resolve();
  assert.equal(Socket.instance, previous);
});
