import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  exportToCanvas,
  getCommonBounds,
  hashElementsVersion,
  newElementWith,
} from "@excalidraw/excalidraw";
import type { ExcalidrawFrameElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { REMOTE_MAX_SLIDE_NAME_LENGTH } from "@shared/remote";
import type { RemoteStatus } from "@shared/remote";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  PlayIcon,
  Maximize2Icon,
  Minimize2Icon,
  MoonIcon,
  PlusIcon,
  SmartphoneIcon,
  SunIcon,
  WandIcon,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { RemotePanel } from "@/components/presentation-remote";
import { Button } from "@/components/ui/button";
import { useTheme } from "@/hooks/use-theme";
import {
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  applyRemoteCommand,
  applyStep,
  createPresentationExit,
  isControlActivationKey,
  nextSlidePosition,
  slideName,
  slideRect,
  slidesOf,
  stepForKey,
  thumbnailRenderKey,
} from "@/lib/presentation";
import { useStore } from "@/lib/store";

export const PRESENTATION_TAB = "presentation";
const THUMBNAIL_SIZE = 320;
const THUMBNAIL_DELAY_MS = 400;

// ponytail: re-renders every thumbnail after each edit; render only changed slides if decks get big.
const useSlides = (api: ExcalidrawImperativeAPI) => {
  const [slides, setSlides] = useState(() => slidesOf(api.getSceneElements()));
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const initialAppState = api.getAppState();
    let version = thumbnailRenderKey(
      hashElementsVersion(api.getSceneElements()),
      initialAppState.theme,
      initialAppState.viewBackgroundColor,
    );

    let latest = 0;
    const refresh = async () => {
      const run = ++latest;
      const elements = api.getSceneElements();
      const frames = slidesOf(elements);
      setSlides(frames);
      const appState = api.getAppState();
      try {
        const rendered = await Promise.all(
          frames.map(async (frame) => {
            const canvas = await exportToCanvas({
              elements,
              files: api.getFiles(),
              exportingFrame: frame,
              maxWidthOrHeight: THUMBNAIL_SIZE,
              appState: {
                exportBackground: true,
                viewBackgroundColor: appState.viewBackgroundColor,
                exportWithDarkMode: appState.theme === "dark",
              },
            });
            return [frame.id, canvas.toDataURL()] as const;
          }),
        );
        if (!cancelled && run === latest) setThumbnails(Object.fromEntries(rendered));
      } catch (error) {
        console.error("Failed to render slide thumbnails:", error);
      }
    };

    const unsubscribe = api.onChange((elements, appState) => {
      const next = thumbnailRenderKey(
        hashElementsVersion(elements),
        appState.theme,
        appState.viewBackgroundColor,
      );
      if (next === version) return;
      version = next;
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), THUMBNAIL_DELAY_MS);
    });
    void refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [api]);

  return { slides, thumbnails };
};

const showSlide = (api: ExcalidrawImperativeAPI, slide: ExcalidrawFrameElement) =>
  api.scrollToContent(slide, { fitToViewport: true, viewportZoomFactor: 0.9, animate: true });

export function PresentationPanel({
  api,
  onStart,
}: {
  api: ExcalidrawImperativeAPI;
  onStart: () => void;
}) {
  const { slides, thumbnails } = useSlides(api);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const goTo = (slide: ExcalidrawFrameElement) => {
    setSelectedId(slide.id);
    showSlide(api, slide);
  };

  // "remove" drops the frame but keeps its content; "delete" drops both.
  const dropSlide = (id: string, mode: "remove" | "delete") => {
    api.updateScene({
      elements: api.getSceneElementsIncludingDeleted().map((element) => {
        if (element.id === id) return newElementWith(element, { isDeleted: true });
        if (element.frameId !== id) return element;
        return mode === "delete"
          ? newElementWith(element, { isDeleted: true })
          : newElementWith(element, { frameId: null });
      }),
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  };

  const openSlideMenu = async (event: React.MouseEvent, slide: ExcalidrawFrameElement) => {
    event.preventDefault();
    const action = await window.api.contextMenu.show(
      [
        { id: "rename", label: "Rename" },
        { id: "remove", label: "Remove slide (keep content)" },
        { id: "delete", label: "Delete slide" },
      ],
      event.clientX,
      event.clientY,
    );
    if (action === "rename") setEditingId(slide.id);
    if (action === "remove" || action === "delete") dropSlide(slide.id, action);
  };

  const renameSlide = (id: string, name: string) => {
    api.updateScene({
      elements: api
        .getSceneElementsIncludingDeleted()
        .map((element) =>
          element.id === id && element.type === "frame"
            ? newElementWith(element, { name: name.trim() || null })
            : element,
        ),
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  };

  const createSlide = () => {
    const elements = api.getSceneElements();
    const current = slidesOf(elements);
    const position = nextSlidePosition(
      current,
      elements.length > 0 ? getCommonBounds(elements) : null,
    );
    const [slide] = convertToExcalidrawElements([
      {
        type: "frame",
        children: [],
        name: `Slide ${current.length + 1}`,
        ...position,
        width: SLIDE_WIDTH,
        height: SLIDE_HEIGHT,
      },
    ]);
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), slide],
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    setSelectedId(slide.id);
    api.scrollToContent(slide, { fitToViewport: true, viewportZoomFactor: 0.9, animate: true });
  };

  // Styled with Excalidraw's own tokens so the tab matches the library tab next to it.
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between px-3 py-6">
        <h2 className="text-lg font-bold text-(--color-primary)">Presentation</h2>
        <button
          type="button"
          onClick={createSlide}
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-sm hover:bg-(--color-surface-mid)"
        >
          <PlusIcon size={16} />
          Create slide
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-3">
        {slides.length === 0 ? (
          <p className="px-1 py-6 text-center text-sm opacity-60">
            Each frame is a slide. Create one, then draw inside it.
          </p>
        ) : (
          slides.map((slide, index) => (
            <div
              key={slide.id}
              onContextMenu={(event) => void openSlideMenu(event, slide)}
              className={`shrink-0 overflow-hidden rounded-lg border hover:border-(--color-primary) ${
                selectedId === slide.id
                  ? "border-(--color-primary) ring-1 ring-(--color-primary)"
                  : "border-(--default-border-color)"
              }`}
            >
              <button
                type="button"
                aria-label={`Go to ${slideName(slide, index)}`}
                onClick={() => goTo(slide)}
                className="flex aspect-video w-full items-center justify-center bg-[var(--excalidraw-canvas-bg,var(--background))] outline-none"
              >
                {thumbnails[slide.id] && (
                  <img src={thumbnails[slide.id]} alt="" className="size-full object-contain" />
                )}
              </button>
              {editingId === slide.id ? (
                <input
                  ref={(input) => input?.select()}
                  defaultValue={slideName(slide, index)}
                  aria-label="Slide name"
                  onBlur={(event) => {
                    renameSlide(slide.id, event.currentTarget.value);
                    setEditingId(null);
                  }}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === "Enter") event.currentTarget.blur();
                    if (event.key === "Escape") setEditingId(null);
                  }}
                  className="w-full bg-(--color-surface-low) px-3 py-2 text-sm outline-none"
                />
              ) : (
                <button
                  type="button"
                  title="Double-click to rename"
                  onClick={() => goTo(slide)}
                  onDoubleClick={() => setEditingId(slide.id)}
                  className="block w-full truncate bg-(--color-surface-low) px-3 py-2 text-left text-sm outline-none"
                >
                  {slideName(slide, index)}
                </button>
              )}
            </div>
          ))
        )}
      </div>
      <div className="before:bg-sidebar-border relative flex shrink-0 items-center justify-center gap-2.5 px-3 pt-4 before:absolute before:-top-px before:h-px before:w-[calc(100%_-_1.5rem)] before:content-['']">
        <button
          type="button"
          onClick={onStart}
          disabled={slides.length === 0}
          className="relative flex h-(--lg-button-size) flex-1 items-center justify-center gap-1 overflow-hidden rounded-(--border-radius-lg) bg-(--color-primary) text-center text-xs font-semibold whitespace-nowrap text-white no-underline! hover:bg-(--color-brand-hover) active:bg-(--color-brand-active) disabled:opacity-50 dark:text-gray-100"
        >
          <PlayIcon size={16} />
          Start presentation
        </button>
      </div>
    </div>
  );
}

type SavedView = Pick<
  AppState,
  "zenModeEnabled" | "frameRendering" | "openSidebar" | "scrollX" | "scrollY" | "zoom"
>;

const BAR_IDLE_MS = 2500;

export function Presenter({
  api,
  containerRef,
  exitRef,
  onExit,
}: {
  api: ExcalidrawImperativeAPI;
  containerRef: RefObject<HTMLElement | null>;
  exitRef: { current: (() => void) | null };
  onExit: () => void;
}) {
  const [slides] = useState(() => slidesOf(api.getSceneElements()));
  const [index, setIndex] = useState(0);
  const [laser, setLaser] = useState(false);
  const [view, setView] = useState(() => {
    const { scrollX, scrollY, zoom } = api.getAppState();
    return { scrollX, scrollY, zoom: zoom.value };
  });
  const theme = useTheme();
  const slide = slides[index];
  const [fullscreen, setFullscreen] = useState(false);
  const [barHidden, setBarHidden] = useState(false);
  const [idle, setIdle] = useState(false);
  const leftFullscreenAt = useRef(0);
  const overBar = useRef(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [remote, setRemote] = useState<RemoteStatus>({ running: false });

  useEffect(() => window.api.remote.onStatus(setRemote), []);

  useEffect(() => {
    return () => {
      void window.api.remote.stop().catch(() => undefined);
    };
  }, []);

  useEffect(
    () =>
      window.api.remote.onCommand((command) =>
        setIndex((current) => applyRemoteCommand(current, command, slides.length)),
      ),
    [slides.length],
  );

  useEffect(() => {
    if (!remote.running) return;
    window.api.remote.reportState({
      index,
      slideNames: slides.map((item, position) =>
        slideName(item, position).slice(0, REMOTE_MAX_SLIDE_NAME_LENGTH),
      ),
    });
  }, [index, remote.running, slides]);

  // No UI, frames clipped; everything goes back on exit.
  useLayoutEffect(() => {
    const { zenModeEnabled, frameRendering, openSidebar, scrollX, scrollY, zoom } =
      api.getAppState();
    const saved: SavedView = {
      zenModeEnabled,
      frameRendering,
      openSidebar,
      scrollX,
      scrollY,
      zoom,
    };
    // Not view mode: there every click pans, so the laser can't draw.
    api.updateScene({
      appState: {
        zenModeEnabled: true,
        openSidebar: null,
        frameRendering: { enabled: true, clip: true, name: false, outline: false },
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    api.setActiveTool({ type: "hand" });
    const handleFullscreen = () => {
      setFullscreen(Boolean(document.fullscreenElement));
      if (!document.fullscreenElement) leftFullscreenAt.current = Date.now();
    };
    document.addEventListener("fullscreenchange", handleFullscreen);
    const restore = createPresentationExit(() => {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      api.updateScene({ appState: saved, captureUpdate: CaptureUpdateAction.NEVER });
      api.setActiveTool({ type: "selection" });
    });
    exitRef.current = restore;
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreen);
      if (exitRef.current === restore) exitRef.current = null;
      restore();
    };
  }, [api, exitRef]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void containerRef.current?.requestFullscreen().catch(() => undefined);
  }, [containerRef]);

  // Double-click a slide (say after zooming out) to jump to it.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const handleDoubleClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-presenter-bar]")) return;
      const { scrollX, scrollY, zoom } = api.getAppState();
      const bounds = container.getBoundingClientRect();
      const x = (event.clientX - bounds.left) / zoom.value - scrollX;
      const y = (event.clientY - bounds.top) / zoom.value - scrollY;
      const hit = slides.findIndex(
        (candidate) =>
          x >= candidate.x &&
          x <= candidate.x + candidate.width &&
          y >= candidate.y &&
          y <= candidate.y + candidate.height,
      );
      if (hit === -1) return;
      setIndex(hit);
      api.scrollToContent(slides[hit], {
        fitToViewport: true,
        viewportZoomFactor: 1,
        animate: true,
      });
    };
    container.addEventListener("dblclick", handleDoubleClick);
    return () => container.removeEventListener("dblclick", handleDoubleClick);
  }, [api, containerRef, slides]);

  // The bar fades out when the mouse rests, so it stays off projectors and recordings.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!overBar.current) setIdle(true);
      }, BAR_IDLE_MS);
    };
    wake();
    window.addEventListener("pointermove", wake);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", wake);
    };
  }, []);

  const fit = useCallback(
    (animate: boolean) => {
      if (slide)
        api.scrollToContent(slide, { fitToViewport: true, viewportZoomFactor: 1, animate });
    },
    [api, slide],
  );

  useEffect(() => {
    fit(true);
    let frame = 0;
    const handleResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        api.refresh();
        fit(false);
      });
    };
    window.addEventListener("resize", handleResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", handleResize);
    };
  }, [api, fit]);

  useEffect(
    () =>
      api.onScrollChange((scrollX, scrollY, zoom) =>
        setView({ scrollX, scrollY, zoom: zoom.value }),
      ),
    [api],
  );

  useEffect(() => {
    // Swallow every key so Excalidraw's shortcuts can't switch tools or edit mid-talk.
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target;
      const hasInteractiveTarget =
        target instanceof HTMLElement &&
        target.closest(
          'button, a[href], input, select, textarea, [contenteditable="true"], [role="button"]',
        ) !== null;
      if (isControlActivationKey(event.key, hasInteractiveTarget)) {
        event.stopPropagation();
        return;
      }
      event.stopPropagation();
      if (event.key === "Escape" && remoteOpen) {
        event.preventDefault();
        setRemoteOpen(false);
        return;
      }
      if (event.key === "h" || event.key === "H") setBarHidden((hidden) => !hidden);
      if (event.key === "f" || event.key === "F") toggleFullscreen();
      const step = stepForKey(event.key);
      if (!step) return;
      event.preventDefault();
      if (step !== "exit") setIndex((current) => applyStep(current, step, slides.length));
      // Esc leaves fullscreen first; the browser may already have done that for this press.
      else if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      else if (Date.now() - leftFullscreenAt.current > 300) onExit();
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [onExit, remoteOpen, slides.length, toggleFullscreen]);

  const showBar = !barHidden && (!idle || remoteOpen);

  const toggleLaser = () => {
    api.setActiveTool({ type: laser ? "hand" : "laser" });
    setLaser(!laser);
  };

  const toggleTheme = () =>
    void useStore.getState().updateSettings({ theme: theme === "dark" ? "light" : "dark" });

  // The canvas stays live underneath, so the laser pointer works while presenting.
  return (
    <div className="presenting pointer-events-none absolute inset-0 z-50 overflow-hidden">
      {/* Fade everything around the current slide, like Excalidraw+. */}
      {slide && (
        <div
          className="absolute"
          style={{
            ...slideRect(slide, view),
          }}
        />
      )}
      <div
        className={`absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 p-4 transition-opacity duration-300 ${
          showBar ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        {remoteOpen && (
          <div
            id="presenter-remote-panel"
            data-presenter-bar
            onPointerEnter={() => {
              overBar.current = true;
            }}
            onPointerLeave={() => {
              overBar.current = false;
            }}
            className={showBar ? "pointer-events-auto" : "pointer-events-none"}
          >
            <RemotePanel
              status={remote}
              slideCount={slides.length}
              onClose={() => setRemoteOpen(false)}
            />
          </div>
        )}
        <div
          data-presenter-bar
          onPointerEnter={() => {
            overBar.current = true;
          }}
          onPointerLeave={() => {
            overBar.current = false;
          }}
          className={`bg-background flex items-center gap-1 rounded-xl border p-1.5 shadow-md ${
            showBar ? "pointer-events-auto" : ""
          }`}
        >
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Previous slide"
            disabled={index === 0}
            onClick={() => setIndex((current) => applyStep(current, "previous", slides.length))}
          >
            <ArrowLeftIcon />
          </Button>
          <span className="min-w-20 text-center text-sm tabular-nums">
            Slide {index + 1}/{slides.length}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Next slide"
            disabled={index === slides.length - 1}
            onClick={() => setIndex((current) => applyStep(current, "next", slides.length))}
          >
            <ArrowRightIcon />
          </Button>
          <div className="bg-border mx-1 h-5 w-px" />
          <Button
            variant={laser ? "secondary" : "ghost"}
            size="icon-sm"
            title="Laser pointer"
            aria-pressed={laser}
            onClick={toggleLaser}
          >
            <WandIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title={theme === "dark" ? "Light mode" : "Dark mode"}
            onClick={toggleTheme}
          >
            {theme === "dark" ? <SunIcon /> : <MoonIcon />}
          </Button>
          <Button
            variant={remote.running ? "secondary" : "ghost"}
            size="icon-sm"
            title="Phone remote"
            aria-label="Phone remote"
            aria-expanded={remoteOpen}
            aria-controls="presenter-remote-panel"
            onClick={() => setRemoteOpen((open) => !open)}
          >
            <SmartphoneIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title={fullscreen ? "Exit fullscreen (F)" : "Fullscreen (F)"}
            onClick={toggleFullscreen}
          >
            {fullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
          </Button>
          <Button variant="destructive" size="sm" onClick={onExit} className="ml-1 gap-2 px-3">
            <span className="size-3.5 rounded-[3px] bg-current" />
            End presentation
          </Button>
        </div>
      </div>
    </div>
  );
}
