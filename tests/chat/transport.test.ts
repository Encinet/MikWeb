import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from '@hpke/core';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

import {
  ChatTransport,
  UnconfiguredChatTransport,
} from '@/modules/chat/lib/connection/chat-transport';
import { CHAT_PROTOCOL_VERSION, CHAT_TRANSPORT_URL } from '@/shared/config/service-config';

const websocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket')!;
const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
const origin = 'https://mcmik.top';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const suite = new CipherSuite({
  kem: new DhkemP256HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
});
const id = 'a'.repeat(32);

class Socket {
  static instance: Socket;
  binaryType = 'blob';
  protocol = CHAT_PROTOCOL_VERSION;
  bufferedAmount = 0;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  writes: Uint8Array<ArrayBuffer>[] = [];
  private changed = Promise.withResolvers<void>();

  constructor(readonly url: string, readonly version: string) {
    Socket.instance = this;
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

function confirmation(enc: ArrayBuffer, sealedId: ArrayBuffer) {
  const frame = new Uint8Array(enc.byteLength + sealedId.byteLength);
  frame.set(new Uint8Array(enc));
  frame.set(new Uint8Array(sealedId), enc.byteLength);
  return frame.buffer;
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

async function connect() {
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: Socket });
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin } });
  const mlDsa = ml_dsa65.keygen();
  const p256 = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ]);
  const p256Public = Buffer.from(await crypto.subtle.exportKey('raw', p256.publicKey));
  const transport = new ChatTransport(encode(Buffer.concat([p256Public, mlDsa.publicKey])));
  const server = await suite.kem.generateKeyPair();
  const kem = ml_kem768.keygen();
  const serverKey = encode(new Uint8Array(await suite.kem.serializePublicKey(server.publicKey)));
  const mlKemKey = encode(kem.publicKey);
  const context = [CHAT_PROTOCOL_VERSION, '/ws', origin, serverKey, mlKemKey].join('\0');
  const transcript = encoder.encode(context);
  const p256Signature = encode(
    new Uint8Array(
      await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, p256.privateKey, transcript),
    ),
  );
  const mlDsaSignature = encode(ml_dsa65.sign(transcript, mlDsa.secretKey));
  const socket = Socket.instance;
  const hello = { type: 'hello', serverKey, mlKemKey, p256Signature, mlDsaSignature };
  return { transport, socket, hello, context, server, kem, p256Public, mlDsaPublic: mlDsa.publicKey };
}

async function rejectsHello(transport: ChatTransport, socket: Socket, hello: object) {
  const failed = Promise.withResolvers<string>();
  transport.onerror = failed.resolve;
  socket.receive(JSON.stringify(hello));
  assert.equal(await failed.promise, 'protocol');
  assert.equal(transport.readyState, 'closed');
  assert.deepEqual(socket.writes, []);
  assert.equal(transport.authorizationKey, '');
}

afterEach(() => {
  Object.defineProperty(globalThis, 'WebSocket', websocket);
  if (location) Object.defineProperty(globalThis, 'location', location);
  else Reflect.deleteProperty(globalThis, 'location');
});

test('authenticates both directions and multiplexes history without the newer Promise or AbortSignal APIs', async () => {
  const { transport, socket, hello, context, server, kem } = await connect();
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
    socket.receive(JSON.stringify(hello));
    const proof = await socket.next();
    assert.equal(proof.length, 65 + 65 + 1088 + 17);
    assert.equal(transport.authorizationKey, '');
    assert.deepEqual(events, []);
    const client = await suite.kem.deserializePublicKey(proof.slice(0, 65));
    const kemCiphertext = proof.slice(130, 1218);
    const psk = { key: ml_kem768.decapsulate(kemCiphertext, kem.secretKey), id: kemCiphertext };
    const incoming = await suite.createRecipientContext({
      recipientKey: server,
      senderPublicKey: client,
      enc: proof.slice(65, 130),
      info: encoder.encode(context + '\0client'),
      psk,
    });
    assert.ok([0, 1].includes(new Uint8Array(await incoming.open(proof.slice(1218)))[0]));
    const outgoing = await suite.createSenderContext({
      recipientPublicKey: client,
      senderKey: server,
      info: encoder.encode(context + '\0server'),
      psk,
    });
    socket.receive(confirmation(outgoing.enc, await outgoing.seal(encoder.encode(id))));
    const deliver = async (frame: Uint8Array<ArrayBuffer>) => socket.receive(await outgoing.seal(frame));
    await deliver(record(0, { type: 'authorized' }));
    await ready.promise;
    assert.equal(transport.authorizationKey, encode(proof.slice(0, 65)));
    assert.deepEqual(events, [{ type: 'hello', connectionId: id }, { type: 'authorized' }]);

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
        { type: 'history', requestId: 'two', channel: 'private' }, new AbortController().signal,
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

test('rejects a server hello whose ML-KEM key was changed after signing', async () => {
  const { transport, socket, hello } = await connect();
  await rejectsHello(transport, socket, { ...hello, mlKemKey: encode(ml_kem768.keygen().publicKey) });
});

test('rejects either earlier signing pin before opening a socket', async () => {
  const { transport, socket, p256Public, mlDsaPublic } = await connect();
  try {
    for (const key of [p256Public, mlDsaPublic])
      assert.throws(() => new ChatTransport(encode(key)), UnconfiguredChatTransport);
    assert.equal(Socket.instance, socket);
  } finally {
    transport.close();
  }
});

test('rejects an earlier negotiated subprotocol even with a signed current hello', async () => {
  const { transport, socket, hello } = await connect();
  socket.protocol = '2026-12-03-2';
  await rejectsHello(transport, socket, hello);
});

for (const format of ['P-256', 'ML-DSA', 'mixed'] as const) {
  test(`rejects a ${format} hello with previous handshake fields`, async () => {
    const { transport, socket, hello } = await connect();
    const earlier = {
      'P-256': {
        type: 'hello',
        connectionId: id,
        serverKey: hello.serverKey,
        signature: hello.p256Signature,
      },
      'ML-DSA': {
        type: 'hello',
        serverKey: hello.serverKey,
        mlKemKey: hello.mlKemKey,
        signature: hello.mlDsaSignature,
      },
      mixed: { ...hello, connectionId: id },
    };
    await rejectsHello(transport, socket, earlier[format]);
  });
}

for (const signature of ['p256Signature', 'mlDsaSignature'] as const) {
  test(`requires a valid ${signature} even if the other signature is valid`, async () => {
    const { transport, socket, hello } = await connect();
    const tampered = Buffer.from(hello[signature], 'base64url');
    tampered[0] ^= 1;
    await rejectsHello(transport, socket, { ...hello, [signature]: encode(tampered) });
  });
}

test('rejects a server confirmation with a valid P-256 encapsulation and the wrong ML-KEM secret', async () => {
  const { transport, socket, hello, server, kem, context } = await connect();
  const failed = Promise.withResolvers<string>();
  const events: unknown[] = [];
  transport.onerror = failed.resolve;
  transport.onmessage = (event) => events.push(event);
  socket.receive(JSON.stringify(hello));
  const proof = await socket.next();
  const client = await suite.kem.deserializePublicKey(proof.slice(0, 65));
  const kemCiphertext = proof.slice(130, 1218);
  const psk = { key: ml_kem768.decapsulate(kemCiphertext, kem.secretKey), id: kemCiphertext };
  psk.key[0] ^= 1;
  const outgoing = await suite.createSenderContext({
    recipientPublicKey: client,
    senderKey: server,
    info: encoder.encode(context + '\0server'),
    psk,
  });
  socket.receive(confirmation(outgoing.enc, await outgoing.seal(encoder.encode(id))));
  assert.equal(await failed.promise, 'protocol');
  assert.deepEqual(events, []);
  assert.equal(transport.authorizationKey, '');
});
