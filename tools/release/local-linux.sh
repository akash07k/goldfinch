#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"
for command in bun git tar wslpath; do
  if ! command -v "$command" >/dev/null; then
    echo "WSL requires $command on PATH." >&2
    exit 1
  fi
done
if [[ "$(bun --version)" != "1.5.0" && -x "$HOME/.bun/bin/bun" ]] &&
  [[ "$("$HOME/.bun/bin/bun" --version)" == "1.5.0" ]]; then
  export PATH="$HOME/.bun/bin:$PATH"
fi
if [[ "$(bun --version)" != "1.5.0" || "$(uname -sm)" != "Linux x86_64" ]]; then
  echo "WSL requires Linux x64 and Bun 1.5.0." >&2
  exit 1
fi
if [[ "${1:-}" == "--check" && $# == 1 ]]; then
  exit 0
fi
if [[ $# != 3 ]]; then
  echo "Expected the Windows checkout path, commit, and Linux archive." >&2
  exit 1
fi

source="$(wslpath -u "$1")"
commit="$2"
archive="$(wslpath -u "$3")"
work="$(mktemp -d "${TMPDIR:-/tmp}/goldfinch-local-release-XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
git clone --no-hardlinks --no-checkout -- "$source" "$work/repo"
cd "$work/repo"
git checkout --detach "$commit"
if [[ "$(git rev-parse HEAD)" != "$commit" ]]; then
  echo "The Linux checkout does not match the tagged commit." >&2
  exit 1
fi
bun install --frozen-lockfile
bun x --no-install vp run --no-cache contracts#build
bun run --filter backend test
(cd tools/standalone && bun --no-install test --timeout=30000 stage.test.ts)
mkdir "$work/package" "$work/home" "$work/home/agent"
tar -xzf "$archive" -C "$work/package"
test -x "$work/package/goldfinch-backend"
cat > "$work/guard.js" <<'JS'
process.env.BUN_OPTIONS = "";
const fs = require("node:fs");
const worker = new (require("node:worker_threads").Worker)("./src/utils/image-resize-worker.ts");
worker.once("message", (message) => fs.writeFileSync(process.env.IMAGE_RESULT, JSON.stringify(message)));
worker.once("error", (error) => fs.writeFileSync(process.env.IMAGE_RESULT, JSON.stringify({ error: error.message })));
worker.postMessage({ inputBytes: new Uint8Array(fs.readFileSync(process.env.IMAGE_FIXTURE)), mimeType: "image/png" });
JS
bun -e '
const [executable, home] = Bun.argv.slice(1);
const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
const port = reservation.port;
reservation.stop();
const backend = Bun.spawn([executable, "--host", "127.0.0.1", "--port", String(port), "--data-dir", `${home}/data`], {
  env: {
    PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: `${home}/agent`, PI_OFFLINE: "1",
    BUN_OPTIONS: `--require=${home}/../guard.js`,
    IMAGE_RESULT: `${home}/image.json`,
    IMAGE_FIXTURE: `${home}/../repo/apps/desktop/src-tauri/icons/32x32.png`,
  },
  stdout: "pipe",
  stderr: "pipe",
});
const timer = setTimeout(() => backend.kill(), 20_000);
let checked = false;
try {
  const reader = backend.stdout.getReader();
  let output = "";
  while (!output.includes("listening at")) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error(`Linux package failed to start: ${await new Response(backend.stderr).text()}`);
    output += new TextDecoder().decode(chunk.value);
  }
  const response = await fetch(`http://127.0.0.1:${port}`);
  if (!response.ok || !(await response.text()).includes("<!doctype html>")) {
    throw new Error("Linux package did not serve its frontend.");
  }
  const image = Bun.file(`${home}/image.json`);
  const deadline = Date.now() + 10_000;
  while (!(await image.exists()) && Date.now() < deadline) await Bun.sleep(50);
  if (!(await image.exists())) throw new Error("Linux package image worker did not respond.");
  const result = await image.json();
  if (result.result?.width !== 32 || result.result?.height !== 32) {
    throw new Error(`Linux package image worker failed: ${JSON.stringify(result)}`);
  }
  checked = true;
} finally {
  clearTimeout(timer);
  if (backend.exitCode === null) backend.kill("SIGTERM");
  if (await backend.exited !== 0 && checked) throw new Error("Linux package did not shut down cleanly.");
}
' "$work/package/goldfinch-backend" "$work/home"
