import {
  validatePiProfile,
  validatePiProfileStatus,
  type PiProfile,
  type PiProfileStatus,
} from "contracts";
import { Hono } from "hono";
import { validateProfileChoice } from "../../pi/sessions/pi-profile";

export type PiProfileControl = {
  status: () => PiProfileStatus;
  save: (profile: PiProfile) => Promise<void>;
};

export function piProfileRoute(
  control: PiProfileControl,
  publishState: () => void,
  reportError: (error: Error) => void,
) {
  const app = new Hono();
  app.get("/", (context) => context.json(validatePiProfileStatus(control.status())));
  app.post("/", async (context) => {
    let profile: PiProfile;
    try {
      profile = validatePiProfile(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid Pi profile." } },
        400,
      );
    }
    try {
      await validateProfileChoice(profile);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Cannot access Pi profile directory.";
      return context.json({ error: { code: "invalid-profile", message } }, 422);
    }
    try {
      await control.save(profile);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cannot save Pi profile.";
      return context.json({ error: { code: "settings-save-failed", message } }, 500);
    }
    try {
      publishState();
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)));
    }
    return context.json(validatePiProfileStatus(control.status()));
  });
  return app;
}
