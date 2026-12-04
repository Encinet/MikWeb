import { XCryptoKey } from '@hpke/common';
import {
  Aes256Gcm, CipherSuite, HkdfSha384, KemId, type KemInterface, NotSupportedError,
} from '@hpke/core';

import { CHAT_PROTOCOL_VERSION, CHAT_TRANSPORT_URL } from '@/shared/config/service-config';
import { type ChatPqc, ChatPrekey, KEM_PUBLIC_BYTES, SIGNATURE_BYTES } from '../../wasm/chat-pqc';
import { CHAT_TAG_BYTES } from './chat-opening';

const text = new TextEncoder();

async function unsupported(): Promise<never> {
  throw new NotSupportedError('Unsupported chat KEM operation');
}

// One HPKE operation owns its raw KEM secret until the library finishes key setup.
async function withChatKem<T>(pqc: ChatPqc, run: (suite: CipherSuite) => Promise<T>) {
  let secret: ArrayBuffer | undefined;
  const kem: KemInterface = {
    id: KemId.MlKem1024,
    publicKeySize: KEM_PUBLIC_BYTES,
    encSize: KEM_PUBLIC_BYTES,
    secretSize: 32,
    privateKeySize: 64,
    async encap({ recipientPublicKey }) {
      if (!(recipientPublicKey instanceof XCryptoKey)) throw new Error('invalid_chat_key');
      const result = pqc.encapsulate(recipientPublicKey.key);
      secret = result.sharedSecret;
      return result;
    },
    async decap({ recipientKey, enc }) {
      if (!(recipientKey instanceof ChatPrekey)) throw new Error('invalid_chat_key');
      const ciphertext = ArrayBuffer.isView(enc)
        ? new Uint8Array(enc.buffer, enc.byteOffset, enc.byteLength)
        : new Uint8Array(enc);
      secret = recipientKey.decapsulate(ciphertext);
      return secret;
    },
    generateKeyPair: unsupported,
    deriveKeyPair: unsupported,
    importKey: unsupported,
    serializePublicKey: unsupported,
    deserializePublicKey: unsupported,
    serializePrivateKey: unsupported,
    deserializePrivateKey: unsupported,
  };
  const suite = new CipherSuite({ kem, kdf: new HkdfSha384(), aead: new Aes256Gcm() });
  try {
    return await run(suite);
  } finally {
    if (secret) new Uint8Array(secret).fill(0);
  }
}

export function createChatSender(pqc: ChatPqc, publicKey: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>) {
  const recipientPublicKey = new XCryptoKey('ML-KEM-1024', publicKey, 'public');
  return withChatKem(pqc, suite => suite.createSenderContext({recipientPublicKey, info}));
}

export function createChatRecipient(
  pqc: ChatPqc, recipientKey: ChatPrekey, enc: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>,
) {
  return withChatKem(pqc, (suite) => suite.createRecipientContext({ recipientKey, enc, info }));
}

export function join(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export async function beginChatKeys(
  pqc: ChatPqc,
  hello: ArrayBuffer,
  opening: Uint8Array<ArrayBuffer>,
  identity: Uint8Array<ArrayBuffer>,
  deflate: boolean,
  signal: AbortSignal,
) {
  if (hello.byteLength !== KEM_PUBLIC_BYTES) throw new Error('invalid_chat_hello');
  const publicKey = new Uint8Array(hello);
  const domain = ['MIK Web Chat', CHAT_PROTOCOL_VERSION, new URL(CHAT_TRANSPORT_URL).pathname, location.origin, ''].join('\0');
  const info = new Uint8Array(await crypto.subtle.digest('SHA-384', join(text.encode(domain), opening, identity, publicKey)));
  signal.throwIfAborted();
  const outgoing = await createChatSender(pqc, publicKey, info);
  // Before pin verification only the public decompression capability may be sealed.
  const enc = new Uint8Array(outgoing.enc);
  const proof = join(enc, new Uint8Array(await outgoing.seal(Uint8Array.of(Number(deflate)))));
  const exportBytes = (label: string, size: number) =>
    outgoing.export(join(text.encode(label + '\0'), enc), size);
  signal.throwIfAborted();
  return {
    reply: proof,
    async finish(data: ArrayBuffer) {
      if (data.byteLength !== SIGNATURE_BYTES + 32 + CHAT_TAG_BYTES) throw new Error('invalid_chat_confirmation');
      const signature = new Uint8Array(data, 0, SIGNATURE_BYTES);
      const encryptedId = data.slice(SIGNATURE_BYTES);
      const finished = join(text.encode('MIK Web Chat server finished\0'), info, proof, new Uint8Array(encryptedId));
      if (!pqc.verifyFinished(identity, signature, finished)) throw new Error('invalid_chat_signature');
      const rawKey = new Uint8Array(await exportBytes('response key', 32));
      let key: CryptoKey;
      try {
        key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
      } finally {
        rawKey.fill(0);
      }
      const baseNonce = new Uint8Array(await exportBytes('response nonce', 12));
      let sequence = 0;
      // RFC 9180 §§5.2 and 9.8. Reads are serialized and the first failure closes the connection.
      const incoming = {
        open(ciphertext: ArrayBuffer) {
          if (sequence > 0xffffffff) throw new Error('chat_key_exhausted');
          const iv = baseNonce.slice();
          const tail = new DataView(iv.buffer);
          tail.setUint32(8, tail.getUint32(8) ^ sequence++);
          return crypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, ciphertext);
        },
      };
      const id = new Uint8Array(await incoming.open(encryptedId));
      const binding = new Uint8Array(await exportBytes('account binding', 48));
      try {
        signal.throwIfAborted();
        return { incoming, outgoing, channelBinding: encode(binding), connectionId: encode(id) };
      } finally {
        binding.fill(0);
        id.fill(0);
      }
    },
  };
}
