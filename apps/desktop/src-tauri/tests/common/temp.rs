use std::{
    fs,
    path::{Path, PathBuf},
};

pub(crate) fn root() -> PathBuf {
    let root = if cfg!(windows) {
        PathBuf::from(r"C:\temp\goldfinch")
    } else {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(4)
            .expect("desktop manifest must have a checkout parent")
            .join("temp")
            .join("goldfinch")
    };
    fs::create_dir_all(&root).expect("create Goldfinch temporary directory");
    root
}
