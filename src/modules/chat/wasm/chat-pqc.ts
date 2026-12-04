import { CHAT_SIGNING_KEY_BYTES } from '../lib/connection/chat-opening';

export const KEM_PUBLIC_BYTES = 1568;
export const SIGNATURE_BYTES = 4627;
const SECRET_BYTES = 32;
const DIGEST_BYTES = 48;
const STEP_BYTES = SECRET_BYTES + DIGEST_BYTES;

type ChatPqcExports = WebAssembly.Exports & {
  memory: WebAssembly.Memory;
  frame_ptr(): number;
  frame_len(): number;
  stack_low(): number;
  stack_high(): number;
  encapsulate(): number;
  verify_finished(): number;
  verify_digest(): number;
  signer_open(): number;
  signer_close(id: number): void;
  signer_sign(id: number): number;
  kem_generate(): number;
  kem_close(id: number): void;
  kem_decapsulate(id: number): number;
  chain_open(): number;
  chain_clone(id: number): number;
  chain_close(id: number): void;
  chain_step(id: number, length: number): number;
};

function bindChatPqc(instance: WebAssembly.Instance) {
  const wasm = instance.exports as ChatPqcExports;
  const memory = wasm.memory.buffer;
  const frame = new Uint8Array(memory, wasm.frame_ptr(), wasm.frame_len());
  const stack = new Uint8Array(memory, wasm.stack_low(), wasm.stack_high() - wasm.stack_low());
  const secret = frame.subarray(KEM_PUBLIC_BYTES, KEM_PUBLIC_BYTES + SECRET_BYTES);

  // Never retain a view of the scratch space across host calls.
  function withSecrets<T>(run: () => T): T {
    try {
      return run();
    } finally {
      frame.fill(0);
      stack.fill(0);
    }
  }

  function handle<T>(
    slot: number,
    release: (slot: number) => void,
    methods: (active: () => number, forget: () => void) => T,
  ) {
    if (!slot) throw new Error('private_crypto_capacity');
    const active = () => {
      if (!slot) throw new Error('private_endpoint_closed');
      return slot;
    };
    return {
      ...methods(active, () => {
        slot = 0;
      }),
      close() {
        if (!slot) return;
        withSecrets(() => release(slot));
        slot = 0;
      },
    };
  }

  function verify(key: Uint8Array, signature: Uint8Array, message: Uint8Array, finished: boolean) {
    if (
      key.length !== CHAT_SIGNING_KEY_BYTES ||
      signature.length !== SIGNATURE_BYTES ||
      message.length !== (finished ? frame.length - key.length - signature.length : DIGEST_BYTES)
    )
      return false;
    frame.set(key);
    frame.set(signature, key.length);
    frame.set(message, key.length + signature.length);
    return (finished ? wasm.verify_finished() : wasm.verify_digest()) === 1;
  }

  function makeChain(slot: number): ChatChain {
    return handle(slot, wasm.chain_close, (active) => ({
      clone: () => withSecrets(() => makeChain(wasm.chain_clone(active()))),
      step(context: Uint8Array) {
        return withSecrets(() => {
          frame.set(context, STEP_BYTES);
          if (!wasm.chain_step(active(), context.length))
            throw new Error('private_endpoint_closed');
          return {
            wrap: frame.slice(0, SECRET_BYTES),
            receipt: frame.slice(SECRET_BYTES, STEP_BYTES),
          };
        });
      },
    }));
  }

  return {
    openSigner(seed: Uint8Array) {
      if (seed.length !== SECRET_BYTES) throw new Error('invalid_endpoint');
      return withSecrets(() => {
        frame.set(seed);
        return handle(wasm.signer_open(), wasm.signer_close, (active) => ({
          publicKey: frame.slice(0, CHAT_SIGNING_KEY_BYTES),
          sign(digest: Uint8Array) {
            if (digest.length !== DIGEST_BYTES) throw new Error('invalid_endpoint');
            return withSecrets(() => {
              frame.set(digest);
              if (!wasm.signer_sign(active())) throw new Error('private_endpoint_closed');
              return frame.slice(0, SIGNATURE_BYTES);
            });
          },
        }));
      });
    },
    openKem() {
      return withSecrets(() => {
        crypto.getRandomValues(frame.subarray(0, 64));
        return handle(wasm.kem_generate(), wasm.kem_close, (active, consumed) => ({
          publicKey: frame.slice(0, KEM_PUBLIC_BYTES),
          decapsulate(ciphertext: Uint8Array) {
            if (ciphertext.length !== KEM_PUBLIC_BYTES) throw new Error('invalid_endpoint');
            return withSecrets(() => {
              frame.set(ciphertext);
              if (!wasm.kem_decapsulate(active())) throw new Error('private_endpoint_closed');
              consumed();
              return frame.slice(0, SECRET_BYTES);
            });
          },
        }));
      });
    },
    openChain(key: Uint8Array) {
      if (key.length !== DIGEST_BYTES) throw new Error('invalid_endpoint');
      return withSecrets(() => {
        frame.set(key);
        return makeChain(wasm.chain_open());
      });
    },
    encapsulate(publicKey: Uint8Array) {
      if (publicKey.length !== KEM_PUBLIC_BYTES) throw new Error('invalid_chat_hello');
      return withSecrets(() => {
        frame.set(publicKey);
        crypto.getRandomValues(secret);
        if (!wasm.encapsulate()) throw new Error('invalid_chat_hello');
        return {
          enc: frame.slice(0, KEM_PUBLIC_BYTES).buffer,
          sharedSecret: secret.slice().buffer,
        };
      });
    },
    verifyDigest: (key: Uint8Array, signature: Uint8Array, digest: Uint8Array) =>
      verify(key, signature, digest, false),
    verifyFinished: (key: Uint8Array, signature: Uint8Array, message: Uint8Array) =>
      verify(key, signature, message, true),
  };
}

export interface ChatChain {
  readonly clone: () => ChatChain;
  readonly step: (context: Uint8Array) => {
    wrap: Uint8Array<ArrayBuffer>;
    receipt: Uint8Array<ArrayBuffer>;
  };
  readonly close: () => void;
}

async function instantiateChatPqc() {
  const response = await fetch(new URL('./chat-pqc.wasm', import.meta.url), {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
  });
  if (!response.ok) throw new Error('chat_wasm_unavailable');
  const { instance } = await WebAssembly.instantiateStreaming(response);
  return bindChatPqc(instance);
}

export type ChatPqc = Awaited<ReturnType<typeof instantiateChatPqc>>;
export type ChatSigner = ReturnType<ChatPqc['openSigner']>;
export type ChatKem = ReturnType<ChatPqc['openKem']>;
let loading: Promise<ChatPqc> | undefined;

export function loadChatPqc(): Promise<ChatPqc> {
  return (loading ??= instantiateChatPqc().catch((error: unknown) => {
    loading = undefined;
    throw error;
  }));
}
