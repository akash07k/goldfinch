// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vite-plus/test";
import { attachmentFile, button, click, container, render } from "./composer-attachments.fixture";
import { sendConversation } from "../../conversation/conversation";
import { HttpError } from "../../platform/http";
import { announceForeground } from "../../feedback/foreground-announcement";
import { chooseAttachments } from "../../platform/platform";
import { input, key } from "../composer-integration.fixture";

it.each([
  { outcome: "accepted", edit: "none", expectedText: "" },
  { outcome: "accepted", edit: "new", expectedText: "new draft" },
  { outcome: "accepted", edit: "restore", expectedText: "original" },
  { outcome: "rejected", edit: "none", expectedText: "original" },
  { outcome: "rejected", edit: "new", expectedText: "new draft" },
  { outcome: "uncertain", edit: "none", expectedText: "original" },
  { outcome: "uncertain", edit: "new", expectedText: "new draft" },
] as const)(
  "preserves later attachment and text changes for $outcome sends ($edit)",
  async ({ outcome, edit, expectedText }) => {
    let accept!: () => void;
    let reject!: (error: Error) => void;
    vi.mocked(sendConversation).mockReturnValueOnce(
      new Promise<void>((resolve, fail) => {
        accept = resolve;
        reject = fail;
      }),
    );
    await render();
    const editor = container?.querySelector("textarea");
    if (!editor) throw new Error("Missing editor");
    await input(editor, "original");
    await click("Attach files");
    await click("Send");
    vi.mocked(chooseAttachments).mockResolvedValue([attachmentFile("C:\\project\\two.txt")]);
    await click("Attach files");
    if (edit !== "none") {
      await input(editor, "new draft");
      if (edit === "restore") await input(editor, "original");
    }
    await key(editor, "Enter");
    expect(sendConversation).toHaveBeenCalledTimes(1);
    expect(announceForeground).toHaveBeenCalledWith("The previous message is still sending.");
    await act(async () => {
      if (outcome === "accepted") accept();
      else if (outcome === "rejected") reject(new HttpError("Expired", 409, "controller-expired"));
      else reject(new Error("Connection lost"));
    });
    expect(editor.value).toBe(expectedText);
    expect(container?.textContent).toContain("two.txt");
    if (outcome === "accepted") expect(container?.textContent).not.toContain("one.txt");
    else expect(container?.textContent).toContain("one.txt");
    if (outcome === "accepted" && edit !== "none")
      expect(container?.textContent).toContain("may still include sent text");
    if (outcome === "uncertain") {
      expect(container?.textContent).toContain("admission is uncertain");
      expect(button("I reviewed the conversation")).toBeTruthy();
    }
  },
);

it("requires review before sending again after an ambiguous prompt rejection", async () => {
  vi.mocked(sendConversation).mockRejectedValueOnce(
    new HttpError("Command failed", 409, "prompt-rejected"),
  );
  await render();
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  await input(editor, "original");
  await click("Send");
  expect(editor.value).toBe("original");
  expect(button("I reviewed the conversation")).toBeTruthy();
  await click("Send");
  await key(editor, "Enter");
  expect(sendConversation).toHaveBeenCalledTimes(1);
  expect(announceForeground).toHaveBeenCalledWith("Review the previous send before sending again.");
  await click("I reviewed the conversation");
  await click("Send");
  expect(sendConversation).toHaveBeenCalledTimes(2);
});
