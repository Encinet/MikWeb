//! Fixed byte layouts shared with chat-pqc.ts. Exports are synchronous.
mod memory;
use crate::{endpoint::Chain, protocol};
use memory::{HASH, KEM, PUBLIC, SIGNATURE, with_storage};
use ml_dsa::{Keypair, Signer, SigningKey};
use ml_kem::{Decapsulate, KeyExport, ml_kem_1024::DecapsulationKey};
use zeroize::{Zeroize, Zeroizing};

#[unsafe(no_mangle)]
pub extern "C" fn encapsulate() -> bool {
    with_storage(|_, frame| {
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

fn verify(length: usize) -> bool {
    with_storage(|_, frame| {
        let (public, tail) = frame.split_at(PUBLIC);
        let (signature, message) = tail.split_at(SIGNATURE);
        protocol::verify(
            public.try_into().expect("signer length"),
            signature,
            &message[..length],
        )
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn verify_finished() -> bool {
    verify(memory::FINISHED)
}

#[unsafe(no_mangle)]
pub extern "C" fn verify_digest() -> bool {
    verify(HASH)
}

#[unsafe(no_mangle)]
pub extern "C" fn signer_open() -> u32 {
    with_storage(|keys, frame| {
        let signing = SigningKey::from_seed((&frame[..32]).try_into().expect("signing seed"));
        frame[..32].zeroize();
        frame[..PUBLIC].copy_from_slice(&signing.verifying_key().encode());
        keys.signers.insert(signing)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn signer_close(id: u32) {
    with_storage(|keys, _| keys.signers.clear(id));
}

#[unsafe(no_mangle)]
pub extern "C" fn signer_sign(id: u32) -> bool {
    with_storage(|keys, frame| {
        let Some(signer) = keys.signers.get(id) else {
            return false;
        };
        let signature: ml_dsa::Signature<ml_dsa::MlDsa87> = signer.sign(&frame[..HASH]);
        frame[..SIGNATURE].copy_from_slice(&signature.encode());
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn kem_generate() -> u32 {
    with_storage(|keys, frame| {
        let mut seed = Zeroizing::new(ml_kem::Seed::default());
        seed.copy_from_slice(&frame[..64]);
        frame[..64].zeroize();
        let key = DecapsulationKey::from_seed(*seed);
        frame[..KEM].copy_from_slice(&key.encapsulation_key().to_bytes());
        keys.kems.insert(key)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn kem_close(id: u32) {
    with_storage(|keys, _| keys.kems.clear(id));
}

#[unsafe(no_mangle)]
pub extern "C" fn kem_decapsulate(id: u32) -> bool {
    with_storage(|keys, frame| {
        let Some(key) = keys.kems.get(id) else {
            return false;
        };
        let ciphertext = (&frame[..KEM]).try_into().expect("ciphertext");
        let mut secret = key.decapsulate(ciphertext);
        keys.kems.clear(id);
        frame[..32].copy_from_slice(&secret);
        secret.zeroize();
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn chain_open() -> u32 {
    with_storage(|keys, frame| {
        let chain = Chain::new((&frame[..HASH]).try_into().expect("chain key"));
        frame[..HASH].zeroize();
        keys.chains.insert(chain)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn chain_clone(id: u32) -> u32 {
    with_storage(|keys, _| {
        let Some(chain) = keys.chains.get(id).cloned() else {
            return 0;
        };
        keys.chains.insert(chain)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn chain_close(id: u32) {
    with_storage(|keys, _| keys.chains.clear(id));
}

#[unsafe(no_mangle)]
pub extern "C" fn chain_step(id: u32, size: usize) -> bool {
    with_storage(|keys, frame| {
        let (output, context) = frame.split_at_mut(32 + HASH);
        let (wrap, receipt) = output.split_at_mut(32);
        let (Some(chain), Some(context)) = (keys.chains.get(id), context.get(..size)) else {
            return false;
        };
        chain.step(context, wrap, receipt);
        true
    })
}
