import { createContext, isValidElement, useContext, type ComponentProps } from "react";
import {
  Block,
  Streamdown,
  defaultComponents,
  defaultRehypePlugins,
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
  position?: { start: { line: number } };
  properties?: Record<string, unknown>;
  children?: MarkdownNode[];
};

function preserveCodeLines() {
  return (root: MarkdownNode) => {
    const pending = [root];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.type === "element" && node.tagName === "code" && node.position && node.properties) {
        node.properties.dataGoldfinchSourceLine = node.position.start.line;
      }
      for (const child of node.children ?? []) pending.push(child);
    }
  };
}

// Hardening reconstructs nodes without their source positions.
const rehypePlugins = [
  defaultRehypePlugins.sanitize,
  preserveCodeLines,
  defaultRehypePlugins.harden,
];
const DefaultCode = defaultComponents.code;
// A new object on each render would make Streamdown process finished messages again.
const linkSafety = { enabled: false };
const MessageLabel = createContext("message");
const StreamBlockIndex = createContext<number | undefined>(undefined);
function MarkdownBlock(props: BlockProps) {
  return (
    <StreamBlockIndex.Provider value={props.index}>
      <Block {...props} />
    </StreamBlockIndex.Provider>
  );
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
  const blockIndex = useContext(StreamBlockIndex);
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
  const location =
    blockIndex === undefined
      ? line === undefined
        ? ""
        : ` at line ${line}`
      : ` in segment ${blockIndex + 1}${line === undefined ? "" : `, line ${line}`}`;
  return (
    <CopyableCodeBlock
      value={value}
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
        </MessageLabel.Provider>
      )}
    />
  );
}
