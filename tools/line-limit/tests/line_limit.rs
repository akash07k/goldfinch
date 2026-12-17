//! Exercises source-line counting, exclusions, exceptions, and errors.

use std::{
    fs,
    path::{Path, PathBuf},
};

use goldfinch_line_limit::{Exception, check_tree};

fn test_root() -> tempfile::TempDir {
    let parent = if cfg!(windows) {
        PathBuf::from(r"C:\temp\goldfinch")
    } else {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(3)
            .expect("line-limit manifest must have a checkout parent")
            .join("temp")
            .join("goldfinch")
    };
    fs::create_dir_all(&parent).expect("create Goldfinch temporary directory");
    tempfile::tempdir_in(parent).expect("create line-limit test directory")
}

#[test]
fn counts_nonblank_lines_in_rust_and_typescript() {
    let root = test_root();
    assert_eq!(
        root.path().parent(),
        Some(
            if cfg!(windows) {
                PathBuf::from(r"C:\temp\goldfinch")
            } else {
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .ancestors()
                    .nth(3)
                    .unwrap()
                    .join("temp")
                    .join("goldfinch")
            }
            .as_path()
        )
    );
    for (name, code) in [("under.rs", "let x = 1;"), ("under.ts", "const x = 1;")] {
        fs::write(
            root.path().join(name),
            format!(
                "{}\n\t \r\n// comment\n",
                format!("{code} // inline\n").repeat(599)
            ),
        )
        .unwrap();
    }
    for (name, code) in [("over.rs", "let x = 1;"), ("over.ts", "const x = 1;")] {
        fs::write(
            root.path().join(name),
            format!("{}// comment\n", format!("{code}\n").repeat(600)),
        )
        .unwrap();
    }

    let violations = check_tree(root.path(), &[]).unwrap();
    assert_eq!(violations.len(), 2);
    for violation in violations {
        assert!(violation.path == Path::new("over.rs") || violation.path == Path::new("over.ts"));
        assert_eq!(violation.lines, 601);
        assert_eq!(violation.max_lines, 600);
    }
}

#[test]
fn enforces_a_specific_finite_exception() {
    let root = test_root();
    let exceptions = [Exception {
        path: PathBuf::from("large.rs"),
        max_lines: 620,
        reason: "Approved test exception".into(),
    }];

    fs::write(root.path().join("large.rs"), "let x = 1;\n".repeat(620)).unwrap();
    assert!(check_tree(root.path(), &exceptions).unwrap().is_empty());
    fs::write(root.path().join("large.rs"), "let x = 1;\n".repeat(621)).unwrap();
    let violations = check_tree(root.path(), &exceptions).unwrap();
    assert_eq!(violations.len(), 1);
    assert_eq!(violations[0].lines, 621);
    assert_eq!(violations[0].max_lines, 620);
}

#[test]
fn counts_comment_only_lines_and_ignores_whitespace() {
    let root = test_root();
    for (name, line, last) in [
        ("source.rs", "let x = 1;", "// comment"),
        ("source.ts", "const x = 1;", "/* comment */"),
    ] {
        fs::write(
            root.path().join(name),
            format!(
                "\u{feff}{}{last}\r\n \t\r\n",
                format!("{line}\r").repeat(600)
            ),
        )
        .unwrap();
    }

    let violations = check_tree(root.path(), &[]).unwrap();
    assert_eq!(violations.len(), 2);
    assert!(violations.iter().all(|violation| violation.lines == 601));
}

#[test]
fn counts_embedded_code_once_per_physical_line() {
    let root = test_root();
    fs::write(
        root.path().join("index.html"),
        "<script>const x = 1;</script>\n".repeat(601),
    )
    .unwrap();

    let violations = check_tree(root.path(), &[]).unwrap();
    assert_eq!(violations.len(), 1);
    assert_eq!(violations[0].lines, 601);
}

#[test]
fn counts_comment_only_lines_inside_embedded_code() {
    let root = test_root();
    let source = format!(
        "<script>const first = 1;\n{}{}const last = 1;</script>\n",
        "// comment\n".repeat(50),
        "const x = 1;\n".repeat(598),
    );
    fs::write(root.path().join("index.html"), source).unwrap();
    let violations = check_tree(root.path(), &[]).unwrap();
    assert_eq!(violations.len(), 1);
    assert_eq!(violations[0].lines, 650);
}

#[test]
fn rejects_invalid_exceptions_and_unreadable_roots() {
    let root = test_root();
    let invalid = [Exception {
        path: PathBuf::from("file.rs"),
        max_lines: 600,
        reason: "Not a higher limit".into(),
    }];
    assert!(check_tree(root.path(), &invalid).is_err());
    assert!(check_tree(&root.path().join("missing"), &[]).is_err());
}

#[test]
fn rejects_broad_unjustified_and_unmatched_exceptions() {
    let root = test_root();
    fs::write(root.path().join("file.rs"), "let x = 1;\n").unwrap();
    for (path, reason) in [
        ("*.rs", "Wildcard"),
        ("file.rs", "  "),
        ("missing.rs", "Missing file"),
    ] {
        let exception = [Exception {
            path: PathBuf::from(path),
            max_lines: 601,
            reason: reason.into(),
        }];
        assert!(check_tree(root.path(), &exception).is_err());
    }
}

#[test]
fn reports_source_read_errors() {
    let root = test_root();
    fs::write(root.path().join("invalid.ts"), [0xff]).unwrap();
    let error = check_tree(root.path(), &[]).unwrap_err();
    assert!(error.contains("invalid.ts"));
    assert!(error.contains("UTF-8"));
}

#[test]
fn ignores_binary_wave_assets() {
    let root = test_root();
    fs::write(root.path().join("sound.wav"), [0xff]).unwrap();
    assert!(check_tree(root.path(), &[]).unwrap().is_empty());
}

#[test]
fn counts_unknown_file_types_conservatively() {
    let root = test_root();
    fs::write(root.path().join("source.unknown"), "content\n".repeat(601)).unwrap();
    let violations = check_tree(root.path(), &[]).unwrap();
    assert_eq!(violations.len(), 1);
    assert_eq!(violations[0].lines, 601);
}

#[test]
fn includes_hidden_source_but_ignores_generated_directories() {
    let root = test_root();
    fs::create_dir(root.path().join("target")).unwrap();
    fs::write(
        root.path().join("target").join("generated.rs"),
        "let x = 1;\n".repeat(601),
    )
    .unwrap();
    fs::write(root.path().join(".hidden.ts"), "const x = 1;\n".repeat(601)).unwrap();
    fs::write(
        root.path().join(".env.test.ts"),
        "const x = 1;\n".repeat(601),
    )
    .unwrap();
    fs::create_dir_all(root.path().join(".agents").join("skills")).unwrap();
    fs::write(
        root.path().join(".agents").join("custom.ts"),
        "const x = 1;\n".repeat(601),
    )
    .unwrap();
    fs::write(
        root.path().join(".agents").join("skills").join("vendor.ts"),
        "const x = 1;\n".repeat(601),
    )
    .unwrap();

    let violations = check_tree(root.path(), &[]).unwrap();
    assert_eq!(violations.len(), 3);
    assert!(violations.iter().any(|v| v.path == Path::new(".hidden.ts")));
    assert!(
        violations
            .iter()
            .any(|v| v.path == Path::new(".env.test.ts"))
    );
    assert!(
        violations
            .iter()
            .any(|v| v.path == PathBuf::from(".agents").join("custom.ts"))
    );
}

#[test]
fn ignores_android_build_artifacts_but_counts_source() {
    let root = test_root();
    for path in [
        "apps/android/.gradle/checksums.bin",
        "apps/android/.kotlin/cache.bin",
        "apps/android/build/generated.bin",
        "apps/android/app/build/generated.bin",
        "apps/android/gradle/wrapper/gradle-wrapper.jar",
    ] {
        let path = root.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, [0xff]).unwrap();
    }
    for path in [
        "apps/android/app/src/main/source.kt",
        "tools/build/source.rs",
    ] {
        let path = root.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "source\n".repeat(601)).unwrap();
    }

    let violations = check_tree(root.path(), &[]).unwrap();
    assert_eq!(violations.len(), 2);
    assert!(
        violations
            .iter()
            .any(|v| v.path == Path::new("apps/android/app/src/main/source.kt"))
    );
    assert!(
        violations
            .iter()
            .any(|v| v.path == Path::new("tools/build/source.rs"))
    );
}
