//! Scratch space and secret slots local to the WASM instance.
use crate::endpoint::Keys;
use crate::protocol::{KemPublic, Sha384Digest, SignatureBytes, SigningPublic};

pub(super) const KEM: usize = size_of::<KemPublic>();
pub(super) const PUBLIC: usize = size_of::<SigningPublic>();
pub(super) const SIGNATURE: usize = size_of::<SignatureBytes>();
pub(super) const HASH: usize = size_of::<Sha384Digest>();
// Label, transcript hash, client KEM ciphertext, sealed capability, sealed connection ID.
pub(super) const FINISHED: usize = b"MIK Web Chat server finished\0".len() + HASH + KEM + 17 + 48;
pub(super) type Frame = [u8; PUBLIC + SIGNATURE + FINISHED];
static mut FRAME: Frame = [0; size_of::<Frame>()];

static mut KEYS: Keys = Keys::new();

pub(super) fn with_storage<T>(run: impl FnOnce(&mut Keys, &mut Frame) -> T) -> T {
    let keys = &raw mut KEYS;
    let frame = &raw mut FRAME;
    // SAFETY: neither reference escapes the call. Exports never re-enter the instance.
    unsafe { run(&mut *keys, &mut *frame) }
}

#[unsafe(no_mangle)]
pub extern "C" fn frame_ptr() -> *mut Frame {
    &raw mut FRAME
}

#[unsafe(no_mangle)]
pub extern "C" fn frame_len() -> usize {
    size_of::<Frame>()
}

// After a secret operation the host also clears compiler temporaries on the WASM stack.
unsafe extern "C" {
    static __stack_low: u8;
    static __stack_high: u8;
}

#[unsafe(no_mangle)]
pub extern "C" fn stack_low() -> *const u8 {
    &raw const __stack_low
}

#[unsafe(no_mangle)]
pub extern "C" fn stack_high() -> *const u8 {
    &raw const __stack_high
}
