import { codedError } from "@shared/errors";
import { MAX_DRAWING_CONTENT_BYTES } from "@shared/ipc";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  MAX_DROP_FILES,
  importSceneDraft,
  isSceneFile,
  readDroppedScenes,
  readSceneDraft,
  sceneFileName,
  uniqueImportName,
} from "./drop-import";

const scene = JSON.stringify({ type: "excalidraw", version: 2, elements: [], files: {} });

const fakeFile = (name: string, text: string) => ({
  name,
  size: new TextEncoder().encode(text).length,
  text: async () => text,
});

const existsError = () =>
  Promise.reject(codedError("exists", { code: "INVALID", reason: "exists" }));

describe("drop import", () => {
  it("detects scene files case-insensitively", () => {
    expect(isSceneFile("Board.excalidraw")).toBe(true);
    expect(isSceneFile("BOARD.EXCALIDRAW")).toBe(true);
    expect(isSceneFile("board.json")).toBe(false);
  });

  it("normalizes scene file names", () => {
    expect(sceneFileName("Board.excalidraw")).toBe("Board.excalidraw");
    expect(sceneFileName("  Board.EXCALIDRAW  ")).toBe("Board.excalidraw");
    expect(sceneFileName(".excalidraw")).toBe("Untitled.excalidraw");
  });

  it("rejects invalid payloads and oversized drawings", () => {
    const notJson = readSceneDraft("bad.excalidraw", "{ nope");
    expect("reason" in notJson && notJson.reason).toBe("Drawing content is not valid JSON");

    const notScene = readSceneDraft("bad.excalidraw", JSON.stringify([1, 2, 3]));
    expect("reason" in notScene && notScene.reason).toBe("Drawing must be a JSON object");

    const huge = readSceneDraft("big.excalidraw", "x".repeat(11 * 1024 * 1024));
    expect("reason" in huge).toBe(true);
  });

  it("accepts a valid scene and keeps its content verbatim", () => {
    const result = readSceneDraft("Board.excalidraw", scene);
    expect("content" in result && result.content).toBe(scene);
    expect("name" in result && result.name).toBe("Board.excalidraw");
  });

  it("requires an excalidraw scene record", () => {
    const typed = readSceneDraft("a.excalidraw", JSON.stringify({ type: "excalidraw" }));
    expect("content" in typed).toBe(true);

    const elements = readSceneDraft("a.excalidraw", JSON.stringify({ elements: [] }));
    expect("content" in elements).toBe(true);

    const empty = readSceneDraft("a.excalidraw", "{}");
    expect("reason" in empty).toBe(true);

    const badElements = readSceneDraft("a.excalidraw", JSON.stringify({ elements: {} }));
    expect("reason" in badElements).toBe(true);
  });

  it("uniquifies names against siblings", () => {
    expect(uniqueImportName([], "Board.excalidraw")).toBe("Board.excalidraw");
    expect(uniqueImportName(["Board.excalidraw"], "Board.excalidraw")).toBe(
      "Board copy.excalidraw",
    );
    expect(
      uniqueImportName(["Board.excalidraw", "Board copy.excalidraw"], "Board.excalidraw"),
    ).toBe("Board copy 2.excalidraw");
  });

  it("splits dropped files into drafts and rejections", async () => {
    const { drafts, rejected } = await readDroppedScenes([
      fakeFile("Board.excalidraw", scene),
      fakeFile("photo.png", "nope"),
      fakeFile("broken.excalidraw", "{}"),
    ]);

    expect(drafts).toEqual([{ name: "Board.excalidraw", content: scene }]);
    expect(rejected.map((item) => item.name)).toEqual(["photo.png", "broken.excalidraw"]);
  });

  it("caps the number of imported files", async () => {
    const files = Array.from({ length: MAX_DROP_FILES + 1 }, (_value, index) =>
      fakeFile(`Board ${index}.excalidraw`, scene),
    );
    const { drafts, rejected } = await readDroppedScenes(files);

    expect(drafts).toHaveLength(MAX_DROP_FILES);
    expect(rejected).toHaveLength(1);
  });

  it("rejects oversized files before reading them", async () => {
    const text = vi.fn(async () => scene);
    const { drafts, rejected } = await readDroppedScenes([
      { name: "big.excalidraw", size: MAX_DRAWING_CONTENT_BYTES + 1, text },
    ]);

    expect(drafts).toHaveLength(0);
    expect(rejected[0]?.reason).toBe("Drawing is too large to import");
    expect(text).not.toHaveBeenCalled();
  });
});

describe("importSceneDraft", () => {
  const draft = { name: "Board.excalidraw", content: scene };

  it("creates with the draft name when free", async () => {
    const create = vi.fn(async () => "board.excalidraw");
    const taken: string[] = [];
    await expect(importSceneDraft(draft, taken, create)).resolves.toEqual({
      id: "board.excalidraw",
      name: "Board.excalidraw",
    });
    expect(create).toHaveBeenCalledWith("Board.excalidraw");
  });

  it("retries with the next name on conflicts", async () => {
    const create = vi
      .fn<(name: string) => Promise<string | null>>()
      .mockRejectedValueOnce(codedError("exists", { code: "INVALID", reason: "exists" }))
      .mockResolvedValueOnce("board-copy.excalidraw");
    const taken = ["Board.excalidraw"];

    const result = await importSceneDraft(draft, taken, create);
    expect(result).toEqual({ id: "board-copy.excalidraw", name: "Board copy 2.excalidraw" });
    expect(create.mock.calls.map(([name]) => name)).toEqual([
      "Board copy.excalidraw",
      "Board copy 2.excalidraw",
    ]);
  });

  it("returns the error detail for non-conflict failures", async () => {
    const create = vi.fn(async () => {
      throw codedError("nope", { code: "UNKNOWN", reason: "permission-denied" });
    });
    const result = await importSceneDraft(draft, [], create);
    expect("reason" in result && result.reason).toContain("not writable");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("gives up after the attempt cap", async () => {
    const create = vi.fn(existsError);
    const result = await importSceneDraft(draft, [], create);
    expect("reason" in result && result.reason).toBe(
      "A file or folder with that name already exists.",
    );
    expect(create).toHaveBeenCalledTimes(5);
  });
});
