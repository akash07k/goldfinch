import { TreeView } from "@primer/react";
import type { ReactNode } from "react";
import type { SessionDiscovery } from "contracts";
import { sessionPathKey } from "../../session-path";

type Session = Extract<
  SessionDiscovery,
  { type: "session-discovery" }
>["directories"][number]["sessions"][number];
type Node = { session: Session; children: Node[]; latest: number };

export function renderSessionThreads(
  sessions: Session[],
  threaded: boolean,
  render: (session: Session, children?: ReactNode) => ReactNode,
  limit: number,
): ReactNode {
  if (!threaded) return sessions.slice(0, limit).map((session) => render(session));
  const nodes: Node[] = sessions.map((session) => ({
    session,
    children: [],
    latest: Date.parse(session.modified),
  }));
  const byPath = new Map(nodes.map((node) => [sessionPathKey(node.session.path), node]));
  const parents = new Map<Node, Node>();
  const ordered = [...nodes].sort((a, b) =>
    sessionPathKey(a.session.path).localeCompare(sessionPathKey(b.session.path)),
  );
  for (const node of ordered) {
    const parent = node.session.parentSessionPath
      ? byPath.get(sessionPathKey(node.session.parentSessionPath))
      : undefined;
    let ancestor = parent;
    while (ancestor && ancestor !== node) ancestor = parents.get(ancestor);
    if (parent && ancestor !== node) parents.set(node, parent);
  }
  const roots: Node[] = [];
  for (const node of nodes) {
    const parent = parents.get(node);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  function sort(nodes: Node[]) {
    for (const node of nodes) {
      sort(node.children);
      for (const child of node.children) node.latest = Math.max(node.latest, child.latest);
    }
    nodes.sort((a, b) => b.latest - a.latest);
  }
  sort(roots);
  // The limit counts rows in the order they are shown: a parent, then its children.
  let remaining = limit;
  function renderNodes(nodes: Node[]): ReactNode[] {
    const rows: ReactNode[] = [];
    for (const node of nodes) {
      if (remaining <= 0) break;
      remaining--;
      const children = renderNodes(node.children);
      rows.push(
        render(
          node.session,
          children.length ? <TreeView.SubTree>{children}</TreeView.SubTree> : undefined,
        ),
      );
    }
    return rows;
  }
  return renderNodes(roots);
}
