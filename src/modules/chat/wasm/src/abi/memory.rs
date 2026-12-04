//! Scratch space and one endpoint per unshared WASM instance. Exports are synchronous and have no host imports.
use crate::endpoint::Endpoint;
use crate::protocol::{KemPublic, Sha384Digest, SignatureBytes, SigningPublic};

pub(super) const KEM: usize = size_of::<KemPublic>();
pub(super) const PUBLIC: usize = size_of::<SigningPublic>();
pub(super) const SIGNATURE: usize = size_of::<SignatureBytes>();
pub(super) const HASH: usize = size_of::<Sha384Digest>();
// Label, transcript hash, client KEM ciphertext, sealed capability, sealed connection ID.
const FINISHED: usize = b"MIK Web Chat server finished\0".len() + HASH + KEM + 17 + 48;
pub(super) type Frame = [u8; PUBLIC + SIGNATURE + FINISHED];
static mut FRAME: Frame = [0; size_of::<Frame>()];

// The zero discriminant allows the loader to reserve the empty key slot without shipping padding.
#[repr(u8)]
#[expect(
    clippy::large_enum_variant,
    reason = "one fixed key slot per instance without a heap"
)]
pub(super) enum Slot {
    Empty,
    Active(Endpoint),
}
static mut SLOT: Slot = Slot::Empty;

pub(super) fn with_slot<T>(run: impl FnOnce(&mut Slot, &mut Frame) -> T) -> T {
    let slot = &raw mut SLOT;
    let frame = &raw mut FRAME;
    // SAFETY: neither reference escapes the call. Exports never re-enter the instance.
    unsafe { run(&mut *slot, &mut *frame) }
}

pub(super) fn with_endpoint<T: Default>(run: impl FnOnce(&mut Endpoint, &mut Frame) -> T) -> T {
    with_slot(|slot, frame| match slot {
        Slot::Active(endpoint) => run(endpoint, frame),
        Slot::Empty => T::default(),
    })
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
