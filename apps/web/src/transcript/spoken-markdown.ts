import { Marked, type Token, type Tokens } from "marked";

const markdown = new Marked({ gfm: true });

function decodeEntities(text: string): string {
  return text.replace(/&(?:#[0-9]+|#x[\da-f]+|[a-z][a-z0-9]+);/giu, (entity) => {
    const element = document.createElement("textarea");
    element.innerHTML = entity;
    return element.value;
  });
}

function inline(tokens: Token[]): string {
  return tokens
    .map((token) => {
      switch (token.type) {
        case "link": {
          const link = token as Tokens.Link;
          return `Link. ${inline(link.tokens)}`;
        }
        case "image":
          return `Image. ${decodeEntities((token as Tokens.Image).text) || "unavailable"}`;
        case "codespan":
          return `Inline code. ${(token as Tokens.Codespan).text}`;
        case "br":
          return " ";
        case "html":
          return "";
        default:
          if ("tokens" in token && Array.isArray(token.tokens)) return inline(token.tokens);
          return "text" in token && typeof token.text === "string"
            ? decodeEntities(token.text)
            : "";
      }
    })
    .join("");
}

function blocks(tokens: Token[]): string {
  const parts = tokens
    .flatMap((token) => {
      switch (token.type) {
        case "heading": {
          const heading = token as Tokens.Heading;
          return [`Heading level ${heading.depth}. ${inline(heading.tokens)}`];
        }
        case "code":
          return [`Code block. ${(token as Tokens.Code).text}`];
        case "list":
          return (token as Tokens.List).items.map((item) => `List item. ${blocks(item.tokens)}`);
        case "table": {
          const table = token as Tokens.Table;
          return [table.header, ...table.rows].map((row) =>
            row.map((cell) => inline(cell.tokens)).join(", "),
          );
        }
        case "blockquote":
          return [blocks((token as Tokens.Blockquote).tokens)];
        case "paragraph":
        case "text":
          return [Array.isArray(token.tokens) ? inline(token.tokens) : String(token.text ?? "")];
        default:
          return [];
      }
    })
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.reduce(
    (result, part) => (result ? `${result}${/[.!?]$/u.test(result) ? " " : ". "}${part}` : part),
    "",
  );
}

function finalInlineTokens(tokens: Token[]): Token[] | undefined {
  const last = tokens.at(-1);
  if (!last) return undefined;
  if (last.type === "list") {
    const item = (last as Tokens.List).items.at(-1);
    return item && finalInlineTokens(item.tokens);
  }
  if (last.type === "blockquote") return finalInlineTokens((last as Tokens.Blockquote).tokens);
  if (
    (last.type === "paragraph" || last.type === "heading" || last.type === "text") &&
    "tokens" in last &&
    Array.isArray(last.tokens)
  )
    return last.tokens;
  return undefined;
}

export function spokenMarkdown(text: string, streaming: boolean): string {
  let tokens = markdown.lexer(text);
  const contents = streaming ? finalInlineTokens(tokens) : undefined;
  if (contents) {
    const pending = contents.findIndex(
      (token, index) =>
        token.type === "text" &&
        contents.slice(index + 1).every((part) => part.type === "text" || part.type === "link") &&
        /\[[^\]\n]+\]\([^\s)]*$/u.test(
          contents
            .slice(index)
            .map((part) => part.raw)
            .join(""),
        ),
    );
    const trailing = contents.at(-1);
    const unfinished =
      trailing?.type === "text"
        ? /(?:^|\s)(\*\*|__|`+)(?=\S)(?![\s\S]*\1)[^\n]+$/u.exec(trailing.raw)
        : null;
    if (pending >= 0) tokens = markdown.lexer(`${text})`);
    else if (unfinished) tokens = markdown.lexer(`${text}${unfinished[1]}`);
  }
  return blocks(tokens);
}
