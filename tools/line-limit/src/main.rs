use std::{path::Path, process::ExitCode};

use goldfinch_line_limit::check_tree;

fn main() -> ExitCode {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(Path::parent)
        .expect("line-limit package must be under the workspace root");
    match check_tree(root, &[]) {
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
