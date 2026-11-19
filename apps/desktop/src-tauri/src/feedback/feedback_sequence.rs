use std::{
    io,
    sync::atomic::{AtomicU64, Ordering},
};

#[derive(Default)]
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

    pub fn current(&self) -> u64 {
        self.counter().load(Ordering::SeqCst)
    }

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
    pub fn document(&self) -> u64 {
        self.document
    }

    #[cfg(windows)]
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
pub struct SharedCounter(std::ptr::NonNull<AtomicU64>);

#[cfg(windows)]
impl SharedCounter {
    /// # Safety
    /// The mapping must be newly created and inaccessible to other users until installation.
    pub unsafe fn map_new(handle: windows_sys::Win32::Foundation::HANDLE) -> io::Result<Self> {
        use windows_sys::Win32::System::Memory::{FILE_MAP_READ, FILE_MAP_WRITE, MapViewOfFile};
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
        unsafe { address.as_ptr().write(AtomicU64::new(0)) };
        Ok(Self(address))
    }

    fn counter(&self) -> &AtomicU64 {
        unsafe { self.0.as_ref() }
    }
}

// The mapping remains owned by this value, and all accesses use atomics.
#[cfg(windows)]
unsafe impl Send for SharedCounter {}
#[cfg(windows)]
unsafe impl Sync for SharedCounter {}

#[cfg(windows)]
impl Drop for SharedCounter {
    fn drop(&mut self) {
        use windows_sys::Win32::System::Memory::{MEMORY_MAPPED_VIEW_ADDRESS, UnmapViewOfFile};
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

        let handle = unsafe {
            CreateFileMappingW(
                INVALID_HANDLE_VALUE,
                std::ptr::null(),
                PAGE_READWRITE,
                0,
                size_of::<u64>() as u32,
                std::ptr::null(),
            )
        };
        assert!(!handle.is_null());
        let shared = unsafe { SharedCounter::map_new(handle) }.unwrap();
        let mut sequence = FeedbackSequence::default();
        assert_eq!(sequence.next().unwrap(), 1);
        sequence.install_shared(0, shared).unwrap();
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
        assert_ne!(unsafe { CloseHandle(handle) }, 0);
        let counter = unsafe { &*other.Value.cast::<AtomicU64>() };
        assert_eq!(counter.fetch_add(1, Ordering::SeqCst), 1);
        assert_eq!(sequence.next().unwrap(), 3);
        assert_eq!(counter.load(Ordering::SeqCst), 3);
        sequence.reset_document().unwrap();
        counter.store(99, Ordering::SeqCst);
        assert_eq!(sequence.next().unwrap(), 4);
        assert_eq!(sequence.document(), 1);
        assert_ne!(unsafe { UnmapViewOfFile(other) }, 0);
    }
}
