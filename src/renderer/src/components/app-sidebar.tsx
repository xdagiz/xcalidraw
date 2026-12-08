import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";
import type { FileDeleteMode, FileEntry, SidebarViewMode } from "@shared/ipc";
import { formatForDisplay, useHotkey } from "@tanstack/react-hotkeys";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FolderIcon,
  LayoutGridIcon,
  ListIcon,
  MoreVerticalIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { EmptyDrawings } from "@/components/empty-drawings";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import {
  Sidebar,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import {
  TreeContainer,
  TreeRow,
  useFileTree,
  type FileTreeInstance,
  type FileTreeItem,
  type FileTreeRow,
} from "@/components/ui/tree";
import { UpdateIndicator } from "@/components/update-indicator";
import { useExpandedFolders } from "@/hooks/use-expanded-folders";
import { useTheme } from "@/hooks/use-theme";
import {
  resolveThumbnailPreview,
  useThumbnailHydration,
  useThumbnailRefresh,
  useThumbnailVisibility,
} from "@/hooks/use-thumbnails";
import { toAppError, type AppError } from "@/lib/app-error";
import {
  registerSidebarDropSurface,
  resolveSidebarDropHit,
  type SidebarDropHit,
} from "@/lib/drop-surface";
import { remapId } from "@/lib/entry-tree";
import { formatRelativeTime, formatRelativeTimeShort } from "@/lib/relative-time";
import {
  DETAILED_ROW_HEIGHT,
  parentFolderOf,
  resolveActiveFolderId,
  visibleRowWindow,
} from "@/lib/sidebar-navigation";
import { useStore } from "@/lib/store";
import { THUMBNAIL_CANVAS_BG } from "@/lib/thumbnails";
import {
  TYPEAHEAD_RESET_MS,
  ancestorIdsOf,
  buildEntriesById,
  buildSortedChildIndex,
  canReparent,
  dropParentAtOffset,
  findTypeaheadMatch,
  pasteParentId,
  remapExpandedIds,
} from "@/lib/tree";
import { formatFileSize, formatItemCount, stripExcalidraw } from "@/lib/utils";

const isTypeaheadChar = (event: React.KeyboardEvent<HTMLDivElement>) =>
  event.key !== " " && event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey;

const TREE_ROW_HEIGHT = 28;
const DRAG_START_PX = 4;
const FOLDER_HOVER_EXPAND_MS = 550;

const stopDragClick = (clickEvent: MouseEvent) => {
  clickEvent.preventDefault();
  clickEvent.stopPropagation();
  window.removeEventListener("click", stopDragClick, true);
};

const clearDragClickBlocker = () => {
  window.removeEventListener("click", stopDragClick, true);
};

const formatDateAttr = (value: number) => {
  if (!Number.isFinite(value)) return "";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  try {
    return date.toISOString();
  } catch {
    return "";
  }
};

type DragPreview = {
  sourceId: string;
  label: string;
  isFolder: boolean;
  parentId: string | null;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  width: number;
  outside: boolean;
};

type TreeClipboard = { op: "copy" | "cut"; id: string; rootPath: string | null } | null;

export const AppSidebar = ({ onOpenSettings }: { onOpenSettings: () => void }) => {
  const { toggleSidebar } = useSidebar();
  const entries = useStore((s) => s.entries);
  const openFileId = useStore((s) => s.openFileId);
  const dirtyById = useStore((s) => s.dirtyById);
  const setOpenFileId = useStore((s) => s.setOpenFileId);
  const openHome = useStore((s) => s.openHome);
  const renameEntry = useStore((s) => s.renameEntry);
  const moveEntry = useStore((s) => s.moveEntry);
  const copyEntry = useStore((s) => s.copyEntry);
  const createEntry = useStore((s) => s.createEntry);
  const deleteEntry = useStore((s) => s.deleteEntry);
  const settingsDialogOpen = useStore((s) => s.settingsDialogOpen);
  const paletteOpen = useStore((s) => s.paletteOpen);
  const editorPaletteOpen = useStore((s) => s.editorPaletteOpen);
  const searchOpen = useStore((s) => s.searchOpen);
  const setSearchOpen = useStore((s) => s.setSearchOpen);
  const isLoadingDrawings = useStore((s) => s.isLoadingDrawings);
  const drawingsPath = useStore((s) => s.drawings?.path ?? null);
  const showRecents = useStore((s) => s.settings.showRecents);
  const sidebarView = useStore((s) => s.settings.sidebarView);
  const updateSettings = useStore((s) => s.updateSettings);
  const dialogsOpen = settingsDialogOpen || paletteOpen || editorPaletteOpen || searchOpen;
  const isDetailed = sidebarView === "detailed";
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const viewMenuOpenRef = useRef(false);
  const rowHeight = isDetailed ? DETAILED_ROW_HEIGHT : TREE_ROW_HEIGHT;

  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [folderNavigationFocus, setFolderNavigationFocus] = useState<
    { kind: "first" } | { kind: "item"; id: string } | null
  >(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameError, setRenameError] = useState<AppError | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    name: string;
    mode: FileDeleteMode;
  } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const typeahead = useRef({ buffer: "", at: 0 });

  const contentRef = useRef<HTMLDivElement | null>(null);
  const revealedFileId = useRef<string | null>(null);
  const handledOpenFileId = useRef<string | null | undefined>(undefined);
  const [bottomFade, setBottomFade] = useState(false);
  const [scrollMetrics, setScrollMetrics] = useState({ top: 0, height: 0 });

  const updateScrollMetrics = useCallback(() => {
    const el = contentRef.current;
    if (!el) return;
    setBottomFade(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    setScrollMetrics((current) =>
      current.top === el.scrollTop && current.height === el.clientHeight
        ? current
        : { top: el.scrollTop, height: el.clientHeight },
    );
  }, []);
  const entriesById = useMemo(() => buildEntriesById(entries), [entries]);
  const previousEntriesById = useRef(entriesById);

  useEffect(() => {
    const next = resolveActiveFolderId({
      activeFolderId,
      entriesById,
      previousById: previousEntriesById.current,
    });
    previousEntriesById.current = entriesById;
    if (next !== activeFolderId) setActiveFolderId(next);
  }, [activeFolderId, entriesById]);

  const [activeFolderRoot, setActiveFolderRoot] = useState(drawingsPath);
  if (activeFolderRoot !== drawingsPath) {
    setActiveFolderRoot(drawingsPath);
    setActiveFolderId(null);
  }

  const childIndex = useMemo(() => buildSortedChildIndex(entries), [entries]);
  const { expandedIds, expandIds, setExpandedItems } = useExpandedFolders();
  const expandedItems = useMemo(() => Array.from(expandedIds), [expandedIds]);
  const selectedItems = useMemo(() => (openFileId ? [openFileId] : []), [openFileId]);
  const treeRef = useRef<FileTreeInstance | null>(null);

  const navigateToFolder = useCallback(
    (id: string | null) => {
      setActiveFolderId(id);
      const viewport = contentRef.current;
      if (viewport) viewport.scrollTop = 0;
      updateScrollMetrics();
    },
    [updateScrollMetrics],
  );

  const handlePrimaryAction = useCallback(
    (item: FileTreeItem) => {
      const entry = item.getItemData();
      if (!entry) return;
      if (entry.kind === "directory" && isDetailed) {
        setFolderNavigationFocus({ kind: "first" });
        navigateToFolder(entry.id);
      } else if (entry.kind === "file") {
        void setOpenFileId(entry.id).then((opened) => {
          if (!opened || useStore.getState().openFileId !== entry.id) return;
          requestAnimationFrame(() => {
            item.setFocused();
            treeRef.current?.updateDomFocus();
          });
        });
      }
    },
    [isDetailed, navigateToFolder, setFolderNavigationFocus, setOpenFileId],
  );

  const ignoreSelectionChange = useCallback(() => {}, []);

  const { tree, rows: treeItems } = useFileTree({
    childIndex,
    expandedItems,
    onExpandedItemsChange: setExpandedItems,
    selectedItems,
    onSelectedItemsChange: ignoreSelectionChange,
    onPrimaryAction: handlePrimaryAction,
    rootFolderId: isDetailed ? activeFolderId : null,
    flat: isDetailed,
  });

  useEffect(() => {
    let frame: number | undefined;
    if (handledOpenFileId.current !== openFileId) {
      if (!openFileId) {
        handledOpenFileId.current = null;
      } else if (entries.length > 0) {
        expandIds(ancestorIdsOf(openFileId));
        if (isDetailed) {
          const parentFolderId = parentFolderOf(openFileId, entriesById);
          if (parentFolderId !== activeFolderId) {
            frame = requestAnimationFrame(() => {
              handledOpenFileId.current = openFileId;
              navigateToFolder(parentFolderId);
            });
          } else {
            handledOpenFileId.current = openFileId;
          }
        } else {
          handledOpenFileId.current = openFileId;
        }
      }
    }
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [
    openFileId,
    expandIds,
    entries.length,
    entriesById,
    isDetailed,
    activeFolderId,
    navigateToFolder,
  ]);

  useEffect(() => {
    if (!openFileId) revealedFileId.current = null;

    let innerFrame = 0;
    let outerFrame = 0;

    const shouldReveal =
      openFileId !== null &&
      entries.length > 0 &&
      treeItems.length > 0 &&
      revealedFileId.current !== openFileId;

    if (shouldReveal) {
      outerFrame = requestAnimationFrame(() => {
        innerFrame = requestAnimationFrame(() => {
          const index = treeItems.findIndex((row) => row.id === openFileId);
          const viewport = contentRef.current;
          if (index < 0 || !viewport) return;
          revealedFileId.current = openFileId;
          const top = index * rowHeight;
          const bottom = top + rowHeight;
          if (top < viewport.scrollTop) viewport.scrollTop = top;
          else if (bottom > viewport.scrollTop + viewport.clientHeight) {
            viewport.scrollTop = bottom - viewport.clientHeight;
          }
          updateScrollMetrics();
        });
      });
    }

    return () => {
      cancelAnimationFrame(outerFrame);
      cancelAnimationFrame(innerFrame);
    };
  }, [openFileId, treeItems, entries.length, rowHeight, updateScrollMetrics]);

  const performDelete = useCallback(
    async (target: { id: string; name: string; mode: FileDeleteMode }) => {
      try {
        const ok = await deleteEntry(target.id, target.mode);
        if (ok) toast.add({ title: `Deleted ${target.name}`, type: "success" });
      } catch (error) {
        toast.add({ title: toAppError(error, "delete").detail, type: "error" });
      }
    },
    [deleteEntry],
  );

  const handleDeleteConfirm = useCallback(async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteOpen(false);
    await performDelete(target);
  }, [deleteTarget, performDelete]);

  const startRename = useCallback((fileId: string) => {
    setRenameError(null);
    setRenamingId(fileId);
  }, []);

  const [freshDrawingId, setFreshDrawingId] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState<TreeClipboard>(null);
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);
  const [externalDrop, setExternalDrop] = useState<{ parentId: string | null } | null>(null);
  const renameValueRef = useRef<string>("");
  const listRef = useRef<HTMLDivElement | null>(null);
  const treeItemsRef = useRef(treeItems);
  const dragPointerX = useRef<number | null>(null);
  const dragPointerY = useRef<number | null>(null);
  const pasting = useRef(false);
  const dragScrollFrame = useRef<number | null>(null);
  const dragCleanup = useRef<(() => void) | null>(null);
  const expandTimer = useRef<number | null>(null);
  const expandHoverId = useRef<string | null>(null);
  const focusRequest = useRef<string | null>(null);
  const backButtonRef = useRef<HTMLButtonElement | null>(null);

  if (clipboard !== null && clipboard.rootPath !== drawingsPath) setClipboard(null);

  const clearFreshMarker = useCallback((fileId: string) => {
    setFreshDrawingId((current) => (current === fileId ? null : current));
  }, []);

  const openDelete = useCallback((id: string, name: string, mode: FileDeleteMode) => {
    setDeleteTarget({ id, name, mode });
    setDeleteOpen(true);
  }, []);

  const scrollFocusedRowIntoView = useCallback(() => {
    const index = tree.getItems().findIndex((item) => item.isFocused());
    const viewport = contentRef.current;
    if (index < 0 || !viewport) return;

    const top = index * rowHeight;
    const bottom = top + rowHeight;
    if (top < viewport.scrollTop) {
      viewport.scrollTop = top;
    } else if (bottom > viewport.scrollTop + viewport.clientHeight) {
      viewport.scrollTop = bottom - viewport.clientHeight;
    }
    updateScrollMetrics();
  }, [tree, rowHeight, updateScrollMetrics]);

  const hitAtClientPoint = useCallback(
    (clientX: number, clientY: number) => {
      const list = listRef.current;
      const viewport = contentRef.current;
      const rows = treeItemsRef.current;
      if (!list || !viewport) return { inside: false, parentId: null, row: null };

      const viewportRect = viewport.getBoundingClientRect();
      if (
        clientX < viewportRect.left ||
        clientX > viewportRect.right ||
        clientY < viewportRect.top ||
        clientY > viewportRect.bottom
      ) {
        return { inside: false, parentId: null, row: null };
      }

      const offset = clientY - list.getBoundingClientRect().top;
      const parentId = dropParentAtOffset(
        rows.map((row) => ({
          id: row.id,
          kind: row.entry.kind,
          parentId: row.entry.parentId,
        })),
        offset,
        rowHeight,
        isDetailed ? activeFolderId : null,
      );

      if (offset < 0 || offset >= rows.length * rowHeight) {
        return { inside: true, parentId, row: null };
      }

      const row = rows[Math.floor(offset / rowHeight)];
      if (!row) return { inside: true, parentId, row: null };

      return {
        inside: true,
        parentId,
        row: {
          id: row.id,
          isFolder: row.isFolder,
          isExpanded: row.isExpanded,
        },
      };
    },
    [activeFolderId, isDetailed, rowHeight],
  );

  const externalDropHit = useCallback(
    (clientX: number, clientY: number): SidebarDropHit | null => {
      const viewport = contentRef.current;
      if (!viewport) return null;
      const panel = viewport.closest('[data-slot="sidebar-container"], [data-slot="sidebar"]');
      if (!panel) return null;
      const viewportRect = viewport.getBoundingClientRect();

      return resolveSidebarDropHit({
        panel: panel.getBoundingClientRect(),
        viewport: viewportRect,
        listTop: listRef.current?.getBoundingClientRect().top ?? viewportRect.top,
        rows: treeItemsRef.current.map((row) => ({
          id: row.id,
          kind: row.entry.kind,
          parentId: row.entry.parentId,
        })),
        rowHeight,
        rootParentId: isDetailed ? activeFolderId : null,
        clientX,
        clientY,
      });
    },
    [activeFolderId, isDetailed, rowHeight],
  );

  useEffect(() => {
    registerSidebarDropSurface({
      hitTest: externalDropHit,
      hover: (hit) =>
        setExternalDrop((current) => {
          if (hit === null) return current === null ? current : null;
          return current?.parentId === hit.parentId ? current : { parentId: hit.parentId };
        }),
      reveal: (parentId) => {
        if (parentId === null) return;
        expandIds([...ancestorIdsOf(parentId), parentId]);
      },
    });

    return () => registerSidebarDropSurface(null);
  }, [expandIds, externalDropHit]);

  const stopDragScroll = useCallback(() => {
    dragPointerX.current = null;
    dragPointerY.current = null;
    if (dragScrollFrame.current !== null) {
      cancelAnimationFrame(dragScrollFrame.current);
      dragScrollFrame.current = null;
    }
  }, []);

  const performMove = useCallback(
    async (sourceId: string, destParentId: string | null) => {
      const check = canReparent(sourceId, destParentId, entries);
      if (!check.ok) return null;

      try {
        const moved = await moveEntry(sourceId, destParentId);
        if (!moved) return null;
        if (moved.id !== sourceId) {
          setExpandedItems((current) => [...remapExpandedIds(current, sourceId, moved.id)]);
          setClipboard((current) =>
            current ? { ...current, id: remapId(current.id, sourceId, moved.id) } : current,
          );
          setActiveFolderId((current) => (current ? remapId(current, sourceId, moved.id) : null));
        }
        expandIds(ancestorIdsOf(moved.id));
        focusRequest.current = moved.id;
        toast.add({ title: `Moved ${stripExcalidraw(moved.name)}`, type: "success" });
        return moved;
      } catch (error) {
        const appError = toAppError(error, "move");
        toast.add({ title: appError.title, description: appError.message, type: "error" });
        return null;
      }
    },
    [entries, expandIds, moveEntry, setExpandedItems],
  );

  const performMoveRef = useRef(performMove);

  useLayoutEffect(() => {
    treeRef.current = tree;
    treeItemsRef.current = treeItems;
    performMoveRef.current = performMove;
  }, [performMove, tree, treeItems]);

  const focusedEntry = useCallback(() => {
    const focused = tree.getItems().find((item) => item.isFocused());
    return focused?.getItemData() ?? null;
  }, [tree]);

  const rememberClipboard = useCallback(
    (op: "copy" | "cut", entry: FileEntry) => {
      setClipboard({ op, id: entry.id, rootPath: drawingsPath });
      const verb = op === "copy" ? "Copied" : "Cut";
      toast.add({ title: `${verb} ${stripExcalidraw(entry.name)}`, type: "success" });
    },
    [drawingsPath],
  );

  const runPaste = useCallback(
    async (target: FileEntry | null) => {
      if (!clipboard) return;
      if (clipboard.rootPath !== drawingsPath) {
        setClipboard(null);
        return;
      }
      const source = entriesById.get(clipboard.id);
      if (!source) {
        toast.add({
          title: clipboard.op === "cut" ? "Couldn’t move this item" : "Couldn’t copy this item",
          description: "That item is no longer in the drawings folder.",
          type: "error",
        });
        if (clipboard.op === "cut") setClipboard(null);
        return;
      }

      const dest = pasteParentId(target);
      if (clipboard.op === "cut") {
        const reparent = canReparent(source.id, dest, entries);
        if (!reparent.ok && reparent.reason === "same-parent") {
          toast.add({ title: "Already in this folder", type: "info" });
          setClipboard(null);
          return;
        }

        const moved = await performMove(source.id, dest);
        if (moved) setClipboard(null);
        return;
      }

      try {
        const newId = await copyEntry(source.id, dest);
        if (!newId) return;
        expandIds(ancestorIdsOf(newId));
        focusRequest.current = newId;
        const leaf = newId.split("/").pop() ?? newId;
        toast.add({ title: `Pasted ${stripExcalidraw(leaf)}`, type: "success" });
      } catch (error) {
        const appError = toAppError(error, "copy");
        toast.add({ title: appError.title, description: appError.message, type: "error" });
      }
    },
    [clipboard, copyEntry, drawingsPath, entries, entriesById, expandIds, performMove],
  );

  const pasteAt = useCallback(
    async (target: FileEntry | null) => {
      if (pasting.current) return;
      pasting.current = true;
      await runPaste(target).finally(() => {
        pasting.current = false;
      });
    },
    [runPaste],
  );

  const handleRowPointerDown = useCallback(
    (sourceId: string, event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || renamingId !== null) return;

      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      const rowEl = event.currentTarget;
      const rect = rowEl.getBoundingClientRect();
      const source = treeItemsRef.current.find((row) => row.id === sourceId);
      const lifted = {
        sourceId,
        label: source?.name ?? sourceId,
        isFolder: source?.isFolder ?? false,
        offsetX: startX - rect.left,
        offsetY: startY - rect.top,
        width: rect.width,
      };

      let active = false;
      let cancelled = false;
      let previousCursor = "";

      const clearExpandTimer = () => {
        if (expandTimer.current !== null) {
          window.clearTimeout(expandTimer.current);
          expandTimer.current = null;
        }
        expandHoverId.current = null;
      };

      const armExpand = (row: { id: string; isFolder: boolean; isExpanded: boolean } | null) => {
        const insideDrag =
          row !== null && (row.id === sourceId || row.id.startsWith(`${sourceId}/`));
        const nextId = row?.isFolder && !row.isExpanded && !insideDrag ? row.id : null;
        if (nextId === expandHoverId.current) return;
        if (expandTimer.current !== null) window.clearTimeout(expandTimer.current);

        expandHoverId.current = nextId;
        expandTimer.current = null;
        if (!nextId) return;

        expandTimer.current = window.setTimeout(() => {
          expandIds([nextId]);
          expandHoverId.current = null;
          expandTimer.current = null;
        }, FOLDER_HOVER_EXPAND_MS);
      };

      const follow = (clientX: number, clientY: number) => {
        const hit = hitAtClientPoint(clientX, clientY);
        armExpand(hit.row);
        const outside = !hit.inside;
        setDragPreview((current) => {
          if (!current) {
            return {
              ...lifted,
              parentId: hit.parentId,
              outside,
              x: clientX,
              y: clientY,
            };
          }

          if (
            current.parentId === hit.parentId &&
            current.outside === outside &&
            current.x === clientX &&
            current.y === clientY
          ) {
            return current;
          }

          return {
            ...current,
            parentId: hit.parentId,
            outside,
            x: clientX,
            y: clientY,
          };
        });
      };

      const tick = () => {
        const x = dragPointerX.current;
        const y = dragPointerY.current;
        const viewport = contentRef.current;
        if (x === null || y === null || !viewport || !active || cancelled) {
          dragScrollFrame.current = null;
          return;
        }

        const bounds = viewport.getBoundingClientRect();
        const edge = 24;
        const maxStep = 14;

        let delta = 0;
        if (y < bounds.top + edge) {
          delta = -Math.ceil(maxStep * Math.min(1, (bounds.top + edge - y) / edge));
        } else if (y > bounds.bottom - edge) {
          delta = Math.ceil(maxStep * Math.min(1, (y - (bounds.bottom - edge)) / edge));
        }

        if (delta !== 0) {
          viewport.scrollTop += delta;
          updateScrollMetrics();
        }

        const hit = hitAtClientPoint(x, y);
        armExpand(hit.row);
        setDragPreview((current) =>
          current && (current.parentId !== hit.parentId || current.outside === hit.inside)
            ? { ...current, parentId: hit.parentId, outside: !hit.inside }
            : current,
        );

        dragScrollFrame.current = requestAnimationFrame(tick);
      };

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;

        if (!active) {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (dx * dx + dy * dy < DRAG_START_PX * DRAG_START_PX) return;

          active = true;
          previousCursor = document.body.style.cursor;
          document.body.style.cursor = "grabbing";
          window.addEventListener("click", stopDragClick, true);
          dragScrollFrame.current = requestAnimationFrame(tick);
        }

        if (cancelled) return;
        dragPointerX.current = ev.clientX;
        dragPointerY.current = ev.clientY;

        follow(ev.clientX, ev.clientY);
      };

      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        window.removeEventListener("keydown", onKey, true);
        if (active) document.body.style.cursor = previousCursor;
        clearExpandTimer();
        if (dragCleanup.current === cleanup) dragCleanup.current = null;
      };

      const finish = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;

        const wasActive = active;
        const wasCancelled = cancelled || ev.type === "pointercancel";
        const hit = hitAtClientPoint(ev.clientX, ev.clientY);

        cleanup();
        active = false;
        setDragPreview(null);
        stopDragScroll();

        if (wasCancelled) {
          clearDragClickBlocker();
        } else if (wasActive) {
          window.setTimeout(clearDragClickBlocker, 0);
        }

        if (!wasActive || wasCancelled || !hit.inside) return;
        void performMoveRef.current(sourceId, hit.parentId);
      };

      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || !active) return;
        cancelled = true;
        document.body.style.cursor = previousCursor;
        setDragPreview(null);
        stopDragScroll();
        clearExpandTimer();
        ev.preventDefault();
      };

      dragCleanup.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
      window.addEventListener("keydown", onKey, true);
    },
    [expandIds, hitAtClientPoint, renamingId, stopDragScroll, updateScrollMetrics],
  );

  useEffect(() => {
    const id = focusRequest.current;
    if (!id || !entriesById.has(id)) return;
    focusRequest.current = null;
    tree.getItemInstance(id).setFocused();
    tree.updateDomFocus();
    requestAnimationFrame(scrollFocusedRowIntoView);
  }, [entriesById, scrollFocusedRowIntoView, tree]);

  useEffect(() => {
    if (!folderNavigationFocus) return;

    const clearRequest = () => {
      requestAnimationFrame(() => {
        setFolderNavigationFocus((current) => (current === folderNavigationFocus ? null : current));
      });
    };

    if (folderNavigationFocus.kind === "item") {
      if (!treeItems.some((row) => row.id === folderNavigationFocus.id)) return;
      clearRequest();
      tree.getItemInstance(folderNavigationFocus.id).setFocused();
      tree.updateDomFocus();
      requestAnimationFrame(scrollFocusedRowIntoView);
      return;
    }

    const firstRow = treeItems[0];
    if (firstRow) {
      clearRequest();
      tree.getItemInstance(firstRow.id).setFocused();
      tree.updateDomFocus();
      return;
    }

    if (backButtonRef.current) {
      clearRequest();
      backButtonRef.current.focus();
    }
  }, [folderNavigationFocus, scrollFocusedRowIntoView, setFolderNavigationFocus, tree, treeItems]);

  useEffect(
    () => () => {
      dragCleanup.current?.();
      clearDragClickBlocker();
      if (expandTimer.current !== null) window.clearTimeout(expandTimer.current);
    },
    [],
  );

  const handlePasteKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (
        event.defaultPrevented ||
        event.target instanceof HTMLInputElement ||
        dialogsOpen ||
        renamingId !== null
      ) {
        return;
      }

      const mod = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      if (!mod || event.key.toLowerCase() !== "v") return;

      event.preventDefault();
      const target =
        focusedEntry() ??
        (isDetailed && activeFolderId ? (entriesById.get(activeFolderId) ?? null) : null);
      void pasteAt(target);
    },
    [activeFolderId, dialogsOpen, entriesById, focusedEntry, isDetailed, pasteAt, renamingId],
  );

  const handleContainerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.target instanceof HTMLInputElement) return;
      requestAnimationFrame(scrollFocusedRowIntoView);

      const mod = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      if (mod && !dialogsOpen && renamingId === null) {
        const key = event.key.toLowerCase();
        if (key === "c" || key === "x") {
          const current = focusedEntry();
          if (!current) return;
          event.preventDefault();
          rememberClipboard(key === "c" ? "copy" : "cut", current);
          return;
        }
      }

      if (
        event.key === "Escape" &&
        clipboard?.op === "cut" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        event.preventDefault();
        setClipboard(null);
        return;
      }

      const items = tree.getItems();
      const focusedIndex = items.findIndex((item) => item.isFocused());
      if (focusedIndex === -1) return;

      const entry = items[focusedIndex].getItemData();
      if (!entry) return;

      if (event.key === "F2") {
        event.preventDefault();
        startRename(entry.id);
        return;
      }

      if (event.key === "Delete") {
        event.preventDefault();
        const mode: FileDeleteMode = event.shiftKey ? "permanent" : "trash";
        openDelete(entry.id, stripExcalidraw(entry.name), mode);
        return;
      }

      if (!isTypeaheadChar(event)) return;
      event.preventDefault();

      const now = Date.now();
      typeahead.current.buffer =
        now - typeahead.current.at > TYPEAHEAD_RESET_MS
          ? event.key
          : typeahead.current.buffer + event.key;
      typeahead.current.at = now;

      const names = items.map((item) => item.getItemName());
      const hit = findTypeaheadMatch(names, focusedIndex, typeahead.current.buffer);
      if (hit !== null) {
        items[hit].setFocused();
        tree.updateDomFocus();
      }
    },
    [
      clipboard,
      dialogsOpen,
      focusedEntry,
      openDelete,
      rememberClipboard,
      renamingId,
      scrollFocusedRowIntoView,
      startRename,
      tree,
    ],
  );

  const handleRename = useCallback(
    async (fileId: string, newName: string) => {
      const isFresh = freshDrawingId === fileId;
      const entry = entriesById.get(fileId);
      const changed = entry ? newName !== stripExcalidraw(entry.name) : true;
      let targetId = fileId;

      try {
        if (changed) {
          const renamed = await renameEntry(fileId, newName);
          if (renamed === null) {
            setRenameError(null);
            setRenamingId(null);
            return;
          }

          targetId = renamed.id;
          if (targetId !== fileId) {
            setExpandedItems((current) => [...remapExpandedIds(current, fileId, targetId)]);
            setClipboard((current) =>
              current ? { ...current, id: remapId(current.id, fileId, targetId) } : current,
            );
            setActiveFolderId((current) => (current ? remapId(current, fileId, targetId) : null));
          }

          // Fresh drawings skip the toast; first rename is part of creation.
          if (!isFresh) toast.add({ title: "Drawing renamed", type: "success" });
        }

        setRenameError(null);
        setRenamingId(null);

        if (isFresh) {
          const opened = await setOpenFileId(targetId);
          if (opened) clearFreshMarker(fileId);
        }
      } catch (error) {
        setRenameError(toAppError(error, "rename"));
      }
    },
    [renameEntry, clearFreshMarker, setOpenFileId, entriesById, freshDrawingId, setExpandedItems],
  );

  const handleCreate = useCallback(
    async (parentId: string | null, kind: "file" | "directory") => {
      if (renamingId !== null) {
        const pendingId = renamingId;
        const pendingValue = renameValueRef.current.trim();
        setRenameError(null);
        setRenamingId(null);
        if (pendingValue) await handleRename(pendingId, pendingValue);
      }

      try {
        const newId = await createEntry(parentId, kind);
        if (!newId) return;
        if (kind === "file") setFreshDrawingId(newId);

        if (isDetailed && parentId !== activeFolderId) navigateToFolder(parentId);
        else expandIds(ancestorIdsOf(newId));
        setRenameError(null);
        setRenamingId(newId);
      } catch (error) {
        const appError = toAppError(error, "create");
        toast.add({ title: appError.title, description: appError.message, type: "error" });
      }
    },
    [
      activeFolderId,
      createEntry,
      expandIds,
      handleRename,
      isDetailed,
      navigateToFolder,
      renamingId,
    ],
  );

  const openRootMenu = useCallback(
    async (x: number, y: number) => {
      const id = await window.api.contextMenu.show(
        [
          { id: "new-drawing", label: "New drawing" },
          { id: "new-folder", label: "New folder" },
          ...(clipboard && clipboard.rootPath === drawingsPath
            ? [{ id: "paste", label: "Paste" }]
            : []),
        ],
        x,
        y,
      );
      const parentId = isDetailed ? activeFolderId : null;
      const target = parentId ? (entriesById.get(parentId) ?? null) : null;
      if (id === "new-drawing") void handleCreate(parentId, "file");
      if (id === "new-folder") void handleCreate(parentId, "directory");
      if (id === "paste") void pasteAt(target);
    },
    [clipboard, drawingsPath, entriesById, handleCreate, isDetailed, activeFolderId, pasteAt],
  );

  useHotkey("Mod+B", () => toggleSidebar(), { enabled: !dialogsOpen });
  useHotkey("Mod+N", () => void handleCreate(isDetailed ? activeFolderId : null, "file"), {
    enabled: !dialogsOpen,
  });

  useHotkey(
    "Mod+Shift+N",
    () => void handleCreate(isDetailed ? activeFolderId : null, "directory"),
    {
      enabled: !dialogsOpen,
    },
  );

  const menuAction = useCallback(
    async (action: string | null, entry: FileEntry) => {
      switch (action) {
        case "new-drawing":
          await handleCreate(entry.id, "file");
          break;
        case "new-folder":
          await handleCreate(entry.id, "directory");
          break;
        case "copy":
          rememberClipboard("copy", entry);
          break;
        case "cut":
          rememberClipboard("cut", entry);
          break;
        case "paste":
          await pasteAt(entry);
          break;
        case "rename":
          startRename(entry.id);
          break;
        case "delete": {
          const name = stripExcalidraw(entry.name);
          openDelete(entry.id, name, "trash");
          break;
        }
      }
    },
    [handleCreate, openDelete, pasteAt, rememberClipboard, startRename],
  );

  const openMenuFor = useCallback(
    async (fileId: string, x: number, y: number) => {
      const entry = entriesById.get(fileId);
      if (!entry) return;

      const editItems = [
        { id: "copy", label: "Copy" },
        { id: "cut", label: "Cut" },
        ...(clipboard && clipboard.rootPath === drawingsPath
          ? [{ id: "paste", label: "Paste" }]
          : []),
        { id: "rename", label: "Rename" },
        { id: "delete", label: "Delete" },
      ];

      const items =
        entry.kind === "directory"
          ? [
              { id: "new-drawing", label: "New drawing" },
              { id: "new-folder", label: "New folder" },
              ...editItems,
            ]
          : editItems;

      const action = await window.api.contextMenu.show(items, x, y);
      await menuAction(action, entry);
    },
    [clipboard, drawingsPath, entriesById, menuAction],
  );

  const handleContextMenu = useCallback(
    (event: React.MouseEvent, fileId: string) => {
      event.preventDefault();
      void openMenuFor(fileId, event.clientX, event.clientY);
    },
    [openMenuFor],
  );

  const handleMenuClick = useCallback(
    (fileId: string, x: number, y: number) => {
      void openMenuFor(fileId, x, y);
    },
    [openMenuFor],
  );

  const activeFolderName = activeFolderId
    ? stripExcalidraw(entriesById.get(activeFolderId)?.name ?? "")
    : "";
  const goUp = useCallback(() => {
    if (activeFolderId) setFolderNavigationFocus({ kind: "item", id: activeFolderId });
    navigateToFolder(parentFolderOf(activeFolderId, entriesById));
  }, [activeFolderId, entriesById, navigateToFolder, setFolderNavigationFocus]);
  const handleSidebarKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (
        event.defaultPrevented ||
        event.key !== "Escape" ||
        !isDetailed ||
        !activeFolderId ||
        dialogsOpen ||
        renamingId !== null ||
        event.target instanceof HTMLInputElement
      ) {
        return;
      }

      event.preventDefault();
      goUp();
    },
    [activeFolderId, dialogsOpen, goUp, isDetailed, renamingId],
  );

  const setViewMode = useCallback(
    (mode: SidebarViewMode) => {
      if (mode === useStore.getState().settings.sidebarView) return;
      const openId = useStore.getState().openFileId;
      revealedFileId.current = null;
      if (mode === "detailed") {
        navigateToFolder(openId ? parentFolderOf(openId, entriesById) : null);
      } else {
        if (openId) expandIds(ancestorIdsOf(openId));
        else if (activeFolderId) expandIds(ancestorIdsOf(activeFolderId));
        navigateToFolder(null);
      }

      void updateSettings({ sidebarView: mode }).catch((error: unknown) => {
        toast.add({ title: toAppError(error, "settings").detail, type: "error" });
      });
    },
    [entriesById, activeFolderId, expandIds, navigateToFolder, updateSettings],
  );

  const openViewMenu = async (trigger: HTMLElement) => {
    if (viewMenuOpenRef.current) return;
    viewMenuOpenRef.current = true;
    setViewMenuOpen(true);

    try {
      const rect = trigger.getBoundingClientRect();
      const mode = useStore.getState().settings.sidebarView;
      const choice = await window.api.contextMenu.show(
        [
          { id: "list", label: "List", checked: mode === "list" },
          { id: "detailed", label: "Detailed", checked: mode === "detailed" },
        ],
        rect.left,
        rect.bottom,
      );
      if (choice === "list" || choice === "detailed") setViewMode(choice);
    } finally {
      viewMenuOpenRef.current = false;
      setViewMenuOpen(false);
    }
  };

  const handleContentScroll = useCallback(() => {
    updateScrollMetrics();
  }, [updateScrollMetrics]);

  useEffect(() => {
    updateScrollMetrics();
    const el = contentRef.current;
    if (!el) return () => {};
    const ro = new ResizeObserver(updateScrollMetrics);
    ro.observe(el);
    const mo = new MutationObserver(updateScrollMetrics);
    mo.observe(el, { childList: true, subtree: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [updateScrollMetrics]);

  const focusedTreeRow = treeItems.findIndex((row) => row.isFocused);
  const {
    start: virtualStart,
    end: virtualEnd,
    separateFocusedIndex,
  } = visibleRowWindow({
    scrollTop: scrollMetrics.top,
    viewportHeight: scrollMetrics.height,
    rowCount: treeItems.length,
    rowHeight,
    focusedIndex: focusedTreeRow,
  });

  const visibleTreeItems = [
    ...treeItems.slice(virtualStart, virtualEnd).map((row, index) => ({
      row,
      index: virtualStart + index,
    })),
    ...(separateFocusedIndex >= 0 && treeItems[separateFocusedIndex]
      ? [{ row: treeItems[separateFocusedIndex], index: separateFocusedIndex }]
      : []),
  ].toSorted((a, b) => a.index - b.index);
  const detailedFiles = useMemo(
    () =>
      isDetailed ? treeItems.flatMap((row) => (row.entry.kind === "file" ? [row.entry] : [])) : [],
    [isDetailed, treeItems],
  );

  useThumbnailHydration(detailedFiles);

  const observeThumbnail = useThumbnailVisibility();
  const hoveredParentId = dragPreview
    ? dragPreview.outside
      ? null
      : dragPreview.parentId
    : (externalDrop?.parentId ?? null);
  const dropAllowed = dragPreview
    ? !dragPreview.outside && canReparent(dragPreview.sourceId, hoveredParentId, entries).ok
    : externalDrop !== null;
  const dropFolderId = dropAllowed ? hoveredParentId : null;
  let dropRegion: { top: number; height: number } | null = null;
  if (dropFolderId !== null) {
    const start = treeItems.findIndex((row) => row.id === dropFolderId);
    if (start !== -1) {
      const prefix = `${dropFolderId}/`;
      const next = treeItems.findIndex((row, index) => index > start && !row.id.startsWith(prefix));
      const end = next === -1 ? treeItems.length : next;
      dropRegion = { top: start * rowHeight, height: (end - start) * rowHeight };
    }
  }
  const dropRoot = dropAllowed && hoveredParentId === null;

  return (
    <>
      {dragPreview ? (
        <div
          className="bg-sidebar text-sidebar-foreground ring-sidebar-ring pointer-events-none fixed z-50 flex h-7 items-center gap-1.5 rounded-md px-2 text-sm shadow-lg"
          style={{
            width: dragPreview.width,
            left: dragPreview.x - dragPreview.offsetX,
            top: dragPreview.y - dragPreview.offsetY,
          }}
        >
          {dragPreview.isFolder ? (
            <ChevronRightIcon className="text-muted-foreground size-3.5 shrink-0" />
          ) : (
            <span className="size-4 shrink-0" />
          )}
          <span className="truncate">{stripExcalidraw(dragPreview.label)}</span>
        </div>
      ) : null}

      <Sidebar side="left" variant="floating" onKeyDown={handleSidebarKeyDown}>
        <SidebarHeader className="gap-1 pb-3">
          <SidebarGroupLabel className="flex items-center justify-between gap-1 text-sm font-medium tracking-tight">
            {isDetailed && activeFolderId ? (
              <button
                type="button"
                title={`Back from ${activeFolderName}`}
                aria-label="Back to parent folder"
                ref={backButtonRef}
                className="text-sidebar-foreground focus-visible:ring-sidebar-ring flex min-w-0 items-center gap-1 rounded outline-none focus-visible:ring-2"
                onClick={goUp}
              >
                <ChevronLeftIcon className="size-4 shrink-0" />
                <span className="truncate">{activeFolderName}</span>
              </button>
            ) : showRecents ? (
              <button
                type="button"
                title="Show recent drawings"
                className="text-sidebar-foreground focus-visible:ring-sidebar-ring rounded outline-none focus-visible:ring-2"
                onClick={() => void openHome()}
              >
                Drawings
              </button>
            ) : (
              <span className="text-sidebar-foreground">Drawings</span>
            )}
            <button
              type="button"
              aria-label="New drawing or folder"
              title="New drawing or folder"
              disabled={isLoadingDrawings}
              className="text-sidebar-accent-foreground hover:text-foreground focus-visible:ring-sidebar-ring -mr-1 flex size-7 shrink-0 items-center justify-center transition-colors outline-none focus-visible:ring-2 disabled:opacity-40"
              onClick={(e) => void openRootMenu(e.clientX, e.clientY)}
            >
              <PlusIcon className="size-4" />
            </button>
          </SidebarGroupLabel>

          <div className="flex items-center gap-1.5 px-2">
            <button
              type="button"
              aria-label="Search drawings"
              title="Search drawings"
              className="border-input bg-muted/40 text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-1.5 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors outline-none"
              onClick={() => setSearchOpen(true)}
            >
              <SearchIcon className="size-3.5 shrink-0" />
              <span className="truncate">Search</span>
              <KbdGroup className="ml-auto shrink-0">
                {formatForDisplay("Mod+P")
                  .split(" ")
                  .map((token) => (
                    <Kbd key={token} className="h-4 min-w-4 px-1 text-[10px]">
                      {token}
                    </Kbd>
                  ))}
              </KbdGroup>
            </button>
            <button
              type="button"
              aria-label={`Sidebar view: ${isDetailed ? "Detailed" : "List"}`}
              aria-haspopup="menu"
              aria-expanded={viewMenuOpen}
              title={`${isDetailed ? "Detailed" : "List"} view`}
              className="border-input text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-1.5 aria-expanded:bg-sidebar-accent aria-expanded:text-sidebar-accent-foreground flex size-7 shrink-0 items-center justify-center rounded-md border transition-colors outline-none"
              onClick={(e) => void openViewMenu(e.currentTarget)}
            >
              {isDetailed ? (
                <LayoutGridIcon className="size-3.5" />
              ) : (
                <ListIcon className="size-3.5" />
              )}
            </button>
          </div>
        </SidebarHeader>

        <ScrollAreaPrimitive.Root
          data-slot="sidebar-scroll"
          className="relative flex min-h-0 flex-1 flex-col"
        >
          <ScrollAreaPrimitive.Viewport
            ref={contentRef}
            onKeyDown={handlePasteKeyDown}
            onScroll={handleContentScroll}
            data-slot="sidebar-scroll-viewport"
            className={
              bottomFade
                ? "min-h-0 w-full flex-1 [mask-image:linear-gradient(to_bottom,black_calc(100%-2rem),transparent)]"
                : "min-h-0 w-full flex-1"
            }
          >
            <SidebarGroup className="pt-0">
              <SidebarGroupContent>
                {isLoadingDrawings && entries.length === 0 ? (
                  <div className="flex flex-col gap-2 px-2 py-2" aria-label="Loading drawings">
                    {[0, 1, 2, 3].map((row) => (
                      <Skeleton
                        key={row}
                        className={isDetailed ? "w-full" : "h-4"}
                        style={
                          isDetailed
                            ? { height: DETAILED_ROW_HEIGHT }
                            : { width: `${80 - row * 6}%` }
                        }
                      />
                    ))}
                  </div>
                ) : entries.length === 0 || (isDetailed && treeItems.length === 0) ? (
                  <div className="flex flex-col items-center justify-center py-2">
                    <EmptyDrawings
                      title={isDetailed && activeFolderId ? "This folder is empty" : undefined}
                      description={
                        isDetailed && activeFolderId
                          ? "Create a drawing here or go back to the parent folder."
                          : undefined
                      }
                      action={
                        <Button
                          onClick={() =>
                            void handleCreate(isDetailed ? activeFolderId : null, "file")
                          }
                        >
                          Create drawing
                        </Button>
                      }
                    />
                    {isDetailed && activeFolderId ? (
                      <button
                        type="button"
                        ref={backButtonRef}
                        className="text-muted-foreground hover:text-foreground focus-visible:ring-sidebar-ring focus-visible:ring-1.5 mt-2 rounded text-xs outline-none"
                        onClick={goUp}
                      >
                        Back to parent folder
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <TreeContainer
                    tree={tree}
                    label={isDetailed && activeFolderName ? activeFolderName : "Drawings"}
                    dropRoot={dropRoot}
                    dragging={dragPreview !== null}
                    onKeyDown={handleContainerKeyDown}
                    onContextMenu={(e) => {
                      if (e.target === e.currentTarget) void openRootMenu(e.clientX, e.clientY);
                    }}
                  >
                    <div
                      ref={listRef}
                      style={{ height: treeItems.length * rowHeight, position: "relative" }}
                    >
                      {dropRegion && (
                        <div
                          aria-hidden
                          className="bg-sidebar-accent/80 pointer-events-none absolute inset-x-0 rounded-md"
                          style={{ top: dropRegion.top, height: dropRegion.height }}
                        />
                      )}
                      <div
                        key={isDetailed ? (activeFolderId ?? "root") : undefined}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          right: 0,
                        }}
                      >
                        {visibleTreeItems.map(({ row, index }) => {
                          const entry = row.entry;
                          if (!entry || !entry.name) return null;

                          return (
                            <div
                              key={row.id}
                              style={{
                                position: "absolute",
                                top: index * rowHeight,
                                left: 0,
                                right: 0,
                              }}
                            >
                              {renamingId === entry.id ? (
                                <div
                                  style={{
                                    height: rowHeight,
                                    paddingLeft: `${row.level * 16 + 24 + 6 - 11}px`,
                                  }}
                                  className="flex items-center pr-2"
                                >
                                  <RenameInput
                                    initial={stripExcalidraw(entry.name)}
                                    error={renameError}
                                    treatUnchangedAsCommit={freshDrawingId === entry.id}
                                    onValueChange={(v) => {
                                      renameValueRef.current = v;
                                    }}
                                    onCommit={(v) => handleRename(entry.id, v)}
                                    onCancel={() => {
                                      clearFreshMarker(entry.id);
                                      setRenameError(null);
                                      setRenamingId(null);
                                    }}
                                  />
                                </div>
                              ) : isDetailed ? (
                                <DetailedRow
                                  row={row}
                                  childCount={
                                    entry.kind === "directory"
                                      ? (childIndex.get(entry.id)?.length ?? 0)
                                      : undefined
                                  }
                                  isActive={entry.id === openFileId}
                                  isDirty={dirtyById[entry.id] !== undefined}
                                  isCut={clipboard?.op === "cut" && clipboard.id === entry.id}
                                  isDragging={dragPreview?.sourceId === entry.id}
                                  observe={observeThumbnail}
                                  onPointerDown={(event) => handleRowPointerDown(entry.id, event)}
                                  onMenuClick={(event) =>
                                    handleMenuClick(entry.id, event.clientX, event.clientY)
                                  }
                                  onContextMenu={(e) => handleContextMenu(e, entry.id)}
                                />
                              ) : (
                                <TreeRow
                                  row={row}
                                  isActive={entry.id === openFileId}
                                  isDirty={dirtyById[entry.id] !== undefined}
                                  isCut={clipboard?.op === "cut" && clipboard.id === entry.id}
                                  isDragging={dragPreview?.sourceId === entry.id}
                                  onPointerDown={(event) => handleRowPointerDown(entry.id, event)}
                                  timeLabel={
                                    entry.kind === "file"
                                      ? formatRelativeTimeShort(entry.modifiedAt)
                                      : undefined
                                  }
                                  onMenuClick={(event) =>
                                    handleMenuClick(entry.id, event.clientX, event.clientY)
                                  }
                                  onContextMenu={(e) => handleContextMenu(e, entry.id)}
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </TreeContainer>
                )}
              </SidebarGroupContent>
            </SidebarGroup>
          </ScrollAreaPrimitive.Viewport>
          <ScrollAreaPrimitive.Scrollbar
            orientation="vertical"
            className="absolute top-2 right-1 bottom-2 flex w-1.5 touch-none rounded-full opacity-0 transition-opacity select-none group-hover/sidebar-wrapper:opacity-100"
          >
            <ScrollAreaPrimitive.Thumb className="bg-border-quiet hover:bg-border-strong flex-1 rounded-full" />
          </ScrollAreaPrimitive.Scrollbar>
        </ScrollAreaPrimitive.Root>

        <SidebarFooter>
          <SidebarMenu>
            <UpdateIndicator />
            <SidebarMenuItem>
              <SidebarMenuButton onClick={onOpenSettings}>
                <SettingsIcon />
                Settings
                <KbdGroup className="ml-auto group-data-[collapsible=icon]:hidden">
                  {formatForDisplay("Mod+,")
                    .split(" ")
                    .map((token) => (
                      <Kbd key={token}>{token}</Kbd>
                    ))}
                </KbdGroup>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>

      <AlertDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!open) setDeleteOpen(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteTarget?.mode === "permanent"
                ? `Permanently delete "${deleteTarget?.name}"?`
                : `Delete "${deleteTarget?.name}"?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.mode === "permanent"
                ? "This cannot be undone."
                : "The item will be moved to the system trash. You can restore it later."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="outline">Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void handleDeleteConfirm()}>
              {deleteTarget?.mode === "permanent" ? "Delete Forever" : "Move to Trash"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

const RenameInput = ({
  initial,
  error,
  treatUnchangedAsCommit = false,
  onCommit,
  onCancel,
  onValueChange,
}: {
  initial: string;
  error: AppError | null;
  treatUnchangedAsCommit?: boolean;
  onCommit: (value: string) => void;
  onCancel: () => void;
  onValueChange?: (value: string) => void;
}) => {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const lastCommitted = useRef<string | null>(null);
  const onValueChangeRef = useRef(onValueChange);

  useEffect(() => {
    onValueChangeRef.current = onValueChange;
  }, [onValueChange]);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
    onValueChangeRef.current?.(initial);
  }, [initial]);

  useEffect(() => {
    if (!error) return;
    finished.current = false;
    ref.current?.focus();
  }, [error]);

  const finish = useCallback(
    (action: "commit" | "cancel") => {
      if (finished.current) return;
      finished.current = true;
      if (action === "commit") {
        const trimmed = value.trim();
        if (!trimmed || (trimmed === initial && !treatUnchangedAsCommit)) {
          onCancel();
        } else {
          lastCommitted.current = trimmed;
          onCommit(trimmed);
        }
      } else {
        onCancel();
      }
    },
    [value, initial, onCommit, onCancel, treatUnchangedAsCommit],
  );

  return (
    <Field data-invalid={error ? "true" : undefined} className="gap-1">
      <Input
        className="h-7 text-xs"
        ref={ref}
        value={value}
        aria-invalid={error ? true : undefined}
        onChange={(e) => {
          setValue(e.target.value);
          onValueChange?.(e.target.value);
        }}
        onClick={(e) => e.stopPropagation()}
        onBlur={() => {
          if (error && value.trim() === lastCommitted.current) finish("cancel");
          else finish("commit");
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            finish("commit");
          } else if (e.key === "Escape") {
            e.preventDefault();
            finish("cancel");
          }
        }}
      />
      <FieldError errors={error ? [{ message: error.message }] : undefined} className="text-xs" />
    </Field>
  );
};

type ObserveThumbnail = (fileId: string) => (element: HTMLElement | null) => void;

const DetailedRow = ({
  row,
  childCount,
  isActive,
  isDirty,
  isCut,
  isDragging,
  observe,
  onMenuClick,
  onContextMenu,
  onPointerDown,
}: {
  row: FileTreeRow;
  childCount?: number;
  isActive?: boolean;
  isDirty?: boolean;
  isCut?: boolean;
  isDragging?: boolean;
  observe: ObserveThumbnail;
  onMenuClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onContextMenu?: React.MouseEventHandler<HTMLElement>;
  onPointerDown?: React.PointerEventHandler<HTMLDivElement>;
}) => {
  const { item, entry, name: label } = row;
  const isFolder = entry.kind === "directory";
  const resolvedTheme = useTheme();

  useThumbnailRefresh();

  const { image, pending } = isFolder
    ? { image: undefined, pending: false }
    : resolveThumbnailPreview(entry.id, resolvedTheme);

  return (
    <div
      data-active={isActive ? "true" : undefined}
      data-cut={isCut ? "true" : undefined}
      data-dragging={isDragging ? "true" : undefined}
      onContextMenu={onContextMenu}
      onPointerDown={onPointerDown}
      style={{ height: DETAILED_ROW_HEIGHT }}
      className="group/row hover:bg-sidebar-accent/60 has-[:focus-visible]:ring-1.5 has-[:focus-visible]:ring-sidebar-ring data-[active=true]:bg-sidebar-accent relative flex w-full items-center gap-2 rounded-lg px-2 outline-hidden transition-colors focus-within:z-10 data-[cut=true]:opacity-50 data-[dragging=true]:opacity-0"
    >
      <button
        {...item.getProps()}
        type="button"
        title={label}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left outline-hidden"
      >
        {isFolder ? (
          <span className="border-border-quiet bg-muted/30 text-muted-foreground flex size-12 shrink-0 items-center justify-center rounded-md border">
            <FolderIcon className="size-4" />
          </span>
        ) : (
          <span
            ref={observe(entry.id)}
            style={{
              backgroundColor:
                resolvedTheme === "dark" ? THUMBNAIL_CANVAS_BG.dark : THUMBNAIL_CANVAS_BG.light,
            }}
            className="border-border-quiet relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md border"
          >
            {image ? (
              <img
                src={image}
                alt=""
                loading="lazy"
                decoding="async"
                className="size-full object-contain p-1"
                draggable={false}
              />
            ) : pending ? (
              <Skeleton className="size-full" />
            ) : (
              <span className="text-muted-foreground/40 text-lg font-medium">
                {label.charAt(0).toUpperCase()}
              </span>
            )}
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sidebar-foreground group-hover/row:text-sidebar-foreground truncate text-sm font-semibold tracking-tight transition-colors">
            {label}
          </span>
          <span className="text-muted-foreground truncate text-xs">
            <time
              dateTime={formatDateAttr(entry.modifiedAt)}
              title={new Date(entry.modifiedAt).toLocaleString()}
            >
              {formatRelativeTime(entry.modifiedAt)}
            </time>
            {` · ${isFolder ? formatItemCount(childCount ?? 0) : formatFileSize(entry.size)}`}
          </span>
        </span>
      </button>
      {isDirty || onMenuClick ? (
        <span className="relative grid shrink-0 items-center justify-items-end">
          {isDirty ? (
            <>
              <span
                aria-hidden
                className="col-start-1 row-start-1 flex size-4 items-center justify-center group-hover/row:invisible"
              >
                <span className="bg-primary size-1.5 rounded-full" />
              </span>
              <span className="sr-only">(unsaved changes)</span>
            </>
          ) : null}
          {onMenuClick ? (
            <button
              type="button"
              aria-label={`Actions for ${label}`}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onMenuClick(event);
              }}
              className="text-muted-foreground hover:text-foreground focus-visible:ring-sidebar-ring focus-visible:ring-1.5 pointer-events-none col-start-1 row-start-1 rounded p-0.5 opacity-0 outline-none group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 group-hover/row:pointer-events-auto group-hover/row:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
            >
              <MoreVerticalIcon className="size-3.5" />
            </button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
};
