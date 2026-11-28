// @vitest-environment happy-dom
import { afterEach, expect, it } from "vite-plus/test";
import { setRemoteMode } from "../../platform/http";
import { draftBackend } from "./draft-backend";

afterEach(() => setRemoteMode(false));

it("uses a stable key for the desktop-owned local backend", () => {
  setRemoteMode(false);
  expect(draftBackend()).toBe("local");
});

it("keeps named remote backends separate", () => {
  setRemoteMode(true, "https://one.example");
  expect(draftBackend()).toBe("remote:https://one.example");
  setRemoteMode(true, "https://two.example/");
  expect(draftBackend()).toBe("remote:https://two.example");
});

it("uses the selected endpoint for a remote desktop connection", () => {
  const previous = window.location.href;
  try {
    window.location.href = "http://tauri.localhost/?mode=remote&backend=http%3A%2F%2Fexample.test";
    setRemoteMode(true);
    expect(draftBackend()).toBe("remote:http://example.test");
  } finally {
    window.location.href = previous;
  }
});

it("reports an invalid browser target instead of using another backend's drafts", () => {
  setRemoteMode(true, new Error("Invalid backend"));
  expect(() => draftBackend()).toThrow("Invalid backend");
});
