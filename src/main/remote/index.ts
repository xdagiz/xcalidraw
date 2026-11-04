import {
  REMOTE_ADD_PHONE,
  REMOTE_ADDRESSES,
  REMOTE_COMMAND,
  REMOTE_DISCONNECT,
  REMOTE_START,
  REMOTE_STATE,
  REMOTE_STATUS,
  REMOTE_STOP,
} from "@shared/channels";
import { codedError, isRecord } from "@shared/errors";
import { REMOTE_MAX_PHONES, REMOTE_MAX_SLIDE_NAME_LENGTH, REMOTE_MAX_SLIDES } from "@shared/remote";
import type { RemoteCommand, RemotePresentationState, RemoteStatus } from "@shared/remote";
import { app } from "electron";
import type { BrowserWindow } from "electron";

import { handle, on } from "../ipc";
import { log } from "../logger";
import { getMainWindow } from "../window";
import { isAllowedRemoteAddress, lanAddresses } from "./lan";
import { phoneAssets } from "./phone-assets";
import { startRemoteServer } from "./server";
import type { RemoteServer } from "./server";
import { createRemoteSession } from "./session";
import type { RemoteSession } from "./session";

type ActiveRemote = {
  win: BrowserWindow;
  address: string;
  session: RemoteSession;
  server: RemoteServer;
  url: string | null;
  onNavigate: (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => void;
};

let active: ActiveRemote | null = null;
let registered = false;

const isMainSender = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => {
  const win = getMainWindow();
  return (
    win !== null &&
    !win.isDestroyed() &&
    !win.webContents.isDestroyed() &&
    event.sender.id === win.webContents.id
  );
};

const assertMainSender = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => {
  if (!isMainSender(event)) {
    throw codedError("Only the presentation window can control the phone remote", {
      code: "INVALID",
      reason: "invalid-payload",
    });
  }
};

const statusOf = (): RemoteStatus => {
  if (active === null) return { running: false };
  return {
    running: true,
    address: active.address,
    url: active.session.hasCode() ? active.url : null,
    paired: active.session.pairedCount(),
    expiresAt: active.session.expiresAt(),
  };
};

const sendStatus = () => {
  const win = getMainWindow();
  if (
    win === null ||
    win.isDestroyed() ||
    win.webContents.isDestroyed() ||
    win.webContents.isCrashed()
  ) {
    return;
  }
  win.webContents.send(REMOTE_STATUS, statusOf());
};

const sendCommand = (command: RemoteCommand) => {
  const win = getMainWindow();
  if (
    win === null ||
    win.isDestroyed() ||
    win.webContents.isDestroyed() ||
    win.webContents.isCrashed()
  ) {
    return;
  }
  win.webContents.send(REMOTE_COMMAND, command);
};

const stopRemote = () => {
  const current = active;
  if (current === null) return;
  active = null;

  current.server.end("ended");
  void current.server.close();

  const win = current.win;
  win.removeListener("closed", stopRemote);
  if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.removeListener("render-process-gone", stopRemote);
    win.webContents.removeListener("did-start-navigation", current.onNavigate);
  }
  if (!win.isDestroyed() && !win.webContents.isDestroyed() && !win.webContents.isCrashed()) {
    win.webContents.send(REMOTE_STATUS, { running: false });
  }
};

const parseState = (value: unknown): RemotePresentationState => {
  if (!isRecord(value)) {
    throw codedError("Remote state must be an object", {
      code: "INVALID",
      reason: "invalid-payload",
    });
  }

  const { index, slideNames } = value;
  if (typeof index !== "number" || !Number.isInteger(index)) {
    throw codedError("Remote slide index must be an integer", {
      code: "INVALID",
      reason: "invalid-payload",
      field: "index",
    });
  }
  if (index < 0 || index >= REMOTE_MAX_SLIDES) {
    throw codedError("Remote slide index is out of range", {
      code: "INVALID",
      reason: "invalid-payload",
      field: "index",
    });
  }
  if (
    !Array.isArray(slideNames) ||
    slideNames.length > REMOTE_MAX_SLIDES ||
    !slideNames.every(
      (name): name is string =>
        typeof name === "string" && name.length <= REMOTE_MAX_SLIDE_NAME_LENGTH,
    )
  ) {
    throw codedError("Remote slide names are invalid", {
      code: "INVALID",
      reason: "invalid-payload",
      field: "slideNames",
    });
  }
  if (slideNames.length > 0 ? index >= slideNames.length : index !== 0) {
    throw codedError("Remote slide index does not match the slide list", {
      code: "INVALID",
      reason: "invalid-payload",
      field: "index",
    });
  }

  return { index, slideNames };
};

const addPhone = () => {
  const current = active;
  if (current === null) return statusOf();
  if (current.session.pairedCount() >= REMOTE_MAX_PHONES) {
    throw codedError("All phone slots are in use", {
      code: "UNKNOWN",
      reason: "remote-full",
    });
  }
  const { code } = current.session.issueCode();
  current.url = `${current.server.origin}/#${code}`;
  sendStatus();
  return statusOf();
};

const disconnectPhones = () => {
  const current = active;
  if (current === null) return statusOf();
  current.session.disconnectAll();
  current.url = null;
  current.server.end("disconnected");
  sendStatus();
  return statusOf();
};

const start = async (address: string): Promise<RemoteStatus> => {
  if (!isAllowedRemoteAddress(address)) {
    throw codedError("Choose a private LAN address", {
      code: "INVALID",
      reason: "invalid-payload",
      field: "address",
    });
  }

  stopRemote();

  const win = getMainWindow();
  if (win === null || win.isDestroyed()) {
    throw codedError("The presentation window is not available", {
      code: "INVALID",
      reason: "invalid-payload",
    });
  }

  const session = createRemoteSession();
  const { code } = session.issueCode();
  let server: RemoteServer | null = null;

  try {
    server = await startRemoteServer({
      address,
      session,
      assets: phoneAssets,
      onCommand: sendCommand,
      onPaired: sendStatus,
      logger: log,
    });

    const onNavigate = (
      details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (details.isMainFrame && !details.isSameDocument) stopRemote();
    };

    const current: ActiveRemote = {
      win,
      address,
      session,
      server,
      url: `${server.origin}/#${code}`,
      onNavigate,
    };

    win.once("closed", stopRemote);
    win.webContents.on("render-process-gone", stopRemote);
    win.webContents.on("did-start-navigation", onNavigate);
    active = current;

    sendStatus();
    return statusOf();
  } catch (error) {
    if (server !== null) {
      server.end("ended");
      await server.close();
    }
    throw error;
  }
};

export const registerRemote = () => {
  if (registered) return;
  registered = true;

  handle(REMOTE_ADDRESSES, "unexpected", (event) => {
    assertMainSender(event);
    return lanAddresses();
  });

  handle(REMOTE_START, "unexpected", (event, address) => {
    assertMainSender(event);
    return start(address);
  });

  handle(REMOTE_ADD_PHONE, "unexpected", (event) => {
    assertMainSender(event);
    return addPhone();
  });

  handle(REMOTE_STOP, "unexpected", (event) => {
    assertMainSender(event);
    stopRemote();
    return statusOf();
  });

  handle(REMOTE_DISCONNECT, "unexpected", (event) => {
    assertMainSender(event);
    return disconnectPhones();
  });

  on(REMOTE_STATE, (event, payload) => {
    if (!isMainSender(event)) return;
    const current = active;
    if (current === null) return;
    current.server.broadcastState(parseState(payload));
  });

  app.on("will-quit", stopRemote);
};
