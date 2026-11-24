use serde::Deserialize;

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
    line: Option<u32>,
}

impl FrontendDiagnostic {
    fn checked(&self) -> Result<(&'static str, &'static str, Option<u32>), String> {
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
        if self.line.is_some_and(|line| {
            line == 0 || line > 1_000_000 || matches!(self.location, Location::Unknown)
        }) {
            return Err("Invalid frontend diagnostic location.".into());
        }
        Ok((classification, location, self.line))
    }
}

pub(super) fn report(
    kind: &'static str,
    diagnostic: Option<FrontendDiagnostic>,
) -> Result<(), String> {
    if let Some(diagnostic) = diagnostic {
        let (classification, location, line) = diagnostic.checked()?;
        if let Some(line) = line {
            log::error!(target: "goldfinch::frontend", "Frontend: {kind}; classification={classification}; location={location}; line={line}");
        } else {
            log::error!(target: "goldfinch::frontend", "Frontend: {kind}; classification={classification}; location={location}");
        }
    } else {
        log::error!(target: "goldfinch::frontend", "Frontend: {kind}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_fixed_classifications_and_bounded_app_locations() {
        let diagnostic: FrontendDiagnostic = serde_json::from_str(
            r#"{"classification":"type-error","location":"app-source","line":42}"#,
        )
        .unwrap();
        assert_eq!(
            diagnostic.checked().unwrap(),
            ("type-error", "app-source", Some(42))
        );

        for json in [
            r#"{"classification":"secret","location":"unknown"}"#,
            r#"{"classification":"error","location":"C:\\private"}"#,
            r#"{"classification":"error","location":"unknown","message":"secret"}"#,
        ] {
            assert!(serde_json::from_str::<FrontendDiagnostic>(json).is_err());
        }
        for json in [
            r#"{"classification":"error","location":"app-bundle","line":0}"#,
            r#"{"classification":"error","location":"app-bundle","line":1000001}"#,
            r#"{"classification":"error","location":"unknown","line":1}"#,
        ] {
            let diagnostic: FrontendDiagnostic = serde_json::from_str(json).unwrap();
            assert!(diagnostic.checked().is_err());
        }
    }
}
