import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { DraftId } from "./composerDraftStore";
import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "./hooks/useLocalStorage";
import type { ThreadRouteTarget } from "./threadRoutes";

const storageKey = "t3code:chat-panes:v1";
const leaf = Schema.Struct({
  id: Schema.Int,
  target: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("server"), threadRef: ScopedThreadRef }),
    Schema.Struct({ kind: Schema.Literal("draft"), draftId: DraftId }),
  ]),
});
type Pane = typeof leaf.Type;
type Split<T = Pane> = {
  readonly axis: "x" | "y";
  readonly ratio: number;
  readonly first: T | Split<T>;
  readonly second: T | Split<T>;
};
type Tree = Pane | Split;
type StoredTree = typeof leaf.Encoded | Split<typeof leaf.Encoded>;
const tree: Schema.Codec<Tree, StoredTree> = Schema.Union([
  leaf,
  Schema.Struct({
    axis: Schema.Literals(["x", "y"]),
    ratio: Schema.Finite,
    first: Schema.suspend(() => tree),
    second: Schema.suspend(() => tree),
  }),
]);
const layout = Schema.Struct({ root: tree, active: Schema.Int });
export type PaneLayout = typeof layout.Type;
export type Edge = "top" | "bottom" | "left" | "right" | "center";

export function targetKey(target: ThreadRouteTarget) {
  return target.kind === "server"
    ? "thread:" + scopedThreadKey(target.threadRef)
    : "draft:" + target.draftId;
}

export function panes(root: Tree): Pane[] {
  return "id" in root ? [root] : [...panes(root.first), ...panes(root.second)];
}

export function activeTarget(state: PaneLayout) {
  return panes(state.root).find((pane) => pane.id === state.active)!.target;
}

export function readPaneLayout(): PaneLayout | null {
  try {
    const saved = getLocalStorageItem(storageKey, layout);
    if (!saved) return null;
    const leaves = panes(saved.root);
    if (
      new Set(leaves.map((pane) => pane.id)).size !== leaves.length ||
      new Set(leaves.map((pane) => targetKey(pane.target))).size !== leaves.length ||
      !leaves.some((pane) => pane.id === saved.active)
    )
      return null;
    return saved;
  } catch {
    return null;
  }
}

export function savePaneLayout(state: PaneLayout, hasPopout = false) {
  try {
    if ("id" in state.root && !hasPopout) removeLocalStorageItem(storageKey);
    else setLocalStorageItem(storageKey, state, layout);
  } catch (error) {
    console.error("Could not persist chat layout", error);
  }
}

function replace(root: Tree, id: number, value: Tree | null): Tree | null {
  if ("id" in root) return root.id === id ? value : root;
  const first = replace(root.first, id, value);
  const second = replace(root.second, id, value);
  if (!first || !second) return first ?? second;
  return first === root.first && second === root.second ? root : { ...root, first, second };
}

export function visit(state: PaneLayout | null, target: ThreadRouteTarget): PaneLayout {
  if (!state) return { root: { id: 0, target }, active: 0 };
  const existing = panes(state.root).find((pane) => targetKey(pane.target) === targetKey(target));
  if (existing) return existing.id === state.active ? state : { ...state, active: existing.id };
  return { ...state, root: replace(state.root, state.active, { id: state.active, target })! };
}

// A first send may finish after focus moved. Keep the draft's slot and leave the URL alone.
export function promoteInactiveDrafts(
  state: PaneLayout,
  redirects: Readonly<Record<string, ScopedThreadRef>>,
): PaneLayout {
  if ("id" in state.root) return state;
  let root: Tree = state.root;
  for (const pane of panes(state.root)) {
    if (pane.id === state.active || pane.target.kind !== "draft") continue;
    const threadRef = redirects[pane.target.draftId];
    if (threadRef) {
      root = replace(root, pane.id, { id: pane.id, target: { kind: "server", threadRef } })!;
    }
  }
  return root === state.root ? state : { ...state, root };
}

export function closePane(state: PaneLayout, id: number): PaneLayout {
  const root = replace(state.root, id, null);
  if (!root) return state;
  const leaves = panes(state.root);
  const index = leaves.findIndex((pane) => pane.id === id);
  const active = state.active === id ? (leaves[index + 1] ?? leaves[index - 1])!.id : state.active;
  return { root, active };
}

export function dock(
  state: PaneLayout,
  target: ThreadRouteTarget,
  at: number,
  edge: Edge,
): PaneLayout {
  const leaves = panes(state.root);
  const dest = leaves.find((pane) => pane.id === at);
  if (!dest) return state;
  const source = leaves.find((pane) => targetKey(pane.target) === targetKey(target));
  if (source === dest) return { ...state, active: at };
  if (edge === "center") {
    if (!source) return visit({ ...state, active: at }, target);
    // Swap both leaves at once. Their ids travel with the editors.
    function swap(node: Tree): Tree {
      if (node === dest) return source!;
      if (node === source) return dest!;
      return "id" in node ? node : { ...node, first: swap(node.first), second: swap(node.second) };
    }
    return { root: swap(state.root), active: source.id };
  }
  const moved = source ?? { id: Math.max(...leaves.map((pane) => pane.id)) + 1, target };
  const remainder = source ? replace(state.root, source.id, null)! : state.root;
  const before = edge === "left" || edge === "top";
  const split: Split = {
    axis: edge === "left" || edge === "right" ? "x" : "y",
    ratio: 0.5,
    first: before ? moved : dest,
    second: before ? dest : moved,
  };
  return { root: replace(remainder, at, split)!, active: moved.id };
}

export function resizePane(root: Tree, split: Split, ratio: number): Tree {
  if (root === split) return { ...split, ratio };
  if ("id" in root) return root;
  return {
    ...root,
    first: resizePane(root.first, split, ratio),
    second: resizePane(root.second, split, ratio),
  };
}

type Rect = { left: number; top: number; width: number; height: number };
export type Divider = {
  split: Split;
  path: string;
  rect: Rect;
  size: number;
  min: number;
  max: number;
  available: number;
};

const gap = 6;
function minimum(node: Tree, axis: Split["axis"]): number {
  if ("id" in node) return axis === "x" ? 320 : 240;
  const a = minimum(node.first, axis);
  const b = minimum(node.second, axis);
  return node.axis === axis ? a + gap + b : Math.max(a, b);
}

// All leaves stay siblings in React, even when an edge drop changes the depth of the tree.
export function arrange(root: Tree, width: number, height: number) {
  const leaves: Array<{ pane: Pane; rect: Rect }> = [];
  const dividers: Divider[] = [];
  const minWidth = minimum(root, "x");
  const minHeight = minimum(root, "y");
  function place(node: Tree, rect: Rect, path: string) {
    if ("id" in node) {
      leaves.push({ pane: node, rect });
      return;
    }
    const columns = node.axis === "x";
    const extent = columns ? "width" : "height";
    const start = columns ? "left" : "top";
    const available = rect[extent] - gap;
    const min = minimum(node.first, node.axis);
    const max = available - minimum(node.second, node.axis);
    const size = Math.min(max, Math.max(min, Math.round(available * node.ratio)));
    const line = { ...rect, [start]: rect[start] + size, [extent]: gap };
    dividers.push({ split: node, path, rect: line, size, min, max, available });
    place(node.first, { ...rect, [extent]: size }, path + "0");
    place(
      node.second,
      { ...rect, [start]: line[start] + gap, [extent]: available - size },
      path + "1",
    );
  }
  place(
    root,
    { left: 0, top: 0, width: Math.max(width, minWidth), height: Math.max(height, minHeight) },
    "r",
  );
  return { leaves, dividers, minWidth, minHeight };
}
