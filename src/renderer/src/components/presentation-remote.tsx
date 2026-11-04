import { cleanErrorMessage, isRendererSafeError } from "@shared/errors";
import { REMOTE_MAX_PHONES, REMOTE_MAX_SLIDES } from "@shared/remote";
import type { RemoteStatus } from "@shared/remote";
import { CheckIcon, CopyIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { renderSVG } from "uqr";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Pending = "start" | "add" | "stop" | "disconnect" | null;

const errorText = (error: unknown) => {
  if (isRendererSafeError(error) && error.details.code === "UNKNOWN") {
    if (error.details.reason === "no-lan-address") {
      return "Connect this computer to Wi-Fi or a private network, then try again.";
    }
    if (error.details.reason === "remote-full") {
      return "Four phones are already connected. Disconnect one first.";
    }
    if (error.details.reason === "port-in-use") {
      return "Another app is blocking the phone remote. Try again.";
    }
  }
  return cleanErrorMessage(error);
};

const countdownText = (expiresAt: number, now: number) => {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

const summaryOf = (status: RemoteStatus) => {
  if (!status.running) return "Off";
  if (status.paired === 0) return "Waiting for a phone";
  if (status.paired === 1) return "Phone connected";
  return `${status.paired} phones connected`;
};

export function RemotePanel({
  status,
  slideCount,
  onClose,
}: {
  status: RemoteStatus;
  slideCount: number;
  onClose: () => void;
}) {
  const [addresses, setAddresses] = useState<string[] | null>(null);
  const [address, setAddress] = useState("");
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    void window.api.remote
      .addresses()
      .then((list) => {
        if (cancelled) return;
        setAddresses(list);
        setAddress((current) => current || list[0] || "");
      })
      .catch((cause) => {
        if (!cancelled) setError(errorText(cause));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!status.running) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [status.running]);

  useEffect(() => {
    if (notice === null) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 2500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 3000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const tooLarge = slideCount > REMOTE_MAX_SLIDES;
  const full = status.running && status.paired >= REMOTE_MAX_PHONES;
  const busy = pending !== null;
  const pairingUrl =
    status.running && status.url !== null && status.expiresAt !== null && status.expiresAt > now
      ? status.url
      : null;

  const qr = useMemo(() => {
    if (pairingUrl === null) return null;
    const svg = renderSVG(pairingUrl, { ecc: "M", border: 2, pixelSize: 4 });
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }, [pairingUrl]);

  const run = async (kind: Exclude<Pending, null>, action: () => Promise<unknown>) => {
    setPending(kind);
    setError(null);
    setNotice(null);
    setCopied(false);
    try {
      await action();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(null);
    }
  };

  const copyLink = async () => {
    if (pairingUrl === null) return;
    try {
      await navigator.clipboard.writeText(pairingUrl);
      setCopied(true);
    } catch {
      setNotice("Copy failed. Select the link and copy it.");
    }
  };

  return (
    <div
      role="group"
      aria-label="Phone remote"
      className="bg-background max-h-[70vh] w-80 overflow-y-auto rounded-xl border p-4 shadow-md"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold">Phone remote</p>
          <p className="text-muted-foreground text-xs" aria-live="polite">
            {summaryOf(status)}
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Close phone remote" onClick={onClose}>
          <XIcon />
        </Button>
      </div>

      {error !== null && (
        <p role="alert" className="text-destructive mt-3 text-xs">
          {error}
        </p>
      )}

      {!status.running ? (
        <div className="mt-4 space-y-3">
          {addresses === null ? (
            <p className="text-muted-foreground text-xs">Looking for a network address…</p>
          ) : addresses.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              Connect this computer to Wi-Fi or a private network to use the phone remote.
            </p>
          ) : (
            <div className="space-y-1.5">
              {addresses.length === 1 ? (
                <>
                  <Label>Network address</Label>
                  <p className="text-sm">{addresses[0]}</p>
                </>
              ) : (
                <>
                  <Label htmlFor="phone-remote-address">Network address</Label>
                  <select
                    id="phone-remote-address"
                    value={address}
                    onChange={(event) => setAddress(event.currentTarget.value)}
                    className="border-input bg-background h-9 w-full rounded-md border px-2.5 text-sm"
                  >
                    {addresses.map((candidate) => (
                      <option key={candidate} value={candidate}>
                        {candidate}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </div>
          )}

          {tooLarge && (
            <p className="text-muted-foreground text-xs">
              This presentation is too large for the phone remote.
            </p>
          )}

          <Button
            size="sm"
            className="w-full"
            disabled={
              busy || address === "" || addresses === null || addresses.length === 0 || tooLarge
            }
            onClick={() => {
              setNow(Date.now());
              void run("start", () => window.api.remote.start(address));
            }}
          >
            {pending === "start" ? "Starting…" : "Start phone remote"}
          </Button>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground text-xs">{status.address}</span>
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => void run("stop", () => window.api.remote.stop())}
            >
              {pending === "stop" ? "Turning off…" : "Turn off"}
            </Button>
          </div>

          {pairingUrl !== null && qr !== null ? (
            <div className="space-y-2">
              <div className="flex justify-center rounded-lg bg-white p-2">
                <img src={qr} alt="QR code for the phone remote pairing link" className="size-48" />
              </div>
              <p className="text-muted-foreground text-center text-xs tabular-nums">
                Code expires in {countdownText(status.expiresAt ?? now, now)}
              </p>
              <div className="flex gap-1.5">
                <Input
                  readOnly
                  aria-label="Phone remote pairing link"
                  value={pairingUrl}
                  onFocus={(event) => event.currentTarget.select()}
                  className="text-xs"
                />
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label={copied ? "Link copied" : "Copy pairing link"}
                  onClick={() => void copyLink()}
                >
                  {copied ? <CheckIcon /> : <CopyIcon />}
                </Button>
              </div>
              {notice !== null && <p className="text-muted-foreground text-xs">{notice}</p>}
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">
              {status.expiresAt !== null
                ? "Code expired. Add phone for a new link."
                : status.paired === 0
                  ? "No pairing link is active."
                  : null}
            </p>
          )}

          {status.paired > 0 && (
            <Button
              variant="destructive"
              size="sm"
              className="w-full"
              disabled={busy}
              onClick={() => void run("disconnect", () => window.api.remote.disconnect())}
            >
              {pending === "disconnect" ? "Disconnecting…" : "Disconnect phones"}
            </Button>
          )}

          <Button
            variant="outline"
            size="sm"
            className="w-full"
            disabled={busy || full || tooLarge}
            title={
              full ? "Four phones are already connected" : tooLarge ? "Too many slides" : undefined
            }
            onClick={() => void run("add", () => window.api.remote.addPhone())}
          >
            {pending === "add" ? "Creating link…" : "Add phone"}
          </Button>
        </div>
      )}
    </div>
  );
}
