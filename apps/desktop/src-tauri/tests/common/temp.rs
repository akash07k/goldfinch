use std::{fs, path::PathBuf};

pub(crate) fn root() -> PathBuf {
    let root = std::env::temp_dir().join("goldfinch");
    fs::create_dir_all(&root).expect("create Goldfinch temporary directory");
    root
}
