import { z } from 'zod';

import type { PrivateSendStep } from '../../model/chat-delivery';
import type { ChatGameSessions } from '../../model/chat-destination';
import { isValidChatInput } from '../../model/chat-protocol';
import {
  type ChatEndpoint,
  type ChatPqc,
  type ChatPrekey,
  KEM_PUBLIC_BYTES,
  loadChatPqc,
  SIGNATURE_BYTES,
} from '../../wasm/chat-pqc';
import { createChatRecipient, createChatSender, encode, join } from './chat-keys';
import { CHAT_SIGNING_KEY_BYTES } from './chat-opening';

const utf8 = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const b64 = (size: number) =>
  z
    .string()
    .length(Math.ceil((size * 4) / 3))
    .regex(/^[A-Za-z0-9_-]+$/);
const uuid = z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
const endpoint = z.strictObject({
  playerUuid: uuid,
  playerName: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[^\u0000-\u001f\u007f-\u009f]+$/u),
  key: b64(CHAT_SIGNING_KEY_BYTES),
});
const prekeySchema = z.strictObject({
  generation: z.number().int().positive().max(0xffffffff),
  key: b64(KEM_PUBLIC_BYTES),
  until: z.number().int().positive(),
  signature: b64(SIGNATURE_BYTES),
});
type Prekey = z.infer<typeof prekeySchema>;
const member = endpoint.extend({ prekey: prekeySchema });
export const privateDirectory = z.object({
  type: z.literal('privateEndpoints'),
  requestId: uuid,
  targetUuid: uuid,
  endpoints: z.array(member).min(2).max(8),
});
const manifestEntry = z.strictObject({ fingerprint: b64(48), keyId: b64(48), digest: b64(48) });
type Envelope = z.infer<typeof manifestEntry>;
export const privateDelivery = z.object({
  type: z.literal('privateMessage'),
  requestId: uuid,
  targetUuid: uuid,
  signature: b64(SIGNATURE_BYTES),
  body: z
    .string()
    .min(39)
    .max(1403)
    .regex(/^[a-zA-Z0-9_-]+$/),
  wrap: b64(1616),
  manifest: z.array(manifestEntry).min(2).max(8),
  sender: endpoint,
  targetName: z.string().min(1).max(64),
  order: z.uuidv7(),
  createdAt: z.number().int().nonnegative(),
});
export interface PrivatePacket {
  type: 'privateSend';
  requestId: string;
  targetUuid: string;
  signature: string;
  body: string;
  wraps: { fingerprint: string; keyId: string; wrap: string }[];
}
export type PrivateRequest =
  | PrivatePacket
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
    }
  | { type: 'privateRegister'; key: string; prekey: Prekey }
  | { type: 'privatePrekey'; prekey: Prekey }
  | { type: 'privateEndpoints'; requestId: string; targetUuid: string };
const decode = (value: string) =>
  Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const hash = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await crypto.subtle.digest('SHA-384', bytes));
const context = (...fields: string[]) => utf8.encode(fields.join('\0') + '\0');
const prekeyLifetime = 120_000;

export async function sealGameCopy(encodedKey: string, text: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(encodedKey)) throw new Error('invalid_game_key');
  const raw = decode(encodedKey);
  const plaintext = utf8.encode(text);
  try {
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
    return encode(join(iv, new Uint8Array(body)));
  } finally {
    raw.fill(0);
    plaintext.fill(0);
  }
}

function wrapContext(fingerprint: string, keyId: string, bodyDigest: Uint8Array<ArrayBuffer>) {
  return join(context('MIK private content key v1', fingerprint, keyId), bodyDigest);
}
function signatureDigest(bodyDigest: Uint8Array<ArrayBuffer>, entries: Envelope[]) {
  const sorted = [...entries].sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : 1));
  if (new Set(sorted.map((e) => e.fingerprint)).size !== sorted.length)
    throw new Error('invalid_endpoint');
  return hash(
    join(
      context(
        'MIK private signed envelopes v1',
        ...sorted.flatMap((e) => [e.fingerprint, e.keyId, e.digest]),
      ),
      bodyDigest,
    ),
  );
}

export class PrivateIdentity {
  private readonly endpoint: ChatEndpoint;
  private readonly lifetime = new AbortController();
  private current?: {
    privateKey: ChatPrekey;
    id: string;
    value: Prekey;
    timer: ReturnType<typeof setTimeout>;
  };
  readonly publicKey: Uint8Array<ArrayBuffer>;
  readonly fingerprint: string;

  private constructor(
    private pqc: ChatPqc,
    readonly owner: string,
  ) {
    this.endpoint = pqc.openEndpoint(owner);
    this.publicKey = this.endpoint.publicKey;
    this.fingerprint = encode(this.endpoint.fingerprint);
  }
  static async open(owner: string) {
    return new PrivateIdentity(await loadChatPqc(), owner);
  }
  close() {
    this.lifetime.abort();
    this.clearPrekey();
    this.endpoint.close();
  }
  private clearPrekey() {
    if (this.current) {
      clearTimeout(this.current.timer);
      this.current.privateKey.retire();
      this.current = undefined;
    }
  }
  registration() {
    return { type: 'privateRegister' as const, key: encode(this.publicKey) };
  }

  retirePrekey(id: string | undefined) {
    if (this.current && this.current.id === id) this.clearPrekey();
  }

  prekey(after = 0, renew?: () => void): Prekey {
    this.lifetime.signal.throwIfAborted();
    const now = Date.now();
    if (this.current && this.current.value.generation > after && this.current.value.until > now)
      return this.current.value;
    this.clearPrekey();
    const until = now + prekeyLifetime;
    const { generation, publicKey, privateKey, signature, id } = this.endpoint.issue(after, until);
    try {
      const value = { generation, key: encode(publicKey), until, signature: encode(signature) };
      this.current = {
        id: encode(id),
        privateKey,
        value,
        timer: setTimeout(() => {
          if (this.current?.privateKey !== privateKey) return;
          this.clearPrekey();
          renew?.();
        }, Math.max(0, until - Date.now())),
      };
      return value;
    } catch (error) {
      privateKey.retire();
      throw error;
    }
  }

  private verifyPrekey(peer: z.infer<typeof member>) {
    const now = Date.now();
    const offer = peer.prekey;
    if (offer.until <= now || offer.until > now + prekeyLifetime + 10_000)
      throw new Error('private_key_unverified');
    const key = decode(offer.key);
    const verified = this.pqc.verifyPrekey(
      peer.playerUuid,
      decode(peer.key),
      key,
      decode(offer.signature),
      offer.generation,
      offer.until,
    );
    return { fingerprint: encode(verified.fingerprint), key, keyId: encode(verified.keyId) };
  }

  async seal(
    requestId: string,
    targetUuid: string,
    targetName: string,
    text: string,
    endpoints: z.infer<typeof member>[],
    report?: (step: PrivateSendStep) => void,
  ): Promise<PrivatePacket> {
    const publicKey = encode(this.publicKey);
    const sender = endpoints.find((e) => e.playerUuid === this.owner && e.key === publicKey);
    if (
      !isValidChatInput(text) ||
      !sender ||
      targetUuid === this.owner ||
      endpoints.some(
        (e) => e.playerName !== (e.playerUuid === this.owner ? sender.playerName : targetName),
      ) ||
      !endpoints.some((e) => e.playerUuid === targetUuid) ||
      endpoints.some((e) => e.playerUuid !== this.owner && e.playerUuid !== targetUuid)
    )
      throw new Error('private_key_unverified');
    this.lifetime.signal.throwIfAborted();
    report?.({ stage: 'verifyPrekeys' });
    const recipients = endpoints.map((e) => this.verifyPrekey(e));
    const binding = context(
      'MIK private message v1',
      this.owner,
      sender.playerName,
      targetUuid,
      targetName,
      requestId,
      this.fingerprint,
    );
    report?.({ stage: 'encryptBody' });
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const plaintext = utf8.encode(text);
    try {
      const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const body = join(
        iv,
        new Uint8Array(
          await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv, additionalData: binding },
            key,
            plaintext,
          ),
        ),
      );
      const bodyDigest = await hash(join(binding, body));
      report?.({ stage: 'wrapKeys' });
      const results = await Promise.allSettled(
        recipients.map(async ({ fingerprint, key: kem, keyId }) => {
          const box = await createChatSender(
            this.pqc,
            kem,
            wrapContext(fingerprint, keyId, bodyDigest),
          );
          const bytes = join(new Uint8Array(box.enc), new Uint8Array(await box.seal(raw.buffer)));
          return {
            packet: { fingerprint, keyId, wrap: encode(bytes) },
            entry: { fingerprint, keyId, digest: encode(await hash(bytes)) },
          };
        }),
      );
      raw.fill(0);
      const wrapped = results.map((result) => {
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      });
      const digest = await signatureDigest(
        bodyDigest,
        wrapped.map((w) => w.entry),
      );
      this.lifetime.signal.throwIfAborted();
      report?.({ stage: 'signEnvelope' });
      return {
        type: 'privateSend',
        requestId,
        targetUuid,
        wraps: wrapped.map((w) => w.packet),
        body: encode(body),
        signature: encode(this.endpoint.sign(digest)),
      };
    } finally {
      raw.fill(0);
      plaintext.fill(0);
    }
  }

  async read(event: z.infer<typeof privateDelivery>) {
    const sender = event.sender.playerUuid;
    if (sender === event.targetUuid || (this.owner !== sender && this.owner !== event.targetUuid))
      throw new Error('invalid_endpoint');
    this.lifetime.signal.throwIfAborted();
    const signingKey = decode(event.sender.key);
    const senderFingerprint = encode(await hash(signingKey));
    const own = this.fingerprint;
    const envelope = event.manifest.find((item) => item.fingerprint === own);
    const box = decode(event.wrap);
    if (!envelope || envelope.digest !== encode(await hash(box)))
      throw new Error('private_key_unverified');
    const binding = context(
      'MIK private message v1',
      sender,
      event.sender.playerName,
      event.targetUuid,
      event.targetName,
      event.requestId,
      senderFingerprint,
    );
    const body = decode(event.body);
    const bodyDigest = await hash(join(binding, body));
    const digest = await signatureDigest(bodyDigest, event.manifest);
    if (!this.pqc.verifyPrivate(signingKey, decode(event.signature), digest))
      throw new Error('private_key_unverified');
    const current = this.current;
    if (!current || current.id !== envelope.keyId) throw new Error('private_key_unverified');
    if (current.value.until <= Date.now()) {
      this.clearPrekey();
      throw new Error('private_key_unverified');
    }
    this.current = undefined;
    clearTimeout(current.timer);
    let raw: Uint8Array<ArrayBuffer>;
    try {
      const recipient = await createChatRecipient(
        this.pqc,
        current.privateKey,
        box.subarray(0, KEM_PUBLIC_BYTES),
        wrapContext(own, envelope.keyId, bodyDigest),
      );
      raw = new Uint8Array(await recipient.open(box.subarray(KEM_PUBLIC_BYTES)));
    } finally {
      current.privateKey.retire();
    }
    try {
      const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
      const clear = new Uint8Array(
        await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: body.subarray(0, 12), additionalData: binding },
          key,
          body.subarray(12),
        ),
      );
      try {
        const text = decoder.decode(clear);
        if (!isValidChatInput(text)) throw new Error('invalid_message');
        this.lifetime.signal.throwIfAborted();
        return {
          type: 'message',
          message: {
            id: 'private:' + sender + ':' + event.requestId,
            kind: 'user',
            channel: 'private',
            source: { kind: 'web' },
            encrypted: true,
            content: [{ text }],
            requestId: sender === this.owner ? event.requestId : undefined,
            targetUuid: event.targetUuid,
            targetName: event.targetName,
            sender: { playerUuid: sender, playerName: event.sender.playerName },
            order: event.order,
            createdAt: event.createdAt,
          },
        };
      } finally {
        clear.fill(0);
      }
    } finally {
      raw.fill(0);
    }
  }
}
