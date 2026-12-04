//! Cryptographic wire types and the byte-exact, domain-separated prekey signature transcript.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ml_dsa::{EncodedSignature, EncodedVerifyingKey, MlDsa87, Signature, Verifier, VerifyingKey};
use ml_kem::{
    B32, Key,
    ml_kem_1024::{Ciphertext, EncapsulationKey},
};
use sha2::{Digest, Sha384};

pub(crate) type Owner = [u8; 36];
pub(crate) type Sha384Digest = [u8; 48];
pub(crate) type SigningPublic = EncodedVerifyingKey<MlDsa87>;
pub(crate) type SignatureBytes = EncodedSignature<MlDsa87>;
pub(crate) type KemPublic = Key<EncapsulationKey>;

pub(crate) fn encapsulate(public: &KemPublic, entropy: &B32) -> Option<(Ciphertext, B32)> {
    Some(
        EncapsulationKey::new(public)
            .ok()?
            .encapsulate_deterministic(entropy),
    )
}

pub(crate) fn verify(public: &SigningPublic, signature: &[u8], message: &[u8]) -> bool {
    let Ok(signature) = Signature::<MlDsa87>::try_from(signature) else {
        return false;
    };
    VerifyingKey::<MlDsa87>::decode(public)
        .verify(message, &signature)
        .is_ok()
}

pub(crate) fn fingerprint(bytes: &[u8]) -> Sha384Digest {
    Sha384::digest(bytes).into()
}

pub(crate) fn prekey_digest(
    owner: &Owner,
    signer: &Sha384Digest,
    key_id: &Sha384Digest,
    until: u64,
    generation: u32,
) -> Sha384Digest {
    let mut hash = Sha384::new();
    hash.update(b"MIK private one-time prekey v2\0");
    hash.update(owner);
    hash.update([0]);
    for value in [signer, key_id] {
        let mut encoded = [0; 64];
        URL_SAFE_NO_PAD
            .encode_slice(value, &mut encoded)
            .expect("48-byte fingerprint");
        hash.update(encoded);
        hash.update([0]);
    }
    hash.update(itoa::Buffer::new().format(until));
    hash.update([0]);
    hash.update(itoa::Buffer::new().format(generation));
    hash.update([0]);
    hash.finalize().into()
}

pub(crate) fn verify_prekey(
    owner: &Owner,
    public: &SigningPublic,
    kem: &KemPublic,
    signature: &[u8],
    generation: u32,
    until: u64,
) -> Option<(Sha384Digest, Sha384Digest)> {
    if generation == 0 || until == 0 {
        return None;
    }
    let signer = fingerprint(public);
    let id = fingerprint(kem);
    let digest = prekey_digest(owner, &signer, &id, until, generation);
    verify(public, signature, &digest).then_some((signer, id))
}
