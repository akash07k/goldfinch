use std::{borrow::Cow, collections::BTreeMap, fs, path::Path};

use tauri::{
    Assets, Context, Wry,
    utils::assets::{AssetKey, AssetsIter, CspHash},
};

struct FixtureAssets(BTreeMap<String, Vec<u8>>);

impl Assets<Wry> for FixtureAssets {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        self.0
            .get(key.as_ref())
            .map(|bytes| Cow::Borrowed(bytes.as_slice()))
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(
            self.0
                .iter()
                .map(|(key, value)| (Cow::Borrowed(key.as_str()), Cow::Borrowed(value.as_slice()))),
        )
    }

    fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

pub fn use_frontend(context: &mut Context<Wry>, package: &Path) {
    let mut assets: BTreeMap<String, Vec<u8>> = context
        .assets()
        .iter()
        .map(|(key, _)| {
            let value = context.assets().get(&key.as_ref().into()).unwrap();
            (key.into_owned(), value.into_owned())
        })
        .collect();
    let frontend = package.join("app").join("frontend");
    add_directory(&mut assets, &frontend, &frontend);
    context.set_assets(Box::new(FixtureAssets(assets)));
}

fn add_directory(assets: &mut BTreeMap<String, Vec<u8>>, root: &Path, directory: &Path) {
    for entry in fs::read_dir(directory).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        if entry.file_type().unwrap().is_dir() {
            add_directory(assets, root, &path);
        } else {
            let key = format!(
                "/{}",
                path.strip_prefix(root)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .replace('\\', "/")
            );
            assert!(assets.insert(key, fs::read(path).unwrap()).is_none());
        }
    }
}
