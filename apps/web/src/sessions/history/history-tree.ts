import type { SessionHistory } from "contracts";

type Entry = SessionHistory["entries"][number];
export type HistoryNode = { entry: Entry; branch: boolean; children: HistoryNode[] };

/**
 * The current conversation stays on one level. Another branch hangs under the entry that replaced
 * it: the next shown entry after the fork, or the current position when nothing was sent since.
 */
export function historyTree(
  { entries, leafId }: Pick<SessionHistory, "entries" | "leafId">,
  visible: (entry: Entry) => boolean,
) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const childrenOf = new Map<string | null, Entry[]>();
  for (const entry of entries) {
    const siblings = childrenOf.get(entry.parentId);
    if (siblings) siblings.push(entry);
    else childrenOf.set(entry.parentId, [entry]);
  }
  // Entries that lead to conversation content; children follow their parents in `entries`.
  const content = new Set<string>();
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (entry.filters.includes("default")) content.add(entry.id);
    if (entry.parentId !== null && content.has(entry.id)) content.add(entry.parentId);
  }
  const matches = new Set<string>();

  function build(chain: Entry[], pending: HistoryNode[]) {
    const nodes: HistoryNode[] = [];
    chain.forEach((entry, index) => {
      if (visible(entry)) {
        matches.add(entry.id);
        nodes.push({ entry, branch: false, children: pending });
        pending = [];
      }
      for (const child of childrenOf.get(entry.id) ?? [])
        if (child !== chain[index + 1]) pending.push(...branch(child));
    });
    const last = nodes.at(-1);
    if (!last) return { nodes, loose: pending };
    last.children.push(...pending);
    return { nodes, loose: [] };
  }

  function branch(root: Entry) {
    const chain = [root];
    for (let next = childrenOf.get(root.id); next; next = childrenOf.get(chain.at(-1)!.id))
      chain.push(next.findLast((entry) => content.has(entry.id)) ?? next.at(-1)!);
    const { nodes, loose } = build(chain, []);
    const [head, ...rest] = nodes;
    if (!head) return loose;
    head.branch = true;
    head.children = [...rest, ...head.children];
    return [head];
  }

  const path: Entry[] = [];
  for (let id = leafId; id !== null; id = byId.get(id)!.parentId) path.push(byId.get(id)!);
  path.reverse();
  const otherStarts = (childrenOf.get(null) ?? []).filter((entry) => entry !== path[0]);
  const { nodes, loose } = build(path, otherStarts.flatMap(branch));
  const leaf = path.at(-1);
  const current =
    leaf && visible(leaf) ? leaf : path.findLast((entry) => entry.filters.includes("default"));
  return { roots: [...nodes, ...loose], matches, currentId: current?.id ?? null };
}
