import { toast } from "@/components/ui/toast-manager";
import { isForeground } from "./foreground-announcement";
import { rememberForeground } from "./foreground-history";

export function toastForeground(
  title: string,
  type: "success" | "info" | "warning" | "error",
  record = true,
) {
  if (isForeground()) {
    if (record) rememberForeground(title);
    toast.add({ title, type, priority: type === "error" ? "high" : "low" });
    return true;
  }

  return false;
}
