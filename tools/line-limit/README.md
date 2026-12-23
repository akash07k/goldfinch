# Source line limit

Run `cargo run -p goldfinch-line-limit` from the repository root. A file may
have at most 600 nonblank lines, including comments. It skips generated and vendored
directories and known non-source assets and configuration files. Unrecognized
file types are checked conservatively. Unreadable or non-UTF-8 files and
unexpected symbolic links are errors.

No exceptions are configured. Maintainer-approved exceptions in `src\main.rs`
must specify an exact path, a higher finite limit, and a reason.
