import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { encode } from '@/modules/chat/lib/connection/chat-keys';
import { PrivateSession } from '@/modules/chat/lib/connection/chat-private-session';
import type { PrivateSendStep } from '@/modules/chat/model/chat-delivery';
import {
  privateDelivery,
  PrivateIdentity,
  type PrivateRequest,
} from '@/modules/chat/lib/connection/chat-private';
import { KEM_PUBLIC_BYTES, loadChatPqc } from '@/modules/chat/wasm/chat-pqc';

import { order, OTHER, OWNER, PEER } from './fixtures';

test('only explicit sends look up recipients and connected endpoints renew expired keys', async (t) => {
  const identity = await PrivateIdentity.open(OWNER);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const requests: PrivateRequest[] = [];
  const session = new PrivateSession(
    identity,
    (request) => requests.push(request),
    (event) => assert.fail(JSON.stringify(event)),
  );
  try {
    const id = crypto.randomUUID();
    assert.throws(() => session.send(id, PEER, 'Bob', 'First message'));
    session.connected();
    const registration = requests.at(-1);
    assert.equal(registration?.type, 'privateRegister');
    assert.equal(registration.prekey.generation, 1);
    session.receive({ type: 'privateReady' });
    assert.equal(requests.length, 1);
    session.send(id, PEER, 'Bob', 'First message');
    assert.deepEqual(requests.at(-1), {
      type: 'privateEndpoints',
      requestId: id,
      targetUuid: PEER,
    });
    assert.equal(session.receive({ type: 'error', requestId: id, error: 'private_web_offline' }), false);
    t.mock.timers.tick(registration.prekey.until - Date.now());
    assert.equal(requests.length, 3);
    const renewal = requests.at(-1);
    assert.equal(renewal?.type, 'privatePrekey');
    assert.equal(renewal.prekey.generation, 2);
    assert.notEqual(renewal.prekey.key, registration.prekey.key);
    session.close();
    t.mock.timers.tick(renewal.prekey.until - Date.now());
    assert.equal(requests.length, 3);
  } finally {
    session.close();
    t.mock.timers.reset();
  }
});

test('a message with a game fallback stays encrypted once mikd supplies web recipients', async (t) => {
  const [alice, bob] = await Promise.all([OWNER, PEER].map((owner) => PrivateIdentity.open(owner)));
  const requests: PrivateRequest[] = [];
  const encrypted = Promise.withResolvers<PrivateRequest>();
  const steps: PrivateSendStep[] = [];
  const session = new PrivateSession(alice, (request, written) => {
    requests.push(request);
    written?.();
    if (request.type === 'privateSend') encrypted.resolve(request);
  }, (event) => encrypted.reject(new Error(JSON.stringify(event))));
  t.after(() => {
    session.close();
    bob.close();
  });
  session.connected();
  session.receive({ type: 'privateReady' });
  const id = crypto.randomUUID();
  session.send(id, PEER, 'Bob', 'Private', {
    sessions: { sender: '', target: PEER },
    onlyWhenWebOffline: true,
  }, step => steps.push(step));
  assert.deepEqual(requests.at(-1), { type: 'privateEndpoints', requestId: id, targetUuid: PEER });
  assert.equal(session.receive({
    type: 'privateEndpoints',
    requestId: id,
    targetUuid: PEER,
    endpoints: [alice, bob].map((device) => ({
      playerUuid: device.owner,
      playerName: device === bob ? 'Bob' : 'Alice',
      key: device.registration().key,
      prekey: device.prekey(),
    })),
  }), true);
  await encrypted.promise;
  assert.deepEqual(steps, [
    { stage: 'directorySent' }, { stage: 'directoryReceived', endpoints: 2 }, { stage: 'verifyPrekeys' },
    { stage: 'encryptBody' }, { stage: 'wrapKeys' }, { stage: 'signEnvelope' },
    { stage: 'encrypted' }, { stage: 'submitted' },
  ]);
  assert.equal(session.receive({ type: 'error', requestId: id, error: 'private_web_offline' }), false);
  assert.deepEqual(requests.map(({ type }) => type), ['privateRegister', 'privateEndpoints', 'privateSend']);
});

test('a WASM trap identifies the failing private stage without copying inputs or exception text', async (t) => {
  const [alice, bob] = await Promise.all([OWNER, PEER].map(owner => PrivateIdentity.open(owner)));
  const failure = Promise.withResolvers<unknown>();
  const session = new PrivateSession(alice, (_request, written) => written?.(), failure.resolve);
  t.after(() => { session.close(); bob.close(); });
  const endpoints = [alice, bob].map(device => ({
    playerUuid: device.owner, playerName: device === bob ? 'Bob' : 'Alice',
    key: device.registration().key, prekey: device.prekey(),
  }));
  const secret = 'do not copy this text';
  t.mock.method(await loadChatPqc(), 'verifyPrekey', () => { throw new WebAssembly.RuntimeError(secret); });
  const steps: PrivateSendStep[] = [];
  const id = crypto.randomUUID();
  session.receive({ type: 'privateReady' });
  session.send(id, PEER, 'Bob', secret, undefined, step => steps.push(step));
  session.receive({ type: 'privateEndpoints', requestId: id, targetUuid: PEER, endpoints });
  assert.deepEqual(await failure.promise, { type: 'error', error: 'private_key_unverified', requestId: id });
  assert.deepEqual(steps, [
    { stage: 'directorySent' }, { stage: 'directoryReceived', endpoints: 2 },
    { stage: 'verifyPrekeys' }, { stage: 'localError', code: 'RuntimeError' },
  ]);
});

test('signed device envelopes use independent, single-use ML-KEM keys even within one login', async (t) => {
  const seeds: { bytes: Uint8Array; memory: ArrayBuffer }[] = [];
  const random = crypto.getRandomValues.bind(crypto);
  t.mock.method(crypto, 'getRandomValues', (out: Uint8Array<ArrayBuffer>) => {
    random(out);
    if (out.length === 64) seeds.push({ bytes: out.slice(), memory: out.buffer });
    return out;
  });
  t.after(() => seeds.forEach(({ bytes }) => bytes.fill(0)));
  const [alice, bob, second, stranger] = await Promise.all(
    [OWNER, PEER, PEER, OTHER].map((owner) => PrivateIdentity.open(owner)),
  );
  const participants = [alice, bob, second];
  t.after(() => {
    for (const device of [...participants, stranger]) device.close();
  });
  const directory = participants.map((device) => {
    const playerName = device.owner === OWNER ? 'Alice' : 'Bob';
    const { type, ...identity } = device.registration();
    assert.equal(type, 'privateRegister');
    return { ...identity, playerName, playerUuid: device.owner, prekey: device.prekey() };
  });
  const requestId = crypto.randomUUID();
  const text = '豹'.repeat(255) + '🌏';
  const packet = await alice.seal(requestId, PEER, 'Bob', text, directory);
  assert.ok(!JSON.stringify(packet).includes(text));
  await assert.rejects(alice.seal(requestId, PEER, 'Impostor', text, directory));
  const manifest = await Promise.all(
    packet.wraps.map(async ({ fingerprint, keyId, wrap }) => ({
      fingerprint,
      keyId,
      digest: encode(
        new Uint8Array(await crypto.subtle.digest('SHA-384', Buffer.from(wrap, 'base64url'))),
      ),
    })),
  );
  const { prekey: _, ...sender } = directory[0];
  const frames = participants.map((device) => {
    const wrap = packet.wraps.find((w) => w.fingerprint === device.fingerprint)!.wrap;
    return privateDelivery.parse({
      ...packet,
      type: 'privateMessage',
      sender,
      senderName: 'Alice',
      targetName: 'Bob',
      manifest,
      order: order(1),
      createdAt: Date.now(),
      wrap,
    });
  });
  await assert.rejects(stranger.read(frames[1]));
  await assert.rejects(
    bob.read({ ...frames[1], sender: { ...frames[1].sender, playerName: 'Impostor' } }),
  );
  await assert.rejects(bob.read({ ...frames[1], targetName: 'Impostor' }));
  await assert.rejects(bob.read({ ...frames[1], requestId: crypto.randomUUID() }));
  await assert.rejects(bob.read({ ...frames[1], wrap: frames[0].wrap }));
  await assert.rejects(bob.read({ ...frames[1], manifest: manifest.slice(1) }));
  await assert.rejects(
    bob.read({
      ...frames[1],
      signature: (packet.signature[0] === 'A' ? 'B' : 'A') + packet.signature.slice(1),
    }),
  );
  await assert.rejects(
    alice.seal(requestId, PEER, 'Bob', text, [directory[0], { ...directory[0], playerUuid: PEER }]),
  );
  await assert.rejects(
    alice.seal(requestId, PEER, 'Bob', text, [
      directory[0],
      { ...directory[1], prekey: directory[2].prekey },
    ]),
  );

  const captured = Buffer.from(frames[1].wrap, 'base64url').subarray(0, KEM_PUBLIC_BYTES);
  const original = seeds.find(
    ({ bytes }) => encode(ml_kem1024.keygen(bytes).publicKey) === directory[1].prekey.key,
  )!;
  const oldSecret = ml_kem1024.decapsulate(captured, ml_kem1024.keygen(original.bytes).secretKey);
  const erased = ({ bytes, memory }: typeof original) =>
    [bytes.subarray(0, 32), bytes.subarray(32)].every(
      (half) => !Buffer.from(memory).includes(half),
    );
  assert.equal(erased(original), false);
  for (const [index, device] of participants.entries())
    assert.equal((await device.read(frames[index])).message.content[0].text, text);
  assert.ok(seeds.every(erased));
  const replacement = bob.prekey();
  assert.notEqual(replacement.key, directory[1].prekey.key);
  const next = seeds.at(-1)!;
  assert.notDeepEqual(
    ml_kem1024.decapsulate(captured, ml_kem1024.keygen(next.bytes).secretKey),
    oldSecret,
  );
  oldSecret.fill(0);
  await assert.rejects(bob.read(frames[1]));
  bob.close();
  assert.ok(erased(next));
});

test('WASM prekey signatures bind the v2 transcript and old handles cannot consume a successor', async (t) => {
  const pqc = await loadChatPqc();
  const seed = crypto.getRandomValues(new Uint8Array(32));
  let memory: Buffer | undefined;
  const entropy = t.mock.method(crypto, 'getRandomValues', (out: Uint8Array<ArrayBuffer>) => {
    assert.equal(out.length, seed.length);
    memory = Buffer.from(out.buffer);
    out.set(seed);
    return out;
  });
  const first = pqc.openEndpoint(OWNER);
  entropy.mock.restore();
  t.after(() => first.close());
  assert.ok(memory);
  const signer = ml_dsa87.keygen(seed);
  t.after(() => {
    seed.fill(0);
    signer.secretKey.fill(0);
  });
  assert.deepEqual(first.publicKey, signer.publicKey);
  // FIPS 204 skEncode stores the secret signing value K immediately after the 32-byte public rho.
  const signingSecret = signer.secretKey.subarray(32, 64);
  assert.ok(memory.includes(signingSecret));
  const until = Date.now() + 120_000;
  const a = first.issue(0, until);
  const b = first.issue(a.generation, until);
  const bytes = (...parts: string[]) => new TextEncoder().encode(parts.join('\0') + '\0');
  const digest = async (input: Uint8Array<ArrayBuffer>) =>
    new Uint8Array(await crypto.subtle.digest('SHA-384', input));
  const fp = await digest(first.publicKey);
  const id = await digest(b.publicKey);
  const transcript = bytes(
    'MIK private one-time prekey v2', OWNER, encode(fp), encode(id), String(until), String(b.generation),
  );
  assert.ok(ml_dsa87.verify(b.signature, await digest(transcript), first.publicKey));
  assert.deepEqual(
    pqc.verifyPrekey(OWNER, first.publicKey, b.publicKey, b.signature, b.generation, until),
    { fingerprint: fp, keyId: id },
  );
  for (const [owner, generation, expires] of [
    [PEER, b.generation, until],
    [OWNER, a.generation, until],
    [OWNER, b.generation, until + 1],
  ] as const) {
    assert.throws(() =>
      pqc.verifyPrekey(owner, first.publicKey, b.publicKey, b.signature, generation, expires),
    );
  }
  const wrap = pqc.encapsulate(b.publicKey);
  const ciphertext = new Uint8Array(wrap.enc);
  a.privateKey.retire();
  assert.throws(() => a.privateKey.decapsulate(ciphertext));
  assert.deepEqual(b.privateKey.decapsulate(ciphertext), wrap.sharedSecret);
  assert.throws(() => b.privateKey.decapsulate(ciphertext));
  const expiring = first.issue(b.generation, until);
  const now = t.mock.method(Date, 'now', () => until);
  assert.throws(() => expiring.privateKey.decapsulate(ciphertext));
  now.mock.restore();
  assert.throws(() => expiring.privateKey.decapsulate(ciphertext));
  first.close();
  assert.ok(!memory.includes(seed));
  assert.ok(!memory.includes(signingSecret));

  const second = pqc.openEndpoint(PEER);
  t.after(() => second.close());
  const fresh = second.issue(0, until);
  const challenge = pqc.encapsulate(fresh.publicKey);
  // Both endpoints have a generation 1 in the same reused module instance.
  a.privateKey.retire();
  assert.throws(() => a.privateKey.decapsulate(new Uint8Array(challenge.enc)));
  assert.deepEqual(
    fresh.privateKey.decapsulate(new Uint8Array(challenge.enc)),
    challenge.sharedSecret,
  );
  assert.throws(() => first.sign(new Uint8Array(48)));
  const last = second.issue(0xfffffffe, until);
  assert.equal(last.generation, 0xffffffff);
  assert.throws(() => second.issue(0, until));
});

test('all HPKE recipients finish using the same content key before a failed send erases it', async (t) => {
  const [alice, bob] = await Promise.all([OWNER, PEER].map((owner) => PrivateIdentity.open(owner)));
  t.after(() => {
    alice.close();
    bob.close();
  });
  const endpoints = [alice, bob].map((device, i) => ({
    playerUuid: device.owner,
    playerName: i ? 'Bob' : 'Alice',
    key: device.registration().key,
    prekey: device.prekey(),
  }));
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
  const pending = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const buffers: ArrayBuffer[] = [];
  t.mock.method(crypto.subtle, 'encrypt', async (...args: Parameters<SubtleCrypto['encrypt']>) => {
    const data = args[2];
    if (data instanceof ArrayBuffer && data.byteLength === 32) {
      buffers.push(data);
      if (buffers.length === 1) throw new Error('wrap_failed');
      entered.resolve();
      await pending.promise;
    }
    return encrypt(...args);
  });
  let settled = false;
  const send = alice.seal(crypto.randomUUID(), PEER, 'Bob', 'body', endpoints).finally(() => {
    settled = true;
  });
  const failed = assert.rejects(send);
  try {
    await entered.promise;
    assert.equal(settled, false);
    assert.equal(buffers[0], buffers[1]);
    assert.ok(new Uint8Array(buffers[0]).some((byte) => byte !== 0));
  } finally {
    pending.resolve();
    await failed;
  }
  assert.ok(new Uint8Array(buffers[0]).every((byte) => byte === 0));
  const replacement = bob.prekey(endpoints[1].prekey.generation);
  assert.ok(replacement.generation > endpoints[1].prekey.generation);
  assert.notEqual(replacement.key, endpoints[1].prekey.key);
});
