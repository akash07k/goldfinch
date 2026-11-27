// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "./message-scroller";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("scrolls immediately when reduced motion is enabled and follows changes", async () => {
  let reduced = false;
  const listeners = new Set<() => void>();
  const media = {
    get matches() {
      return reduced;
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", () => media);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <MessageScrollerProvider autoScroll={false} defaultScrollPosition="start">
          <MessageScroller>
            <MessageScrollerViewport>
              <MessageScrollerContent>
                <MessageScrollerItem messageId="one">Message</MessageScrollerItem>
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
        </MessageScrollerProvider>,
      ),
    );
    const viewport = container.querySelector<HTMLElement>(
      '[data-slot="message-scroller-viewport"]',
    )!;
    const item = container.querySelector<HTMLElement>('[data-message-id="one"]')!;
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, value: 100 },
      scrollHeight: { configurable: true, value: 200 },
    });
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
    vi.spyOn(item, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 200));
    const scroll = vi.spyOn(viewport, "scrollTo").mockImplementation(() => {});
    await act(async () => viewport.dispatchEvent(new Event("scroll")));
    const button = container.querySelector<HTMLButtonElement>(
      '[data-slot="message-scroller-button"]',
    )!;
    await vi.waitFor(() => expect(button.getAttribute("data-active")).toBe("true"));
    await act(async () => button.click());
    expect(scroll).toHaveBeenLastCalledWith({ top: 100, behavior: "smooth" });
    reduced = true;
    await act(async () => listeners.forEach((listener) => listener()));
    await act(async () => button.click());
    expect(scroll).toHaveBeenLastCalledWith({ top: 100, behavior: "auto" });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
