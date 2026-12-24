// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { validateQuestionForm } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../feedback/foreground-announcement";
import { createQuestionFormDraft, prepareQuestionFormResponse } from "./question-form-draft";
import { QuestionFormFieldControl } from "./question-form-field";

vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("edits choices, numeric and boolean values, and explicit empty selections", async () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
      fieldOrder: ["theme", "count", "tags", "enabled"],
      properties: {
        theme: {
          type: "string",
          title: "Theme",
          enum: ["navy"],
          enumNames: ["Dark blue"],
          default: "navy",
          optionMetadata: [{ value: "navy", recommended: true }],
        },
        count: { type: "integer", title: "Count", description: "How many?" },
        tags: {
          type: "array",
          title: "Tags",
          items: { type: "string", enum: ["a"] },
          default: ["extra"],
        },
        enabled: { type: "boolean", title: "Enabled", default: false },
      },
    },
  });
  const submit = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Example() {
    const [draft, setDraft] = useState(() => createQuestionFormDraft(form));
    return (
      <>
        {Object.entries(form.requestedSchema.properties).map(([name, field]) => (
          <QuestionFormFieldControl
            key={name}
            name={name}
            field={field}
            draft={draft[name]!}
            onChange={(next) => setDraft((current) => ({ ...current, [name]: next }))}
            disabled={false}
          />
        ))}
        <button type="button" onClick={() => submit(prepareQuestionFormResponse(form, draft))}>
          Submit
        </button>
      </>
    );
  }
  const fieldset = (title: string) => {
    const found = [...container.querySelectorAll("fieldset")].find((item) =>
      item.querySelector("legend")?.textContent?.includes(title),
    );
    if (!found) throw new Error(`Missing field: ${title}`);
    return found;
  };
  const change = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const prototype =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
    if (!descriptor?.set) throw new Error("Missing value setter.");
    descriptor.set.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const submitButton = () => {
    const found = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Submit",
    );
    if (!found) throw new Error("Missing submit button.");
    return found;
  };
  try {
    await act(async () => root.render(<Example />));
    expect(fieldset("Theme").textContent).toContain("Dark blue (Recommended)");
    expect(fieldset("Theme").querySelector<HTMLInputElement>('input[type="radio"]')?.checked).toBe(
      true,
    );
    expect(fieldset("Tags").textContent).toContain("extra");
    const count = fieldset("Count");
    await act(async () => count.querySelector<HTMLInputElement>('input[type="radio"]')!.click());
    await act(async () => submitButton().click());
    expect(submit.mock.lastCall?.[0]).toMatchObject({
      status: "invalid",
      errors: { count: "Enter a number or choose another answer." },
    });
    const number = count.querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(count.getAttribute("aria-describedby")).toBe(count.querySelector("p")?.id);
    expect(number.getAttribute("aria-describedby")).toBeNull();
    // No live alert: errors reach the user through aria-describedby.
    expect(count.querySelector('[role="alert"]')).toBeNull();
    await act(async () => change(number, "0"));
    const empty = [...fieldset("Tags").querySelectorAll("button")].find(
      (button) => button.textContent === "Select no options",
    )!;
    await act(async () => empty.click());
    expect(announceForeground).toHaveBeenCalledWith("No options selected.");
    expect(fieldset("Tags").textContent).toContain("No options selected");
    await act(async () => submitButton().click());
    expect(submit.mock.lastCall?.[0]).toMatchObject({
      status: "ready",
      response: {
        answers: {
          theme: { kind: "selected", value: "navy" },
          count: { kind: "value", value: 0 },
          tags: { kind: "multi", values: [] },
          enabled: { kind: "value", value: false },
        },
      },
    });
    const custom = [...count.querySelectorAll<HTMLInputElement>('input[type="radio"]')][1]!;
    await act(async () => custom.click());
    await act(async () => change(count.querySelector("textarea")!, "about five"));
    await act(async () => submitButton().click());
    expect(submit.mock.lastCall?.[0]).toMatchObject({
      response: { answers: { count: { kind: "custom", text: "about five" } } },
    });
    await act(async () => count.querySelector<HTMLInputElement>('input[type="radio"]')!.click());
    await act(async () => custom.click());
    expect(count.querySelector("textarea")?.value).toBe("about five");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("preserves choice labels, custom drafts, multiple selections, and comments", async () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
      fieldOrder: ["theme", "tags"],
      properties: {
        theme: {
          type: "string",
          title: "Theme",
          description: "Choose a theme",
          oneOf: [
            { const: "navy", title: "Other (custom answer)" },
            { const: "cream", title: "Other (custom answer 2)" },
          ],
          default: "navy",
          optionMetadata: [{ value: "cream", description: "Bright", recommended: true }],
        },
        tags: {
          type: "array",
          title: "Tags",
          items: { type: "string", anyOf: [{ const: "api", title: "API" }] },
          allowComment: true,
        },
      },
    },
  });
  const submit = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  function Example() {
    const [draft, setDraft] = useState(() => createQuestionFormDraft(form));
    return (
      <>
        {Object.entries(form.requestedSchema.properties).map(([name, field]) => (
          <QuestionFormFieldControl
            key={name}
            name={name}
            field={field}
            draft={draft[name]!}
            onChange={(next) => setDraft((current) => ({ ...current, [name]: next }))}
            disabled={false}
          />
        ))}
        <button type="button" onClick={() => submit(prepareQuestionFormResponse(form, draft))}>
          Submit
        </button>
      </>
    );
  }
  const change = (field: HTMLTextAreaElement, value: string) => {
    Reflect.set(HTMLTextAreaElement.prototype, "value", value, field);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  try {
    await act(async () => root.render(<Example />));
    const [theme, tags] = container.querySelectorAll("fieldset");
    if (!theme || !tags) throw new Error("Missing fields");
    const radios = theme.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(radios[0]?.checked).toBe(true);
    expect(radios[1]?.checked).toBe(false);
    expect(theme.textContent).toContain("Other (custom answer 2) (Recommended)");
    expect(container.querySelector(`label[for="${radios[2]?.id}"]`)?.textContent).toBe(
      "Other (custom answer 3)",
    );
    const described = (element: Element | undefined) =>
      (element?.getAttribute("aria-describedby")?.split(" ") ?? []).map(
        (id) => document.getElementById(id)?.textContent,
      );
    expect(described(theme)).toEqual(["Choose a theme"]);
    expect(described(radios[1])).toEqual(["Bright"]);
    await act(async () => radios[2]!.click());
    const custom = theme.querySelector<HTMLTextAreaElement>("textarea");
    if (!custom) throw new Error("Missing custom answer");
    await act(async () => change(custom, "My theme"));
    await act(async () => radios[0]!.click());
    await act(async () => radios[2]!.click());
    expect(custom.value).toBe("My theme");
    const checkbox = tags.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const [additional, comment] = tags.querySelectorAll("textarea");
    if (!checkbox || !additional || !comment) throw new Error("Missing multiple-choice controls");
    await act(async () => checkbox.click());
    await act(async () => change(additional, "docs"));
    await act(async () => change(comment, "Include both"));
    const button = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Submit",
    );
    if (!button) throw new Error("Missing submit action");
    await act(async () => button.click());
    expect(submit).toHaveBeenLastCalledWith({
      status: "ready",
      response: {
        outcome: "answered",
        answers: {
          theme: { kind: "custom", text: "My theme" },
          tags: { kind: "multi", values: ["api"], custom: "docs", comment: "Include both" },
        },
      },
      skipped: [],
    });
    const clear = [...tags.querySelectorAll("button")].find(
      (item) => item.textContent === "Select no options",
    );
    if (!clear) throw new Error("Missing clear selection action");
    await act(async () => clear.click());
    expect(checkbox.checked).toBe(false);
    expect(additional.value).toBe("docs");
    expect(comment.value).toBe("Include both");
    await act(async () => button.click());
    expect(submit).toHaveBeenLastCalledWith({
      status: "ready",
      response: {
        outcome: "answered",
        answers: {
          theme: { kind: "custom", text: "My theme" },
          tags: { kind: "multi", values: [], custom: "docs", comment: "Include both" },
        },
      },
      skipped: [],
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("selects the number or custom answer as it is typed", async () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: { fieldOrder: ["count"], properties: { count: { type: "integer" } } },
  });
  let latest = createQuestionFormDraft(form);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  function Example() {
    const [draft, setDraft] = useState(latest);
    latest = draft;
    return (
      <QuestionFormFieldControl
        name="count"
        field={form.requestedSchema.properties.count!}
        draft={draft.count!}
        onChange={(next) => setDraft({ count: next })}
        disabled={false}
      />
    );
  }
  try {
    await act(async () => root.render(<Example />));
    const [numberChoice, customChoice] =
      container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    const number = container.querySelector<HTMLInputElement>('input[type="number"]')!;
    const custom = container.querySelector("textarea")!;
    expect(number.disabled).toBe(false);
    expect(custom.disabled).toBe(false);
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "5", number);
      number.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(numberChoice!.checked).toBe(true);
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "many", custom);
      custom.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(customChoice!.checked).toBe(true);
    expect(numberChoice!.checked).toBe(false);
    expect(prepareQuestionFormResponse(form, latest)).toMatchObject({
      status: "ready",
      response: { answers: { count: { kind: "custom", text: "many" } } },
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("announces that a field was skipped", async () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: { fieldOrder: ["note"], properties: { note: { type: "string" } } },
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <QuestionFormFieldControl
          name="note"
          field={form.requestedSchema.properties.note!}
          draft={createQuestionFormDraft(form).note!}
          onChange={() => {}}
          disabled={false}
        />,
      ),
    );
    const skip = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Skip field",
    );
    await act(async () => skip!.click());
    expect(announceForeground).toHaveBeenCalledWith("Field skipped.");
    await act(async () =>
      root.render(
        <QuestionFormFieldControl
          name="note"
          field={form.requestedSchema.properties.note!}
          draft={{ answer: { kind: "value", value: "" } }}
          onChange={() => {}}
          disabled={false}
        />,
      ),
    );
    expect(container.textContent).toContain("Empty value");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
