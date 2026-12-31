import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  finch,
  energetic,
  witty,
} from "../../web/src/sessions/presentation/progress-themes-lively";
import {
  calm,
  mischievous,
  plain,
  romantic,
} from "../../web/src/sessions/presentation/progress-themes-mood";
import {
  detective,
  kitchen,
  space,
} from "../../web/src/sessions/presentation/progress-themes-world";

const themes = {
  finch,
  energetic,
  witty,
  calm,
  space,
  kitchen,
  detective,
  romantic,
  mischievous,
  plain,
};

for (const [name, theme] of Object.entries(themes)) {
  if (theme.messages.length !== 50)
    throw new Error(`Progress theme "${name}" must contain exactly 50 messages.`);
  if (theme.elapsed.length !== 3 || theme.elapsed.some((line) => !line.includes("{time}")))
    throw new Error(`Progress theme "${name}" must contain three elapsed-time templates.`);
  if (theme.messages.some((message) => !message.trim()))
    throw new Error(`Progress theme "${name}" contains an empty message.`);
}

const output = process.argv[2];
if (!output) throw new Error("Provide an output directory.");
await mkdir(output, { recursive: true });
await writeFile(join(output, "feedback-themes.json"), JSON.stringify({ themes }, null, 2) + "\n");
