use serde::Deserialize;
use std::fmt::Write as _;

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
    fn formatted(&self, kind: &str) -> Result<String, String> {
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
        if let Some(stack) = &self.stack {
            write!(output, "; stack={stack}").expect("writing to a String cannot fail");
        }
        Ok(output)
    }
}

pub(super) fn report(
    kind: &'static str,
    diagnostic: Option<FrontendDiagnostic>,
) -> Result<(), String> {
    if let Some(diagnostic) = diagnostic {
        let message = diagnostic.formatted(kind)?;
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
            diagnostic.formatted("uncaught error").unwrap(),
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
            assert!(diagnostic.formatted("uncaught error").is_err());
        }
    }
}
