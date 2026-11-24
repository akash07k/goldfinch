use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "mode", rename_all = "lowercase", deny_unknown_fields)]
pub enum Connection {
    #[default]
    Local,
    Remote {
        endpoint: String,
    },
}

impl Connection {
    pub fn validate(self) -> Result<Self, String> {
        let Self::Remote { endpoint } = self else {
            return Ok(self);
        };
        let url = tauri::Url::parse(&endpoint)
            .map_err(|_| "Enter a valid HTTP or HTTPS backend address.".to_owned())?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(
                "Enter an HTTP or HTTPS backend address without credentials, query or fragment."
                    .into(),
            );
        }
        Ok(Self::Remote {
            endpoint: url.as_str().trim_end_matches('/').to_owned(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_remote_addresses_and_preserves_local_mode() {
        assert_eq!(Connection::Local.validate().unwrap(), Connection::Local);
        assert_eq!(
            Connection::Remote {
                endpoint: "https://example.test/proxy/".into()
            }
            .validate()
            .unwrap(),
            Connection::Remote {
                endpoint: "https://example.test/proxy".into()
            }
        );
        for endpoint in [
            "ftp://example.test",
            "https://user:password@example.test",
            "http://example.test/?secret=value",
            "http://example.test/#fragment",
            "not a url",
        ] {
            assert!(
                Connection::Remote {
                    endpoint: endpoint.into()
                }
                .validate()
                .is_err()
            );
        }
    }
}
