import { expect, it } from "vite-plus/test";
import {
  validateHistoryNavigation,
  validateHistoryNavigationResult,
  validateHistoryLabel,
  validateHistoryStopResult,
  validateSessionHistory,
  validateSessionBranch,
  validateSessionBranchResult,
} from "./session-history.js";

it("rejects duplicate entries, missing parents, and missing current positions", () => {
  const first = {
    id: "first",
    parentId: null,
    label: "First",
    restoresText: true,
    searchText: "First",
    filters: ["all"],
  };
  const child = {
    id: "child",
    parentId: "first",
    label: "Child",
    restoresText: false,
    searchText: "Child",
    filters: ["all"],
  };
  const history = {
    sessionId: "session",
    leafId: "child",
    latestUserMessageId: "first",
    entries: [first, child],
  };
  expect(validateSessionHistory(history)).toEqual(history);
  expect(() =>
    validateSessionHistory({ ...history, leafId: "first", entries: [first, first] }),
  ).toThrow();
  expect(() => validateSessionHistory({ ...history, entries: [child, first] })).toThrow();
  expect(() =>
    validateSessionHistory({ ...history, leafId: "missing", latestUserMessageId: null }),
  ).toThrow();
  expect(() => validateSessionHistory({ ...history, latestUserMessageId: "missing" })).toThrow();
  expect(() => validateSessionHistory({ ...history, latestUserMessageId: "child" })).toThrow();
  expect(() => validateSessionHistory({ ...history, leafId: null })).toThrow();
});

it("validates branch requests and created or cancelled results", () => {
  const fork = { sessionId: "source", kind: "fork", targetId: "entry", expectedLeafId: null };
  expect(validateSessionBranch(fork)).toEqual(fork);
  expect(() => validateSessionBranch({ ...fork, expectedLeafId: undefined })).toThrow();
  expect(() => validateSessionBranch({ ...fork, kind: "clone" })).toThrow();
  expect(() => validateSessionBranch({ sessionId: "source", kind: "other" })).toThrow();
  const clear = { sessionId: "source", kind: "fresh", name: "A new conversation" };
  expect(validateSessionBranch(clear)).toEqual(clear);
  expect(() => validateSessionBranch({ ...clear, kind: "clone" })).toThrow();
  expect(validateSessionBranchResult({ status: "cancelled" })).toEqual({ status: "cancelled" });
  const result = { status: "created", sessionId: "new", sessionFile: "file", cwd: "project" };
  expect(validateSessionBranchResult(result)).toEqual(result);
  expect(validateSessionBranchResult({ ...result, selectedText: "Fork text" })).toEqual({
    ...result,
    selectedText: "Fork text",
  });
  expect(() => validateSessionBranchResult({ ...result, selectedText: "" })).toThrow();
  expect(() => validateSessionBranchResult({ ...result, sessionFile: "" })).toThrow();
});

it("rejects a recall receipt when history Stop did not run", () => {
  expect(validateHistoryStopResult({ ok: true, stopped: false })).toEqual({
    ok: true,
    stopped: false,
  });

  expect(() =>
    validateHistoryStopResult({ ok: true, stopped: false, recallId: "receipt" }),
  ).toThrow();
});

it("validates optional branch-summary instructions and an aborted result", () => {
  const request = {
    sessionId: "session",
    targetId: "first",
    expectedLeafId: "second",
    summarize: true,
    customInstructions: "Keep decisions",
  };
  expect(validateHistoryNavigation(request)).toEqual(request);
  expect(() => validateHistoryNavigation({ ...request, summarize: "yes" })).toThrow();
  expect(() => validateHistoryNavigation({ ...request, customInstructions: 1 })).toThrow();
  expect(
    validateHistoryNavigationResult({ sessionId: "session", status: "aborted", leafId: "second" }),
  ).toMatchObject({ status: "aborted" });
});

it("requires a label value or an explicit removal", () => {
  const request = { sessionId: "session", targetId: "entry", expectedLeafId: null, label: null };
  expect(validateHistoryLabel(request)).toEqual(request);
  expect(() => validateHistoryLabel({ ...request, label: 1 })).toThrow();
  const { label: _label, ...missing } = request;
  expect(() => validateHistoryLabel(missing)).toThrow();
});
