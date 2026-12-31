use serde::{Deserialize, Serialize};

/// One labeled field in a structured announcement.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DetailField {
    /// Field label.
    pub label: String,
    /// Field value.
    pub value: String,
}

/// Optional structured details accompanying an announcement.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
#[serde(untagged, deny_unknown_fields)]
pub enum AnnouncementDetails {
    /// A titled list of labeled fields.
    Fields {
        /// Details title.
        title: String,
        /// Fields to present.
        fields: Vec<DetailField>,
    },
    /// A titled text description.
    Text {
        /// Details title.
        title: String,
        /// Details text.
        text: String,
    },
}
