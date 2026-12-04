// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vite-plus/test";
import { clipboardFile, container, paste, render } from "./composer-attachments.fixture";
import { announceForeground } from "../../feedback/foreground-announcement";
import { clipboardFiles } from "../../platform/platform";

it("retains a pasted file when its size is unavailable", async () => {
  vi.mocked(clipboardFiles).mockResolvedValue([
    { ...clipboardFile("C:\\project\\missing.txt"), size: null, sizeError: "Access denied" },
  ]);
  await render();
  await act(async () => {
    paste([]);
    await vi.waitFor(() =>
      expect(announceForeground).toHaveBeenCalledWith(
        expect.stringContaining("Size unavailable for C:\\project\\missing.txt: Access denied."),
      ),
    );
  });
  expect(container?.textContent).toContain("missing.txt (size unavailable)");
  expect(container?.textContent).toContain("Access denied");
});
