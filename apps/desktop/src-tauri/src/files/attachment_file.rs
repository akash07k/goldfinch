use serde::Serialize;
use std::{fs, path::Path};

/// Attachment metadata returned to the frontend.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentFile {
    /// Original path supplied for the attachment.
    pub path: String,
    /// File size in bytes when it can be represented safely by the frontend.
    pub size: Option<u64>,
    /// Metadata error when the size is unavailable.
    pub size_error: Option<String>,
}

/// Describes the file at `path`, retaining the path if metadata lookup fails.
pub fn describe(path: String) -> AttachmentFile {
    let result = fs::metadata(Path::new(&path)).and_then(|metadata| {
        if metadata.is_file() && metadata.len() > 9_007_199_254_740_991 {
            Err(std::io::Error::other(
                "File size exceeds the supported range",
            ))
        } else if metadata.is_file() {
            Ok(metadata.len())
        } else {
            Err(std::io::Error::other("Not a file"))
        }
    });
    match result {
        Ok(size) => AttachmentFile {
            path,
            size: Some(size),
            size_error: None,
        },
        Err(error) => AttachmentFile {
            path,
            size: None,
            size_error: Some(error.to_string()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_file_size_and_preserves_a_missing_path() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        let file = describe(path.to_string_lossy().into_owned());
        assert_eq!(file.size, Some(fs::metadata(&path).unwrap().len()));
        assert!(file.size_error.is_none());

        let missing = path.join("missing");
        let file = describe(missing.to_string_lossy().into_owned());
        assert_eq!(file.path, missing.to_string_lossy());
        assert!(file.size.is_none());
        assert!(file.size_error.is_some());
    }
}
