import { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from '@hpke/core';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

import { CHAT_PROTOCOL_VERSION, CHAT_TRANSPORT_URL } from '@/shared/config/service-config';

const text = new TextEncoder();
const connectionIdDecoder = new TextDecoder('utf-8', { fatal: true });
const suite = new CipherSuite({
  kem: new DhkemP256HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
});
const P256_PUBLIC_KEY_BYTES = 65;
const CONNECTION_ID_BYTES = 32;
export const CHAT_SIGNING_KEY_BYTES = P256_PUBLIC_KEY_BYTES + 1952;
export const CHAT_TAG_BYTES = 16;

function encode(bytes: Uint8Array<ArrayBuffer>): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function decode(value: unknown, size: number): Uint8Array<ArrayBuffer> {
  if (
    typeof value !== 'string' ||
    value.length !== Math.ceil((size * 8) / 6) ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  )
    throw new Error('invalid_chat_key');
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
    c.charCodeAt(0),
  );
  if (bytes.length !== size || encode(bytes) !== value) throw new Error('invalid_chat_key');
  return bytes;
}

export function chatIdentity(value: string) {
  return decode(value, CHAT_SIGNING_KEY_BYTES);
}

export async function beginChatKeys(
  hello: Record<string, unknown>,
  identity: Uint8Array<ArrayBuffer>,
  deflate: boolean,
  signal: AbortSignal,
) {
  const { type, serverKey, mlKemKey, p256Signature, mlDsaSignature, ...extra } = hello;
  if (type !== 'hello' || Object.keys(extra).length !== 0) throw new Error('invalid_hello');
  const raw = decode(serverKey, P256_PUBLIC_KEY_BYTES);
  const encapsulationKey = decode(mlKemKey, 1184);
  const p256Proof = decode(p256Signature, 64);
  const mlDsaProof = decode(mlDsaSignature, 3309);
  const context = [
    CHAT_PROTOCOL_VERSION,
    new URL(CHAT_TRANSPORT_URL).pathname,
    location.origin,
    serverKey,
    mlKemKey,
  ].join('\0');
  const transcript = text.encode(context);
  const p256Verifier = await crypto.subtle.importKey(
    'raw',
    identity.subarray(0, P256_PUBLIC_KEY_BYTES),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  if (
    !(await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      p256Verifier,
      p256Proof,
      transcript,
    )) ||
    !ml_dsa65.verify(mlDsaProof, transcript, identity.subarray(P256_PUBLIC_KEY_BYTES))
  )
    throw new Error('invalid_chat_signature');
  signal.throwIfAborted();

  const server = await suite.kem.deserializePublicKey(raw);
  const client = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ]);
  const publicKey = new Uint8Array(await suite.kem.serializePublicKey(client.publicKey));
  signal.throwIfAborted();
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(encapsulationKey);
  const psk = { key: sharedSecret, id: cipherText };
  const clearSecret = () => {
    sharedSecret.fill(0);
    signal.removeEventListener('abort', clearSecret);
  };
  signal.addEventListener('abort', clearSecret, { once: true });
  try {
    const outgoing = await suite.createSenderContext({
      recipientPublicKey: server,
      senderKey: client,
      info: text.encode(context + '\0client'),
      psk,
    });
    const proof = new Uint8Array(await outgoing.seal(Uint8Array.of(Number(deflate))));
    const proofOffset = 2 * P256_PUBLIC_KEY_BYTES + cipherText.length;
    const reply = new Uint8Array(proofOffset + proof.length);
    reply.set(publicKey);
    reply.set(new Uint8Array(outgoing.enc), P256_PUBLIC_KEY_BYTES);
    reply.set(cipherText, 2 * P256_PUBLIC_KEY_BYTES);
    reply.set(proof, proofOffset);
    signal.throwIfAborted();
    return {
      reply,
      outgoing,
      finish: async (data: ArrayBuffer) => {
        try {
          if (data.byteLength !== P256_PUBLIC_KEY_BYTES + CONNECTION_ID_BYTES + CHAT_TAG_BYTES)
            throw new Error('invalid_chat_encapsulation');
          const incoming = await suite.createRecipientContext({
            recipientKey: client,
            senderPublicKey: server,
            enc: data.slice(0, P256_PUBLIC_KEY_BYTES),
            info: text.encode(context + '\0server'),
            psk,
          });
          const clear = new Uint8Array(await incoming.open(data.slice(P256_PUBLIC_KEY_BYTES)));
          try {
            const connectionId = connectionIdDecoder.decode(clear);
            if (!/^[A-Za-z0-9_-]{32}$/.test(connectionId))
              throw new Error('invalid_chat_connection_id');
            return { incoming, connectionId, authorizationKey: encode(publicKey) };
          } finally {
            clear.fill(0);
          }
        } finally {
          clearSecret();
        }
      },
    };
  } catch (error) {
    clearSecret();
    throw error;
  }
}
