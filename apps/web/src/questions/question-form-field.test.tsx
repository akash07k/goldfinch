// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { validateQuestionForm } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { createQuestionFormDraft, prepareQuestionFormResponse } from "./question-form-draft";
import { QuestionFormFieldControl } from "./question-form-field";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("edits choices, numeric and boolean values, and explicit empty selections", async () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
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
    expect(number.getAttribute("aria-describedby")).toContain(count.querySelector("p")?.id);
    await act(async () => change(number, "0"));
    const empty = [...fieldset("Tags").querySelectorAll("button")].find(
      (button) => button.textContent === "Select no options",
    )!;
    await act(async () => empty.click());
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
