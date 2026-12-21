import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { prepareRelease } from "./release";
import { githubDuplicates } from "./duplicates";

async function ask(message: string) {
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    return await prompt.question(`${message}\n`);
  } finally {
    prompt.close();
  }
}

try {
  await prepareRelease(process.cwd(), ask, console.log, { duplicates: githubDuplicates });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
