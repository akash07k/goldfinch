use serde::Deserialize;
use std::{fmt::Write as _, path::Path};

#[path = "frontend_diagnostics_map.rs"]
mod mapping;
use mapping::DiagnosticsMap;

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Classification {
    TypeError,
    RangeError,
    ReferenceError,
    SyntaxError,
    Error,
    Other,
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Location {
    AppSource,
    AppBundle,
    Unknown,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct FrontendDiagnostic {
    classification: Classification,
    location: Location,
    message: Option<String>,
    stack: Option<String>,
    source: Option<String>,
    line: Option<u32>,
    column: Option<u32>,
}

impl FrontendDiagnostic {
    fn formatted(&self, kind: &str, map: Option<&DiagnosticsMap>) -> Result<String, String> {
        let classification = match self.classification {
            Classification::TypeError => "type-error",
            Classification::RangeError => "range-error",
            Classification::ReferenceError => "reference-error",
            Classification::SyntaxError => "syntax-error",
            Classification::Error => "error",
            Classification::Other => "other",
        };
        let location = match self.location {
            Location::AppSource => "app-source",
            Location::AppBundle => "app-bundle",
            Location::Unknown => "unknown",
        };
        if self.line == Some(0) || self.column == Some(0) {
            return Err("Invalid frontend diagnostic location.".into());
        }
        let mut output =
            format!("Frontend: {kind}; classification={classification}; location={location}");
        if let Some(message) = &self.message {
            write!(output, "; message={message}").expect("writing to a String cannot fail");
        }
        if let Some(source) = &self.source {
            write!(output, "; source={source}").expect("writing to a String cannot fail");
        }
        if let Some(line) = self.line {
            write!(output, "; line={line}").expect("writing to a String cannot fail");
        }
        if let Some(column) = self.column {
            write!(output, "; column={column}").expect("writing to a String cannot fail");
        }
        if matches!(self.location, Location::AppBundle)
            && let (Some(source), Some(line), Some(column), Some(map)) =
                (&self.source, self.line, self.column, map)
            && let Some((source, line, column)) = map.original_position(source, line, column)
        {
            write!(
                output,
                "; originalSource={source}; originalLine={line}; originalColumn={column}"
            )
            .expect("writing to a String cannot fail");
        }
        if let Some(stack) = &self.stack {
            write!(output, "; stack={stack}").expect("writing to a String cannot fail");
        }
        Ok(output)
    }
}

pub(super) fn report(
    kind: &'static str,
    diagnostic: Option<FrontendDiagnostic>,
    map_path: Option<&Path>,
) -> Result<(), String> {
    if let Some(diagnostic) = diagnostic {
        let map = if matches!(diagnostic.location, Location::AppBundle) {
            map_path.and_then(|path| match DiagnosticsMap::read(path) {
                Ok(map) => Some(map),
                Err(error) => {
                    log::warn!("{error}");
                    None
                }
            })
        } else {
            None
        };
        let message = diagnostic.formatted(kind, map.as_ref())?;
        log::error!(target: "goldfinch::frontend", "{message}");
    } else {
        log::error!(target: "goldfinch::frontend", "Frontend: {kind}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_frontend_details_and_rejects_invalid_fields() {
        let diagnostic: FrontendDiagnostic = serde_json::from_str(
            r#"{"classification":"type-error","location":"unknown","message":"fixture failure","source":"https://example.test/a.js","line":42,"column":3,"stack":"TypeError: fixture failure\n at source"}"#,
        )
        .unwrap();
        assert_eq!(
            diagnostic.formatted("uncaught error", None).unwrap(),
            "Frontend: uncaught error; classification=type-error; location=unknown; message=fixture failure; source=https://example.test/a.js; line=42; column=3; stack=TypeError: fixture failure\n at source"
        );

        for json in [
            r#"{"classification":"secret","location":"unknown"}"#,
            r#"{"classification":"error","location":"C:\\private"}"#,
            r#"{"classification":"error","location":"unknown","unexpected":"value"}"#,
        ] {
            assert!(serde_json::from_str::<FrontendDiagnostic>(json).is_err());
        }
        for json in [
            r#"{"classification":"error","location":"app-bundle","line":0}"#,
            r#"{"classification":"error","location":"unknown","column":0}"#,
        ] {
            let diagnostic: FrontendDiagnostic = serde_json::from_str(json).unwrap();
            assert!(diagnostic.formatted("uncaught error", None).is_err());
        }
    }

    #[test]
    fn maps_bundle_errors_without_changing_original_details() {
        let diagnostic: FrontendDiagnostic = serde_json::from_str(
            r#"{"classification":"error","location":"app-bundle","message":"broken","source":"http://tauri.localhost/assets/index.js","line":1,"column":1}"#,
        )
        .unwrap();
        let map: DiagnosticsMap = serde_json::from_str(
            r#"{"formatVersion":1,"assets":[{"asset":"/assets/index.js","version":3,"sources":["../src/main.ts"],"mappings":"AAAA"}]}"#,
        )
        .unwrap();
        let formatted = diagnostic.formatted("uncaught error", Some(&map)).unwrap();
        assert!(formatted.contains("message=broken"));
        assert!(formatted.contains("source=http://tauri.localhost/assets/index.js"));
        assert!(
            formatted.contains("originalSource=../src/main.ts; originalLine=1; originalColumn=1")
        );
    }

    #[test]
    fn missing_map_does_not_suppress_diagnostic() {
        let diagnostic: FrontendDiagnostic = serde_json::from_str(
            r#"{"classification":"error","location":"app-bundle","message":"broken","source":"http://tauri.localhost/assets/index.js","line":1,"column":1}"#,
        )
        .unwrap();
        assert!(
            report(
                "uncaught error",
                Some(diagnostic),
                Some(Path::new("missing-map.json"))
            )
            .is_ok()
        );
    }
}
