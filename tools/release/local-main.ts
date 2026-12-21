import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { checkLocalReleaseTools } from "./local-build";
import { githubDuplicates } from "./duplicates";
import { localReleaseArguments, publishLocalRelease } from "./local";
import { prepareRelease, requireLocalReleaseRouting, resumeLocalRelease } from "./release";

async function ask(message: string) {
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    return await prompt.question(`${message}\n`);
  } finally {
    prompt.close();
  }
}

try {
  const { tag, wslChecks } = localReleaseArguments(Bun.argv.slice(2));
  const root = process.cwd();
  await checkLocalReleaseTools(root, { wslChecks });
  await requireLocalReleaseRouting(root, "HEAD");
  const release = tag
    ? await resumeLocalRelease(root, tag)
    : await prepareRelease(root, ask, console.log, { local: true, duplicates: githubDuplicates });
  if (release) await publishLocalRelease(root, release, ask, console.log, { wslChecks });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
