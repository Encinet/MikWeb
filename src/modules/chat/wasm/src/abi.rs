//! Fixed byte layouts used by chat-pqc.ts. Transfers take place within one synchronous call.
mod memory;
use crate::{
    endpoint::Endpoint,
    protocol::{self, Owner},
};
use memory::{Frame, HASH, KEM, PUBLIC, SIGNATURE, Slot, with_endpoint, with_slot};
use zeroize::Zeroize;

const UUID: usize = size_of::<Owner>();
const _: () = assert!(UUID + PUBLIC + KEM + SIGNATURE <= size_of::<Frame>());

// KEM public key | entropy -> KEM ciphertext | shared secret.
#[unsafe(no_mangle)]
pub extern "C" fn encapsulate() -> bool {
    with_slot(|_, frame| {
        let (public, tail) = frame.split_at_mut(KEM);
        let secret = &mut tail[..32];
        let Some((ciphertext, mut shared)) = protocol::encapsulate(
            (&*public).try_into().expect("public key length"),
            (&*secret).try_into().expect("entropy length"),
        ) else {
            return false;
        };
        public.copy_from_slice(&ciphertext);
        secret.copy_from_slice(&shared);
        shared.zeroize();
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn verify_finished() -> bool {
    with_slot(|_, frame| {
        let (public, tail) = frame.split_at(PUBLIC);
        let (signature, message) = tail.split_at(SIGNATURE);
        protocol::verify(
            public.try_into().expect("signer length"),
            signature,
            message,
        )
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn endpoint_active() -> bool {
    with_slot(|slot, _| matches!(slot, Slot::Active(_)))
}

// Owner UUID | signing seed -> signing public key | fingerprint.
#[unsafe(no_mangle)]
pub extern "C" fn endpoint_open() -> bool {
    with_slot(|slot, frame| {
        if matches!(slot, Slot::Active(_)) {
            return false;
        }
        let owner = frame[..UUID].try_into().expect("owner length");
        let seed = &mut frame[UUID..UUID + 32];
        let (endpoint, public) =
            Endpoint::open(owner, (&*seed).try_into().expect("signing seed length"));
        seed.zeroize();
        frame[..PUBLIC].copy_from_slice(&public);
        frame[PUBLIC..PUBLIC + HASH].copy_from_slice(&endpoint.fingerprint);
        *slot = Slot::Active(endpoint);
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn endpoint_close() {
    // Assignment drops both RustCrypto keys in place with zeroization enabled.
    with_slot(|slot, _| *slot = Slot::Empty);
}

#[unsafe(no_mangle)]
pub extern "C" fn endpoint_sign() -> bool {
    with_endpoint(|endpoint, frame| {
        let signature = endpoint.sign(frame[..HASH].try_into().expect("digest length"));
        frame[..SIGNATURE].copy_from_slice(&signature);
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn endpoint_verify() -> bool {
    with_slot(|_, frame| {
        let (public, tail) = frame.split_at(PUBLIC);
        let (signature, tail) = tail.split_at(SIGNATURE);
        protocol::verify(
            public.try_into().expect("signer length"),
            signature,
            &tail[..HASH],
        )
    })
}

// KEM seed -> public key | signature | fingerprint. Return the generation, or zero on failure.
#[unsafe(no_mangle)]
pub extern "C" fn endpoint_issue(after: u32, until: u64) -> u32 {
    with_endpoint(|endpoint, frame| {
        let seed = &mut frame[..64];
        let offer = endpoint.issue((&*seed).try_into().expect("KEM seed length"), after, until);
        seed.zeroize();
        let Some(offer) = offer else { return 0 };
        let end = KEM + SIGNATURE;
        frame[..KEM].copy_from_slice(&offer.public);
        frame[KEM..end].copy_from_slice(&offer.signature);
        frame[end..end + HASH].copy_from_slice(&offer.id);
        offer.generation
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn endpoint_retire(generation: u32) {
    with_endpoint(|endpoint, _| endpoint.retire(generation));
}

#[unsafe(no_mangle)]
pub extern "C" fn endpoint_decap(generation: u32, now: u64) -> bool {
    with_endpoint(|endpoint, frame| {
        let ciphertext = (&frame[..KEM]).try_into().expect("ciphertext length");
        let Some(mut secret) = endpoint.decapsulate(generation, now, ciphertext) else {
            return false;
        };
        frame[..32].copy_from_slice(&secret);
        secret.zeroize();
        true
    })
}

// Owner UUID | signing public key | KEM public key | signature -> signer and KEM fingerprints.
#[unsafe(no_mangle)]
pub extern "C" fn verify_prekey(generation: u32, until: u64) -> bool {
    with_slot(|_, frame| {
        let (owner, tail) = frame.split_at(UUID);
        let (public, tail) = tail.split_at(PUBLIC);
        let (kem, tail) = tail.split_at(KEM);
        let Some((signer, id)) = protocol::verify_prekey(
            owner.try_into().expect("owner length"),
            public.try_into().expect("signer length"),
            kem.try_into().expect("KEM key length"),
            &tail[..SIGNATURE],
            generation,
            until,
        ) else {
            return false;
        };
        frame[..HASH].copy_from_slice(&signer);
        frame[HASH..2 * HASH].copy_from_slice(&id);
        true
    })
}
