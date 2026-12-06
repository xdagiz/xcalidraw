import { describe, expect, it } from "vite-plus/test";

import { resolveSidebarDropHit, type DropSurfaceRect } from "./drop-surface";

const rect = (left: number, top: number, right: number, bottom: number): DropSurfaceRect => ({
  left,
  top,
  right,
  bottom,
});

const rows = [
  { id: "notes", kind: "directory" as const, parentId: null },
  { id: "notes/plan.excalidraw", kind: "file" as const, parentId: "notes" },
];

const base = {
  panel: rect(0, 0, 200, 400),
  viewport: rect(0, 50, 200, 350),
  listTop: 50,
  rows,
  rowHeight: 28,
};

describe("resolveSidebarDropHit", () => {
  it("returns null outside the sidebar panel", () => {
    expect(resolveSidebarDropHit({ ...base, clientX: -1, clientY: 60 })).toBeNull();
    expect(resolveSidebarDropHit({ ...base, clientX: 201, clientY: 60 })).toBeNull();
    expect(resolveSidebarDropHit({ ...base, clientX: 10, clientY: -1 })).toBeNull();
  });

  it("returns null for a collapsed panel", () => {
    expect(
      resolveSidebarDropHit({
        ...base,
        panel: rect(50, 50, 50, 50),
        clientX: 50,
        clientY: 50,
      }),
    ).toBeNull();
  });

  it("targets the library root above the list", () => {
    expect(resolveSidebarDropHit({ ...base, clientX: 10, clientY: 25 })).toEqual({
      parentId: null,
    });
  });

  it("targets the library root outside the viewport", () => {
    expect(
      resolveSidebarDropHit({
        ...base,
        viewport: rect(20, 50, 180, 350),
        clientX: 10,
        clientY: 60,
      }),
    ).toEqual({ parentId: null });
  });

  it("targets a folder row", () => {
    expect(resolveSidebarDropHit({ ...base, clientX: 10, clientY: 52 })).toEqual({
      parentId: "notes",
    });
  });

  it("targets a file row parent", () => {
    expect(resolveSidebarDropHit({ ...base, clientX: 10, clientY: 80 })).toEqual({
      parentId: "notes",
    });
  });

  it("targets the library root below the last row", () => {
    expect(resolveSidebarDropHit({ ...base, clientX: 10, clientY: 200 })).toEqual({
      parentId: null,
    });
  });
});
