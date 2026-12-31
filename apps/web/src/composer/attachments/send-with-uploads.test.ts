// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { sendConversation } from "../../conversation/conversation";
import { HttpError, requestJson, setRemoteController, setRemoteMode } from "../../platform/http";
import { sendWithUploads, UploadPreparationError } from "./send-with-uploads";

vi.mock("../../conversation/conversation", () => ({ sendConversation: vi.fn() }));
vi.mock("../../platform/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/http")>()),
  requestJson: vi.fn(),
}));

afterEach(() => {
  setRemoteMode(false);
  vi.resetAllMocks();
});

it("uploads selected files before sending their backend paths", async () => {
  const file = new File(["content"], "notes.txt");
  vi.mocked(requestJson).mockResolvedValueOnce({ path: "/backend/uploads/notes.txt" });
  await sendWithUploads({ sessionId: "session", text: "hello" }, [
    { type: "upload", file },
    { type: "file", path: "/existing" },
  ]);
  expect(requestJson).toHaveBeenCalledOnce();
  const [url, , options] = vi.mocked(requestJson).mock.calls[0]!;
  const query = new URL(url, "http://frontend.test").searchParams;
  expect(query.get("name")).toBe("notes.txt");
  expect(query.get("id")).toMatch(/^[0-9a-f-]{36}$/u);
  expect(options?.body).toBe(file);
  expect(sendConversation).toHaveBeenCalledExactlyOnceWith({
    sessionId: "session",
    text: "hello",
    attachments: [
      { type: "file", path: "/backend/uploads/notes.txt" },
      { type: "file", path: "/existing" },
    ],
  });
});

it("cleans completed uploads when a prompt is definitely rejected", async () => {
  vi.mocked(requestJson)
    .mockResolvedValueOnce({ path: "/backend/uploads/notes.txt" })
    .mockResolvedValueOnce({ ok: true });
  vi.mocked(sendConversation).mockRejectedValueOnce(
    new HttpError("Controller expired", 409, "controller-expired"),
  );
  await expect(
    sendWithUploads({ sessionId: "session", text: "hello" }, [
      { type: "upload", file: new File(["x"], "notes.txt") },
    ]),
  ).rejects.toThrow("Controller expired");
  expect(vi.mocked(requestJson).mock.calls[1]?.[0]).toBe("/api/uploads/discard");
});

it("keeps uploaded files when send admission is uncertain", async () => {
  vi.mocked(requestJson).mockResolvedValueOnce({ path: "/backend/uploads/notes.txt" });
  vi.mocked(sendConversation).mockRejectedValueOnce(new Error("Connection lost"));
  await expect(
    sendWithUploads({ sessionId: "session", text: "hello" }, [
      { type: "upload", file: new File(["x"], "notes.txt") },
    ]),
  ).rejects.toThrow("Uploaded files were kept on the backend");
  expect(requestJson).toHaveBeenCalledOnce();
});

it("keeps uploaded files when prompt rejection may follow side effects", async () => {
  vi.mocked(requestJson).mockResolvedValueOnce({ path: "/backend/uploads/notes.txt" });
  vi.mocked(sendConversation).mockRejectedValueOnce(
    new HttpError("Command failed", 409, "prompt-rejected"),
  );
  await expect(
    sendWithUploads({ sessionId: "session", text: "hello" }, [
      { type: "upload", file: new File(["x"], "notes.txt") },
    ]),
  ).rejects.toThrow("Uploaded files were kept on the backend");
  expect(requestJson).toHaveBeenCalledOnce();
});

it("reports an uncertain upload cleanup without sending the message", async () => {
  vi.mocked(requestJson)
    .mockResolvedValueOnce({ path: "/backend/uploads/first.txt" })
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockRejectedValueOnce(new Error("Backend unavailable"));
  await expect(
    sendWithUploads({ sessionId: "session", text: "hello" }, [
      { type: "upload", file: new File(["x"], "first.txt") },
      { type: "upload", file: new File(["x"], "second.txt") },
    ]),
  ).rejects.toBeInstanceOf(UploadPreparationError);
  const [url] = vi.mocked(requestJson).mock.calls[0]!;
  const id = new URL(url, "http://frontend.test").searchParams.get("id");
  const body = vi.mocked(requestJson).mock.calls[2]?.[2]?.body;
  if (typeof body !== "string") throw new Error("Missing cleanup request body");
  expect(JSON.parse(body)).toEqual({
    id,
    name: "first.txt",
  });
  expect(sendConversation).not.toHaveBeenCalled();
  expect(vi.mocked(requestJson).mock.calls[2]?.[0]).toBe("/api/uploads/discard");
});

it("reports an unconfirmed upload without racing a cleanup request against it", async () => {
  vi.mocked(requestJson).mockRejectedValueOnce(new Error("Connection lost"));
  await expect(
    sendWithUploads({ sessionId: "session", text: "hello" }, [
      { type: "upload", file: new File(["x"], "notes.txt") },
    ]),
  ).rejects.toThrow(/No message was sent.*notes.txt.*may remain on the backend/);
  expect(sendConversation).not.toHaveBeenCalled();
  expect(requestJson).toHaveBeenCalledOnce();
});

it("reports malformed cleanup confirmation after a rejected prompt", async () => {
  vi.mocked(requestJson)
    .mockResolvedValueOnce({ path: "/backend/uploads/notes.txt" })
    .mockResolvedValueOnce({});
  vi.mocked(sendConversation).mockRejectedValueOnce(
    new HttpError("Controller expired", 409, "controller-expired"),
  );
  await expect(
    sendWithUploads({ sessionId: "session", text: "hello" }, [
      { type: "upload", file: new File(["x"], "notes.txt") },
    ]),
  ).rejects.toThrow("The backend did not confirm upload cleanup");
});

it("does not submit or clean uploads after controller ownership changes", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  let finish!: (value: { path: string }) => void;
  vi.mocked(requestJson).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const pending = sendWithUploads({ sessionId: "session", text: "hello" }, [
    { type: "upload", file: new File(["x"], "notes.txt") },
  ]);
  setRemoteController(undefined);
  setRemoteController("second");
  finish({ path: "/backend/uploads/notes.txt" });
  await expect(pending).rejects.toThrow(/No message was sent.*notes\.txt.*kept on the backend/);
  expect(sendConversation).not.toHaveBeenCalled();
  expect(requestJson).toHaveBeenCalledOnce();
});

it("does not clean rejected-prompt uploads under a replacement controller", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  vi.mocked(requestJson).mockResolvedValueOnce({ path: "/backend/uploads/notes.txt" });
  let reject!: (error: Error) => void;
  vi.mocked(sendConversation).mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
  const pending = sendWithUploads({ sessionId: "session", text: "hello" }, [
    { type: "upload", file: new File(["x"], "notes.txt") },
  ]);
  await vi.waitFor(() => expect(sendConversation).toHaveBeenCalledOnce());
  setRemoteController(undefined);
  setRemoteController("second");
  reject(new HttpError("Controller expired", 409, "controller-expired"));
  await expect(pending).rejects.toThrow(/notes\.txt.*kept on the backend/);
  expect(requestJson).toHaveBeenCalledOnce();
});

it("reports an accepted send when ownership changes before its response arrives", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  let accept!: () => void;
  vi.mocked(sendConversation).mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));
  const pending = sendWithUploads({ sessionId: "session", text: "hello" }, []);
  setRemoteController(undefined);
  setRemoteController("second");
  accept();
  await expect(pending).rejects.toThrow(
    "The backend accepted the message before the connection changed. Check the conversation before retrying.",
  );
});
