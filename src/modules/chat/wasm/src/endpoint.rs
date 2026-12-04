//! Keys owned by one authorized web connection, independently of the browser ABI.
use crate::protocol::{
    KemPublic, Owner, Sha384Digest, SignatureBytes, SigningPublic, fingerprint, prekey_digest,
};
use ml_dsa::{Keypair, MlDsa87, Seed, Signer, SigningKey};
use ml_kem::{
    B32, Decapsulate, KeyExport,
    ml_kem_1024::{Ciphertext, DecapsulationKey},
};

pub(crate) struct PrekeyOffer {
    pub generation: u32,
    pub public: KemPublic,
    pub signature: SignatureBytes,
    pub id: Sha384Digest,
}

struct OneTimePrekey {
    key: DecapsulationKey,
    until: u64,
}

pub(crate) struct Endpoint {
    owner: Owner,
    pub fingerprint: Sha384Digest,
    signer: SigningKey<MlDsa87>,
    prekey: Option<OneTimePrekey>,
    // Retain the last generation even after dropping its key.
    generation: u32,
}

impl Endpoint {
    pub fn open(owner: Owner, seed: &Seed) -> (Self, SigningPublic) {
        let signer = SigningKey::<MlDsa87>::from_seed(seed);
        let public = signer.verifying_key().encode();
        (
            Self {
                owner,
                fingerprint: fingerprint(&public),
                signer,
                prekey: None,
                generation: 0,
            },
            public,
        )
    }

    pub fn sign(&self, digest: &Sha384Digest) -> SignatureBytes {
        self.signer.sign(digest).encode()
    }

    pub fn issue(&mut self, seed: ml_kem::Seed, after: u32, until: u64) -> Option<PrekeyOffer> {
        if until == 0 {
            return None;
        }
        let generation = self.generation.max(after).checked_add(1)?;
        let key = DecapsulationKey::from_seed(seed);
        let public = key.encapsulation_key().to_bytes();
        let id = fingerprint(&public);
        let signature = self.sign(&prekey_digest(
            &self.owner,
            &self.fingerprint,
            &id,
            until,
            generation,
        ));
        self.prekey = Some(OneTimePrekey { key, until });
        self.generation = generation;
        Some(PrekeyOffer {
            generation,
            public,
            signature,
            id,
        })
    }

    pub fn retire(&mut self, generation: u32) {
        if generation == self.generation {
            self.prekey = None;
        }
    }

    pub fn decapsulate(
        &mut self,
        generation: u32,
        now: u64,
        ciphertext: &Ciphertext,
    ) -> Option<B32> {
        if generation != self.generation {
            return None;
        }
        let prekey = self.prekey.as_ref()?;
        let secret = (now < prekey.until).then(|| prekey.key.decapsulate(ciphertext));
        // Drop in place on use or expiry before returning control to HPKE.
        self.prekey = None;
        secret
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{encapsulate, verify_prekey};

    #[test]
    fn only_the_current_signed_generation_can_consume_a_key() {
        let owner = *b"11111111-1111-4111-8111-111111111111";
        let (mut endpoint, public) = Endpoint::open(owner, &[1; 32].into());
        let until = 172_000;
        let first = endpoint.issue([2; 64].into(), 0, until).unwrap();
        let current = endpoint
            .issue([3; 64].into(), first.generation, until)
            .unwrap();
        assert_eq!(
            verify_prekey(
                &owner,
                &public,
                &current.public,
                &current.signature,
                current.generation,
                until
            ),
            Some((endpoint.fingerprint, current.id))
        );
        assert!(
            verify_prekey(
                &owner,
                &public,
                &current.public,
                &current.signature,
                first.generation,
                until
            )
            .is_none()
        );
        let (ciphertext, shared) = encapsulate(&current.public, &[4; 32].into()).unwrap();
        endpoint.retire(first.generation);
        assert!(
            endpoint
                .decapsulate(first.generation, until - 1, &ciphertext)
                .is_none()
        );
        assert_eq!(
            endpoint
                .decapsulate(current.generation, until - 1, &ciphertext)
                .unwrap(),
            shared
        );
        assert!(
            endpoint
                .decapsulate(current.generation, until - 1, &ciphertext)
                .is_none()
        );
        let next = endpoint
            .issue([5; 64].into(), current.generation, until)
            .unwrap();
        assert!(
            endpoint
                .decapsulate(next.generation, until, &ciphertext)
                .is_none()
        );
        assert!(
            endpoint
                .decapsulate(next.generation, until - 1, &ciphertext)
                .is_none()
        );
    }
}
