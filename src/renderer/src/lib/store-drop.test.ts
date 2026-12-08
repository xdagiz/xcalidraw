import { codedError } from "@shared/errors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/components/ui/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() } }));

import { useStore } from "./store";

const scene = JSON.stringify({ type: "excalidraw", version: 2, elements: [] });

const dropped = (name = "sketch.excalidraw") => ({
  name,
  size: new TextEncoder().encode(scene).length,
  text: async () => scene,
});

const createFileWithContent = vi.fn<
  (parentId: string | null, name: string, content: string) => Promise<string>
>(async () => "notes/sketch.excalidraw");
const setOpenFileId = vi.fn(async () => true);
const pickDrawingsFolder = vi.fn(async () => null);

beforeEach(() => {
  useStore.setState(useStore.getInitialState(), true);
  vi.stubGlobal("window", {
    api: { store: { set: vi.fn() }, drawings: { pick: pickDrawingsFolder } },
  });

  createFileWithContent.mockReset();
  createFileWithContent.mockResolvedValue("notes/sketch.excalidraw");
  setOpenFileId.mockReset();
  setOpenFileId.mockResolvedValue(true);
  pickDrawingsFolder.mockReset();

  useStore.setState({ createFileWithContent, setOpenFileId });
});

afterEach(() => {
  useStore.setState(useStore.getInitialState(), true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("import file drops", () => {
  it("imports into the requested folder", async () => {
    const result = await useStore.getState().importFileDrops("notes", [dropped()]);
    expect(createFileWithContent).toHaveBeenCalledWith("notes", "sketch.excalidraw", scene);
    expect(result.imported).toEqual([{ id: "notes/sketch.excalidraw", name: "sketch.excalidraw" }]);
  });

  it("retries with a unique name when creation collides", async () => {
    createFileWithContent
      .mockRejectedValueOnce(codedError("exists", { code: "INVALID", reason: "exists" }))
      .mockResolvedValueOnce("sketch copy.excalidraw");

    const result = await useStore.getState().importFileDrops(null, [dropped()]);

    expect(createFileWithContent.mock.calls.map(([, name]) => name)).toEqual([
      "sketch.excalidraw",
      "sketch copy.excalidraw",
    ]);
    expect(result.imported).toEqual([
      { id: "sketch copy.excalidraw", name: "sketch copy.excalidraw" },
    ]);
    expect(result.failed).toHaveLength(0);
  });

  it("never opens the imported drawing under the never policy", async () => {
    const result = await useStore
      .getState()
      .importFileDrops("notes", [dropped()], { open: "never" });
    expect(result.imported).toHaveLength(1);
    expect(setOpenFileId).not.toHaveBeenCalled();
  });

  it("always opens the imported drawing under the always policy", async () => {
    useStore.setState({ openFileId: "existing.excalidraw" });
    await useStore.getState().importFileDrops(null, [dropped()], { open: "always" });
    expect(setOpenFileId).toHaveBeenCalledWith("notes/sketch.excalidraw");
  });

  it("opens only when nothing is open under the auto policy", async () => {
    await useStore.getState().importFileDrops(null, [dropped()]);
    expect(setOpenFileId).toHaveBeenCalledTimes(1);

    setOpenFileId.mockClear();
    useStore.setState({ openFileId: "existing.excalidraw" });
    await useStore.getState().importFileDrops(null, [dropped()]);
    expect(setOpenFileId).not.toHaveBeenCalled();
  });

  it("keeps the import result when opening fails", async () => {
    setOpenFileId.mockResolvedValue(false);
    const result = await useStore.getState().importFileDrops(null, [dropped()], { open: "always" });
    expect(result.imported).toHaveLength(1);
    expect(result.failed).toHaveLength(0);
  });

  it("binds opening to the drawings folder active when the drop started", async () => {
    useStore.setState({
      drawings: {
        path: "/drawings",
        displayPath: "/drawings",
        displayName: "drawings",
        configured: true,
        missing: false,
      },
    });

    await useStore.getState().importFileDrops(null, [dropped()], { open: "always" });

    expect(setOpenFileId).toHaveBeenCalledWith("notes/sketch.excalidraw", "/drawings");
  });

  it("blocks switching folders while an import is running", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const text = vi.fn(async () => {
      await gate;
      return scene;
    });
    const importing = useStore
      .getState()
      .importFileDrops(null, [{ name: "sketch.excalidraw", size: scene.length, text }]);

    await expect(useStore.getState().pickAndSwitchFolder()).resolves.toBe(false);
    expect(pickDrawingsFolder).not.toHaveBeenCalled();

    release?.();
    await importing;
  });
});

describe("settings updates", () => {
  it("rolls back overlapping failures to settled settings", async () => {
    let rejectFirst: ((error: Error) => void) | undefined;
    let rejectSecond: ((error: Error) => void) | undefined;
    const update = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectSecond = reject;
          }),
      );
    vi.stubGlobal("window", { api: { settings: { update } }, localStorage: { setItem: vi.fn() } });
    const settledTheme = useStore.getState().settings.theme;

    const first = useStore.getState().updateSettings({ theme: "light" });
    const second = useStore.getState().updateSettings({ theme: "dark" });
    await vi.waitFor(() => expect(rejectFirst).toBeDefined());
    rejectFirst?.(new Error("first failed"));
    await expect(first).rejects.toThrow("first failed");
    await vi.waitFor(() => expect(rejectSecond).toBeDefined());
    rejectSecond?.(new Error("second failed"));
    await expect(second).rejects.toThrow("second failed");

    expect(useStore.getState().settings.theme).toBe(settledTheme);
  });
});
