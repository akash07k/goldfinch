use std::{
    fs,
    path::Path,
    thread,
    time::{Duration, Instant},
};

pub(super) fn cleanup(root: &Path, output: &str) {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        match fs::remove_dir_all(root) {
            Ok(()) => break,
            Err(error)
                if matches!(error.raw_os_error(), Some(5 | 32 | 145))
                    && Instant::now() < deadline =>
            {
                thread::sleep(Duration::from_millis(100));
            }
            Err(error) => panic!("Cannot remove {}: {error}\n{output}", root.display()),
        }
    }
}
