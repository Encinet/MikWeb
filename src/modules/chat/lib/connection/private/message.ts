import type { PrivateSendStep } from '../../../model/chat-delivery';
import { type ChatMessage, isValidChatInput } from '../../../model/chat-protocol';
import type { ChatPqc, ChatSigner } from '../../../wasm/chat-pqc';
import { encode, join } from '../chat-keys';
import {
  aes,
  compareBytes,
  decode,
  fields,
  hash,
  hmacKey,
  integer,
  type ManifestEntry,
  ownerBytes,
  type PeerEndpoint,
  type PrivateMessage,
  type PrivatePacket,
  random,
  type Signal,
  signMac,
  text,
  utf8,
} from './format';
import type { PrivatePair } from './pair';

type Receipt = Extract<Signal, { kind: 'receipt' }>;
export type ReceiptKey = { session: string; sequence: number; key: CryptoKey };

function bodyContext(sender: PeerEndpoint, target: string, name: string, id: string) {
  return fields(
    'web body',
    ownerBytes(sender.playerUuid),
    utf8.encode(sender.playerName),
    ownerBytes(target),
    utf8.encode(name),
    decode(sender.endpoint),
    ownerBytes(id),
  );
}

function wrapContext(digest: Uint8Array, header: Omit<ManifestEntry, 'digest'>) {
  return fields(
    'content key',
    digest,
    decode(header.endpoint),
    decode(header.session),
    integer(header.sequence),
  );
}

function digestEnvelope(body: Uint8Array, entries: ManifestEntry[]) {
  return hash(
    fields(
      'envelope',
      body,
      ...entries.map((e) =>
        fields(
          'recipient',
          ownerBytes(e.playerUuid),
          decode(e.endpoint),
          decode(e.session),
          integer(e.sequence),
          decode(e.digest),
        ),
      ),
    ),
  );
}

function signed(digest: Uint8Array, signature: Uint8Array) {
  return hash(fields('signed envelope', digest, signature));
}

function orderEndpoint<T extends { endpoint: string }>(a: T, b: T) {
  return compareBytes(decode(a.endpoint), decode(b.endpoint));
}

export function receiptContext(sender: string, receiver: string, signal: Omit<Receipt, 'mac'>) {
  return fields(
    'delivery receipt',
    decode(sender),
    decode(receiver),
    ownerBytes(signal.requestId),
    decode(signal.session),
    integer(signal.sequence),
    decode(signal.digest),
  );
}

export async function sealMessage(
  signer: ChatSigner,
  sender: PeerEndpoint,
  target: string,
  targetName: string,
  requestId: string,
  value: string,
  peers: PrivatePair[],
  report: (step: PrivateSendStep) => void,
) {
  const key = random(32);
  const clear = utf8.encode(value);
  const allocated: { peer: PrivatePair; step: ReturnType<PrivatePair['allocate']> }[] = [];
  try {
    for (const peer of peers) allocated.push({ peer, step: peer.allocate() });
    report({ stage: 'encryptBody' });
    const aad = bodyContext(sender, target, targetName, requestId);
    const iv = random(12);
    const ciphertext = await aes('encrypt', key, iv, clear, aad);
    const body = join(iv, ciphertext);
    const bodyDigest = await hash(fields('body digest', aad, iv, ciphertext));
    report({ stage: 'wrapKeys', endpoints: peers.length });
    const rows: (ManifestEntry & { wrap: string; receipt?: CryptoKey })[] = [];
    for (const { peer, step } of allocated) {
      const header = {
        playerUuid: peer.remote.playerUuid,
        endpoint: peer.remote.endpoint,
        session: step.session,
        sequence: step.sequence,
      };
      const wrap = await aes(
        'encrypt',
        step.keys.wrap,
        join(new Uint8Array(4), integer(step.sequence)),
        key,
        wrapContext(bodyDigest, header),
      );
      const receipt =
        header.playerUuid === target ? await hmacKey(step.keys.receipt, ['verify']) : undefined;
      rows.push({ ...header, digest: encode(await hash(wrap)), wrap: encode(wrap), receipt });
    }
    const ordered = rows.toSorted(orderEndpoint);
    report({ stage: 'signEnvelope' });
    const digest = await digestEnvelope(bodyDigest, ordered);
    const signature = signer.sign(digest);
    const packet: PrivatePacket = {
      type: 'privateSend',
      requestId,
      targetUuid: target,
      senderEndpoint: sender.endpoint,
      senderName: sender.playerName,
      targetName,
      body: encode(body),
      signature: encode(signature),
      wraps: ordered.map(({ digest: _digest, receipt: _receipt, ...entry }) => entry),
    };
    const receipts = new Map<string, ReceiptKey>();
    for (const entry of ordered) {
      if (entry.receipt)
        receipts.set(entry.endpoint, {
          key: entry.receipt,
          session: entry.session,
          sequence: entry.sequence,
        });
    }
    return { packet, receipts, digest: encode(await signed(digest, signature)) };
  } finally {
    key.fill(0);
    clear.fill(0);
    for (const { step } of allocated) {
      step.keys.wrap.fill(0);
      step.keys.receipt.fill(0);
    }
  }
}

export async function readMessage(
  pqc: ChatPqc,
  pair: PrivatePair,
  local: PeerEndpoint,
  event: PrivateMessage,
) {
  const sender = event.sender.playerUuid;
  if (
    sender === event.targetUuid ||
    (local.playerUuid !== sender && local.playerUuid !== event.targetUuid)
  )
    throw new Error('private_peer_authentication_failed');
  const envelope = event.manifest.find((item) => item.endpoint === local.endpoint);
  const box = decode(event.wrap);
  if (
    !envelope ||
    envelope.playerUuid !== local.playerUuid ||
    envelope.digest !== encode(await hash(box)) ||
    !event.manifest.some((item) => item.playerUuid === event.targetUuid) ||
    event.manifest.some(
      (item, i) =>
        (item.playerUuid !== sender && item.playerUuid !== event.targetUuid) ||
        item.endpoint === event.sender.endpoint ||
        (i > 0 && orderEndpoint(event.manifest[i - 1], item) >= 0),
    )
  )
    throw new Error('private_peer_authentication_failed');

  const body = decode(event.body);
  const iv = body.subarray(0, 12);
  const ciphertext = body.subarray(12);
  const aad = bodyContext(event.sender, event.targetUuid, event.targetName, event.requestId);
  const bodyDigest = await hash(fields('body digest', aad, iv, ciphertext));
  const digest = await digestEnvelope(bodyDigest, event.manifest);
  const signature = decode(event.signature);
  return pair.read(
    envelope.session,
    envelope.sequence,
    (peerKey) => {
      if (!pqc.verifyDigest(peerKey, signature, digest))
        throw new Error('private_peer_authentication_failed');
    },
    async (keys) => {
      const key = await aes(
        'decrypt',
        keys.wrap,
        join(new Uint8Array(4), integer(envelope.sequence)),
        box,
        wrapContext(bodyDigest, envelope),
      );
      try {
        const clear = await aes('decrypt', key, iv, ciphertext, aad);
        try {
          const value = text.decode(clear);
          if (!isValidChatInput(value)) throw new Error('invalid_message');
          const message: ChatMessage = {
            id: 'private:' + sender + ':' + event.requestId,
            kind: 'user',
            channel: 'private',
            source: { kind: 'web' },
            encrypted: true,
            mentioned: false,
            content: [{ text: value }],
            requestId: sender === local.playerUuid ? event.requestId : undefined,
            targetUuid: event.targetUuid,
            targetName: event.targetName,
            sender: {
              id: sender,
              name: event.sender.playerName,
              playerUuid: sender,
              playerName: event.sender.playerName,
            },
            order: event.order,
            createdAt: event.createdAt,
          };
          let receipt: Receipt | undefined;
          if (sender !== local.playerUuid) {
            const header = {
              kind: 'receipt' as const,
              requestId: event.requestId,
              session: envelope.session,
              sequence: envelope.sequence,
              digest: encode(await signed(digest, signature)),
            };
            const key = await hmacKey(keys.receipt, ['sign']);
            const mac = await signMac(
              key,
              receiptContext(event.sender.endpoint, local.endpoint, header),
            );
            receipt = { ...header, mac };
          }
          return { message, receipt };
        } finally {
          clear.fill(0);
        }
      } finally {
        key.fill(0);
      }
    },
  );
}
