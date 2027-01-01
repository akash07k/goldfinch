import { fileURLToPath, URL } from "node:url";
import { join } from "node:path";
import { defineConfig } from "vite-plus";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./apps/web/src", import.meta.url)) } },
  fmt: {},
  test: {
    pool: "threads",
    setupFiles: ["./apps/web/src/test-support/network-guard.ts"],
    server: { deps: { inline: ["@primer/react"] } },
    include: [
      "apps/web/**/*.{test,spec}.{js,jsx,ts,tsx}",
      "packages/contracts/**/*.{test,spec}.{js,jsx,ts,tsx}",
    ],
  },
  run: {
    tasks: {
      check: [
        "vp check --continue-on-error --deny-warnings apps packages tools vite.config.ts package.json",
        "bun run --filter backend typecheck",
        "cargo run --quiet -p goldfinch-line-limit",
      ],
      test: [
        "vp run contracts#build",
        "vp test run",
        "bun run --filter backend test",
        "vp run --no-cache test:tools",
      ],
      "test:tools": `bun --no-install "${join("tools", "test-batches.ts")}" tools`,
      "check:native": [
        "cargo fmt --all --check",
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
      "release:prism": {
        command: `bun --no-install "${join("tools", "prism", "build.ts")}"`,
        cache: false,
      },
      "release:prism:source": {
        command: `bun --no-install "${join("tools", "prism", "build.ts")}" --source`,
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
      "build:android:debug": {
        command: '"apps\\android\\gradlew.bat" -p "apps\\android" --no-daemon assembleDebug',
        cache: false,
      },
      "build:android:release": {
        command: '"apps\\android\\gradlew.bat" -p "apps\\android" --no-daemon assembleRelease',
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
