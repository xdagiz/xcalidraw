import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { FileEntry } from "@shared/ipc";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createMcpHandler,
  fitColumnWidths,
  globMatches,
  matchesSearch,
  normalizeLinearPoints,
  withFreshIds,
  type McpCanvas,
  type McpHandlerDeps,
} from "./mcp-bridge";

vi.mock("@excalidraw/excalidraw", () => ({}));

const entry = (id: string): FileEntry => ({
  id,
  name: id,
  kind: "file",
  parentId: null,
  modifiedAt: 0,
  size: 0,
  ino: "1",
  dev: "1",
});

const fakeApi = (elements: unknown[]): ExcalidrawImperativeAPI =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the read path is exercised
  ({
    getSceneElements: () => elements,
    getSceneElementsIncludingDeleted: () => elements,
  }) as unknown as ExcalidrawImperativeAPI;

const setup = (overrides: Partial<McpHandlerDeps> = {}) => {
  let openFileId: string | null = null;
  let canvas: McpCanvas | null = null;
  let ready = false;
  const deps: McpHandlerDeps = {
    getCanvas: () => canvas,
    getOpenFileId: () => openFileId,
    getEntries: () => [entry("/d/a.excalidraw")],
    openFile: async (id) => {
      openFileId = id;
      canvas = { api: fakeApi([]), fileId: id, isReady: () => ready };
      return true;
    },
    createFile: async () => null,
    sleep: async () => {
      ready = true;
    },
    ...overrides,
  };
  return createMcpHandler(deps);
};

describe("fitColumnWidths", () => {
  it("keeps the table within maxWidth", () => {
    const widths = fitColumnWidths(
      Array.from({ length: 12 }, () => 320),
      1000,
    );
    expect(widths.reduce((sum, width) => sum + width, 0)).toBe(1000);
    expect(widths.every((width) => width >= 64)).toBe(true);
    expect(fitColumnWidths([100, 100, 100, 100], 240)).toEqual([60, 60, 60, 60]);
    const fractional = fitColumnWidths([100, 100, 100, 100], 240.5);
    expect(fractional.reduce((sum, width) => sum + width, 0)).toBeLessThanOrEqual(240.5);
  });
});

describe("createMcpHandler", () => {
  it("asks the agent to open a drawing when none is open", async () => {
    await expect(setup()("get_open_drawing", {})).rejects.toThrow("No drawing is open");
  });

  it("rejects unknown drawings and tools", async () => {
    const handle = setup();
    await expect(handle("open_drawing", { id: "/d/missing.excalidraw" })).rejects.toThrow(
      "list_drawings",
    );
    await expect(handle("format_disk", {})).rejects.toThrow("Unknown tool");
  });

  it("waits for the scene to load before answering", async () => {
    const result = await setup()("open_drawing", { id: "/d/a.excalidraw" });
    expect(result).toEqual({ id: "/d/a.excalidraw", name: "/d/a.excalidraw", elements: [] });
  });

  it("reports when the user keeps the current drawing", async () => {
    const handle = setup({ openFile: async () => false });
    await expect(handle("open_drawing", { id: "/d/a.excalidraw" })).rejects.toThrow("kept");
  });

  it("only lets agents change style and geometry", async () => {
    const handle = setup();
    await expect(
      handle("update_elements", { elements: [{ id: "x", type: "ellipse" }] }),
    ).rejects.toThrow("can't be changed");
    await expect(handle("update_elements", { elements: [{ x: 1 }] })).rejects.toThrow("id");
  });

  it("checks each field's type and range", async () => {
    const handle = setup();
    for (const changes of [{ x: "bad" }, { text: 42 }, { opacity: 150 }, { fillStyle: "plaid" }]) {
      await expect(
        handle("update_elements", { elements: [{ id: "x", ...changes }] }),
      ).rejects.toThrow("Invalid");
    }
  });

  it("refuses to edit when the user switches drawings mid-call", async () => {
    let openFileId: string | null = "/d/a.excalidraw";
    const canvas: McpCanvas = { api: fakeApi([]), fileId: openFileId, isReady: () => true };
    const handle = setup({
      getOpenFileId: () => openFileId,
      getCanvas: () => canvas,
    });
    const pending = handle("delete_elements", { ids: ["x"] });
    openFileId = "/d/b.excalidraw";
    await expect(pending).rejects.toThrow("changed");
  });

  it("refuses to insert into a drawing other than the one pinned", async () => {
    const canvas: McpCanvas = { api: fakeApi([]), fileId: "/d/b.excalidraw", isReady: () => true };
    const handle = setup({ getOpenFileId: () => "/d/b.excalidraw", getCanvas: () => canvas });
    await expect(
      handle("insert_elements", { drawingId: "/d/a.excalidraw", elements: [{ id: "x" }] }),
    ).rejects.toThrow("changed");
  });

  it("counts only live children when focusing a frame", async () => {
    const elements = [
      { id: "frame", type: "frame", isDeleted: false, frameId: null },
      { id: "inside", type: "rectangle", isDeleted: false, frameId: "frame" },
      { id: "deleted", type: "rectangle", isDeleted: true, frameId: "frame" },
      { id: "outside", type: "rectangle", isDeleted: false, frameId: null },
    ];
    const api = fakeApi(elements);
    const scrollToContent = vi.fn();
    Object.assign(api, { scrollToContent });
    const canvas: McpCanvas = { api, fileId: "/d/a.excalidraw", isReady: () => true };
    const handle = setup({
      getOpenFileId: () => "/d/a.excalidraw",
      getCanvas: () => canvas,
    });
    const result = await handle("focus_view", { frameId: "frame" });
    expect(result).toEqual({ frameId: "frame", count: 1, ids: undefined });
    expect(scrollToContent).toHaveBeenCalledWith(
      elements[0],
      expect.objectContaining({ fitToViewport: true }),
    );
  });
});

const linearElement = (
  type: "arrow" | "line" | "rectangle",
  x: number,
  points: [number, number][],
): OrderedExcalidrawElement =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the helper only reads type/x/y/points
  ({ id: "a", type, x, y: 250, points }) as unknown as OrderedExcalidrawElement;

describe("normalizeLinearPoints", () => {
  it("re-bases converter arrows on the origin and shifts x/y to keep their place", () => {
    expect(
      normalizeLinearPoints(
        linearElement("arrow", 400, [
          [0.5, 0],
          [99.5, 0],
        ]),
      ),
    ).toEqual({
      id: "a",
      type: "arrow",
      x: 400.5,
      y: 250,
      points: [
        [0, 0],
        [99, 0],
      ],
    });
  });

  it("re-bases lines too", () => {
    expect(
      normalizeLinearPoints(
        linearElement("line", 10, [
          [2, 3],
          [12, 3],
        ]),
      ),
    ).toEqual({
      id: "a",
      type: "line",
      x: 12,
      y: 253,
      points: [
        [0, 0],
        [10, 0],
      ],
    });
  });

  it("keeps elements whose points already start at the origin", () => {
    const arrow = linearElement("arrow", 400, [
      [0, 0],
      [100, 0],
    ]);
    expect(normalizeLinearPoints(arrow)).toBe(arrow);
  });

  it("ignores shapes", () => {
    const box = linearElement("rectangle", 400, []);
    expect(normalizeLinearPoints(box)).toBe(box);
  });
});

const searchable = (overrides: Record<string, unknown>): OrderedExcalidrawElement =>
  ({ id: "x", type: "rectangle", ...overrides }) as unknown as OrderedExcalidrawElement;

describe("matchesSearch", () => {
  it("matches text, frame names and ids without caring about case", () => {
    expect(
      matchesSearch(searchable({ type: "text", text: "API Gateway" }), { query: "gateway" }),
    ).toBe(true);
    expect(matchesSearch(searchable({ type: "frame", name: "Overview" }), { query: "over" })).toBe(
      true,
    );
    expect(matchesSearch(searchable({ id: "api-box" }), { query: "api-box" })).toBe(true);
    expect(matchesSearch(searchable({ type: "text", text: "API Gateway" }), { query: "db" })).toBe(
      false,
    );
  });

  it("filters by type and supports globs", () => {
    expect(matchesSearch(searchable({ type: "arrow" }), { type: "rectangle" })).toBe(false);
    expect(matchesSearch(searchable({ id: "arrow-1" }), { glob: "arr*" })).toBe(true);
    expect(matchesSearch(searchable({ type: "text", text: "api-1" }), { glob: "api-?" })).toBe(
      true,
    );
  });

  it("treats regex characters in globs literally", () => {
    expect(globMatches("a.b", "a.b")).toBe(true);
    expect(globMatches("a.b", "axb")).toBe(false);
    expect(globMatches("API-*", "api-1")).toBe(true);
    expect(globMatches("api-?", "API-1")).toBe(true);
  });

  it("matches repeated wildcards without backtracking", () => {
    expect(globMatches(`${"*a".repeat(20)}b`, "a".repeat(40))).toBe(false);
    expect(globMatches(`${"*a".repeat(20)}b`, `${"a".repeat(20)}b`)).toBe(true);
  });
});

describe("withFreshIds", () => {
  it("gives every element a new id and keeps their links pointing at each other", () => {
    let n = 0;
    const copy = withFreshIds(
      [
        {
          id: "box",
          type: "rectangle",
          groupIds: ["g"],
          boundElements: [{ id: "label", type: "text" }],
        },
        { id: "label", type: "text", containerId: "box", groupIds: ["g"] },
        {
          id: "arrow",
          type: "arrow",
          startBinding: { elementId: "box" },
          endBinding: { elementId: "gone" },
        },
      ],
      () => `n${n++}`,
    );
    const [box, label, arrow] = copy;
    expect(new Set(copy.map((element) => element.id)).has("box")).toBe(false);
    expect(label.containerId).toBe(box.id);
    expect(box.boundElements).toEqual([{ id: label.id, type: "text" }]);
    expect(arrow.startBinding).toEqual({ elementId: box.id });
    expect(arrow.endBinding).toBeNull();
    expect(box.groupIds).toEqual(label.groupIds);
    expect(arrow.groupIds).toHaveLength(1);
  });
});
