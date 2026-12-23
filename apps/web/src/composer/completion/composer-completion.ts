export type CompletionContext =
  | { kind: "command"; start: number; end: number; prefix: string }
  | { kind: "arguments"; start: number; end: number; command: string; prefix: string }
  | { kind: "path"; start: number; end: number; prefix: string; quoted: boolean };

/** An accepted directory, whose removed `@` still lets completion continue inside it. */
export type PathTrigger = { before: string; inserted: string };

export function completionAt(
  text: string,
  start: number,
  end: number,
  trigger?: PathTrigger,
): CompletionContext | null {
  if (start !== end) return null;
  const before = text.slice(0, start);
  if (trigger && before.startsWith(trigger.before)) {
    const token = before.slice(trigger.before.length);
    if (token.startsWith(trigger.inserted) && /^(?:"[^"\r\n]*|[^\s"'@]*)$/u.test(token)) {
      const quoted = token.startsWith('"');
      return {
        kind: "path",
        start: trigger.before.length,
        end: start,
        prefix: token.slice(quoted ? 1 : 0),
        quoted,
      };
    }
  }
  const path = /(?:^|[\s([{<`])(@(?:"[^"\r\n]*|[^\s"'@]*))$/u.exec(before);
  if (path) {
    const token = path[1];
    if (!token) return null;
    const quoted = token.startsWith('@"');
    return {
      kind: "path",
      start: start - token.length,
      end: start,
      prefix: token.slice(quoted ? 2 : 1),
      quoted,
    };
  }
  const command = /^(\s*)\/([^\s/]*)$/u.exec(before);
  if (command) {
    return {
      kind: "command",
      start: command[1]?.length ?? 0,
      end: start,
      prefix: command[2] ?? "",
    };
  }
  const argumentsMatch = /^(\s*\/([^\s/]+)[ \t])([\s\S]*)$/u.exec(before);
  if (argumentsMatch?.[1] && argumentsMatch[2] !== undefined) {
    return {
      kind: "arguments",
      start: argumentsMatch[1].length,
      end: start,
      command: argumentsMatch[2],
      prefix: argumentsMatch[3] ?? "",
    };
  }
  return null;
}

export function matchesCommand(name: string, prefix: string) {
  const query = prefix.toLowerCase();
  const matches = (value: string) => {
    let index = 0;
    for (const character of value.toLowerCase()) {
      if (character === query[index]) index++;
    }
    return index === query.length;
  };
  return matches(name) || (name.startsWith("skill:") && matches(name.slice(6)));
}

export function applyCompletion(
  text: string,
  context: CompletionContext,
  value: string,
  directory = false,
) {
  let inserted = value;
  let cursorOffset: number;
  let after = text.slice(context.end);
  if (context.kind === "command") inserted = `/${value} `;
  if (context.kind === "path") {
    // Without its "@", a path must not read as a shell or slash command when it starts the message.
    const path = value.startsWith("!") ? `./${value}` : value;
    const quoted = context.quoted || /[\s"']/u.test(path) || path.startsWith("/");
    inserted = quoted ? `"${path}"` : path;
    if (context.quoted && after.startsWith('"')) after = after.slice(1);
    if (!directory) inserted += " ";
  }
  cursorOffset = inserted.length;
  if (context.kind === "path" && directory && inserted.endsWith('"')) cursorOffset--;
  const before = text.slice(0, context.start);
  return {
    text: before + inserted + after,
    caret: context.start + cursorOffset,
    ...(context.kind === "path" && directory
      ? { trigger: { before, inserted: inserted.slice(0, cursorOffset) } }
      : {}),
  };
}
