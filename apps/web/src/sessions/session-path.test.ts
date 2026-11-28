import { afterEach, expect, it } from "vite-plus/test";
import { sessionPathKey, setBackendPathStyle } from "./session-path";

afterEach(() => setBackendPathStyle("windows"));

it("keeps case and backslashes distinct for Linux backend paths", () => {
  setBackendPathStyle("posix");
  expect(sessionPathKey("/home/User/session.jsonl")).not.toBe(
    sessionPathKey("/home/user/session.jsonl"),
  );
  expect(sessionPathKey("/home/user/a\\b")).not.toBe(sessionPathKey("/home/user/a/b"));
  expect(sessionPathKey("/home/user/session.jsonl/")).toBe(
    sessionPathKey("/home/user/session.jsonl"),
  );
});

it("preserves case-insensitive Windows session identity", () => {
  setBackendPathStyle("windows");
  expect(sessionPathKey("C:/Projects/One/")).toBe(sessionPathKey("c:\\projects\\one"));
});
