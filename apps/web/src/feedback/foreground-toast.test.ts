// @vitest-environment happy-dom
import { expect, it, vi } from "vite-plus/test";
import { toast } from "@/components/ui/toast-manager";
import { rememberForeground } from "./foreground-history";
import { toastForeground } from "./foreground-toast";

vi.mock("./foreground-history", () => ({ rememberForeground: vi.fn() }));

it("shows a foreground error without recording it when requested", () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const showToast = vi.spyOn(toast, "add").mockImplementation(() => "");
  try {
    expect(toastForeground("History unavailable", "error", false)).toBe(true);
    expect(showToast).toHaveBeenCalledExactlyOnceWith({
      title: "History unavailable",
      type: "error",
      priority: "high",
    });
    expect(rememberForeground).not.toHaveBeenCalled();
  } finally {
    focused.mockRestore();
    showToast.mockRestore();
  }
});
