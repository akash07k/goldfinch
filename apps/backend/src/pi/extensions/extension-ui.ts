import { stripVTControlCharacters } from "node:util";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { mcpSignInUrl, type ConversationState, type EditorAction } from "contracts";
import type { createInputRequests } from "./input";

type TextUI = NonNullable<NonNullable<ConversationState["session"]>["extensionUI"]>;

export function createExtensionText(publish: () => void) {
  const statuses = new Map<string, string>();
  const widgets = new Map<string, TextUI["widgets"][number]>();
  let workingMessage: string | undefined;
  let title: string | undefined;
  return {
    setStatus(key: string, text: string | undefined) {
      const value = text === undefined ? undefined : stripVTControlCharacters(text);
      if (statuses.get(key) === value) return;
      if (value === undefined) statuses.delete(key);
      else statuses.set(key, value);
      publish();
    },
    setWorkingMessage(message?: string) {
      const value = message === undefined ? undefined : stripVTControlCharacters(message);
      if (workingMessage === value) return;
      workingMessage = value;
      publish();
    },
    setTitle(value: string) {
      const next = stripVTControlCharacters(value) || undefined;
      if (title === next) return;
      title = next;
      publish();
    },
    setWidget(key: string, lines: string[] | undefined, placement: "aboveEditor" | "belowEditor") {
      if (lines === undefined && !widgets.has(key)) return;
      widgets.delete(key);
      if (lines !== undefined)
        widgets.set(key, { key, lines: lines.map(stripVTControlCharacters), placement });
      publish();
    },
    reset() {
      if (!statuses.size && !widgets.size && workingMessage === undefined && title === undefined)
        return;
      statuses.clear();
      widgets.clear();
      workingMessage = undefined;
      title = undefined;
      publish();
    },
    snapshot(): TextUI | undefined {
      if (!statuses.size && !widgets.size && workingMessage === undefined && title === undefined)
        return undefined;
      return {
        statuses: [...statuses].map(([key, text]) => ({ key, text })),
        ...(workingMessage !== undefined ? { workingMessage } : {}),
        ...(title !== undefined ? { title } : {}),
        widgets: [...widgets.values()].map((widget) => ({ ...widget, lines: [...widget.lines] })),
      };
    },
  };
}

export function createExtensionUI(
  requests: ReturnType<typeof createInputRequests>,
  notify: (message: string, level: "info" | "warning" | "error") => void,
  reportUnsupported: (method: string) => void,
  getTheme: () => ExtensionUIContext["theme"],
  updateEditor: (method: EditorAction["method"], text: string) => void,
  textUI: ReturnType<typeof createExtensionText>,
): ExtensionUIContext {
  let mcpAuthorizationUrl: string | undefined;
  return {
    async select(title, options, opts) {
      const shown = options.map((option) => stripVTControlCharacters(option));
      const answer = await requests.ask(
        { method: "select", title: stripVTControlCharacters(title), options: shown },
        opts,
      );
      // The extension compares against the text it sent.
      return typeof answer === "string" ? (options[shown.indexOf(answer)] ?? answer) : undefined;
    },
    async confirm(title, message, opts) {
      const request = {
        method: "confirm" as const,
        title: stripVTControlCharacters(title),
        message: stripVTControlCharacters(message),
      };
      return (await requests.ask(request, opts)) === true;
    },
    async input(rawTitle, placeholder, opts) {
      const title = stripVTControlCharacters(rawTitle);
      const authorizationUrl = title.startsWith('Waiting for sign-in to "')
        ? mcpAuthorizationUrl
        : undefined;
      if (authorizationUrl) mcpAuthorizationUrl = undefined;
      const answer = await requests.ask(
        {
          method: "input",
          title,
          placeholder: placeholder && stripVTControlCharacters(placeholder),
          ...(authorizationUrl && { mcpAuthorizationUrl: authorizationUrl }),
        },
        opts,
      );
      return typeof answer === "string" ? answer : undefined;
    },
    async editor(title, prefill) {
      const answer = await requests.ask({
        method: "editor",
        title: stripVTControlCharacters(title),
        prefill,
      });
      return typeof answer === "string" ? answer : undefined;
    },
    notify(raw, type) {
      const message = stripVTControlCharacters(raw);
      const signInUrl = mcpSignInUrl(message);
      if (signInUrl !== undefined) {
        mcpAuthorizationUrl = undefined;
        try {
          const url = new URL(signInUrl);
          if (url.protocol === "http:" || url.protocol === "https:") mcpAuthorizationUrl = url.href;
        } catch {
          // Do not expose the invalid URL in notifications.
        }
        notify(
          mcpAuthorizationUrl
            ? "MCP sign-in is ready. Open the link in the input dialog."
            : "Pi returned an invalid MCP sign-in URL.",
          mcpAuthorizationUrl ? "info" : "error",
        );
        return;
      }
      notify(message, type ?? "info");
    },
    // Unsupported methods return what Pi's RPC mode returns, so extensions keep running.
    onTerminalInput() {
      reportUnsupported("onTerminalInput");
      return () => {};
    },
    setStatus: (key, text) => textUI.setStatus(key, text),
    setWorkingMessage: (message) => textUI.setWorkingMessage(message),
    setWorkingVisible: () => reportUnsupported("setWorkingVisible"),
    setWorkingIndicator: () => reportUnsupported("setWorkingIndicator"),
    setHiddenThinkingLabel: () => reportUnsupported("setHiddenThinkingLabel"),
    setWidget(key, content, options) {
      const placement = options?.placement ?? "aboveEditor";
      if (typeof content === "function") {
        textUI.setWidget(key, undefined, placement);
        reportUnsupported("setWidget");
      } else textUI.setWidget(key, content, placement);
    },
    setFooter: () => reportUnsupported("setFooter"),
    setHeader: () => reportUnsupported("setHeader"),
    setTitle: (title) => textUI.setTitle(title),
    async custom() {
      reportUnsupported("custom");
      return undefined as never;
    },
    pasteToEditor: (text) => updateEditor("paste", text),
    setEditorText: (text) => updateEditor("replace", text),
    getEditorText() {
      reportUnsupported("getEditorText");
      return "";
    },
    addAutocompleteProvider: () => reportUnsupported("addAutocompleteProvider"),
    setEditorComponent: () => reportUnsupported("setEditorComponent"),
    getEditorComponent() {
      reportUnsupported("getEditorComponent");
      return undefined;
    },
    get theme() {
      return getTheme();
    },
    getAllThemes() {
      reportUnsupported("getAllThemes");
      return [];
    },
    getTheme() {
      reportUnsupported("getTheme");
      return undefined;
    },
    setTheme() {
      reportUnsupported("setTheme");
      return { success: false, error: "Theme switching is not supported in Goldfinch." };
    },
    getToolsExpanded() {
      reportUnsupported("getToolsExpanded");
      return false;
    },
    setToolsExpanded: () => reportUnsupported("setToolsExpanded"),
  };
}
