import type { FileEntry } from "@shared/ipc";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ResolvedTheme } from "@/lib/theme";
import { pickThumbnailVariant, thumbnails } from "@/lib/thumbnails";

const REFRESH_INTERVAL_MS = 60_000;
const HYDRATION_RETRY_MS = 1_000;
const MAX_HYDRATION_RETRIES = 2;
let activeHydrations = 0;

const retainThumbnailHydration = () => {
  activeHydrations += 1;
  let retained = true;
  return () => {
    if (!retained) return;
    retained = false;
    activeHydrations -= 1;
    if (activeHydrations <= 0) {
      activeHydrations = 0;
      thumbnails.cancelPending();
    }
  };
};

export type ThumbnailPreview = {
  image: string | undefined;
  pending: boolean;
};

export const resolveThumbnailPreview = (
  fileId: string,
  resolvedTheme: ResolvedTheme,
): ThumbnailPreview => {
  const record = thumbnails.getRecord(fileId);
  return {
    image: record ? pickThumbnailVariant(record, resolvedTheme) : undefined,
    pending: !record && thumbnails.isPending(fileId),
  };
};

export const useThumbnailRefresh = () => {
  const [_tick, setTick] = useState(0);
  useEffect(() => thumbnails.subscribe(() => setTick((tick) => tick + 1)), []);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((tick) => tick + 1), REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);
};

export const useThumbnailVisibility = (): ((
  fileId: string,
) => (element: HTMLElement | null) => void) => {
  const observerRef = useRef<IntersectionObserver | null>(null);
  const consumerIdRef = useRef(Symbol());
  const observedRef = useRef(new Map<string, HTMLElement>());
  const callbacksRef = useRef(new Map<string, (element: HTMLElement | null) => void>());

  const getObserver = useCallback(() => {
    if (!observerRef.current) {
      observerRef.current = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!(entry.target instanceof HTMLElement)) continue;
          const fileId = entry.target.dataset.thumbnailId;
          if (fileId && observedRef.current.get(fileId) === entry.target) {
            thumbnails.setVisible(fileId, consumerIdRef.current, entry.isIntersecting);
          }
        }
      });
    }
    return observerRef.current;
  }, []);

  useEffect(
    () => () => {
      observerRef.current?.disconnect();
      for (const fileId of observedRef.current.keys()) {
        thumbnails.setVisible(fileId, consumerIdRef.current, false);
      }
      observerRef.current = null;
      observedRef.current.clear();
      callbacksRef.current.clear();
    },
    [],
  );

  return useCallback(
    (fileId: string) => {
      if (callbacksRef.current.size > 1000) {
        const oldest = callbacksRef.current.keys().next().value;
        if (oldest !== undefined) {
          const stale = observedRef.current.get(oldest);
          if (stale) getObserver().unobserve(stale);
          observedRef.current.delete(oldest);
          callbacksRef.current.delete(oldest);
          thumbnails.setVisible(oldest, consumerIdRef.current, false);
        }
      }

      let callback = callbacksRef.current.get(fileId);
      if (!callback) {
        callback = (element: HTMLElement | null) => {
          const observer = getObserver();
          if (element) {
            element.dataset.thumbnailId = fileId;
            observedRef.current.set(fileId, element);
            observer.observe(element);
          } else {
            const observed = observedRef.current.get(fileId);
            if (observed) observer.unobserve(observed);
            observedRef.current.delete(fileId);
            thumbnails.setVisible(fileId, consumerIdRef.current, false);
          }
        };
        callbacksRef.current.set(fileId, callback);
      }

      return callback;
    },
    [getObserver],
  );
};

export const useThumbnailHydration = (files: FileEntry[]) => {
  const signature = useMemo(
    () =>
      files
        .map((entry) => `${entry.id}:${entry.modifiedAt}:${entry.size}:${entry.ino}:${entry.dev}`)
        .join("|"),
    [files],
  );
  const hydrated = useRef<string | null>(null);
  const filesRef = useRef(files);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);
  useEffect(() => {
    const current = filesRef.current.filter((entry) => entry.kind === "file");
    if (current.length === 0) {
      hydrated.current = signature;
      thumbnails.syncWithEntries(current, { prune: false });
      return undefined;
    }

    const releaseHydration = retainThumbnailHydration();
    if (hydrated.current === signature) {
      thumbnails.syncWithEntries(current, { prune: false });
      return releaseHydration;
    }

    let cancelled = false;
    let retryTimer: number | undefined;

    const attempt = (retries: number) => {
      void thumbnails.hydrate(current).then(
        () => {
          if (cancelled) return;
          hydrated.current = signature;
          thumbnails.syncWithEntries(current, { prune: false });
        },
        (error) => {
          console.error("thumbnail hydration failed", error);
          if (cancelled) return;
          if (retries >= MAX_HYDRATION_RETRIES) {
            thumbnails.syncWithEntries(current, { prune: false });
            return;
          }
          retryTimer = window.setTimeout(() => attempt(retries + 1), HYDRATION_RETRY_MS);
        },
      );
    };
    attempt(0);

    return () => {
      cancelled = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      releaseHydration();
    };
  }, [signature]);
};
