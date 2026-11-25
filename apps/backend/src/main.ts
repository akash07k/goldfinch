import { runBackendProcess } from "./runtime/process";

const [ownerName, pipePath, ...extra] = process.argv.slice(2);
if (!ownerName || !pipePath || extra.length > 0) {
  console.error("Backend requires a session owner and native control pipe.");
  process.exitCode = 1;
} else {
  try {
    await runBackendProcess(ownerName, pipePath, process.stdin);
  } catch {
    console.error("Backend startup or shutdown failed.");
    process.exitCode = 1;
  }
}
