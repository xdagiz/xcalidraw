import { hasStableFileIdentity, parentIdOf, type FileEntry } from "@shared/ipc";

export const DETAILED_ROW_HEIGHT = 64;

const livingAncestor = (id: string, entriesById: Map<string, FileEntry>) => {
  let current = parentIdOf(id);
  while (current !== null) {
    if (entriesById.get(current)?.kind === "directory") return current;
    current = parentIdOf(current);
  }
  return null;
};

export const parentFolderOf = (id: string | null, entriesById: Map<string, FileEntry>) =>
  id === null ? null : livingAncestor(id, entriesById);

export const resolveActiveFolderId = ({
  activeFolderId,
  entriesById,
  previousById,
}: {
  activeFolderId: string | null;
  entriesById: Map<string, FileEntry>;
  previousById: Map<string, FileEntry>;
}) => {
  if (activeFolderId === null) return null;
  if (entriesById.get(activeFolderId)?.kind === "directory") return activeFolderId;

  const previous = previousById.get(activeFolderId);
  if (previous && hasStableFileIdentity(previous)) {
    for (const entry of entriesById.values()) {
      if (entry.kind === "directory" && entry.ino === previous.ino && entry.dev === previous.dev) {
        return entry.id;
      }
    }
  }

  return livingAncestor(activeFolderId, entriesById);
};

export const visibleRowWindow = ({
  scrollTop,
  viewportHeight,
  rowCount,
  rowHeight,
  focusedIndex,
}: {
  scrollTop: number;
  viewportHeight: number;
  rowCount: number;
  rowHeight: number;
  focusedIndex: number;
}) => {
  const overscan = 10;
  const firstVisible = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const count = Math.ceil(viewportHeight / rowHeight) + overscan * 2;
  const start = focusedIndex < 0 ? firstVisible : Math.min(firstVisible, focusedIndex);
  const end =
    focusedIndex < 0 ? firstVisible + count : Math.max(firstVisible + count, focusedIndex + 1);
  return { start, end: Math.min(end, rowCount) };
};
