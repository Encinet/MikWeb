//! Primitive types and operations shared by the socket and device protocols.
use ml_dsa::{EncodedSignature, EncodedVerifyingKey, MlDsa87, Signature, Verifier, VerifyingKey};
use ml_kem::{
    B32, Key,
    ml_kem_1024::{Ciphertext, EncapsulationKey},
};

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
