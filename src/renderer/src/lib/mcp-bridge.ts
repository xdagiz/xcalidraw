import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/data/transform";
import type { ElementUpdate } from "@excalidraw/excalidraw/element/mutateElement";
import type {
  ExcalidrawElement,
  ExcalidrawFrameElement,
  NonDeleted,
  OrderedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { isRecord } from "@shared/errors";
import type { FileEntry } from "@shared/ipc";

export type McpCanvas = {
  api: ExcalidrawImperativeAPI;
  fileId: string | null;
  isReady: () => boolean;
};

export type McpHandlerDeps = {
  getCanvas: () => McpCanvas | null;
  getOpenFileId: () => string | null;
  getEntries: () => FileEntry[];
  openFile: (id: string) => Promise<boolean>;
  createFile: (name?: string) => Promise<string | null>;
  sleep?: (ms: number) => Promise<void>;
};

const READY_TIMEOUT_MS = 8000;
const POLL_MS = 50;
const EXTENSION = ".excalidraw";

const round = (n: number) => Math.round(n);

const bindingId = (end: unknown) =>
  isRecord(end) && typeof end.id === "string" ? end.id : undefined;

// A label-free copy of a shape so the converter can bind new arrows to it.
const standInFor = (shape: ExcalidrawElement): ExcalidrawElementSkeleton =>
  shape.type === "rectangle" || shape.type === "ellipse" || shape.type === "diamond"
    ? {
        id: shape.id,
        type: shape.type,
        x: shape.x,
        y: shape.y,
        width: shape.width,
        height: shape.height,
      }
    : {
        id: shape.id,
        type: "rectangle",
        x: shape.x,
        y: shape.y,
        width: shape.width,
        height: shape.height,
      };

const isSkeleton = (value: unknown): value is ExcalidrawElementSkeleton =>
  isRecord(value) && typeof value.type === "string";

export const normalizeLinearPoints = (element: OrderedExcalidrawElement) => {
  if (element.type !== "arrow" && element.type !== "line") return element;
  const [ox, oy] = element.points[0];
  if (ox === 0 && oy === 0) return element;
  return {
    ...element,
    x: element.x + ox,
    y: element.y + oy,
    points: element.points.map((p) => [p[0] - ox, p[1] - oy]) as typeof element.points,
  };
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const inRange = (min: number, max: number) => (value: unknown) =>
  isFiniteNumber(value) && value >= min && value <= max;
const oneOf =
  (...allowed: string[]) =>
  (value: unknown) =>
    typeof value === "string" && allowed.includes(value);
const isColor = (value: unknown) =>
  typeof value === "string" && value.length > 0 && value.length <= 64;
const isText = (value: unknown) => typeof value === "string";

// Style and geometry only; ids, types and bindings stay owned by Excalidraw.
const FIELD_CHECKS: Record<string, (value: unknown) => boolean> = {
  x: isFiniteNumber,
  y: isFiniteNumber,
  width: inRange(0, 100_000),
  height: inRange(0, 100_000),
  angle: isFiniteNumber,
  text: isText,
  originalText: isText,
  fontSize: inRange(1, 1000),
  strokeColor: isColor,
  backgroundColor: isColor,
  fillStyle: oneOf("hachure", "cross-hatch", "solid", "zigzag"),
  strokeWidth: inRange(0.5, 32),
  strokeStyle: oneOf("solid", "dashed", "dotted"),
  roughness: inRange(0, 2),
  opacity: inRange(0, 100),
  roundness: (value) =>
    value === null ||
    (isRecord(value) &&
      (value.type === 1 || value.type === 2 || value.type === 3) &&
      (value.value === undefined || isFiniteNumber(value.value))),
};

export const updateFieldError = (changes: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(changes)) {
    const check = FIELD_CHECKS[key];
    if (!check) return `${key} can't be changed. Allowed: ${Object.keys(FIELD_CHECKS).join(", ")}.`;
    if (!check(value)) return `Invalid ${key}: ${JSON.stringify(value)}.`;
  }
  return null;
};

const isElementUpdate = (
  value: Record<string, unknown>,
): value is ElementUpdate<OrderedExcalidrawElement> => updateFieldError(value) === null;

export const newId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 20);

const remapRef = (value: unknown, ids: Map<string, string>) =>
  typeof value === "string" ? (ids.get(value) ?? null) : null;

const remapBinding = (binding: unknown, ids: Map<string, string>) => {
  if (!isRecord(binding)) return null;
  const elementId = remapRef(binding.elementId, ids);
  return elementId ? Object.assign({}, binding, { elementId }) : null;
};

// Library items reuse the same ids everywhere, so every insert gets a fresh copy whose
// internal links (labels, arrow bindings, groups) point at the new ids. All of it is
// grouped so the item moves as one piece.
export const withFreshIds = (elements: readonly Record<string, unknown>[], makeId = newId) => {
  const ids = new Map<string, string>();
  for (const element of elements) {
    if (typeof element.id === "string") ids.set(element.id, makeId());
  }
  const groups = new Map<string, string>();
  const itemGroup = makeId();
  const groupOf = (group: string) => {
    const existing = groups.get(group);
    if (existing) return existing;
    const created = makeId();
    groups.set(group, created);
    return created;
  };

  return elements.map((element) => {
    const groupIds = Array.isArray(element.groupIds)
      ? element.groupIds.filter((group): group is string => typeof group === "string")
      : [];
    const boundElements = Array.isArray(element.boundElements)
      ? element.boundElements.flatMap((bound) => {
          const id = isRecord(bound) ? remapRef(bound.id, ids) : null;
          return isRecord(bound) && id ? [Object.assign({}, bound, { id })] : [];
        })
      : [];
    return Object.assign({}, element, {
      id: typeof element.id === "string" ? ids.get(element.id) : makeId(),
      groupIds: [...groupIds.map(groupOf), itemGroup],
      containerId: remapRef(element.containerId, ids),
      boundElements: boundElements.length > 0 ? boundElements : null,
      startBinding: remapBinding(element.startBinding, ids),
      endBinding: remapBinding(element.endBinding, ids),
      frameId: null,
      index: null,
    });
  });
};

const isRawElement = (value: unknown): value is ExcalidrawElement =>
  isRecord(value) && typeof value.id === "string" && typeof value.type === "string";

const GAP = 80;

// Loaded on demand so the app shell doesn't pull the editor bundle in at startup.
const loadExcalidraw = () => import("@excalidraw/excalidraw");

// Compact view for agents: enough to reference, move and connect elements.
export const summarizeElements = (
  elements: readonly ExcalidrawElement[],
  { includeDeleted = false }: { includeDeleted?: boolean } = {},
) =>
  elements
    .filter((element) => includeDeleted || !element.isDeleted)
    .map((element) => {
      const summary: Record<string, unknown> = {
        id: element.id,
        type: element.type,
        x: round(element.x),
        y: round(element.y),
        width: round(element.width),
        height: round(element.height),
        strokeColor: element.strokeColor,
      };
      if (element.roundness) {
        summary.roundness = element.roundness;
      }
      if (element.roughness !== 0) {
        summary.roughness = element.roughness;
      }
      if (element.backgroundColor !== "transparent") {
        summary.backgroundColor = element.backgroundColor;
      }
      if (element.type === "text") {
        summary.text = element.text;
        if (element.containerId) summary.containerId = element.containerId;
      }
      if (element.type === "arrow") {
        summary.start = element.startBinding?.elementId;
        summary.end = element.endBinding?.elementId;
      }
      return summary;
    });

const drawingChanged = () =>
  new Error("The open drawing changed in xcalidraw. Call get_open_drawing and retry.");

const textFields = (element: ExcalidrawElement) => {
  const fields = [element.id];
  if (element.type === "text") {
    fields.push(element.text);
    if (element.originalText) fields.push(element.originalText);
  }
  if (element.type === "frame" && element.name) fields.push(element.name);
  return fields;
};

const sameChar = (left: string, right: string) =>
  left === right || left.toLowerCase() === right.toLowerCase();

export const globMatches = (glob: string, value: string) => {
  let p = 0;
  let t = 0;
  let star = -1;
  let retry = 0;
  while (t < value.length) {
    const patternChar = glob.charAt(p);
    const textChar = value.charAt(t);
    if (patternChar === "*") {
      star = p++;
      retry = t;
    } else if (patternChar === "?" || (patternChar !== "" && sameChar(patternChar, textChar))) {
      p++;
      t++;
    } else if (star !== -1) {
      p = star + 1;
      t = ++retry;
    } else {
      return false;
    }
  }
  while (glob[p] === "*") p++;
  return p === glob.length;
};

export const matchesSearch = (
  element: ExcalidrawElement,
  { query, type, glob }: { query?: string; type?: string; glob?: string },
) => {
  if (type && element.type !== type) return false;

  const needle = query?.trim().toLowerCase();
  const pattern = glob?.trim() || null;
  if (!needle && !pattern) return true;

  const fields = textFields(element);
  if (needle && !fields.some((field) => field.toLowerCase().includes(needle))) return false;
  if (pattern && !fields.some((field) => globMatches(pattern, field))) return false;

  return true;
};

type ExportScope = {
  elements: readonly ExcalidrawElement[];
  frame?: ExcalidrawFrameElement;
};

const scopeOf = (
  scene: readonly ExcalidrawElement[],
  ids: unknown,
  frameId: unknown,
): ExportScope => {
  if (frameId !== undefined) {
    if (typeof frameId !== "string") throw new Error("frameId must be an element id.");
    if (Array.isArray(ids) && ids.length > 0) {
      throw new Error("Pass either ids or frameId, not both.");
    }

    const frame = scene.find(
      (element): element is ExcalidrawFrameElement =>
        element.id === frameId && element.type === "frame" && !element.isDeleted,
    );
    if (!frame) throw new Error(`No frame with id ${JSON.stringify(frameId)}.`);

    return {
      elements: scene.filter((element) => element.frameId === frame.id),
      frame,
    };
  }

  if (Array.isArray(ids) && ids.length > 0) {
    const wanted = new Set(ids.filter((id): id is string => typeof id === "string"));
    const elements = scene.filter((element) => wanted.has(element.id) && !element.isDeleted);
    if (elements.length === 0) throw new Error("No elements match those ids.");
    return { elements };
  }

  return { elements: scene };
};

const MIN_COLUMN_WIDTH = 64;
const glyphSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export const fitColumnWidths = (
  desired: readonly number[],
  maxWidth: number,
  minWidth = MIN_COLUMN_WIDTH,
) => {
  const count = desired.length;
  if (count === 0) return [];
  const budget = Math.floor(maxWidth);
  if (budget < count) {
    throw new Error(`maxWidth must be at least ${count} for ${count} columns.`);
  }

  const floorWidth = Math.min(minWidth, Math.floor(budget / count));
  const base = desired.map((width) => Math.max(floorWidth, Math.round(width)));
  const total = base.reduce((sum, width) => sum + width, 0);
  if (total <= budget) return base;

  const flexible = base.map((width) => width - floorWidth);
  const flexibleTotal = flexible.reduce((sum, width) => sum + width, 0);
  const available = budget - count * floorWidth;
  const exact = flexible.map((width) => (width * available) / flexibleTotal);
  const widths = exact.map((width) => floorWidth + Math.floor(width));
  let remaining = budget - widths.reduce((sum, width) => sum + width, 0);
  const order = exact
    .map((width, index) => ({ index, fraction: width - Math.floor(width) }))
    .toSorted((a, b) => b.fraction - a.fraction || a.index - b.index);

  for (const entry of order) {
    if (remaining <= 0) break;
    const current = widths[entry.index];
    if (current === undefined) continue;
    widths[entry.index] = current + 1;
    remaining -= 1;
  }

  return widths;
};

const isLiveElement = <T extends ExcalidrawElement>(element: T): element is NonDeleted<T> =>
  !element.isDeleted;

const numberOr = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const appStateSummary = (appState: AppState) => ({
  viewBackgroundColor: appState.viewBackgroundColor,
  theme: appState.theme,
  gridModeEnabled: appState.gridModeEnabled,
  gridSize: appState.gridSize,
  zoom: appState.zoom,
  scrollX: appState.scrollX,
  scrollY: appState.scrollY,
  selectedElementIds: Object.keys(appState.selectedElementIds).filter(
    (id) => appState.selectedElementIds[id],
  ),
  frameRendering: appState.frameRendering,
});

const findFrame = (
  scene: readonly ExcalidrawElement[],
  frameId: unknown,
): ExcalidrawFrameElement | undefined => {
  if (frameId === undefined) return undefined;
  if (typeof frameId !== "string") throw new Error("frameId must be an element id.");

  const frame = scene.find(
    (element): element is ExcalidrawFrameElement =>
      element.id === frameId && element.type === "frame" && !element.isDeleted,
  );
  if (!frame) throw new Error(`No frame with id ${JSON.stringify(frameId)}.`);

  return frame;
};

export const createMcpHandler = (deps: McpHandlerDeps) => {
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  // Edits made while a scene is loading are dropped, so wait for the editor to settle.
  const waitForCanvas = async (fileId: string) => {
    for (let waited = 0; waited <= READY_TIMEOUT_MS; waited += POLL_MS) {
      if (deps.getOpenFileId() !== fileId) throw drawingChanged();
      const canvas = deps.getCanvas();
      if (canvas?.fileId === fileId && deps.getOpenFileId() === fileId && canvas.isReady()) {
        return canvas;
      }
      await sleep(POLL_MS);
    }
    throw new Error("The drawing didn't finish loading in xcalidraw. Try again.");
  };

  const requireOpenFileId = () => {
    const fileId = deps.getOpenFileId();
    if (fileId === null) {
      throw new Error(
        "No drawing is open in xcalidraw. Call open_drawing or create_drawing first.",
      );
    }
    return fileId;
  };

  const openCanvas = async () => {
    const fileId = requireOpenFileId();
    return { fileId, canvas: await waitForCanvas(fileId) };
  };

  // Editing tools load the library first: a drawing switch can finish during that await,
  // and the editor reuses one API across drawings.
  const editableCanvas = async (expectedId?: unknown) => {
    // Pin the drawing the agent was looking at when it called.
    const fileId = requireOpenFileId();
    if (typeof expectedId === "string" && expectedId !== fileId) throw drawingChanged();
    const excalidraw = await loadExcalidraw();
    return { ...excalidraw, fileId, canvas: await waitForCanvas(fileId) };
  };

  // Last synchronous check right before updateScene.
  const assertStillOpen = (fileId: string, canvas: McpCanvas) => {
    if (deps.getOpenFileId() !== fileId || deps.getCanvas() !== canvas || !canvas.isReady()) {
      throw drawingChanged();
    }
  };

  const nameOf = (id: string) => deps.getEntries().find((entry) => entry.id === id)?.name ?? id;

  const describe = async () => {
    const { fileId, canvas } = await openCanvas();
    return {
      id: fileId,
      name: nameOf(fileId),
      elements: summarizeElements(canvas.api.getSceneElements()),
    };
  };

  const tools: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {
    get_open_drawing: describe,

    open_drawing_id: async () => ({ id: requireOpenFileId() }),

    open_drawing: async ({ id }) => {
      if (
        typeof id !== "string" ||
        !deps.getEntries().some((e) => e.id === id && e.kind === "file")
      ) {
        throw new Error(`No drawing with id ${JSON.stringify(id)}. Use list_drawings.`);
      }
      if (!(await deps.openFile(id))) throw new Error("The user kept the current drawing open.");
      await waitForCanvas(id);
      return describe();
    },

    add_elements: async ({ elements }) => {
      if (!Array.isArray(elements) || !elements.every(isSkeleton)) {
        throw new Error("elements must be a list of element skeletons with a type.");
      }
      const { CaptureUpdateAction, convertToExcalidrawElements, newElementWith, fileId, canvas } =
        await editableCanvas();
      assertStillOpen(fileId, canvas);
      const scene = canvas.api.getSceneElementsIncludingDeleted();
      const taken = new Set(scene.map((element) => element.id));
      const clash = elements.find((skeleton) => skeleton.id && taken.has(skeleton.id));
      if (clash) throw new Error(`Element id ${clash.id} already exists. Use update_elements.`);

      // Arrows may point at shapes already on the canvas: convert them alongside stand-ins
      // for those shapes, then copy the new bindings back onto the real ones.
      const live = new Map(scene.filter((e) => !e.isDeleted).map((e) => [e.id, e]));
      const referenced = new Set(
        elements
          .flatMap((skeleton) =>
            "start" in skeleton || "end" in skeleton
              ? [bindingId(Reflect.get(skeleton, "start")), bindingId(Reflect.get(skeleton, "end"))]
              : [],
          )
          .filter((id): id is string => id !== undefined && live.has(id)),
      );
      const standIns = [...referenced].flatMap((id) => {
        const shape = live.get(id);
        return shape ? [standInFor(shape)] : [];
      });
      // Keep agent ids so later calls can reference what it drew.
      const converted = convertToExcalidrawElements([...standIns, ...elements], {
        regenerateIds: false,
      });
      const added = converted
        .filter((element) => !referenced.has(element.id))
        .map(normalizeLinearPoints);
      const rebound = new Map(
        converted
          .filter((element) => referenced.has(element.id))
          .map((element) => [element.id, element.boundElements ?? []]),
      );
      const merged = scene.map((element) => {
        const bindings = rebound.get(element.id);
        if (!bindings) return element;
        const known = new Set((element.boundElements ?? []).map((bound) => bound.id));
        return newElementWith(element, {
          boundElements: [
            ...(element.boundElements ?? []),
            ...bindings.filter((bound) => !known.has(bound.id)),
          ],
        });
      });
      canvas.api.updateScene({
        elements: [...merged, ...added],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      canvas.api.scrollToContent(added, { fitToViewport: true, animate: true });
      return { added: summarizeElements(added) };
    },

    update_elements: async ({ elements }) => {
      if (!Array.isArray(elements) || !elements.every(isRecord)) {
        throw new Error("elements must be a list of {id, ...changes}.");
      }
      const updates = new Map<string, ElementUpdate<OrderedExcalidrawElement>>();
      const textEdits = new Set<string>();
      for (const { id, ...changes } of elements) {
        if (typeof id !== "string") throw new Error("Every update needs an element id.");
        // Excalidraw renders originalText for wrapped text, so keep both in sync.
        const synced =
          typeof changes.text === "string" ? { ...changes, originalText: changes.text } : changes;
        if (!isElementUpdate(synced)) throw new Error(`${id}: ${updateFieldError(synced)}`);
        updates.set(id, synced);
        if (typeof changes.text === "string") textEdits.add(id);
      }

      const { CaptureUpdateAction, convertToExcalidrawElements, newElementWith, fileId, canvas } =
        await editableCanvas();
      assertStillOpen(fileId, canvas);
      const scene = canvas.api.getSceneElementsIncludingDeleted();
      const missing = [...updates.keys()].filter(
        (id) => !scene.some((element) => element.id === id && !element.isDeleted),
      );
      if (missing.length > 0) throw new Error(`Unknown element ids: ${missing.join(", ")}`);
      const notText = scene.find((element) => element.type !== "text" && textEdits.has(element.id));
      if (notText) {
        throw new Error(
          `${notText.id} is a ${notText.type}; change its label through the text element whose containerId is ${notText.id}.`,
        );
      }

      const byId = new Map(scene.map((element) => [element.id, element]));
      const next = scene.map((element) => {
        const changes = updates.get(element.id);
        if (!changes) return element;
        const updated = newElementWith(element, changes);
        if (updated.type !== "text") return updated;
        // Text size comes from the converter, which measures it like the editor does.
        const [measured] = convertToExcalidrawElements([
          {
            type: "text",
            x: 0,
            y: 0,
            text: updated.originalText,
            fontSize: updated.fontSize,
            fontFamily: updated.fontFamily,
          },
        ]);
        const container = updated.containerId ? byId.get(updated.containerId) : undefined;
        return newElementWith(updated, {
          width: measured.width,
          height: measured.height,
          ...(container && {
            x: container.x + (container.width - measured.width) / 2,
            y: container.y + (container.height - measured.height) / 2,
          }),
        });
      });
      canvas.api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
      return { updated: summarizeElements(next.filter((element) => updates.has(element.id))) };
    },

    delete_elements: async ({ ids }) => {
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
        throw new Error("ids must be a list of element ids.");
      }
      const { CaptureUpdateAction, newElementWith, fileId, canvas } = await editableCanvas();
      assertStillOpen(fileId, canvas);
      const doomed = new Set<string>(ids);
      const scene = canvas.api.getSceneElementsIncludingDeleted();
      const next = scene.map((element) =>
        doomed.has(element.id) ||
        (element.type === "text" && element.containerId && doomed.has(element.containerId))
          ? newElementWith(element, { isDeleted: true })
          : element,
      );
      canvas.api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
      return { deleted: [...doomed] };
    },

    insert_elements: async ({ drawingId, elements, x, y }) => {
      if (!Array.isArray(elements) || !elements.every(isRecord)) {
        throw new Error("That library item has no elements.");
      }
      const {
        CaptureUpdateAction,
        getCommonBounds,
        newElementWith,
        restoreElements,
        fileId,
        canvas,
      } = await editableCanvas(drawingId);
      const fresh = restoreElements(
        withFreshIds(elements).flatMap((element) => (isRawElement(element) ? [element] : [])),
        null,
        {
          repairBindings: true,
        },
      ).filter((element) => !element.isDeleted);
      if (fresh.length === 0) throw new Error("That library item has no elements.");

      assertStillOpen(fileId, canvas);
      const scene = canvas.api.getSceneElementsIncludingDeleted();
      const [minX, minY] = getCommonBounds(fresh);
      // Default spot: just right of everything already drawn.
      const live = scene.filter((element) => !element.isDeleted);
      const [, sceneMinY, sceneMaxX] = live.length > 0 ? getCommonBounds(live) : [0, 0, -GAP, 0];
      const targetX = typeof x === "number" ? x : sceneMaxX + GAP;
      const targetY = typeof y === "number" ? y : sceneMinY;
      const placed = fresh.map((element) =>
        newElementWith(element, { x: element.x - minX + targetX, y: element.y - minY + targetY }),
      );

      canvas.api.updateScene({
        elements: [...scene, ...placed],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      canvas.api.scrollToContent(placed, { fitToViewport: true, animate: true });
      return { inserted: summarizeElements(placed) };
    },

    search_elements: async (args) => {
      const { canvas } = await openCanvas();
      const includeDeleted = args.includeDeleted === true;
      const query = typeof args.query === "string" ? args.query : undefined;
      const type = typeof args.type === "string" ? args.type : undefined;
      const glob = typeof args.glob === "string" ? args.glob : undefined;
      const limit = Math.max(1, Math.min(500, numberOr(args.limit, 200)));
      const matched = canvas.api
        .getSceneElementsIncludingDeleted()
        .filter(
          (element) =>
            (includeDeleted || !element.isDeleted) && matchesSearch(element, { query, type, glob }),
        );

      return {
        total: matched.length,
        shown: Math.min(matched.length, limit),
        elements: summarizeElements(matched.slice(0, limit), { includeDeleted }),
      };
    },

    get_elements: async (args) => {
      const { fileId, canvas } = await openCanvas();
      const includeDeleted = args.includeDeleted === true;
      const scene = canvas.api.getSceneElementsIncludingDeleted();
      const result: Record<string, unknown> = { id: fileId, name: nameOf(fileId) };

      if (Array.isArray(args.ids) && args.ids.length > 0) {
        const wanted = new Set(args.ids.filter((id): id is string => typeof id === "string"));
        const elements = scene.filter(
          (element) => wanted.has(element.id) && (includeDeleted || !element.isDeleted),
        );
        if (elements.length === 0) throw new Error("No elements match those ids.");

        const found = new Set(elements.map((element) => element.id));
        result.elements = elements;
        result.missing = [...wanted].filter((id) => !found.has(id));
      } else {
        result.elements = scene.filter((element) => includeDeleted || !element.isDeleted);
      }

      if (args.includeFiles === true) result.files = canvas.api.getFiles();
      if (args.includeAppState === true) {
        result.appState = appStateSummary(canvas.api.getAppState());
      }

      return result;
    },

    focus_view: async (args) => {
      const { canvas } = await openCanvas();
      const scene = canvas.api.getSceneElementsIncludingDeleted();
      const scope = scopeOf(scene, args.ids, args.frameId);
      const live = scope.elements.filter(isLiveElement);
      if (live.length === 0 && !scope.frame) {
        throw new Error("The drawing has nothing to focus on.");
      }

      canvas.api.scrollToContent(scope.frame ?? live, {
        fitToViewport: true,
        viewportZoomFactor: 0.9,
        animate: typeof args.animate === "boolean" ? args.animate : true,
      });

      return {
        frameId: scope.frame?.id,
        count: live.length,
        ids: live.length <= 100 && !scope.frame ? live.map((element) => element.id) : undefined,
      };
    },

    create_table: async (args) => {
      const columns = Array.isArray(args.columns)
        ? args.columns.filter((value): value is string => typeof value === "string")
        : [];
      const rows = Array.isArray(args.rows)
        ? args.rows.filter(
            (row): row is string[] =>
              Array.isArray(row) && row.every((cell) => typeof cell === "string"),
          )
        : [];
      if (columns.length === 0) throw new Error("columns must be a non-empty list of headers.");
      if (rows.length === 0) throw new Error("rows must be a non-empty list of rows.");
      if (rows.some((row) => row.length !== columns.length)) {
        throw new Error("Every row needs one cell per column.");
      }

      const highlightColumn =
        typeof args.highlightColumn === "number" ? args.highlightColumn : undefined;
      if (
        highlightColumn !== undefined &&
        (!Number.isInteger(highlightColumn) ||
          highlightColumn < 0 ||
          highlightColumn >= columns.length)
      ) {
        throw new Error(`highlightColumn must be an integer from 0 to ${columns.length - 1}.`);
      }

      const highlightRows = new Set<number>();
      if (Array.isArray(args.highlightRows)) {
        for (const row of args.highlightRows) {
          if (typeof row !== "number" || !Number.isInteger(row) || row < 0 || row >= rows.length) {
            throw new Error(`highlightRows must be integers from 0 to ${rows.length - 1}.`);
          }
          highlightRows.add(row);
        }
      }

      const {
        CaptureUpdateAction,
        convertToExcalidrawElements,
        getCommonBounds,
        newElementWith,
        fileId,
        canvas,
      } = await editableCanvas();
      const cellPadding = numberOr(args.cellPadding, 12);
      const maxWidth = numberOr(args.maxWidth, 1000);
      const headerColor =
        typeof args.headerColor === "string" && args.headerColor.length > 0
          ? args.headerColor
          : "#e9ecef";

      const scene = canvas.api.getSceneElementsIncludingDeleted();
      const live = scene.filter(isLiveElement);
      const frame = findFrame(scene, args.frameId);
      const bounds = live.length > 0 ? getCommonBounds(live) : [0, 0, -GAP, 0];
      const originX = typeof args.x === "number" ? args.x : frame ? frame.x + 40 : bounds[2] + GAP;
      const originY = typeof args.y === "number" ? args.y : frame ? frame.y + 60 : bounds[1];

      const measured = new Map<string, number>();
      const measure = (text: string) => {
        const cached = measured.get(text);
        if (cached !== undefined) return cached;
        const width =
          convertToExcalidrawElements([{ type: "text", x: 0, y: 0, text, fontSize: 16 }])[0]
            ?.width ?? 0;
        measured.set(text, width);
        return width;
      };
      const glyphs = new Set<string>();
      for (const label of [columns, ...rows].flat()) {
        for (const { segment } of glyphSegmenter.segment(label)) glyphs.add(segment);
      }
      let minColumnWidth = 0;
      for (const glyph of glyphs)
        minColumnWidth = Math.max(minColumnWidth, Math.ceil(measure(glyph)));
      if (maxWidth < minColumnWidth * columns.length) {
        throw new Error(
          `maxWidth must be at least ${minColumnWidth * columns.length} to fit the labels in ${columns.length} columns.`,
        );
      }

      const rawWidths = columns.map((column, index) => {
        const widest = Math.max(measure(column), ...rows.map((row) => measure(row[index] ?? "")));
        return Math.max(100, Math.min(widest + cellPadding * 2, 320));
      });
      const widths = fitColumnWidths(
        rawWidths,
        maxWidth,
        Math.max(MIN_COLUMN_WIDTH, minColumnWidth),
      );
      const headerHeight = 44;
      const bodyHeight = 40;

      const cellPositions = new Map<string, { row: number; column: number }>();
      const skeletons: ExcalidrawElementSkeleton[] = [];
      let y = originY;
      for (const [rowIndex, row] of [columns, ...rows].entries()) {
        let x = originX;
        for (const [columnIndex] of columns.entries()) {
          const isHeader = rowIndex === 0;
          const id = newId();
          let background = isHeader
            ? headerColor
            : args.zebra === true && rowIndex % 2 === 0
              ? "#f8f9fa"
              : "#ffffff";
          if (!isHeader && highlightRows.has(rowIndex - 1)) background = "#fff3bf";
          if (!isHeader && highlightColumn === columnIndex) background = "#d0ebff";
          cellPositions.set(id, { row: rowIndex, column: columnIndex });
          skeletons.push({
            id,
            type: "rectangle",
            x,
            y,
            width: widths[columnIndex] ?? 100,
            height: isHeader ? headerHeight : bodyHeight,
            strokeColor: "#1e1e1e",
            backgroundColor: background,
            fillStyle: "solid",
            strokeWidth: 1,
            roughness: 0,
            roundness: null,
            label: { text: row[columnIndex] ?? "", fontSize: 16 },
          });
          x += widths[columnIndex] ?? 100;
        }
        y += rowIndex === 0 ? headerHeight : bodyHeight;
      }

      const converted = convertToExcalidrawElements(skeletons, { regenerateIds: false });
      const convertedById = new Map(converted.map((element) => [element.id, element]));
      const rowHeights = [headerHeight, ...rows.map(() => bodyHeight)];
      for (const [id, cell] of cellPositions) {
        const element = convertedById.get(id);
        if (!element) continue;
        rowHeights[cell.row] = Math.max(rowHeights[cell.row] ?? 0, element.height);
      }

      const columnLefts: number[] = [];
      let left = originX;
      for (const width of widths) {
        columnLefts.push(left);
        left += width;
      }

      const rowTops: number[] = [];
      let top = originY;
      for (const height of rowHeights) {
        rowTops.push(top);
        top += height;
      }

      const boxes = new Map<string, { x: number; y: number; width: number; height: number }>();
      for (const [id, cell] of cellPositions) {
        boxes.set(id, {
          x: columnLefts[cell.column] ?? originX,
          y: rowTops[cell.row] ?? originY,
          width: widths[cell.column] ?? 100,
          height: rowHeights[cell.row] ?? bodyHeight,
        });
      }

      const groupIds = [newId()];
      const placed = converted.map((element) => {
        const box = boxes.get(element.id);
        if (box) {
          const updates = { x: box.x, y: box.y, width: box.width, height: box.height, groupIds };
          return newElementWith(element, frame ? { ...updates, frameId: frame.id } : updates);
        }
        const containerBox =
          element.type === "text" && element.containerId
            ? boxes.get(element.containerId)
            : undefined;

        if (containerBox) {
          const updates = {
            x: containerBox.x + (containerBox.width - element.width) / 2,
            y: containerBox.y + (containerBox.height - element.height) / 2,
            groupIds,
          };
          return newElementWith(element, frame ? { ...updates, frameId: frame.id } : updates);
        }

        return newElementWith(element, frame ? { groupIds, frameId: frame.id } : { groupIds });
      });

      assertStillOpen(fileId, canvas);
      canvas.api.updateScene({
        elements: [...scene, ...placed],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });

      canvas.api.scrollToContent(placed, { fitToViewport: true, animate: true });

      return {
        added: summarizeElements(placed),
        table: {
          columns: columns.length,
          rows: rows.length,
          width: widths.reduce((sum, width) => sum + width, 0),
        },
      };
    },

    create_drawing: async ({ name }) => {
      const trimmed = typeof name === "string" ? name.trim() : "";
      const fileName =
        trimmed && !trimmed.toLowerCase().endsWith(EXTENSION) ? `${trimmed}${EXTENSION}` : trimmed;
      const id = await deps.createFile(fileName || undefined);
      if (id === null) throw new Error("The drawing couldn't be created.");
      await waitForCanvas(id);
      return { id, name: nameOf(id) };
    },
  };

  return async (name: string, args: Record<string, unknown>) => {
    const tool = tools[name];
    if (!tool) throw new Error(`Unknown tool: ${name}`);
    return tool(args);
  };
};

let canvas: McpCanvas | null = null;

export const setMcpCanvas = (next: McpCanvas | null) => {
  canvas = next;
};

export const getMcpCanvas = () => canvas;
