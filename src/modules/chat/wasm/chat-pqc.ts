import { CHAT_SIGNING_KEY_BYTES } from '../lib/connection/chat-opening';

export const KEM_PUBLIC_BYTES = 1568;
export const SIGNATURE_BYTES = 4627;
const SECRET_BYTES = 32;
const DIGEST_BYTES = 48;
const UUID_BYTES = 36;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const utf8 = new TextEncoder();

type ChatPqcExports = WebAssembly.Exports & {
  memory: WebAssembly.Memory;
  frame_ptr(): number;
  frame_len(): number;
  stack_low(): number;
  stack_high(): number;
  encapsulate(): number;
  verify_finished(): number;
  endpoint_active(): number;
  endpoint_open(): number;
  endpoint_close(): void;
  endpoint_sign(): number;
  endpoint_issue(after: number, until: bigint): number;
  endpoint_retire(generation: number): void;
  endpoint_decap(generation: number, now: bigint): number;
  endpoint_verify(): number;
  verify_prekey(generation: number, until: bigint): number;
};

function memoryOf(instance: WebAssembly.Instance) {
  const wasm = instance.exports as ChatPqcExports;
  const memory = wasm.memory.buffer;
  const frame = new Uint8Array(memory, wasm.frame_ptr(), wasm.frame_len());
  const stack = new Uint8Array(memory, wasm.stack_low(), wasm.stack_high() - wasm.stack_low());
  return { wasm, frame, stack };
}
type Runtime = ReturnType<typeof memoryOf>;

// No asynchronous work may retain the shared frame. Copy the public result or HPKE secret first.
function withSecrets<T>(runtime: Runtime, start: number, end: number, run: () => T): T {
  try {
    return run();
  } finally {
    runtime.frame.fill(0, start, end);
    runtime.stack.fill(0);
  }
}

/** Private-key handle for the HPKE KEM adapter. The Rust endpoint owns the key material. */
export class ChatPrekey implements CryptoKey {
  readonly type = 'private';
  readonly extractable = false;
  readonly algorithm = { name: 'ML-KEM-1024' };
  readonly usages: KeyUsage[] = ['deriveBits'];

  constructor(
    readonly decapsulate: (enc: Uint8Array) => ArrayBuffer,
    readonly retire: () => void,
  ) {}
}

function prekeyHandle(runtime: Runtime, generation: number, isClosed: () => boolean) {
  const { wasm, frame } = runtime;
  return new ChatPrekey(
    (enc) => {
      if (isClosed()) throw new Error('private_endpoint_closed');
      if (enc.length !== KEM_PUBLIC_BYTES) throw new Error('invalid_endpoint');
      return withSecrets(runtime, 0, SECRET_BYTES, () => {
        frame.set(enc);
        if (!wasm.endpoint_decap(generation, BigInt(Date.now())))
          throw new Error('private_key_unavailable');
        return frame.slice(0, SECRET_BYTES).buffer;
      });
    },
    () => {
      if (!isClosed()) wasm.endpoint_retire(generation);
    },
  );
}

function openEndpoint(runtime: Runtime, owner: string) {
  if (!uuid.test(owner)) throw new Error('invalid_endpoint');
  const { wasm, frame } = runtime;
  let closed = false;
  const requireOpen = () => {
    if (closed) throw new Error('private_endpoint_closed');
  };

  const keys = withSecrets(runtime, 0, UUID_BYTES + SECRET_BYTES, () => {
    utf8.encodeInto(owner, frame);
    crypto.getRandomValues(frame.subarray(UUID_BYTES, UUID_BYTES + SECRET_BYTES));
    if (!wasm.endpoint_open()) throw new Error('invalid_endpoint');
    try {
      return {
        publicKey: frame.slice(0, CHAT_SIGNING_KEY_BYTES),
        fingerprint: frame.slice(CHAT_SIGNING_KEY_BYTES, CHAT_SIGNING_KEY_BYTES + DIGEST_BYTES),
      };
    } catch (error) {
      wasm.endpoint_close();
      throw error;
    }
  });
  return {
    ...keys,
    sign(digest: Uint8Array) {
      requireOpen();
      if (digest.length !== DIGEST_BYTES) throw new Error('invalid_endpoint');
      return withSecrets(runtime, 0, DIGEST_BYTES, () => {
        frame.set(digest);
        if (!wasm.endpoint_sign()) throw new Error('private_endpoint_closed');
        return frame.slice(0, SIGNATURE_BYTES);
      });
    },
    issue(after: number, until: number) {
      requireOpen();
      if (
        !Number.isSafeInteger(after) || after < 0 || after >= 0xffffffff ||
        !Number.isSafeInteger(until) || until <= 0
      ) throw new Error('invalid_endpoint');
      return withSecrets(runtime, 0, 64, () => {
        crypto.getRandomValues(frame.subarray(0, 64));
        const generation = wasm.endpoint_issue(after, BigInt(until)) >>> 0;
        if (!generation) throw new Error('private_prekey_exhausted');
        try {
          const end = KEM_PUBLIC_BYTES + SIGNATURE_BYTES;
          return {
            generation,
            privateKey: prekeyHandle(runtime, generation, () => closed),
            publicKey: frame.slice(0, KEM_PUBLIC_BYTES),
            signature: frame.slice(KEM_PUBLIC_BYTES, end),
            id: frame.slice(end, end + DIGEST_BYTES),
          };
        } catch (error) {
          wasm.endpoint_retire(generation);
          throw error;
        }
      });
    },
    close() {
      if (closed) return;
      closed = true;
      withSecrets(runtime, 0, frame.length, () => wasm.endpoint_close());
    },
  };
}
export type ChatEndpoint = ReturnType<typeof openEndpoint>;

async function instantiateChatPqc() {
  const response = await fetch(new URL('./chat-pqc.wasm', import.meta.url), {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
  });
  if (!response.ok) throw new Error('chat_wasm_unavailable');
  const { instance, module } = await WebAssembly.instantiateStreaming(response);
  const shared = memoryOf(instance);
  const { wasm, frame } = shared;
  const secret = frame.subarray(KEM_PUBLIC_BYTES, KEM_PUBLIC_BYTES + SECRET_BYTES);

  return {
    openEndpoint(owner: string) {
      // Concurrent endpoints need disjoint key slots. The normal single socket reuses the loaded instance.
      const runtime = wasm.endpoint_active() ? memoryOf(new WebAssembly.Instance(module)) : shared;
      return openEndpoint(runtime, owner);
    },
    verifyPrekey(
      owner: string,
      signingKey: Uint8Array,
      kem: Uint8Array,
      signature: Uint8Array,
      generation: number,
      until: number,
    ) {
      if (
        !uuid.test(owner) || signingKey.length !== CHAT_SIGNING_KEY_BYTES ||
        kem.length !== KEM_PUBLIC_BYTES || signature.length !== SIGNATURE_BYTES ||
        !Number.isInteger(generation) || generation <= 0 || generation > 0xffffffff ||
        !Number.isSafeInteger(until) || until <= 0
      ) throw new Error('invalid_endpoint');
      utf8.encodeInto(owner, frame);
      frame.set(signingKey, UUID_BYTES);
      frame.set(kem, UUID_BYTES + CHAT_SIGNING_KEY_BYTES);
      frame.set(signature, UUID_BYTES + CHAT_SIGNING_KEY_BYTES + KEM_PUBLIC_BYTES);
      if (!wasm.verify_prekey(generation, BigInt(until))) throw new Error('private_key_unverified');
      return {
        fingerprint: frame.slice(0, DIGEST_BYTES),
        keyId: frame.slice(DIGEST_BYTES, 2 * DIGEST_BYTES),
      };
    },
    verifyPrivate(key: Uint8Array, signature: Uint8Array, digest: Uint8Array) {
      if (
        key.length !== CHAT_SIGNING_KEY_BYTES ||
        signature.length !== SIGNATURE_BYTES ||
        digest.length !== DIGEST_BYTES
      ) return false;
      frame.set(key);
      frame.set(signature, key.length);
      frame.set(digest, key.length + signature.length);
      return wasm.endpoint_verify() === 1;
    },
    encapsulate(publicKey: Uint8Array) {
      if (publicKey.length !== KEM_PUBLIC_BYTES) throw new Error('invalid_chat_hello');
      return withSecrets(shared, KEM_PUBLIC_BYTES, KEM_PUBLIC_BYTES + SECRET_BYTES, () => {
        frame.set(publicKey);
        crypto.getRandomValues(secret);
        if (!wasm.encapsulate()) throw new Error('invalid_chat_hello');
        return {
          enc: frame.slice(0, KEM_PUBLIC_BYTES).buffer,
          sharedSecret: secret.slice().buffer,
        };
      });
    },
    verifyFinished(publicKey: Uint8Array, signature: Uint8Array, message: Uint8Array) {
      if (
        publicKey.length !== CHAT_SIGNING_KEY_BYTES ||
        signature.length !== SIGNATURE_BYTES ||
        publicKey.length + signature.length + message.length !== frame.length
      ) return false;
      frame.set(publicKey);
      frame.set(signature, publicKey.length);
      frame.set(message, publicKey.length + signature.length);
      return wasm.verify_finished() === 1;
    },
  };
}

export type ChatPqc = Awaited<ReturnType<typeof instantiateChatPqc>>;
let loading: Promise<ChatPqc> | undefined;

export function loadChatPqc(): Promise<ChatPqc> {
  return (loading ??= instantiateChatPqc().catch((error: unknown) => {
    loading = undefined;
    throw error;
  }));
}
