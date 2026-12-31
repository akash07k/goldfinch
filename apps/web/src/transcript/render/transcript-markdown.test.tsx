// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import { toastForeground } from "../../feedback/foreground-toast";
import { TranscriptMarkdown } from "./transcript-markdown";

vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each([true, false])("renders Markdown safely with streaming=%s", (streaming) => {
  const html = renderToStaticMarkup(
    <TranscriptMarkdown
      text={
        "**Hello**\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) [good](https://example.com)\n\n![tracker](https://example.com/tracker)"
      }
      streaming={streaming}
    />,
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector("strong")?.textContent).toBe("Hello");
  expect(doc.querySelector("table")?.textContent).toContain("12");
  expect(doc.querySelector("script")).toBeNull();
  expect(doc.querySelector("img")).toBeNull();
  expect(doc.body.textContent).toContain("Image: tracker");
  expect(doc.querySelector('a[href^="javascript:"]')).toBeNull();
  const link = doc.querySelector('a[href="https://example.com/"]');
  expect(link?.textContent).toBe("good (opens in a new tab)");
  expect(link?.getAttribute("target")).toBe("_blank");
});

it("names the desktop link destination", () => {
  window.__TAURI__ = { core: { invoke: vi.fn() } };
  try {
    const html = renderToStaticMarkup(
      <TranscriptMarkdown text="[good](https://example.com)" streaming={false} />,
    );
    expect(html).toContain("(opens in the default application)");
  } finally {
    delete window.__TAURI__;
  }
});

it.each([
  ["nested", ["H3", "H4", "H5", "H6", "H6", "H6"]],
  ["authored", ["H1", "H2", "H3", "H4", "H5", "H6"]],
] as const)("renders %s Markdown heading levels", (headingLevels, expected) => {
  const html = renderToStaticMarkup(
    <TranscriptMarkdown
      text={"# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six"}
      streaming={false}
      headingLevels={headingLevels}
    />,
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect([...doc.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((item) => item.tagName)).toEqual(
    expected,
  );
});

it("labels multiple code regions with their message and source position", () => {
  const html = renderToStaticMarkup(
    <TranscriptMarkdown
      text={"```js\nfirst\n```\n\n```js\nsecond\n```"}
      streaming={false}
      messageLabel="assistant message 4, part 1"
    />,
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(
    [...doc.querySelectorAll('[role="region"]')].map((item) => item.getAttribute("aria-label")),
  ).toEqual([
    "Code block at line 1 in assistant message 4, part 1",
    "Code block at line 5 in assistant message 4, part 1",
  ]);
});

it("distinguishes streamed code blocks within the same Markdown section", () => {
  const html = renderToStaticMarkup(
    <TranscriptMarkdown
      text={"> ```js\n> first\n> ```\n>\n> ```js\n> second\n> ```"}
      streaming
      messageLabel="assistant message 1, part 1"
    />,
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  const names = [...doc.querySelectorAll('[data-slot="code-block-copy-button"]')].map((item) =>
    item.getAttribute("aria-label"),
  );
  expect(names).toHaveLength(2);
  expect(new Set(names).size).toBe(2);
});

it("renders an unfinished streamed emphasis and keeps unsafe destinations non-clickable", () => {
  const html = renderToStaticMarkup(
    <TranscriptMarkdown
      text={"[unsafe](file:///C:/secret) [relative](/api/events)\n\n**Unfinished"}
      streaming
    />,
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector("strong")?.textContent).toBe("Unfinished");
  expect(doc.querySelectorAll("a")).toHaveLength(0);
  expect(doc.body.textContent).toContain("unsafe");
  expect(doc.body.textContent).toContain("relative");
});

it.each([true, false])(
  "copies individual code blocks safely with streaming=%s",
  async (streaming) => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <TranscriptMarkdown
          text={"Inline `word`.\n\n```js\nfirst()\n```\n\n```\nsecond\nline\n```"}
          streaming={streaming}
        />,
      ),
    );
    const buttons = [
      ...container.querySelectorAll<HTMLButtonElement>('[data-slot="code-block-copy-button"]'),
    ];
    expect(buttons).toHaveLength(2);
    expect(buttons.map((item) => item.getAttribute("aria-label"))).toEqual(
      streaming
        ? [
            "Copy code block in segment 2, line 1 in message",
            "Copy code block in segment 3, line 1 in message",
          ]
        : ["Copy code block at line 3 in message", "Copy code block at line 7 in message"],
    );
    expect(buttons.every((item) => !item.hasAttribute("aria-description"))).toBe(true);
    expect([...container.querySelectorAll("pre")].map((item) => item.tabIndex)).toEqual([0, 0]);
    expect(container.querySelector("p code")?.textContent).toBe("word");
    await act(async () => buttons[0]?.click());
    expect(writeText).toHaveBeenNthCalledWith(1, "first()\n");
    await act(async () => buttons[1]?.click());
    expect(writeText).toHaveBeenNthCalledWith(2, "second\nline\n");
    expect(container.textContent).toContain("Cannot copy code: Denied");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledWith("Cannot copy code: Denied", "error");
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  },
);

it("keeps an unfinished code fence inert and copies its current text", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(<TranscriptMarkdown text={"```html\n<script>alert(1)</script>"} streaming />),
  );
  expect(container.querySelector("script")).toBeNull();
  expect(container.querySelector("pre")?.textContent).toContain("<script>alert(1)</script>");
  const button = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Copy code block in segment 1, line 1 in message"]',
  );
  if (!button) throw new Error("Code copy button not found");
  await act(async () => button.click());
  expect(writeText).toHaveBeenCalledWith("<script>alert(1)</script>\n");
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("navigates large content without splitting a character and copies the full original", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const emoji = "\u{1f600}";
  const text = `${"a".repeat(11999)}${emoji}${"b".repeat(12000)}`;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<TranscriptMarkdown text={text} streaming={false} messageLabel="reply" />),
    );
    const previous = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Previous segment in reply"]',
    );
    const next = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Next segment in reply"]',
    );
    const copy = container.querySelector<HTMLButtonElement>('button[aria-label="Copy reply"]');
    if (!previous || !next || !copy) throw new Error("Missing segment controls");
    expect(container.querySelector("pre")?.textContent).toBe("a".repeat(11999));
    expect(previous.getAttribute("aria-disabled")).toBe("true");
    next.focus();
    await act(async () => next.click());
    expect(container.querySelector("pre")?.textContent).toBe(`${emoji}${"b".repeat(11999)}`);
    expect(document.activeElement).toBe(next);
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledWith(text);
    await act(async () => next.click());
    expect(container.querySelector("pre")?.textContent).toBe("b");
    expect(next.getAttribute("aria-disabled")).toBe("true");
    await act(async () => previous.click());
    expect(container.textContent).toContain("Segment 2 of 3");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps a focused streamed code control when content grows beyond the segment threshold", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const prefix = "```js\nfirst()\n```\n\n";
  try {
    await act(async () => root.render(<TranscriptMarkdown text={prefix} streaming />));
    const copy = container.querySelector<HTMLButtonElement>('[data-slot="code-block-copy-button"]');
    if (!copy) throw new Error("Missing code copy button");
    copy.focus();
    await act(async () =>
      root.render(<TranscriptMarkdown text={`${prefix}${"x".repeat(13000)}`} streaming />),
    );
    expect(document.activeElement).toBe(copy);
    expect(container.textContent).toContain("Additional content is available in segments.");
    const show = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Show segments",
    );
    if (!show) throw new Error("Missing segment control");
    show.focus();
    await act(async () => show.click());
    expect((document.activeElement as HTMLElement).getAttribute("aria-label")).toBe(
      "Next segment in message",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(["streaming", "finished"] as const)(
  "copies a complete long nested code block after it grows: %s",
  async (state) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const prefix = "> ```js\n> same\n> ```\n>\n> ```js\n> same\n> ";
    const body = "x".repeat(12050);
    try {
      await act(async () => root.render(<TranscriptMarkdown text={prefix} streaming />));
      const buttons = container.querySelectorAll<HTMLButtonElement>(
        '[data-slot="code-block-copy-button"]',
      );
      expect(buttons).toHaveLength(2);
      const original = buttons[1]!;
      original.focus();
      await act(async () =>
        root.render(<TranscriptMarkdown text={`${prefix}${body}\n> end\n> \`\`\``} streaming />),
      );
      expect(document.activeElement).toBe(original);
      if (state === "finished") {
        await act(async () =>
          root.render(
            <TranscriptMarkdown text={`${prefix}${body}\n> end\n> \`\`\``} streaming={false} />,
          ),
        );
      }
      const current = container.querySelectorAll<HTMLButtonElement>(
        '[data-slot="code-block-copy-button"]',
      )[1];
      if (!current) throw new Error("Missing second code copy button");
      await act(async () => current.click());
      expect(writeText).toHaveBeenCalledOnce();
      expect(writeText.mock.calls[0]?.[0] === `same\n${body}\nend\n`).toBe(true);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  },
);

it("copies long streamed blocks using the renderer's normalized line endings", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const prefix = "```text\r\n";
  const body = "x".repeat(12050);
  try {
    await act(async () => root.render(<TranscriptMarkdown text={prefix} streaming />));
    await act(async () =>
      root.render(<TranscriptMarkdown text={`${prefix}${body}\r\nend\r\n\`\`\``} streaming />),
    );
    const copy = container.querySelector<HTMLButtonElement>('[data-slot="code-block-copy-button"]');
    if (!copy) throw new Error("Missing code copy button");
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledOnce();
    const copied: unknown = writeText.mock.calls[0]?.[0];
    if (typeof copied !== "string") throw new Error("Missing copied code");
    expect(copied.slice(-5)).toBe("\nend\n");
    expect(copied === `${body}\nend\n`).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("copies the currently available text of an unfinished long code block", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const prefix = "```js\n";
  const body = "x".repeat(12050);
  try {
    await act(async () => root.render(<TranscriptMarkdown text={prefix} streaming />));
    await act(async () => root.render(<TranscriptMarkdown text={`${prefix}${body}`} streaming />));
    const copy = container.querySelector<HTMLButtonElement>('[data-slot="code-block-copy-button"]');
    if (!copy) throw new Error("Missing code copy button");
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText.mock.calls[0]?.[0] === `${body}\n`).toBe(true);
    await act(async () =>
      root.render(<TranscriptMarkdown text={`${prefix}${body}tail`} streaming />),
    );
    await act(async () => copy.click());
    expect(writeText.mock.calls[1]?.[0] === `${body}tail\n`).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("copies each streamed block from its own message after both grow", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const content = (body: string) => (
    <>
      <TranscriptMarkdown text={`\`\`\`\n${body}`} streaming messageLabel="first" />
      <TranscriptMarkdown text={`\`\`\`\nother ${body}`} streaming messageLabel="second" />
    </>
  );
  const body = "x".repeat(12050);
  try {
    await act(async () => root.render(content("start")));
    await act(async () => root.render(content(body)));
    const buttons = container.querySelectorAll<HTMLButtonElement>(
      '[data-slot="code-block-copy-button"]',
    );
    expect(buttons).toHaveLength(2);
    await act(async () => buttons[0]!.click());
    await act(async () => buttons[1]!.click());
    expect(writeText.mock.calls[0]?.[0] === `${body}\n`).toBe(true);
    expect(writeText.mock.calls[1]?.[0] === `other ${body}\n`).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
