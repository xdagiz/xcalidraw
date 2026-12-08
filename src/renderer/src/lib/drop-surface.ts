import { dropParentAtOffset, type DropRow } from "@/lib/tree";

export type SidebarDropHit = {
  parentId: string | null;
};

export type DropSurfaceRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export type SidebarDropHitInput = {
  panel: DropSurfaceRect;
  viewport: DropSurfaceRect;
  listTop: number;
  rows: readonly DropRow[];
  rowHeight: number;
  rootParentId?: string | null;
  clientX: number;
  clientY: number;
};

const containsPoint = (rect: DropSurfaceRect, x: number, y: number) =>
  x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

export const resolveSidebarDropHit = (input: SidebarDropHitInput): SidebarDropHit | null => {
  const { panel, viewport, listTop, rows, rowHeight, rootParentId, clientX, clientY } = input;
  if (panel.right <= panel.left || panel.bottom <= panel.top) return null;
  if (!containsPoint(panel, clientX, clientY)) return null;
  if (!containsPoint(viewport, clientX, clientY)) return { parentId: null };
  return { parentId: dropParentAtOffset(rows, clientY - listTop, rowHeight, rootParentId) };
};

export type SidebarDropSurface = {
  hitTest: (clientX: number, clientY: number) => SidebarDropHit | null;
  hover: (hit: SidebarDropHit | null) => void;
  reveal: (parentId: string | null) => void;
};

let registered: SidebarDropSurface | null = null;

export const registerSidebarDropSurface = (surface: SidebarDropSurface | null) => {
  registered = surface;
};

export const getSidebarDropSurface = () => registered;
