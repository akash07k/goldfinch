import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { draftReleaseNotes } from "./release";

async function ask(message: string) {
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    return await prompt.question(`${message}\n`);
  } finally {
    prompt.close();
  }
}

try {
  console.log(await draftReleaseNotes(process.cwd(), ask));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
