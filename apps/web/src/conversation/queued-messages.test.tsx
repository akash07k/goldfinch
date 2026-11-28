// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import { QueuedMessages } from "./queued-messages";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("labels queue lists independently when empty queues become populated", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <>
          <QueuedMessages queues={{ steering: [], followUp: [] }} />
          <QueuedMessages queues={{ steering: ["first"], followUp: [] }} />
        </>,
      ),
    );
    expect(container.querySelectorAll('section[aria-label="Queued messages"]')).toHaveLength(1);
    await act(async () =>
      root.render(
        <>
          <QueuedMessages queues={{ steering: [], followUp: ["later"] }} />
          <QueuedMessages queues={{ steering: ["first"], followUp: ["next"] }} />
        </>,
      ),
    );
    const queues = [...container.querySelectorAll('section[aria-label="Queued messages"]')];
    expect(queues).toHaveLength(2);
    const lists = queues.flatMap((queue) => [...queue.querySelectorAll("ul")]);
    const ids = lists.map((list) => list.getAttribute("aria-labelledby"));
    expect(new Set(ids).size).toBe(3);
    expect(
      lists.map((list) => {
        const label = document.getElementById(list.getAttribute("aria-labelledby") ?? "");
        expect(list.parentElement?.contains(label)).toBe(true);
        return label?.textContent;
      }),
    ).toEqual(["Queued follow-up", "Queued steering", "Queued follow-up"]);
    expect(lists.map((list) => list.textContent)).toEqual(["later", "first", "next"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
