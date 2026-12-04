import { z } from '@/shared/lib/zod';

import type { ChatGameSessions } from '../../../model/chat-destination';
import { KEM_PUBLIC_BYTES, SIGNATURE_BYTES } from '../../../wasm/chat-pqc';
import { encode, join } from '../chat-keys';
import { CHAT_SIGNING_KEY_BYTES } from '../chat-opening';

export const privateMessagesPerChain = 64;
export const privateEpochMs = 600_000;
export const privatePrepareMs = 10_000;
export const privateReceiptMs = 60_000;

export const uuid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
export const base64 = (size: number) =>
  z
    .string()
    .length(Math.ceil((size * 4) / 3))
    .regex(/^[A-Za-z0-9_-]+$/);
export const endpointId = base64(32);
export const proof = base64(SIGNATURE_BYTES);
export const fingerprint = base64(48);
const name = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[^\u0000-\u001f\u007f-\u009f]+$/u);
export const publicKey = base64(CHAT_SIGNING_KEY_BYTES);
const generation = z.int().positive();
const sequence = z
  .int()
  .min(0)
  .max(privateMessagesPerChain - 1);
export const endpoint = z.strictObject({
  playerUuid: uuid,
  playerName: name,
  endpoint: endpointId,
  device: fingerprint,
});
export type PeerEndpoint = z.infer<typeof endpoint>;
const keyShare = { generation, nonce: base64(32), key: base64(KEM_PUBLIC_BYTES), signature: proof };
export const signal = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('start') }),
  z.strictObject({ kind: z.literal('hello'), ...keyShare }),
  z.strictObject({ kind: z.literal('reply'), ...keyShare }),
  z.strictObject({ kind: z.literal('kem'), generation, ciphertext: base64(KEM_PUBLIC_BYTES) }),
  z.strictObject({ kind: z.literal('confirm'), generation, mac: fingerprint }),
  z.strictObject({
    kind: z.literal('receipt'),
    requestId: uuid,
    session: fingerprint,
    sequence,
    digest: fingerprint,
    mac: fingerprint,
  }),
]);
export type Signal = z.infer<typeof signal>;
export const signalEvent = z.strictObject({
  type: z.literal('privateSignal'),
  source: endpoint,
  signal,
});
export const directoryEvent = z.strictObject({
  type: z.literal('privateEndpoints'),
  requestId: uuid,
  targetUuid: uuid,
  endpoints: z.array(endpoint).max(8),
});
export const directoryChanged = z.strictObject({
  type: z.literal('privateEndpointsChanged'),
  playerUuid: uuid,
  removed: endpointId.nullable(),
});

const wrapHeader = z.strictObject({
  playerUuid: uuid,
  endpoint: endpointId,
  session: fingerprint,
  sequence,
});
const manifestEntry = wrapHeader.extend({ digest: fingerprint });
export type ManifestEntry = z.infer<typeof manifestEntry>;
export const messageEvent = z.strictObject({
  type: z.literal('privateMessage'),
  requestId: uuid,
  targetUuid: uuid,
  sender: endpoint,
  targetName: name,
  signature: proof,
  body: z
    .string()
    .min(39)
    .max(1403)
    .regex(/^[A-Za-z0-9_-]+$/),
  wrap: base64(48),
  manifest: z.array(manifestEntry).min(1).max(7),
  order: z.uuidv7(),
  createdAt: z.int().nonnegative(),
});
export type PrivateMessage = z.infer<typeof messageEvent>;
export interface PrivatePacket {
  type: 'privateSend';
  requestId: string;
  targetUuid: string;
  senderEndpoint: string;
  senderName: string;
  targetName: string;
  signature: string;
  body: string;
  wraps: (z.infer<typeof wrapHeader> & { wrap: string })[];
}
export type PrivateRequest =
  | PrivatePacket
  | { type: 'privateRegister'; endpoint: string; device: string }
  | { type: 'privateUnregister'; endpoint: string }
  | { type: 'privateSignal'; targetUuid: string; endpoint: string; signal: Signal }
  | { type: 'privateEndpoints'; requestId: string; targetUuid: string }
  | {
      type: 'privateGamePrepare';
      requestId: string;
      targetUuid: string;
      sessions: ChatGameSessions;
    }
  | {
      type: 'privateGameSend';
      requestId: string;
      targetUuid: string;
      sessions: ChatGameSessions;
      sealed: string;
    };

export const utf8 = new TextEncoder();
export const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export function decode(value: string) {
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
    c.charCodeAt(0),
  );
  if (encode(bytes) !== value) throw new Error('invalid_endpoint');
  return bytes;
}
export const hash = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await crypto.subtle.digest('SHA-384', bytes));
export const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
export const ownerBytes = (value: string) =>
  Uint8Array.from(uuid.parse(value).replaceAll('-', '').match(/../g)!, (s) =>
    Number.parseInt(s, 16),
  );
export function integer(value: number) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value));
  return bytes;
}
export function fields(label: string, ...values: Uint8Array[]) {
  const input = [utf8.encode('MIK private v2 ' + label), ...values];
  const output = new Uint8Array(input.reduce((size, item) => size + item.length + 4, 0));
  const view = new DataView(output.buffer);
  let offset = 0;
  for (const item of input) {
    view.setUint32(offset, item.length);
    output.set(item, offset + 4);
    offset += 4 + item.length;
  }
  return output;
}
export function compareBytes(a: Uint8Array, b: Uint8Array) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}
export function compareEndpoint(a: PeerEndpoint, b: PeerEndpoint) {
  return (
    (a.playerUuid < b.playerUuid ? -1 : a.playerUuid > b.playerUuid ? 1 : 0) ||
    compareBytes(decode(a.device), decode(b.device)) ||
    compareBytes(decode(a.endpoint), decode(b.endpoint))
  );
}
export async function aes(
  op: 'encrypt' | 'decrypt',
  raw: Uint8Array<ArrayBuffer>,
  iv: Uint8Array<ArrayBuffer>,
  value: Uint8Array<ArrayBuffer>,
  additionalData?: Uint8Array<ArrayBuffer>,
) {
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [op]);
  const algorithm: AesGcmParams = { name: 'AES-GCM', iv, tagLength: 128 };
  if (additionalData !== undefined) algorithm.additionalData = additionalData;
  return new Uint8Array(await crypto.subtle[op](algorithm, key, value));
}
export async function hmacKey(raw: Uint8Array<ArrayBuffer>, usages: ('sign' | 'verify')[]) {
  try {
    return await crypto.subtle.importKey(
      'raw',
      raw,
      { name: 'HMAC', hash: 'SHA-384' },
      false,
      usages,
    );
  } finally {
    raw.fill(0);
  }
}
export async function signMac(key: CryptoKey, value: Uint8Array<ArrayBuffer>) {
  return encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, value)));
}
export function verifyMac(key: CryptoKey, mac: string, value: Uint8Array<ArrayBuffer>) {
  return crypto.subtle.verify('HMAC', key, decode(mac), value);
}
export async function sealGameCopy(encodedKey: string, value: string) {
  const raw = decode(base64(32).parse(encodedKey));
  const plaintext = utf8.encode(value);
  try {
    const iv = random(12);
    return encode(join(iv, await aes('encrypt', raw, iv, plaintext)));
  } finally {
    raw.fill(0);
    plaintext.fill(0);
  }
}
