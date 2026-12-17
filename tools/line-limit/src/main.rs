//! Reports source files that exceed the project line limit.

use std::{path::Path, process::ExitCode};

use goldfinch_line_limit::{Exception, check_tree};

#[expect(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "The command reports check results to its caller through standard streams"
)]
fn main() -> ExitCode {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(Path::parent)
        .expect("line-limit package must be under the workspace root");
    let exceptions = [Exception {
        path: Path::new("apps")
            .join("android")
            .join("app")
            .join("src")
            .join("test")
            .join("java")
            .join("in")
            .join("akashk")
            .join("goldfinch")
            .join("BackendConnectionTest.kt"),
        max_lines: 811,
        reason: "Connection and recovery tests share backend fixtures".into(),
    }];
    match check_tree(root, &exceptions) {
        Ok(violations) if violations.is_empty() => {
            println!("Source files meet the line limit.");
            ExitCode::SUCCESS
        }
        Ok(violations) => {
            for violation in violations {
                eprintln!(
                    "{}: {} nonblank lines exceed the limit of {}",
                    violation.path.display(),
                    violation.lines,
                    violation.max_lines
                );
            }
            ExitCode::FAILURE
        }
        Err(error) => {
            eprintln!("Line-limit check failed: {error}");
            ExitCode::FAILURE
        }
    }
}
