// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import { unavailable } from "../test-support/unavailable";
import { FeedbackFields } from "./feedback/feedback-fields";
import { feedbackDraft, parseFeedbackDraft } from "./feedback/feedback-draft";
import { ReadingFields } from "./reading/reading-fields";
import { parseReadingDraft, readingDraft } from "./reading/reading-draft";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("saves the opt-in Pi reasoning preference", async () => {
  let saved: ReturnType<typeof parseReadingDraft> | undefined;
  function Example() {
    const [value, setValue] = useState(readingDraft());
    saved = parseReadingDraft(value);
    return <ReadingFields value={value} onChange={setValue} errors={{}} disabled={false} />;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    const checkbox = container.querySelector<HTMLInputElement>("#respect-pi-reasoning-visibility");
    if (!checkbox) throw new Error("Missing Pi reasoning preference");
    expect(checkbox.checked).toBe(false);
    await act(async () => checkbox.click());
    expect(saved?.value?.respectPiReasoningVisibility).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("retains and describes invalid reading input", async () => {
  function Example() {
    const [value, setValue] = useState(readingDraft());
    const { errors } = parseReadingDraft(value);
    return <ReadingFields value={value} onChange={setValue} errors={errors} disabled={false} />;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    const input = container.querySelector<HTMLInputElement>("#preview-words");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!input || !descriptor?.set) throw new Error("Missing preview input");
    await act(async () => {
      descriptor.set?.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input.value).toBe("");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const description = input.getAttribute("aria-describedby");
    expect(description && document.getElementById(description)?.textContent).toContain(
      "positive whole number",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("offers the word limit only for limited previews", async () => {
  function Example() {
    const [value, setValue] = useState(readingDraft());
    const { errors } = parseReadingDraft(value);
    return <ReadingFields value={value} onChange={setValue} errors={errors} disabled={false} />;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    const mode = container.querySelector<HTMLSelectElement>("#preview-mode")!;
    expect(container.querySelector("#preview-words")).not.toBeNull();
    await act(async () => {
      mode.value = "full";
      mode.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector("#preview-words")).toBeNull();
    expect(container.querySelector("#announce-word-count")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows dependent preview-time controls and preserves their hidden values", async () => {
  let saved: ReturnType<typeof parseReadingDraft> | undefined;
  function Example() {
    const [value, setValue] = useState(readingDraft());
    saved = parseReadingDraft(value);
    return (
      <ReadingFields value={value} onChange={setValue} errors={saved.errors} disabled={false} />
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    const relative = container.querySelector<HTMLInputElement>("#preview-relative");
    const local = container.querySelector<HTMLInputElement>("#preview-clock-with-relative");
    if (!relative || !local) throw new Error("Missing preview time controls");
    expect(relative.checked).toBe(true);
    expect(local.checked).toBe(false);
    expect(container.querySelector("#preview-clock-exclude-recent")).toBeNull();
    await act(async () => local.click());
    const exclude = container.querySelector<HTMLInputElement>("#preview-clock-exclude-recent");
    if (!exclude) throw new Error("Missing recent-message exclusion");
    await act(async () => exclude.click());
    const hours = container.querySelector<HTMLInputElement>("#preview-clock-recent-hours");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!hours || !descriptor?.set) throw new Error("Missing recent-message interval");
    expect(hours.value).toBe("1");
    await act(async () => {
      descriptor.set?.call(hours, "1.5");
      hours.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => relative.click());
    expect(saved?.value?.previewTime).toBe("clock");
    expect(saved?.value?.previewClockRecentHours).toBe(1.5);
    expect(container.querySelector("#preview-clock-with-relative")).toBeNull();
    await act(async () => relative.click());
    expect(container.querySelector<HTMLInputElement>("#preview-clock-with-relative")?.checked).toBe(
      true,
    );
    expect(
      container.querySelector<HTMLInputElement>("#preview-clock-exclude-recent")?.checked,
    ).toBe(true);
    expect(container.querySelector<HTMLInputElement>("#preview-clock-recent-hours")?.value).toBe(
      "1.5",
    );
    const visibleHours = container.querySelector<HTMLInputElement>("#preview-clock-recent-hours")!;
    await act(async () => {
      descriptor.set?.call(visibleHours, "");
      visibleHours.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => relative.click());
    expect(saved?.value).toBeUndefined();
    const invalidHours = container.querySelector<HTMLInputElement>("#preview-clock-recent-hours");
    expect(invalidHours?.getAttribute("aria-invalid")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("changes event feedback independently and exposes an unavailable saved theme", async () => {
  function Example() {
    const [value, setValue] = useState(feedbackDraft({ soundTheme: "Missing" }));
    return (
      <FeedbackFields
        value={value}
        onChange={setValue}
        errors={{}}
        themes={["Ocean"]}
        disabled={false}
        active
      />
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    const speech = container.querySelector<HTMLInputElement>("#feedback-thinking-speech");
    const sound = container.querySelector<HTMLInputElement>("#feedback-thinking-sound");
    const theme = container.querySelector<HTMLSelectElement>("#sound-theme");
    if (!speech || !sound || !theme) throw new Error("Missing feedback controls");
    expect(speech.checked).toBe(true);
    expect(sound.checked).toBe(true);
    await act(async () => speech.click());
    expect(speech.checked).toBe(false);
    expect(sound.checked).toBe(true);
    expect(theme.value).toBe("Missing");
    expect(document.getElementById(theme.getAttribute("aria-describedby")!)?.textContent).toContain(
      "not found",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps the chosen working message style through saving and reloading", async () => {
  let saved: ReturnType<typeof parseFeedbackDraft>["value"];
  function Example({ stored }: { stored?: typeof saved }) {
    const [value, setValue] = useState(feedbackDraft(stored));
    saved = parseFeedbackDraft(value).value;
    return (
      <FeedbackFields
        value={value}
        onChange={setValue}
        errors={{}}
        themes={["finch"]}
        disabled={false}
        active
      />
    );
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const style = () => container.querySelector<HTMLSelectElement>("#working-message-style")!;
  try {
    await act(async () => root.render(<Example />));
    await act(async () => {
      style().value = "space";
      style().dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(saved?.workingMessageStyle).toBe("space");
    await act(async () => root.render(<Example key="reloaded" stored={saved} />));
    expect(style().value).toBe("space");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("makes delayed sound themes available without retaining stale option state", async () => {
  const value = feedbackDraft();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (themes?: string[]) => (
    <FeedbackFields
      value={value}
      onChange={() => {}}
      errors={{}}
      themes={themes}
      disabled={false}
      active
    />
  );
  try {
    await act(async () => root.render(render()));
    const loading = container.querySelector<HTMLSelectElement>("#sound-theme");
    expect(unavailable(loading)).toBe(true);
    await act(async () => root.render(render(["finch", "Ocean"])));
    const ready = container.querySelector<HTMLSelectElement>("#sound-theme");
    if (!ready) throw new Error("Missing sound theme selector");
    expect(ready).not.toBe(loading);
    expect(unavailable(ready)).toBe(false);
    expect([...ready.options].map((option) => [option.textContent, option.disabled])).toEqual([
      ["Built-in sounds", false],
      ["finch", false],
      ["Ocean", false],
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows the pause only while enabled and preserves and describes invalid hidden input", async () => {
  let saved: ReturnType<typeof parseFeedbackDraft> | undefined;
  function Example() {
    const [value, setValue] = useState(feedbackDraft());
    saved = parseFeedbackDraft(value);
    return (
      <FeedbackFields
        value={value}
        onChange={setValue}
        errors={saved.errors}
        themes={["finch"]}
        disabled={false}
        active
      />
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    const toggle = container.querySelector<HTMLInputElement>("#typing-sound")!;
    const pause = container.querySelector<HTMLInputElement>("#generation-sound-pause")!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    expect(pause.value).toBe("");
    await act(async () => {
      descriptor.set!.call(pause, "350");
      pause.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => toggle.click());
    expect(container.querySelector("#generation-sound-pause")).toBeNull();
    expect(saved?.value?.generationSoundPauseMs).toBe(350);
    await act(async () => toggle.click());
    const visible = container.querySelector<HTMLInputElement>("#generation-sound-pause")!;
    expect(visible.value).toBe("350");
    await act(async () => {
      descriptor.set!.call(visible, "20001");
      visible.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(visible.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(visible.getAttribute("aria-describedby")!)?.textContent,
    ).toContain("whole number");
    await act(async () => toggle.click());
    expect(saved?.value).toBeUndefined();
    const invalidPause = container.querySelector<HTMLInputElement>("#generation-sound-pause");
    expect(invalidPause?.getAttribute("aria-invalid")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("edits timed-input warnings and associates validation with the field", async () => {
  let saved: ReturnType<typeof parseFeedbackDraft> | undefined;
  function Example() {
    const [value, setValue] = useState(feedbackDraft());
    saved = parseFeedbackDraft(value);
    return (
      <FeedbackFields
        value={value}
        onChange={setValue}
        errors={saved.errors}
        themes={["finch"]}
        disabled={false}
        active
      />
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    const countdown = container.querySelector<HTMLInputElement>("#input-countdown")!;
    const warnings = container.querySelector<HTMLInputElement>("#input-warning-seconds")!;
    await act(async () => countdown.click());
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    await act(async () => {
      descriptor.set!.call(warnings, "30, 5");
      warnings.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(saved?.value).toMatchObject({ inputCountdown: false, inputWarningSeconds: [30, 5] });
    await act(async () => {
      descriptor.set!.call(warnings, "30, 30");
      warnings.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(warnings.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(warnings.getAttribute("aria-describedby")!)?.textContent,
    ).toContain("distinct positive");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
