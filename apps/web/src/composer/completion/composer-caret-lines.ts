const textStyles = [
  "direction",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "font-stretch",
  "font-variant",
  "font-kerning",
  "font-feature-settings",
  "font-variation-settings",
  "letter-spacing",
  "line-height",
  "overflow-wrap",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "tab-size",
  "text-align",
  "text-indent",
  "text-transform",
  "white-space",
  "word-break",
  "word-spacing",
];

export function hasVisualLine(editor: HTMLTextAreaElement, direction: "up" | "down"): boolean {
  const document = editor.ownerDocument;
  const styles = getComputedStyle(editor);
  const mirror = document.createElement("div");
  for (const property of textStyles) {
    mirror.style.setProperty(property, styles.getPropertyValue(property));
  }
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    pointerEvents: "none",
    left: "-10000px",
    top: "0",
    boxSizing: "border-box",
    width: `${editor.clientWidth}px`,
    border: "0",
  });
  const text = document.createTextNode(`${editor.value}\u200b`);
  mirror.append(text);
  document.body.append(mirror);
  try {
    const range = document.createRange();
    const position = (offset: number) => {
      range.setStart(text, offset);
      range.setEnd(text, offset + 1);
      return range.getBoundingClientRect();
    };
    const offset = editor.selectionStart;
    const caret = position(offset);
    const edge = position(direction === "up" ? 0 : editor.value.length);
    if (!caret.height || !edge.height) {
      console.warn("Could not measure composer caret; preserving native arrow navigation.");
      return true;
    }
    const lineHeight =
      Number.parseFloat(styles.lineHeight) || Number.parseFloat(styles.fontSize) * 1.2;
    const sameLine = (a: DOMRect, b: DOMRect) => Math.abs(a.top - b.top) < lineHeight / 2;
    // A soft-wrap boundary has two possible caret affinities at the same offset.
    if (offset > 0 && editor.value[offset - 1] !== "\n") {
      const previous = position(offset - 1);
      if (!sameLine(previous, caret)) return true;
    }
    return (
      !sameLine(caret, edge) && (direction === "up" ? caret.top > edge.top : caret.top < edge.top)
    );
  } finally {
    mirror.remove();
  }
}
