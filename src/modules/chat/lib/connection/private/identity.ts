import { z } from '@/shared/lib/zod';

import type { ChatPqc, ChatSigner } from '../../../wasm/chat-pqc';
import { encode } from '../chat-keys';
import {
  decode,
  fields,
  fingerprint,
  hash,
  integer,
  ownerBytes,
  proof,
  publicKey,
  random,
  uuid,
} from './format';
import { readIdentity, writeIdentity } from './identity-store';

const manifestSchema = z
  .strictObject({
    root: publicKey,
    version: z.int().positive(),
    devices: z.array(publicKey).max(8),
    signature: proof,
  })
  .refine(({ root, devices }) =>
    devices.every((key, i) => key !== root && (i === 0 || devices[i - 1] < key)),
  );
type Manifest = z.infer<typeof manifestSchema>;
export type IdentityQuery =
  | { type: 'privateIdentityRead'; owners: string[] }
  | { type: 'privateIdentityPublish'; manifest: Manifest; reset: boolean };
export type IdentityRequest = IdentityQuery & { requestId: string };

const response = z.strictObject({
  type: z.literal('privateIdentityRead'),
  requestId: uuid,
  entries: z.array(z.strictObject({ owner: uuid, manifest: manifestSchema.nullable() })).min(1).max(2),
});

export const privateIdentityEvent = 'mik-chat-private-identities';
type LocalIdentity = {
  device: Uint8Array<ArrayBuffer>;
  root?: Uint8Array<ArrayBuffer>;
  pendingRoot?: Uint8Array<ArrayBuffer>;
};
type Pin = { root: string; checked: boolean; version: number; digest: string };
export interface DeviceManifest {
  owner: string;
  manifest: Manifest;
  root: string;
  digest: string;
  devices: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
}
type PeerPin = 'unchecked' | 'verified' | 'changed';
export type LocalDevice = { signer: ChatSigner; fingerprint: string };
type PublicDevice = { key: string; fingerprint: string };

export type IdentityAction =
  | { type: 'devices' }
  | { type: 'contact'; owner: string; fingerprint?: string }
  | { type: 'approveDevice' | 'revokeDevice'; version: number; key: string }
  | { type: 'recoverRoot'; version: number };

export type IdentityView =
  | {
      type: 'devices';
      record: { root: string; version: number } | null;
      device: PublicDevice;
      approved: boolean;
      manage: boolean;
      devices: PublicDevice[];
    }
  | { type: 'contact'; own?: string; other?: string; pin?: PeerPin }
  | { type: 'updated' };

export type IdentityControls = {
  ready: boolean;
  request: (action: IdentityAction, signal?: AbortSignal) => Promise<IdentityView>;
};
export type IdentityRecoveryControls = {
  pending: boolean;
  revision: number;
  error?: string;
  reauthenticate: (version: number) => void;
};

function manifestHash(owner: string, manifest: Omit<Manifest, 'signature'>) {
  return hash(
    fields(
      'manifest',
      ownerBytes(owner),
      integer(manifest.version),
      decode(manifest.root),
      ...manifest.devices.map(decode),
    ),
  );
}
export const deviceFingerprint = async (key: Uint8Array<ArrayBuffer>) => encode(await hash(key));

function notify(owner: string) {
  const channel = new BroadcastChannel(privateIdentityEvent);
  channel.postMessage(owner);
  channel.close();
}

export class PrivateIdentities {
  constructor(
    readonly owner: string,
    private readonly pqc: ChatPqc,
    private readonly send: (query: IdentityQuery, signal?: AbortSignal) => Promise<unknown>,
  ) {}

  private get localId() {
    return 'device:' + this.owner;
  }
  private pinId(owner: string) {
    return 'pin:' + this.owner + ':' + owner;
  }

  private async local() {
    return (
      (await readIdentity<LocalIdentity>(this.localId)) ??
      (await writeIdentity<LocalIdentity>(this.localId, (old) => old ?? { device: random(32) }))
    );
  }

  private async withLocal<T>(use: (local: LocalIdentity) => Promise<T>) {
    const local = await this.local();
    try {
      return await use(local);
    } finally {
      local.device.fill(0);
      local.root?.fill(0);
      local.pendingRoot?.fill(0);
    }
  }

  async read(
    owners: readonly string[],
    signal?: AbortSignal,
  ): Promise<Map<string, DeviceManifest | null>> {
    const queries = [...new Set(owners)];
    const parsed = response.safeParse(await this.send({ type: 'privateIdentityRead', owners: queries }, signal));
    if (!parsed.success || parsed.data.entries.length !== queries.length)
      throw new Error('private_identity_invalid');
    const result = new Map<string, DeviceManifest | null>();
    for (const [index, { owner, manifest }] of parsed.data.entries.entries()) {
      if (owner !== queries[index]) throw new Error('private_identity_invalid');
      const rootKey = manifest && decode(manifest.root);
      if (!manifest || !rootKey) {
        result.set(owner, null);
        continue;
      }
      const digest = await manifestHash(owner, manifest);
      if (!this.pqc.verifyDigest(rootKey, decode(manifest.signature), digest))
        throw new Error('private_identity_invalid');
      const devices = new Map<string, Uint8Array<ArrayBuffer>>();
      for (const encoded of manifest.devices) {
        const key = decode(encoded);
        devices.set(await deviceFingerprint(key), key);
      }
      result.set(owner, { owner, manifest, root: encode(await hash(rootKey)), digest: encode(digest), devices });
    }
    signal?.throwIfAborted();
    return result;
  }

  async pin(record: DeviceManifest, confirm?: string): Promise<PeerPin> {
    if (confirm !== undefined && record.root !== confirm)
      throw new Error('private_fingerprint_mismatch');
    const id = this.pinId(record.owner);
    const next = await writeIdentity<Pin>(id, (old) => {
      if (
        old &&
        (record.manifest.version < old.version ||
          (record.manifest.version === old.version && record.digest !== old.digest))
      )
        throw new Error('private_identity_invalid');
      if (
        old &&
        confirm === undefined &&
        (old.root !== record.root ||
          (old.version === record.manifest.version && old.digest === record.digest))
      )
        return old;
      return {
        root: record.root,
        version: record.manifest.version,
        digest: record.digest,
        checked: confirm !== undefined || (old?.root === record.root && old.checked),
      };
    });
    return next.root !== record.root ? 'changed' : next.checked ? 'verified' : 'unchecked';
  }

  private async device() {
    return this.withLocal(async (local) => {
      const signer = this.pqc.openSigner(local.device);
      try {
        return {
          key: encode(signer.publicKey),
          fingerprint: await deviceFingerprint(signer.publicKey),
        };
      } finally {
        signer.close();
      }
    });
  }

  private async getSigner(): Promise<LocalDevice> {
    return this.withLocal(async (local) => {
      const signer = this.pqc.openSigner(local.device);
      try {
        return { signer, fingerprint: await deviceFingerprint(signer.publicKey) };
      } catch (error) {
        signer.close();
        throw error;
      }
    });
  }

  private async own(signal?: AbortSignal) {
    return (await this.read([this.owner], signal)).get(this.owner) ?? null;
  }

  async connect(signal: AbortSignal): Promise<LocalDevice> {
    let own = await this.own(signal);
    if (!own) {
      try {
        await this.bootstrap(null, false, signal);
      } catch (error) {
        if (!(error instanceof Error && error.message === 'private_identity_conflict')) throw error;
      }
      own = await this.own(signal);
    }
    if (!own) throw new Error('private_identity_unavailable');
    if ((await this.pin(own)) === 'changed') throw new Error('private_identity_changed');
    const device = await this.getSigner();
    if (signal.aborted || !own.devices.has(device.fingerprint)) {
      device.signer.close();
      signal.throwIfAborted();
      throw new Error('private_device_unapproved');
    }
    return device;
  }

  private async hasRoot(record: DeviceManifest) {
    return this.withLocal(async (local) => {
      for (const seed of [local.pendingRoot, local.root]) {
        if (!seed) continue;
        const signer = this.pqc.openSigner(seed);
        try {
          if (encode(signer.publicKey) === record.manifest.root) return true;
        } finally {
          signer.close();
        }
      }
      return false;
    });
  }

  private async replaceDevices(record: DeviceManifest, devices: string[], signal?: AbortSignal) {
    await this.withLocal(async (local) => {
      for (const seed of [local.pendingRoot, local.root]) {
        if (!seed) continue;
        const signer = this.pqc.openSigner(seed);
        try {
          if (encode(signer.publicKey) !== record.manifest.root) continue;
          await this.publish(signer, record.manifest.version + 1, devices, false, signal);
          return;
        } finally {
          signer.close();
        }
      }
      throw new Error('private_root_unavailable');
    });
  }

  /** Keep the proposed root across a lost publish response. Only replace the primary key once registered. */
  private async bootstrap(previous: DeviceManifest | null, reset: boolean, signal?: AbortSignal) {
    const local = await writeIdentity<LocalIdentity>(this.localId, (old) => ({
      ...(old ?? { device: random(32) }),
      pendingRoot: old?.pendingRoot ?? random(32),
    }));
    try {
      if (!local.pendingRoot) throw new Error('private_root_unavailable');
      const root = this.pqc.openSigner(local.pendingRoot);
      try {
        const device = this.pqc.openSigner(local.device);
        let deviceKey: string;
        try {
          deviceKey = encode(device.publicKey);
        } finally {
          device.close();
        }
        if (previous?.manifest.root !== encode(root.publicKey))
          await this.publish(
            root,
            (previous?.manifest.version ?? 0) + 1,
            [deviceKey],
            reset,
            signal,
          );
        const record = await this.own(signal);
        if (!record || record.manifest.root !== encode(root.publicKey))
          throw new Error('private_identity_conflict');
        await this.pin(record, reset ? record.root : undefined);
        const updated = await writeIdentity<LocalIdentity>(this.localId, (old) => ({
          device: old?.device ?? local.device,
          root: local.pendingRoot,
        }));
        updated.device.fill(0);
        updated.root?.fill(0);
      } finally {
        root.close();
      }
    } finally {
      local.device.fill(0);
      local.root?.fill(0);
      local.pendingRoot?.fill(0);
    }
    // The initial connection that created this root can register immediately.
    if (reset) notify(this.owner);
  }

  async manage(action: IdentityAction, signal?: AbortSignal): Promise<IdentityView> {
    if (action.type === 'contact') {
      const records = await this.read([this.owner, action.owner], signal);
      const other = records.get(action.owner);
      if (action.fingerprint !== undefined && (!other || !fingerprint.safeParse(action.fingerprint).success))
        throw new Error('private_fingerprint_mismatch');
      const pin = other ? await this.pin(other, action.fingerprint) : undefined;
      if (action.fingerprint !== undefined) notify(action.owner);
      return { type: 'contact', own: records.get(this.owner)?.root, other: other?.root, pin };
    }
    const record = await this.own(signal);
    if (action.type === 'devices') {
      const device = await this.device();
      const devices = record ? Array.from(record.devices, ([fingerprint, key]) => ({ fingerprint, key: encode(key) })) : [];
      return {
        type: 'devices',
        record: record && { root: record.root, version: record.manifest.version },
        device,
        devices,
        approved: record?.devices.has(device.fingerprint) ?? false,
        manage: !!record && await this.hasRoot(record),
      };
    }
    if (!record || record.manifest.version !== action.version)
      throw new Error('private_identity_conflict');
    signal?.throwIfAborted();
    if (action.type === 'recoverRoot') {
      await this.bootstrap(record, true, signal);
    } else {
      const key = publicKey.parse(action.key);
      const devices = record.manifest.devices;
      const updated = action.type === 'approveDevice'
        ? [...new Set([...devices, key])]
        : devices.filter((device) => device !== key);
      if (updated.length !== devices.length) await this.replaceDevices(record, updated, signal);
    }
    return { type: 'updated' };
  }

  private async publish(
    root: ChatSigner,
    version: number,
    devices: string[],
    reset: boolean,
    signal?: AbortSignal,
  ) {
    const manifest = { root: encode(root.publicKey), version, devices: devices.toSorted() };
    const signature = encode(root.sign(await manifestHash(this.owner, manifest)));
    await this.send(
      { type: 'privateIdentityPublish', manifest: manifestSchema.parse({ ...manifest, signature }), reset },
      signal,
    );
  }
}
