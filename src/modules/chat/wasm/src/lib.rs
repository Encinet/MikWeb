//! Browser chat cryptography. Only the WASM ABI has access to shared linear memory.
#![cfg_attr(target_arch = "wasm32", no_std)]
#![cfg(any(target_arch = "wasm32", test))]

#[cfg(target_arch = "wasm32")]
mod abi;
mod endpoint;
mod protocol;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}
