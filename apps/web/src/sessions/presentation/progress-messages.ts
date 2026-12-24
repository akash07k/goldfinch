import type { WorkingMessageStyle } from "contracts";
import type { ProgressTheme } from "./progress-theme";
import { energetic, finch, witty } from "./progress-themes-lively";
import { calm, mischievous, plain, romantic } from "./progress-themes-mood";
import { detective, kitchen, space } from "./progress-themes-world";

const themes: Record<Exclude<WorkingMessageStyle, "mixed">, ProgressTheme> = {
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
const allThemes = Object.values(themes);

export type ProgressBags = Partial<Record<WorkingMessageStyle, string[]>>;

// Draws from the style's bag without replacement, so no message repeats until all have played.
export function nextProgressMessage(bags: ProgressBags, style: WorkingMessageStyle) {
  const bag = (bags[style] ??= []);
  if (!bag.length) {
    const chosen = style === "mixed" ? allThemes : [themes[style]];
    bag.push(...chosen.flatMap((theme) => theme.messages));
    for (let index = bag.length - 1; index > 0; index--) {
      const other = Math.floor(Math.random() * (index + 1));
      [bag[index], bag[other]] = [bag[other]!, bag[index]!];
    }
  }
  return bag.pop()!;
}

export function elapsedMessage(minutes: number, style: WorkingMessageStyle) {
  const line =
    style === "mixed"
      ? allThemes[(minutes - 1) % allThemes.length]!.elapsed[0]
      : themes[style].elapsed[(minutes - 1) % 3]!;
  return line.replace("{time}", minutes === 1 ? "1 minute" : `${minutes} minutes`);
}
