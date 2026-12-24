const desktopControls = [
  "model",
  "scoped-models",
  "thinking",
  "settings",
  "hotkeys",
  "login",
  "logout",
  "debug",
  "new",
  "resume",
  "name",
  "quit",
  "copy",
  "session",
  "compact",
  "reload",
  "changelog",
  "trust",
  "export",
  "import",
  "fork",
  "clone",
  "fresh",
  "clear",
  "delete",
  "hand-off",
] as const;
export type DesktopSessionControl = (typeof desktopControls)[number];
export type SessionControlHandler = (
  sessionId: string,
  control: DesktopSessionControl,
  argument: string | undefined,
  canPresent: () => boolean,
) => boolean | Promise<void | "canceled">;

export function desktopSessionCommand(text: string) {
  const command = /^\/([^\s/]+)(?: ([\s\S]*))?$/.exec(text.trim());
  const control = desktopControls.find(
    (item) => item === (command?.[1] === "rename" ? "name" : command?.[1]),
  );
  return control ? { control, argument: command?.[2]?.trim() } : undefined;
}

export function immediateSessionControl(control: DesktopSessionControl) {
  return ![
    "export",
    "import",
    "quit",
    "copy",
    "session",
    "changelog",
    "trust",
    "reload",
    "clear",
    "scoped-models",
    "hand-off",
  ].includes(control);
}
