import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';

import { encode } from '@/modules/chat/lib/connection/chat-keys';
import {
  decode,
  type PeerEndpoint,
  privateEpochMs,
  type PrivateMessage,
  random,
  type Signal,
  verifyMac,
} from '@/modules/chat/lib/connection/private/format';
import { deviceFingerprint } from '@/modules/chat/lib/connection/private/identity';
import {
  readMessage,
  receiptContext,
  sealMessage,
} from '@/modules/chat/lib/connection/private/message';
import { PrivatePair } from '@/modules/chat/lib/connection/private/pair';
import { loadChatPqc } from '@/modules/chat/wasm/chat-pqc';

import { order, OWNER, PEER } from './fixtures';

async function waitFor(condition: () => boolean) {
  const until = Date.now() + 3000;
  while (!condition() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(condition());
}

async function endpoints() {
  const pqc = await loadChatPqc();
  const signers = [pqc.openSigner(random(32)), pqc.openSigner(random(32))];
  const [alice, bob] = await Promise.all(
    [OWNER, PEER].map(async (playerUuid, index): Promise<PeerEndpoint> => ({
      playerUuid,
      playerName: index ? 'Bob' : 'Alice',
      endpoint: encode(random(32)),
      device: await deviceFingerprint(signers[index].publicKey),
    })),
  );
  const records = Array.from({ length: 2 }, () => ({
    root: encode(random(48)),
    manifest: encode(random(48)),
  }));
  const errors: string[] = [];
  const writes: Signal[][] = [[], []];
  let at = Date.now();
  const pairs: PrivatePair[] = [];
  for (const [index, local] of [alice, bob].entries()) {
    const other = 1 - index;
    pairs.push(
      new PrivatePair({
        pqc,
        local,
        remote: [alice, bob][other],
        now: () => at,
        authorize: async () => ({
          signer: signers[index],
          remoteKey: signers[other].publicKey,
          localRoot: records[index].root,
          localManifest: records[index].manifest,
          remoteRoot: records[other].root,
          remoteManifest: records[other].manifest,
        }),
        send(signal) {
          assert.notEqual(signal.kind, 'receipt');
          writes[index].push(signal);
          if (signal.kind !== 'receipt') queueMicrotask(() => pairs[other].receive(signal));
        },
        changed(error) {
          if (error) errors.push(error);
        },
      }),
    );
  }
  return {
    pqc,
    signers,
    peers: [alice, bob],
    pairs,
    errors,
    writes,
    advance: (ms: number) => {
      at += ms;
    },
    close: () => {
      pairs.forEach((pair) => pair.close());
      signers.forEach((signer) => signer.close());
    },
  };
}

test('online pair supports simultaneous handshake, authenticated delivery and full rotation at 64 sends and ten minutes', async (t) => {
  const fixture = await endpoints();
  t.after(fixture.close);
  const {
    pqc,
    signers,
    pairs: [a, b],
    peers: [alice, bob],
    writes,
  } = fixture;
  a.ensure();
  b.ensure();
  await waitFor(() => a.ready && b.ready);
  assert.equal(writes[0].filter((s) => s.kind === 'hello').length, 1);
  assert.equal(writes[1].filter((s) => s.kind === 'reply').length, 1);
  const prepared = async () => {
    const requestId = crypto.randomUUID();
    const result = await sealMessage(
      signers[0],
      alice,
      PEER,
      bob.playerName,
      requestId,
      '保密 🌙',
      [a],
      () => {},
    );
    const wrap = result.packet.wraps[0];
    const { wrap: _, ...header } = wrap;
    const packet: PrivateMessage = {
      type: 'privateMessage',
      requestId,
      targetUuid: PEER,
      targetName: bob.playerName,
      sender: alice,
      order: order(1),
      createdAt: Date.now(),
      body: result.packet.body,
      signature: result.packet.signature,
      wrap: wrap.wrap,
      manifest: [
        {
          ...header,
          digest: encode(new Uint8Array(await crypto.subtle.digest('SHA-384', decode(wrap.wrap)))),
        },
      ],
    };
    return { packet, result };
  };
  const first = await prepared();
  const second = await prepared();
  for (const item of [second, first]) {
    const open = await readMessage(pqc, b, bob, item.packet);
    assert.ok(open?.message.kind === 'user');
    assert.deepEqual(open.message.content, [{ text: '保密 🌙' }]);
    assert.ok(open.receipt);
    const key = item.result.receipts.get(bob.endpoint);
    assert.ok(key);
    assert.ok(
      await verifyMac(
        key.key,
        open.receipt.mac,
        receiptContext(alice.endpoint, bob.endpoint, open.receipt),
      ),
    );
    assert.equal(await readMessage(pqc, b, bob, item.packet), undefined);
  }
  let inFlight = second;
  for (let i = 2; i < 64; i++) inFlight = await prepared();
  assert.equal(a.ready, false);
  a.ensure();
  await waitFor(
    () => a.ready && b.ready && writes[0].filter((s) => s.kind === 'hello').length === 2,
  );
  const renewed = await prepared();
  assert.notEqual(renewed.packet.manifest[0].session, first.packet.manifest[0].session);
  assert.equal(renewed.packet.manifest[0].sequence, 0);
  assert.ok(await readMessage(pqc, b, bob, inFlight.packet));
  fixture.advance(privateEpochMs);
  assert.equal(a.ready, false);
  assert.equal(await readMessage(pqc, b, bob, first.packet), undefined);
  b.ensure();
  await waitFor(
    () => a.ready && b.ready && writes[0].filter((s) => s.kind === 'hello').length === 3,
  );
  assert.deepEqual(fixture.errors, []);
});

test('resuming a suspended decrypt cannot accept an expired epoch', async (t) => {
  const fixture = await endpoints();
  t.after(fixture.close);
  const [a, b] = fixture.pairs;
  a.ensure();
  await waitFor(() => a.ready && b.ready);
  const packet = a.allocate();
  packet.keys.wrap.fill(0);
  packet.keys.receipt.fill(0);
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const inFlight = b.read(
    packet.session,
    packet.sequence,
    () => {},
    async () => {
      entered.resolve();
      await resume.promise;
      return 'decrypted before resuming';
    },
  );
  await entered.promise;
  fixture.advance(privateEpochMs + 10_001);
  resume.resolve();
  assert.equal(await inFlight, undefined);
  assert.equal(b.ready, false);
});

test('WASM interoperates with ML-DSA and ML-KEM and rejects retired handles', async (t) => {
  const pqc = await loadChatPqc();
  const seed = random(32);
  const signer = pqc.openSigner(seed);
  const reference = ml_dsa87.keygen(seed);
  t.after(() => {
    seed.fill(0);
    reference.secretKey.fill(0);
    signer.close();
  });
  const digest = random(48);
  assert.deepEqual(signer.publicKey, reference.publicKey);
  assert.ok(ml_dsa87.verify(signer.sign(digest), digest, reference.publicKey));
  assert.ok(pqc.verifyDigest(signer.publicKey, ml_dsa87.sign(digest, reference.secretKey), digest));
  const old = pqc.openKem();
  const { cipherText, sharedSecret } = ml_kem1024.encapsulate(old.publicKey);
  assert.deepEqual(old.decapsulate(cipherText), sharedSecret);
  assert.throws(() => old.decapsulate(cipherText));
  const next = pqc.openKem();
  old.close();
  const output = pqc.encapsulate(next.publicKey);
  assert.deepEqual(
    next.decapsulate(new Uint8Array(output.enc)),
    new Uint8Array(output.sharedSecret),
  );
  next.close();
  signer.close();
  assert.throws(() => signer.sign(digest));
});
