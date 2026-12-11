use std::{
    io,
    sync::atomic::{AtomicU64, Ordering},
};

/// Allocates ordered feedback identifiers across frontend document changes.
#[derive(Debug, Default)]
pub struct FeedbackSequence {
    local: AtomicU64,
    #[cfg(windows)]
    shared: Option<SharedCounter>,
    #[cfg(windows)]
    document: u64,
}

impl FeedbackSequence {
    fn counter(&self) -> &AtomicU64 {
        #[cfg(windows)]
        if let Some(shared) = &self.shared {
            return shared.counter();
        }
        &self.local
    }

    /// Returns the latest allocated identifier.
    pub fn current(&self) -> u64 {
        self.counter().load(Ordering::SeqCst)
    }

    /// Allocates the next identifier without wrapping.
    ///
    /// # Errors
    ///
    /// Returns an error if the identifier sequence is exhausted.
    pub fn next(&self) -> io::Result<u64> {
        let counter = self.counter();
        let mut current = counter.load(Ordering::SeqCst);
        loop {
            let next = current
                .checked_add(1)
                .ok_or_else(|| io::Error::other("Feedback sequence exhausted"))?;
            match counter.compare_exchange_weak(current, next, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => return Ok(next),
                Err(actual) => current = actual,
            }
        }
    }

    #[cfg(windows)]
    /// Returns the current frontend document identifier.
    pub fn document(&self) -> u64 {
        self.document
    }

    #[cfg(windows)]
    /// Advances to a new document while preserving the feedback sequence.
    ///
    /// # Errors
    ///
    /// Returns an error if the document identifier is exhausted.
    pub fn reset_document(&mut self) -> io::Result<()> {
        let next = self
            .document
            .checked_add(1)
            .ok_or_else(|| io::Error::other("Feedback document sequence exhausted"))?;
        self.local.store(self.current(), Ordering::SeqCst);
        self.shared = None;
        self.document = next;
        Ok(())
    }

    #[cfg(windows)]
    /// Installs a shared counter for the current document.
    ///
    /// # Errors
    ///
    /// Returns an error if the document is stale or already has a shared counter.
    pub fn install_shared(&mut self, document: u64, shared: SharedCounter) -> io::Result<()> {
        if self.document != document {
            return Err(io::Error::other(
                "The feedback document is no longer active",
            ));
        }
        if self.shared.is_some() {
            return Err(io::Error::other("Feedback sequence is already shared"));
        }
        shared.counter().store(self.current(), Ordering::SeqCst);
        self.shared = Some(shared);
        Ok(())
    }
}

#[cfg(windows)]
/// Owns a mapped view containing one shared atomic feedback counter.
#[derive(Debug)]
pub struct SharedCounter(std::ptr::NonNull<AtomicU64>);

#[cfg(windows)]
impl SharedCounter {
    /// Maps and initializes a newly created shared counter.
    ///
    /// # Errors
    ///
    /// Returns an error if the mapping cannot be viewed.
    ///
    /// # Safety
    ///
    /// `handle` must identify a new, writable mapping of at least eight bytes,
    /// inaccessible to other users during initialization. Subsequent concurrent
    /// accesses to the counter must use compatible 64-bit atomic operations.
    pub unsafe fn map_new(handle: windows_sys::Win32::Foundation::HANDLE) -> io::Result<Self> {
        use windows_sys::Win32::System::Memory::{FILE_MAP_READ, FILE_MAP_WRITE, MapViewOfFile};
        // SAFETY: The caller supplies a writable mapping handle; a failed map is checked below.
        let view = unsafe {
            MapViewOfFile(
                handle,
                FILE_MAP_READ | FILE_MAP_WRITE,
                0,
                0,
                size_of::<u64>(),
            )
        };
        let Some(address) = std::ptr::NonNull::new(view.Value.cast::<AtomicU64>()) else {
            return Err(io::Error::last_os_error());
        };
        // SAFETY: The fresh writable view is page-aligned and at least eight bytes long.
        // The caller guarantees exclusive access during initialization.
        unsafe { address.as_ptr().write(AtomicU64::new(0)) };
        Ok(Self(address))
    }

    fn counter(&self) -> &AtomicU64 {
        // SAFETY: The view contains an initialized atomic and remains mapped for self's lifetime.
        unsafe { self.0.as_ref() }
    }
}

#[cfg(windows)]
// SAFETY: The owned mapping can move between threads; counter accesses are atomic.
unsafe impl Send for SharedCounter {}
#[cfg(windows)]
// SAFETY: Shared references expose only atomic counter operations, and the mapping
// remains live until all references to this value have ended.
unsafe impl Sync for SharedCounter {}

#[cfg(windows)]
impl Drop for SharedCounter {
    fn drop(&mut self) {
        use windows_sys::Win32::System::Memory::{MEMORY_MAPPED_VIEW_ADDRESS, UnmapViewOfFile};
        // SAFETY: This is the original base address from MapViewOfFile, unmapped once.
        if unsafe {
            UnmapViewOfFile(MEMORY_MAPPED_VIEW_ADDRESS {
                Value: self.0.as_ptr().cast(),
            })
        } == 0
        {
            log::error!(
                "Cannot unmap the feedback sequence: {}",
                io::Error::last_os_error()
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sequence_does_not_wrap() {
        let sequence = FeedbackSequence::default();
        sequence.local.store(u64::MAX - 1, Ordering::SeqCst);
        assert_eq!(sequence.next().unwrap(), u64::MAX);
        assert!(sequence.next().is_err());
        assert_eq!(sequence.current(), u64::MAX);
    }

    #[cfg(windows)]
    #[test]
    fn mapped_counter_survives_the_original_handle() {
        use windows_sys::Win32::{
            Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
            System::Memory::{
                CreateFileMappingW, FILE_MAP_READ, FILE_MAP_WRITE, MapViewOfFile, PAGE_READWRITE,
                UnmapViewOfFile,
            },
        };

        // SAFETY: An anonymous page-file mapping requires no file or security attributes.
        let handle = unsafe {
            CreateFileMappingW(
                INVALID_HANDLE_VALUE,
                std::ptr::null(),
                PAGE_READWRITE,
                0,
                u32::try_from(size_of::<u64>()).expect("counter size must fit in u32"),
                std::ptr::null(),
            )
        };
        assert!(!handle.is_null());
        // SAFETY: This fresh mapping is writable, sufficiently large, and not yet shared.
        let shared = unsafe { SharedCounter::map_new(handle) }.unwrap();
        let mut sequence = FeedbackSequence::default();
        assert_eq!(sequence.next().unwrap(), 1);
        sequence.install_shared(0, shared).unwrap();
        // SAFETY: The live handle identifies a writable mapping of the requested size.
        let other = unsafe {
            MapViewOfFile(
                handle,
                FILE_MAP_READ | FILE_MAP_WRITE,
                0,
                0,
                size_of::<u64>(),
            )
        };
        assert!(!other.Value.is_null());
        // SAFETY: This closes the valid mapping handle once; both views remain mapped.
        let closed = unsafe { CloseHandle(handle) };
        assert_ne!(closed, 0);
        // SAFETY: The mapped and aligned view holds the initialized atomic until unmapping.
        let counter = unsafe { &*other.Value.cast::<AtomicU64>() };
        assert_eq!(counter.fetch_add(1, Ordering::SeqCst), 1);
        assert_eq!(sequence.next().unwrap(), 3);
        assert_eq!(counter.load(Ordering::SeqCst), 3);
        sequence.reset_document().unwrap();
        counter.store(99, Ordering::SeqCst);
        assert_eq!(sequence.next().unwrap(), 4);
        assert_eq!(sequence.document(), 1);
        // SAFETY: The view is still mapped and the counter reference is no longer used.
        let unmapped = unsafe { UnmapViewOfFile(other) };
        assert_ne!(unmapped, 0);
    }
}
