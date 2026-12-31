import { afterEach, expect, it, vi } from "vite-plus/test";
import { connectFeedback } from "./feedback-connection";
import { toastForeground } from "./foreground-toast";

vi.mock("./foreground-toast", () => ({ toastForeground: vi.fn().mockReturnValue(true) }));

type Offer = {
  connection: string;
  id: string;
  message: string;
  sessionId?: string | null;
  kind?: "error" | "completion" | "thinking";
  foregroundMessage?: string | null;
};

function fixture() {
  const channels: { onmessage: (offer: Offer) => void }[] = [];
  class Channel {
    onmessage = (_offer: Offer) => {};
    constructor() {
      channels.push(this);
    }
  }
  const notify = vi.fn();
  const document = { visibilityState: "visible", hasFocus: () => true, ariaNotify: notify };
  const invoke = vi.fn(async (command: string): Promise<unknown> => {
    if (command.endsWith("feedback_connect")) return "2";
    if (command.endsWith("feedback_claim")) return true;
    return undefined;
  });
  const report = vi.fn();
  vi.stubGlobal("window", { __TAURI__: { core: { invoke, Channel } } });
  vi.stubGlobal("document", document);
  return {
    invoke,
    document,
    notify,
    report,
    offer: (feedback?: Partial<Offer>, index = 0) => {
      const channel = channels[index];
      if (!channel) throw new Error("Missing feedback channel");
      channel.onmessage({
        connection: "2",
        id: "9007199254740993",
        message: "Done",
        sessionId: "session",
        ...feedback,
      });
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

it("returns Local feedback to native while the frontend is viewing Remote", async () => {
  const { invoke, notify, offer, report } = fixture();
  const close = connectFeedback(report, undefined, undefined, undefined, () => false);
  offer({ foregroundMessage: "Response finished." });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(notify).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith("plugin:desktop|feedback_acknowledge", {
    connection: "2",
    delivery: "9007199254740993",
    delivered: false,
    shortened: false,
  });
  close();
});

it("routes app-wide provider feedback to a single foreground toast", async () => {
  const { invoke, notify, offer, report } = fixture();
  const close = connectFeedback(report);
  offer({ sessionId: null, kind: "error", message: "Provider sign-in failed." });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    "Provider sign-in failed.",
    "error",
    false,
  );
  expect(notify).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith("plugin:desktop|feedback_acknowledge", {
    connection: "2",
    delivery: "9007199254740993",
    delivered: true,
    shortened: false,
  });
  close();
  vi.clearAllMocks();
});

it("returns app-wide feedback to native when focus is lost before the toast", async () => {
  const { invoke, offer, report } = fixture();
  vi.mocked(toastForeground).mockReturnValueOnce(false);
  const close = connectFeedback(report);
  offer({ sessionId: null, kind: "completion" });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(invoke).toHaveBeenLastCalledWith("plugin:desktop|feedback_acknowledge", {
    connection: "2",
    delivery: "9007199254740993",
    delivered: false,
    shortened: false,
  });
  close();
  vi.clearAllMocks();
});

it("claims before notifying and acknowledges delivery using string identifiers", async () => {
  const { invoke, notify, offer, report } = fixture();
  const onConnection = vi.fn();
  const close = connectFeedback(report, onConnection);
  offer();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(notify).toHaveBeenCalledExactlyOnceWith("Done");
  expect(invoke).toHaveBeenNthCalledWith(2, "plugin:desktop|feedback_claim", {
    connection: "2",
    delivery: "9007199254740993",
  });
  expect(invoke).toHaveBeenNthCalledWith(3, "plugin:desktop|feedback_acknowledge", {
    connection: "2",
    delivery: "9007199254740993",
    delivered: true,
    shortened: false,
  });
  expect(report).not.toHaveBeenCalled();
  expect(onConnection).toHaveBeenCalledWith("2");
  close();
  expect(onConnection).toHaveBeenLastCalledWith(null);
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|feedback_disconnect", { connection: "2" }),
  );
});

it("does not speak or acknowledge a transferred offer", async () => {
  const { invoke, notify, offer, report } = fixture();
  invoke.mockImplementation(async (command) =>
    command.endsWith("feedback_connect") ? "2" : false,
  );
  const close = connectFeedback(report);
  offer();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  expect(notify).not.toHaveBeenCalled();
  close();
});

it("suppresses a claimed progress offer if mute changes while the claim is pending", async () => {
  const { invoke, notify, offer, report } = fixture();
  let grant!: (value: boolean) => void;
  let progress = { muted: false, revision: 0, synchronizedConnection: "2" };
  invoke.mockImplementation(async (command) => {
    if (command.endsWith("feedback_connect")) return "2";
    if (command.endsWith("feedback_claim")) return new Promise((resolve) => (grant = resolve));
    return undefined;
  });
  const close = connectFeedback(report, undefined, undefined, () => progress);
  offer({ kind: "thinking" });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  progress = { muted: false, revision: 2, synchronizedConnection: "2" };
  grant(true);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(notify).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith("plugin:desktop|feedback_suppress_progress", {
    connection: "2",
    delivery: "9007199254740993",
  });
  close();
});

it("suppresses progress offered before native mute synchronization completes", async () => {
  const { invoke, notify, offer, report } = fixture();
  let grant!: (value: boolean) => void;
  let progress: { muted: boolean; revision: number; synchronizedConnection?: string } = {
    muted: false,
    revision: 2,
  };
  invoke.mockImplementation(async (command) => {
    if (command.endsWith("feedback_connect")) return "2";
    if (command.endsWith("feedback_claim")) return new Promise((resolve) => (grant = resolve));
    return undefined;
  });
  const close = connectFeedback(report, undefined, undefined, () => progress);
  offer({ kind: "thinking" });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  progress = { ...progress, synchronizedConnection: "2" };
  grant(true);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(notify).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith("plugin:desktop|feedback_suppress_progress", {
    connection: "2",
    delivery: "9007199254740993",
  });
  close();
});

it("announces progress after mute synchronization for the active connection", async () => {
  const { invoke, notify, offer, report } = fixture();
  const close = connectFeedback(report, undefined, undefined, () => ({
    muted: false,
    revision: 2,
    synchronizedConnection: "2",
  }));
  offer({ kind: "thinking" });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(notify).toHaveBeenCalledExactlyOnceWith("Done");
  expect(invoke).toHaveBeenLastCalledWith("plugin:desktop|feedback_acknowledge", {
    connection: "2",
    delivery: "9007199254740993",
    delivered: true,
    shortened: false,
  });
  close();
});

it("returns a claimed offer to native when focus has been lost", async () => {
  const { invoke, document, notify, offer, report } = fixture();
  document.hasFocus = () => false;
  const close = connectFeedback(report, undefined, () => "session");
  offer({ foregroundMessage: "Response finished." });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(notify).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith("plugin:desktop|feedback_acknowledge", {
    connection: "2",
    delivery: "9007199254740993",
    delivered: false,
    shortened: false,
  });
  close();
});

it("returns a claimed conversation offer to native when ariaNotify is unavailable", async () => {
  const { invoke, document, offer, report } = fixture();
  Reflect.deleteProperty(document, "ariaNotify");
  const close = connectFeedback(report, undefined, () => "session");
  offer({ foregroundMessage: "Response finished." });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(invoke).toHaveBeenLastCalledWith("plugin:desktop|feedback_acknowledge", {
    connection: "2",
    delivery: "9007199254740993",
    delivered: false,
    shortened: false,
  });
  close();
});

it("keeps the session name when selection changes while claiming an offer", async () => {
  const { invoke, notify, offer, report } = fixture();
  let selected = "session";
  let grant!: (value: boolean) => void;
  invoke.mockImplementation(async (command) => {
    if (command.endsWith("feedback_connect")) return "2";
    if (command.endsWith("feedback_claim")) return new Promise((resolve) => (grant = resolve));
    return undefined;
  });
  const close = connectFeedback(report, undefined, () => selected);
  offer({
    message: "Session Example: Response finished.",
    foregroundMessage: "Response finished.",
  });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  selected = "other";
  grant(true);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(notify).toHaveBeenCalledExactlyOnceWith("Session Example: Response finished.");
  expect(invoke).toHaveBeenLastCalledWith("plugin:desktop|feedback_acknowledge", {
    connection: "2",
    delivery: "9007199254740993",
    delivered: true,
    shortened: false,
  });
  close();
});

it("uses short wording when the offered session becomes selected while claiming", async () => {
  const { invoke, notify, offer, report } = fixture();
  let selected = "other";
  let grant!: (value: boolean) => void;
  invoke.mockImplementation(async (command) => {
    if (command.endsWith("feedback_connect")) return "2";
    if (command.endsWith("feedback_claim")) return new Promise((resolve) => (grant = resolve));
    return undefined;
  });
  const close = connectFeedback(report, undefined, () => selected);
  offer({
    message: "Session Example: Response finished.",
    foregroundMessage: "Response finished.",
  });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  selected = "session";
  grant(true);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(notify).toHaveBeenCalledExactlyOnceWith("Response finished.");
  expect(invoke).toHaveBeenLastCalledWith("plugin:desktop|feedback_acknowledge", {
    connection: "2",
    delivery: "9007199254740993",
    delivered: true,
    shortened: true,
  });
  close();
});

it("shortens only an offer for the session still selected when it is delivered", async () => {
  const { invoke, notify, offer, report } = fixture();
  let selected = "session";
  const close = connectFeedback(report, undefined, () => selected);
  const feedback = {
    sessionId: "session",
    message: "Session Example: Response finished.",
    foregroundMessage: "Response finished.",
  };
  offer(feedback);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(notify).toHaveBeenLastCalledWith("Response finished.");
  expect(invoke).toHaveBeenLastCalledWith("plugin:desktop|feedback_acknowledge", {
    connection: "2",
    delivery: "9007199254740993",
    delivered: true,
    shortened: true,
  });
  selected = "other";
  offer(feedback);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(5));
  expect(notify).toHaveBeenLastCalledWith("Session Example: Response finished.");
  close();
});

it("keeps local identity when a remote session has the same ID", async () => {
  const { invoke, notify, offer, report } = fixture();
  const close = connectFeedback(report, undefined, () => "session");
  offer({
    message: "Local: Session Renamed: Response finished.",
    foregroundMessage: null,
  });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(notify).toHaveBeenCalledExactlyOnceWith("Local: Session Renamed: Response finished.");
  expect(invoke).toHaveBeenLastCalledWith("plugin:desktop|feedback_acknowledge", {
    connection: "2",
    delivery: "9007199254740993",
    delivered: true,
    shortened: false,
  });
  close();
});

it("disconnects instead of replaying if notification has an uncertain outcome", async () => {
  const { invoke, notify, offer, report } = fixture();
  notify.mockImplementation(() => {
    throw new Error("notification failed");
  });
  connectFeedback(report);
  offer();
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|feedback_disconnect", { connection: "2" }),
  );
  expect(invoke).not.toHaveBeenCalledWith("plugin:desktop|feedback_acknowledge", expect.anything());
  expect(report).toHaveBeenCalledWith("Desktop feedback failed: notification failed");
});

it("reconnects after an uncertain acknowledgement without replaying prior speech", async () => {
  const { invoke, notify, offer, report } = fixture();
  let connection = 0;
  invoke.mockImplementation(async (command) => {
    if (command.endsWith("feedback_connect")) return String(++connection + 1);
    if (command.endsWith("feedback_claim")) return true;
    if (command.endsWith("feedback_acknowledge") && connection === 1)
      throw new Error("acknowledgement lost");
    return undefined;
  });
  connectFeedback(report);
  offer();
  await vi.waitFor(() =>
    expect(report).toHaveBeenCalledWith("Desktop feedback failed: acknowledgement lost"),
  );
  const close = connectFeedback(report);
  offer({ connection: "3", id: "4", message: "Later" }, 1);
  await vi.waitFor(() =>
    expect(notify.mock.calls.map(([message]) => message)).toEqual(["Done", "Later"]),
  );
  close();
});

it("disconnects without speaking when the claim response is lost", async () => {
  const { invoke, notify, offer, report } = fixture();
  invoke.mockImplementation(async (command) => {
    if (command.endsWith("feedback_connect")) return "2";
    if (command.endsWith("feedback_claim")) throw new Error("claim response lost");
  });
  connectFeedback(report);
  offer();
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|feedback_disconnect", { connection: "2" }),
  );
  expect(notify).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledWith("Desktop feedback failed: claim response lost");
});

it("disconnects once a pending connection completes after cleanup", async () => {
  const { invoke, report } = fixture();
  const onConnection = vi.fn();
  let resolve!: (value: string) => void;
  invoke.mockImplementationOnce(() => new Promise((done) => (resolve = done)));
  const close = connectFeedback(report, onConnection);
  close();
  resolve("2");
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|feedback_disconnect", { connection: "2" }),
  );
  expect(onConnection).not.toHaveBeenCalledWith("2");
});

it("releases an orphaned connection if the registration response is lost", async () => {
  const { invoke, offer, report } = fixture();
  invoke.mockRejectedValueOnce(new Error("response lost"));
  connectFeedback(report);
  offer();
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|feedback_disconnect", { connection: "2" }),
  );
  expect(report).toHaveBeenCalledWith("Cannot connect desktop feedback: response lost");
});

it("reports a native channel loss and reconnects without replaying feedback", async () => {
  vi.useFakeTimers();
  const { invoke, notify, offer, report } = fixture();
  const onConnection = vi.fn();
  let connection = 0;
  invoke.mockImplementation(async (command) => {
    if (command.endsWith("feedback_connect")) return String(++connection + 1);
    if (command.endsWith("feedback_connection_active")) return false;
    if (command.endsWith("feedback_claim")) return true;
    return undefined;
  });
  try {
    const close = connectFeedback(report, onConnection);
    await vi.advanceTimersByTimeAsync(1000);
    expect(report).toHaveBeenCalledWith(
      "Desktop feedback disconnected. Reconnect to restore foreground feedback.",
    );
    expect(onConnection).toHaveBeenLastCalledWith(null);
    expect(invoke).not.toHaveBeenCalledWith(
      "plugin:desktop|feedback_disconnect",
      expect.anything(),
    );
    close();
    const closeRetry = connectFeedback(report, onConnection);
    offer({ connection: "3", id: "4", message: "Later" }, 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(notify.mock.calls.map(([message]) => message)).toEqual(["Later"]);
    closeRetry();
  } finally {
    vi.useRealTimers();
  }
});

it("ignores an obsolete connection check after cleanup", async () => {
  vi.useFakeTimers();
  const { invoke, report } = fixture();
  let resolve!: (active: boolean) => void;
  invoke.mockImplementation(async (command) => {
    if (command.endsWith("feedback_connect")) return "2";
    if (command.endsWith("feedback_connection_active"))
      return new Promise((done) => (resolve = done));
    return undefined;
  });
  try {
    const close = connectFeedback(report);
    await vi.advanceTimersByTimeAsync(1000);
    close();
    resolve(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(report).not.toHaveBeenCalled();
    expect(
      invoke.mock.calls.filter(([command]) => command.endsWith("feedback_connection_active")),
    ).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("reports an unconfirmed health check and disconnects without replaying", async () => {
  vi.useFakeTimers();
  const { invoke, report } = fixture();
  const onConnection = vi.fn();
  invoke.mockImplementation(async (command) => {
    if (command.endsWith("feedback_connect")) return "2";
    if (command.endsWith("feedback_connection_active")) throw new Error("status unavailable");
    return undefined;
  });
  try {
    connectFeedback(report, onConnection);
    await vi.advanceTimersByTimeAsync(1000);
    expect(report).toHaveBeenCalledWith(
      "Cannot check desktop feedback connection: status unavailable",
    );
    expect(onConnection).toHaveBeenLastCalledWith(null);
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|feedback_disconnect", { connection: "2" });
  } finally {
    vi.useRealTimers();
  }
});
