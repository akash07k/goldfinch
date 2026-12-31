import { createContext, isValidElement, useContext, type ComponentProps } from "react";
import {
  Block,
  Streamdown,
  defaultComponents,
  defaultRehypePlugins,
  parseMarkdownIntoBlocks,
  type BlockProps,
  type Components,
  type UrlTransform,
} from "streamdown";
import { CopyableCodeBlock } from "@/components/ui/code-block";
import { hasDesktop } from "../../platform/desktop-detection";
import { SegmentedContent } from "./segmented-content";

type MarkdownNode = {
  type: string;
  tagName?: string;
  position?: { start: { line: number; offset?: number }; end: { offset?: number } };
  properties?: Record<string, unknown>;
  data?: Record<string, unknown>;
  children?: MarkdownNode[];
  value?: string;
};

type MarkdownParser = (text: string) => MarkdownNode;

function preserveCodeLines() {
  return (root: MarkdownNode) => {
    const pending = [root];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.type === "element" && node.tagName === "code" && node.position && node.properties) {
        node.properties.dataGoldfinchSourceLine = node.position.start.line;
        node.properties.dataGoldfinchSourceOffset = node.position.start.offset;
        node.properties.dataGoldfinchSourceEnd = node.position.end.offset;
      }
      for (const child of node.children ?? []) pending.push(child);
    }
  };
}

function retainCodeParser(this: { parse: MarkdownParser }) {
  const parse = this.parse.bind(this);
  return (root: MarkdownNode) => {
    const pending = [root];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.type === "element" && node.tagName === "code")
        node.data = { ...node.data, goldfinchParser: parse };
      for (const child of node.children ?? []) pending.push(child);
    }
  };
}

// Hardening drops source positions and node data, so capture each on its respective side.
const rehypePlugins = [
  defaultRehypePlugins.sanitize,
  preserveCodeLines,
  defaultRehypePlugins.harden,
  retainCodeParser,
];
const DefaultCode = defaultComponents.code;
// A new object on each render would make Streamdown process finished messages again.
const linkSafety = { enabled: false };
const MessageLabel = createContext("message");
type MarkdownSourceState = {
  text: string;
  visible: string;
};
const MarkdownSource = createContext<MarkdownSourceState | null>(null);
const StreamBlock = createContext<{ index: number; content: string } | undefined>(undefined);
function MarkdownBlock(props: BlockProps) {
  return (
    <StreamBlock.Provider value={{ index: props.index, content: props.content }}>
      <Block {...props} />
    </StreamBlock.Provider>
  );
}

function completeCode(
  source: MarkdownSourceState,
  block: { index: number; content: string } | undefined,
  offset: number | undefined,
  preview: string,
  parser: MarkdownParser | undefined,
) {
  const full = block ? parseMarkdownIntoBlocks(source.text)[block.index] : source.text;
  const visible = block?.content ?? source.visible;
  if (!full?.startsWith(visible) || !parser || offset === undefined)
    throw new Error("Cannot identify the complete code block. Copy the full message instead.");
  const pending = [parser(full)];
  while (pending.length) {
    const node = pending.pop()!;
    if (
      node.type === "code" &&
      node.position?.start.offset === offset &&
      node.value !== undefined
    ) {
      const value = node.value ? `${node.value}\n` : "";
      const prefix = preview.endsWith("\n") ? preview.slice(0, -1) : preview;
      if (value.startsWith(prefix)) return value;
      break;
    }
    for (const child of node.children ?? []) pending.push(child);
  }
  throw new Error("Cannot identify the complete code block. Copy the full message instead.");
}
function isMarkdownParser(value: unknown): value is MarkdownParser {
  return typeof value === "function";
}
const safeUrl: UrlTransform = (value, key) => {
  if (key !== "href") return "";
  try {
    const url = new URL(value);
    return ["https:", "http:", "mailto:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
};
function MarkdownCode(props: ComponentProps<typeof DefaultCode>) {
  const messageLabel = useContext(MessageLabel);
  const block = useContext(StreamBlock);
  const source = useContext(MarkdownSource);
  if (!("data-block" in props)) return <DefaultCode {...props} />;
  const { children, className, node } = props;
  const value =
    typeof children === "string"
      ? children
      : isValidElement<{ children?: unknown }>(children) &&
          typeof children.props.children === "string"
        ? children.props.children
        : undefined;
  if (value === undefined) return <DefaultCode {...props} />;
  const title = className?.match(/(?:^|\s)language-([^\s]+)/)?.[1];
  const sourceLine = node?.properties.dataGoldfinchSourceLine;
  const line = typeof sourceLine === "number" ? sourceLine : undefined;
  const sourceOffset = node?.properties.dataGoldfinchSourceOffset;
  const offset = typeof sourceOffset === "number" ? sourceOffset : undefined;
  const sourceEnd = node?.properties.dataGoldfinchSourceEnd;
  const end = typeof sourceEnd === "number" ? sourceEnd : undefined;
  const data = node?.data;
  const capturedParser = data && "goldfinchParser" in data ? data.goldfinchParser : undefined;
  const parser = isMarkdownParser(capturedParser) ? capturedParser : undefined;
  const previewBlock = block?.content ?? source?.visible;
  const needsFullCopy =
    source &&
    source.text.length > source.visible.length &&
    previewBlock &&
    (end === undefined || end >= previewBlock.length);
  const location =
    block === undefined
      ? line === undefined
        ? ""
        : ` at line ${line}`
      : ` in segment ${block.index + 1}${line === undefined ? "" : `, line ${line}`}`;
  return (
    <CopyableCodeBlock
      value={value}
      copyValue={needsFullCopy ? () => completeCode(source, block, offset, value, parser) : value}
      title={title}
      lineNumbers
      label={`Code block${location} in ${messageLabel}`}
    />
  );
}
const components: Components = {
  a: ({ href, children }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
        <span className="sr-only">
          {hasDesktop() ? " (opens in the default application)" : " (opens in a new tab)"}
        </span>
      </a>
    ) : (
      <span>{children}</span>
    ),
  strong: ({ children }) => <strong>{children}</strong>,
  em: ({ children }) => <em>{children}</em>,
  img: ({ alt }) => <span>Image: {alt || "unavailable"}</span>,
  code: MarkdownCode,
};
const nestedComponents: Components = {
  ...components,
  h1: defaultComponents.h3,
  h2: defaultComponents.h4,
  h3: defaultComponents.h5,
  h4: defaultComponents.h6,
  h5: defaultComponents.h6,
  h6: defaultComponents.h6,
};
const responseComponents: Components = {
  ...components,
  h1: defaultComponents.h4,
  h2: defaultComponents.h5,
  h3: defaultComponents.h6,
  h4: defaultComponents.h6,
  h5: defaultComponents.h6,
  h6: defaultComponents.h6,
};

export function TranscriptMarkdown({
  text,
  streaming,
  headingLevels = "nested",
  messageLabel = "message",
  underGeneratedHeading = false,
}: {
  text: string;
  streaming: boolean;
  headingLevels?: "nested" | "authored";
  messageLabel?: string;
  underGeneratedHeading?: boolean;
}) {
  return (
    <SegmentedContent
      value={text}
      label={messageLabel}
      smallContent={(visibleText) => (
        <MessageLabel.Provider value={messageLabel}>
          <MarkdownSource.Provider value={{ text, visible: visibleText }}>
            <Streamdown
              mode={streaming ? "streaming" : "static"}
              BlockComponent={MarkdownBlock}
              rehypePlugins={rehypePlugins}
              skipHtml
              urlTransform={safeUrl}
              components={
                headingLevels === "nested"
                  ? underGeneratedHeading
                    ? responseComponents
                    : nestedComponents
                  : components
              }
              linkSafety={linkSafety}
              controls={false}
            >
              {visibleText}
            </Streamdown>
          </MarkdownSource.Provider>
        </MessageLabel.Provider>
      )}
    />
  );
}
