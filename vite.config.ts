import { fileURLToPath, URL } from "node:url";
import { join } from "node:path";
import { defineConfig } from "vite-plus";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./apps/web/src", import.meta.url)) } },
  fmt: {},
  test: {
    setupFiles: ["./apps/web/src/test-support/network-guard.ts"],
    server: { deps: { inline: ["@primer/react"] } },
    include: [
      "apps/web/**/*.{test,spec}.{js,jsx,ts,tsx}",
      "packages/contracts/**/*.{test,spec}.{js,jsx,ts,tsx}",
    ],
  },
  run: {
    tasks: {
      build: ["vp run contracts#build", "vp run web#build", "cargo build -p goldfinch"],
      check: [
        "vp check --continue-on-error --deny-warnings apps packages tools vite.config.ts package.json",
        "bun run --filter backend typecheck",
        "cargo run --quiet -p goldfinch-line-limit",
      ],
      test: [
        "vp test run",
        "bun run --filter backend test",
        `bun --no-install test --parallel=4 "${join("tools", "native-test.test.ts")}" "${join("tools", "portable", "stage.test.ts")}" "${join("tools", "portable", "compile.test.ts")}" "${join("tools", "portable", "workspace.test.ts")}" "${join("tools", "portable", "feed.test.ts")}" "${join("tools", "standalone", "stage.test.ts")}" "${join("tools", "standalone", "compile.test.ts")}" "${join("tools", "release", "notes.test.ts")}" "${join("tools", "release", "notes-cli.test.ts")}" "${join("tools", "release", "metadata.test.ts")}" "${join("tools", "release", "predecessor.test.ts")}" "${join("tools", "release", "inspect.test.ts")}" "${join("tools", "release", "archive.test.ts")}" "${join("tools", "release", "draft.test.ts")}" "${join("tools", "release", "publish.test.ts")}" "${join("tools", "release", "github.test.ts")}" "${join("tools", "release", "github-publication.test.ts")}" "${join("tools", "release", "checks.test.ts")}" "${join("tools", "release", "assets.test.ts")}" "${join("tools", "release", "files.test.ts")}" "${join("tools", "release", "release.test.ts")}" "${join("tools", "release", "release-changelog.test.ts")}" "${join("tools", "release", "local-build.test.ts")}" "${join("tools", "release", "local.test.ts")}"`,
        `bun --no-install test "${join("tools", "release", "duplicates.test.ts")}" "${join("tools", "release", "route.test.ts")}"`,
      ],
      "check:native": [
        "cargo fmt --all --check",
        "cargo check -p goldfinch",
        "cargo clippy --workspace --all-targets --all-features -- -D warnings",
        `bun --no-install "${join("tools", "native-test.ts")}"`,
        "cargo test -p goldfinch-line-limit",
      ],
      cleanup: {
        command: "cargo clean --profile dev -p goldfinch",
        cache: false,
      },
      release: {
        command: `bun --no-install "${join("tools", "release", "main.ts")}"`,
        cache: false,
      },
      "release:notes": {
        command: `bun --no-install "${join("tools", "release", "notes-main.ts")}"`,
        cache: false,
      },
      "release:local": {
        command: `bun --no-install "${join("tools", "release", "local-main.ts")}"`,
        cache: false,
      },
      "build:portable": {
        command: 'bun --no-install "tools\\portable\\build.ts"',
        cache: false,
      },
      "build:standalone": {
        command: `bun --no-install "${join("tools", "standalone", "build.ts")}"`,
        cache: false,
      },
      "build:velopack": {
        command: 'bun --no-install "tools\\portable\\build.ts" --velopack',
        cache: false,
      },
      "build:debug": {
        command: 'bun --no-install "tools\\portable\\build.ts" --debug',
        cache: false,
      },
    },
  },
  lint: {
    plugins: ["react", "typescript", "oxc"],
    rules: {
      "react/rules-of-hooks": "error",
      "react/only-export-components": ["warn", { allowConstantExport: true }],
      "vite-plus/prefer-vite-plus-imports": "error",
    },
    options: {
      typeAware: true,
      typeCheck: true,
    },
    jsPlugins: [
      {
        name: "vite-plus",
        specifier: "vite-plus/oxlint-plugin",
      },
    ],
  },
});
