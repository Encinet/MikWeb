use core::mem::{MaybeUninit, size_of};
use hkdf::Hkdf;
use ml_dsa::{MlDsa87, SigningKey};
use ml_kem::ml_kem_1024::DecapsulationKey;
use sha2::Sha384;
use zeroize::{Zeroize, Zeroizing};

pub(crate) struct Keys {
    pub(crate) signers: Slots<SigningKey<MlDsa87>, 16>,
    pub(crate) kems: Slots<DecapsulationKey, 128>,
    pub(crate) chains: Slots<Chain, 384>,
}

impl Keys {
    pub const fn new() -> Self {
        Self {
            signers: Slots::new(),
            kems: Slots::new(),
            chains: Slots::new(),
        }
    }
}

pub(crate) struct Slots<T, const N: usize> {
    occupied: [bool; N],
    slot: [MaybeUninit<T>; N],
}

impl<T, const N: usize> Slots<T, N> {
    pub const fn new() -> Self {
        Self {
            occupied: [false; N],
            slot: [const { MaybeUninit::uninit() }; N],
        }
    }

    pub fn insert(&mut self, value: T) -> u32 {
        let Some(index) = self.occupied.iter().position(|used| !used) else {
            return 0;
        };
        self.slot[index].write(value);
        self.occupied[index] = true;
        (index as u32) + 1
    }

    pub fn get(&mut self, id: u32) -> Option<&mut T> {
        let index = id.checked_sub(1)? as usize;
        if *self.occupied.get(index)? {
            // SAFETY: only initialized slots are marked occupied.
            Some(unsafe { self.slot[index].assume_init_mut() })
        } else {
            None
        }
    }

    pub fn clear(&mut self, id: u32) {
        let Some(index) = id.checked_sub(1).map(|id| id as usize) else {
            return;
        };
        let Some(occupied @ true) = self.occupied.get_mut(index) else {
            return;
        };
        *occupied = false;
        let slot = &mut self.slot[index];
        // SAFETY: this slot held a live key. After dropping it we wipe the released
        // storage without reading it and leave the slot marked uninitialized.
        unsafe {
            slot.assume_init_drop();
            for offset in 0..size_of::<T>() {
                slot.as_mut_ptr().cast::<u8>().add(offset).write_volatile(0);
            }
        }
    }
}

#[derive(Clone)]
pub(crate) struct Chain(Zeroizing<[u8; 48]>);

impl Chain {
    pub fn new(key: &[u8; 48]) -> Self {
        Self(Zeroizing::new(*key))
    }

    pub fn step(&mut self, context: &[u8], wrap: &mut [u8], receipt: &mut [u8]) {
        let hkdf = Hkdf::<Sha384>::from_prk(self.0.as_ref()).expect("48-byte PRK");
        let mut next = Zeroizing::new([0; 48]);
        hkdf.expand_multi_info(&[&[1], context], wrap)
            .expect("32-byte key");
        hkdf.expand_multi_info(&[&[2], context], receipt)
            .expect("48-byte key");
        hkdf.expand_multi_info(&[&[3], context], next.as_mut())
            .expect("48-byte key");
        self.0.zeroize();
        self.0.copy_from_slice(next.as_ref());
    }
}
