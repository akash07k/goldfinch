import { expect, it } from "bun:test";
import { createEditorActions } from "./editor-actions";

it("retains editor operations by session and acknowledges them in order", () => {
  const first: { diagnostics: { type: "error"; message: string }[] } = { diagnostics: [] };
  const second: typeof first = { diagnostics: [] };
  const sessions = new Map([
    ["first", first],
    ["second", second],
  ]);
  let published = 0;
  const actions = createEditorActions(
    (id) => sessions.get(id),
    () => published++,
  );
  actions.enqueue("first", "replace", "one");
  actions.enqueue("first", "paste", "two");
  actions.enqueue("second", "replace", "other");
  const [replace, paste] = actions.snapshot("first");
  const [other] = actions.snapshot("second");
  expect(replace).toMatchObject({ method: "replace", text: "one" });
  expect(paste).toMatchObject({ method: "paste", text: "two" });
  expect(() => actions.acknowledge({ sessionId: "first", id: paste!.id })).toThrow(/order/i);
  expect(actions.snapshot("first")).toHaveLength(2);
  expect(() => actions.claim("first", paste!.id)).toThrow(/no longer pending/i);
  actions.claim("first", replace!.id);
  expect(actions.snapshot("first")[0]!.status).toBe("claimed");
  expect(actions.claim("first", replace!.id)).toBe("uncertain");
  actions.acknowledge({ sessionId: "second", id: replace!.id });
  expect(actions.snapshot("second")).toEqual([other!]);
  actions.acknowledge({ sessionId: "first", id: replace!.id });
  actions.acknowledge({ sessionId: "first", id: replace!.id });
  actions.claim("first", paste!.id);
  actions.acknowledge({ sessionId: "first", id: paste!.id, error: "No saved caret position." });
  expect(actions.snapshot("first")).toEqual([]);
  expect(first.diagnostics).toEqual([{ type: "error", message: "No saved caret position." }]);
  expect(second.diagnostics).toEqual([]);
  expect(published).toBe(7);
  expect(() => actions.enqueue("missing", "replace", "")).toThrow(/no longer open/i);
});

it("refuses shutdown while updates are pending and reopens admission when canceled", () => {
  const actions = createEditorActions(
    () => ({ diagnostics: [] }),
    () => {},
  );
  actions.enqueue("one", "replace", "draft");
  const [action] = actions.snapshot("one");
  expect(() => actions.assertSettled("one")).toThrow(/pending extension editor updates/i);
  expect(() => actions.assertSettled("two")).not.toThrow();
  expect(() => actions.prepareShutdown()).toThrow(/pending extension editor updates/i);
  actions.claim("one", action!.id);
  actions.acknowledge({ sessionId: "one", id: action!.id });
  actions.prepareShutdown();
  expect(() => actions.enqueue("one", "paste", "late")).toThrow(/during shutdown/i);
  actions.cancelShutdown();
  actions.enqueue("one", "paste", "resumed");
  expect(actions.snapshot("one")).toMatchObject([{ method: "paste", text: "resumed" }]);
});

it("reserves an editor action for its originating frontend", () => {
  const active = new Set(["first", "second"]);
  const isActive = (owner: string | null) => owner === null || active.has(owner);
  const actions = createEditorActions(
    () => ({ diagnostics: [] }),
    () => {},
  );
  actions.enqueue("one", "replace", "origin draft", "first");
  const action = actions.snapshot("one")[0]!;
  expect(actions.claim("one", action.id, "second", false, isActive)).toBe("other");
  expect(actions.snapshot("one")[0]?.status).toBe("pending");
  expect(actions.claim("one", action.id, "first", false, isActive)).toBe("claimed");
  expect(() => actions.acknowledge({ sessionId: "one", id: action.id }, "second")).toThrow(
    /another frontend/i,
  );
  active.delete("first");
  expect(actions.claim("one", action.id, "second", false, isActive)).toBe("review");
  expect(actions.claim("one", action.id, "second", true, isActive)).toBe("uncertain");
  actions.acknowledge({ sessionId: "one", id: action.id }, "second");
  expect(actions.snapshot("one")).toEqual([]);
});
