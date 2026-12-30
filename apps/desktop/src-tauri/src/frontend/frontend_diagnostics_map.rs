use std::{fs::File, io::Read, path::Path};

use serde::Deserialize;

const MAX_MAP_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DiagnosticsMap {
    format_version: u32,
    assets: Vec<AssetMap>,
}

#[derive(Deserialize)]
struct AssetMap {
    asset: String,
    version: u32,
    sources: Vec<String>,
    mappings: String,
}

fn decode_vlq(segment: &str) -> Option<Vec<i64>> {
    let mut values = Vec::new();
    let mut value = 0_u64;
    let mut shift = 0_u32;
    for byte in segment.bytes() {
        let digit = match byte {
            b'A'..=b'Z' => u64::from(byte - b'A'),
            b'a'..=b'z' => u64::from(byte - b'a' + 26),
            b'0'..=b'9' => u64::from(byte - b'0' + 52),
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        let bits = digit & 31;
        let part = bits.checked_shl(shift)?;
        if part >> shift != bits {
            return None;
        }
        value = value.checked_add(part)?;
        if digit & 32 == 0 {
            let magnitude = i64::try_from(value >> 1).ok()?;
            values.push(if value & 1 == 1 {
                -magnitude
            } else {
                magnitude
            });
            if values.len() > 5 {
                return None;
            }
            value = 0;
            shift = 0;
        } else {
            shift = shift.checked_add(5)?;
        }
    }
    (shift == 0 && !values.is_empty()).then_some(values)
}

fn original_position(
    map: &AssetMap,
    generated_line: u32,
    generated_column: u32,
) -> Option<(&str, u32, u32)> {
    if generated_line == 0 || generated_column == 0 {
        return None;
    }
    let mut source_index = 0_i64;
    let mut original_line = 0_i64;
    let mut original_column = 0_i64;
    let mut best = None;
    for (line_index, line) in map.mappings.split(';').enumerate() {
        let line_number = u32::try_from(line_index.checked_add(1)?).ok()?;
        if line_number > generated_line {
            break;
        }
        let mut generated = 0_i64;
        for segment in line.split(',').filter(|segment| !segment.is_empty()) {
            let values = decode_vlq(segment)?;
            let next_generated = generated.checked_add(*values.first()?)?;
            if next_generated < generated {
                return None;
            }
            generated = next_generated;
            if values.len() == 1 {
                if line_number == generated_line && generated < i64::from(generated_column) {
                    best = None;
                }
                continue;
            }
            if values.len() != 4 && values.len() != 5 {
                return None;
            }
            source_index = source_index.checked_add(values[1])?;
            original_line = original_line.checked_add(values[2])?;
            original_column = original_column.checked_add(values[3])?;
            if source_index < 0 || original_line < 0 || original_column < 0 {
                return None;
            }
            if line_number == generated_line && generated < i64::from(generated_column) {
                let source = map.sources.get(usize::try_from(source_index).ok()?)?;
                if source.chars().any(char::is_control) {
                    return None;
                }
                best = Some((
                    source.as_str(),
                    u32::try_from(original_line.checked_add(1)?).ok()?,
                    u32::try_from(original_column.checked_add(1)?).ok()?,
                ));
            }
        }
    }
    best
}

impl DiagnosticsMap {
    pub(super) fn read(path: &Path) -> Result<Self, String> {
        let file = File::open(path)
            .map_err(|error| format!("Cannot read frontend diagnostics map: {error}"))?;
        let mut contents = Vec::new();
        file.take(MAX_MAP_BYTES + 1)
            .read_to_end(&mut contents)
            .map_err(|error| format!("Cannot read frontend diagnostics map: {error}"))?;
        if u64::try_from(contents.len()).map_err(|error| error.to_string())? > MAX_MAP_BYTES {
            return Err("Frontend diagnostics map exceeds its size limit.".into());
        }
        let map: Self = serde_json::from_slice(&contents)
            .map_err(|error| format!("Invalid frontend diagnostics map: {error}"))?;
        if map.format_version != 1 {
            return Err("Unsupported frontend diagnostics map version.".into());
        }
        Ok(map)
    }

    pub(super) fn original_position(
        &self,
        source: &str,
        line: u32,
        column: u32,
    ) -> Option<(&str, u32, u32)> {
        let asset = source.find("/assets/").map(|index| &source[index..])?;
        let asset = asset.split(['?', '#']).next()?;
        let map = self
            .assets
            .iter()
            .find(|map| map.version == 3 && map.asset == asset)?;
        original_position(map, line, column)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(mappings: &str) -> AssetMap {
        AssetMap {
            asset: "/assets/index.js".into(),
            version: 3,
            sources: vec!["../src/main.ts".into()],
            mappings: mappings.into(),
        }
    }

    #[test]
    fn resolves_and_clears_unmapped_segments() {
        let map = asset("AAAA,C,CACA");
        assert_eq!(
            original_position(&map, 1, 1),
            Some(("../src/main.ts", 1, 1))
        );
        assert_eq!(original_position(&map, 1, 2), None);
        assert_eq!(
            original_position(&map, 1, 3),
            Some(("../src/main.ts", 2, 1))
        );
    }

    #[test]
    fn rejects_truncated_overflowing_and_invalid_mappings() {
        for mappings in ["g", "/////////////////////////", "D", "AADA", "AAAA,/////"] {
            assert_eq!(
                original_position(&asset(mappings), 1, 1),
                None,
                "{mappings}"
            );
        }
    }
}
