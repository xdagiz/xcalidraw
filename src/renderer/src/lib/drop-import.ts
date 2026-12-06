import { assertDrawingJson } from "@shared/drawing-content";
import { EXCALIDRAW_EXT, isExcalidrawFileName } from "@shared/drawing-path";
import { MAX_DRAWING_CONTENT_BYTES, nextCopyName } from "@shared/ipc";

import { toAppError } from "@/lib/app-error";

export const MAX_DROP_FILES = 50;
export const MAX_IMPORT_NAME_ATTEMPTS = 5;

export type DroppedFile = {
  name: string;
  size: number;
  text: () => Promise<string>;
};

export type SceneDraft = {
  name: string;
  content: string;
};

export type DropRejection = {
  name: string;
  reason: string;
};

export type DropParseResult = {
  drafts: SceneDraft[];
  rejected: DropRejection[];
};

export const isSceneFile = (name: string) => isExcalidrawFileName(name.trim());

export const sceneFileName = (name: string) => {
  const stem = name
    .trim()
    .replace(/\.excalidraw$/i, "")
    .trim();
  return `${stem || "Untitled"}${EXCALIDRAW_EXT}`;
};

export const uniqueImportName = (taken: readonly string[], name: string) =>
  taken.includes(name)
    ? nextCopyName(
        taken.map((sibling) => ({ name: sibling })),
        name,
        "file",
      )
    : name;

const isSceneRecord = (value: unknown) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as { type?: unknown; elements?: unknown };
  return record.type === "excalidraw" || Array.isArray(record.elements);
};

export const readSceneDraft = (name: string, text: string): SceneDraft | DropRejection => {
  if (new TextEncoder().encode(text).length > MAX_DRAWING_CONTENT_BYTES) {
    return { name, reason: "Drawing is too large to import" };
  }

  let parsed: unknown;
  try {
    parsed = assertDrawingJson(text);
  } catch (error) {
    return {
      name,
      reason: error instanceof Error ? error.message : "Not a valid drawing file",
    };
  }

  if (!isSceneRecord(parsed)) return { name, reason: "Not a valid drawing file" };

  return { name: sceneFileName(name), content: text };
};

export const isDropRejection = (value: SceneDraft | DropRejection): value is DropRejection =>
  "reason" in value;

export type SceneDraftResult = { id: string; name: string } | { name: string; reason: string };

export const importSceneDraft = async (
  draft: SceneDraft,
  taken: string[],
  create: (name: string) => Promise<string | null>,
  attemptsLeft = MAX_IMPORT_NAME_ATTEMPTS,
): Promise<SceneDraftResult> => {
  const name = uniqueImportName(taken, draft.name);

  let id: string | null;
  try {
    id = await create(name);
  } catch (error) {
    const appError = toAppError(error, "create");
    if (appError.reason === "exists" && attemptsLeft > 1) {
      taken.push(name);
      return importSceneDraft(draft, taken, create, attemptsLeft - 1);
    }
    return { name: draft.name, reason: appError.detail };
  }

  return id === null ? { name: draft.name, reason: "Couldn’t save the drawing" } : { id, name };
};

export const readDroppedScenes = async (
  files: readonly DroppedFile[],
): Promise<DropParseResult> => {
  const drafts: SceneDraft[] = [];
  const rejected: DropRejection[] = [];
  const accepted = files.slice(0, MAX_DROP_FILES);

  for (const file of files.slice(MAX_DROP_FILES)) {
    rejected.push({
      name: file.name,
      reason: `Only the first ${MAX_DROP_FILES} files are imported`,
    });
  }

  for (const file of accepted) {
    if (!isSceneFile(file.name)) {
      rejected.push({ name: file.name, reason: "Only .excalidraw files can be imported" });
      continue;
    }

    if (file.size > MAX_DRAWING_CONTENT_BYTES) {
      rejected.push({ name: file.name, reason: "Drawing is too large to import" });
      continue;
    }

    let text: string;
    try {
      text = await file.text();
    } catch {
      rejected.push({ name: file.name, reason: "Couldn’t read the file" });
      continue;
    }

    const result = readSceneDraft(file.name, text);
    if (isDropRejection(result)) {
      rejected.push(result);
      continue;
    }
    drafts.push(result);
  }

  return { drafts, rejected };
};
