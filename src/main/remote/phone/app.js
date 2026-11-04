const TOKEN_KEY = "xcalidraw.remote.token";
const CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/** @param {string} id */
const byId = (id) => {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`Missing element: ${id}`);
  return element;
};

const views = {
  connecting: byId("view-connecting"),
  remote: byId("view-remote"),
  ended: byId("view-ended"),
};

/** @param {string} id */
const buttonById = (id) => {
  const element = byId(id);
  if (!(element instanceof HTMLButtonElement)) throw new Error(`Not a button: ${id}`);
  return element;
};

/** @param {string} id */
const progressById = (id) => {
  const element = byId(id);
  if (!(element instanceof HTMLProgressElement)) throw new Error(`Not a progress element: ${id}`);
  return element;
};

/** @param {string} id */
const dialogById = (id) => {
  const element = byId(id);
  if (!(element instanceof HTMLDialogElement)) throw new Error(`Not a dialog: ${id}`);
  return element;
};

const connectingTitle = byId("connecting-title");
const connectingMessage = byId("connecting-message");
const retryButton = buttonById("retry");
const endedTitle = byId("ended-title");
const endedMessage = byId("ended-message");
const statusLabel = byId("connection-status");
const counter = byId("slide-counter");
const currentSlide = byId("current-slide");
const progress = progressById("slide-progress");
const previousButton = buttonById("previous");
const nextButton = buttonById("next");
const slideList = byId("slide-list");
const slidesEmpty = byId("slides-empty");
const openSlidesButton = buttonById("open-slides");
const dismissSlidesButton = buttonById("dismiss-slides");
const slideSheet = dialogById("slide-sheet");

/** @typedef {{ command: "next" | "previous" } | { command: "select"; index: number }} CommandPayload */

/** @type {string | null} */
let token = null;
/** @type {string | null} */
let pendingCode = null;
/** @type {{ index: number; slideNames: string[] } | null} */
let currentState = null;
/** @type {HTMLButtonElement[]} */
let slideButtons = [];
let renderedKey = "";
let stopped = false;
/** @type {AbortController | null} */
let streamController = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let retryTimer = null;
let retryDelay = 1000;

/** @param {"connecting" | "remote" | "ended"} name */
const showView = (name) => {
  if (name !== "remote" && slideSheet.open) slideSheet.close();
  for (const [key, view] of Object.entries(views)) view.hidden = key !== name;
};

/** @param {string} label */
const setStatus = (label) => {
  statusLabel.textContent = label;
};

/** @param {string} title @param {string} message @param {boolean} canRetry */
const showConnecting = (title, message, canRetry) => {
  connectingTitle.textContent = title;
  connectingMessage.textContent = message;
  retryButton.hidden = !canRetry;
  showView("connecting");
};

/** @param {string} title @param {string} message */
const showEnded = (title, message) => {
  endedTitle.textContent = title;
  endedMessage.textContent = message;
  showView("ended");
};

const readToken = () => {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    // Storage can be unavailable in private mode.
    return null;
  }
};

/** @param {string} value */
const saveToken = (value) => {
  try {
    sessionStorage.setItem(TOKEN_KEY, value);
  } catch {
    // The remote session still works until this page is closed.
  }
};

const clearToken = () => {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Nothing to clear.
  }
};

const stopStream = () => {
  if (streamController !== null) {
    streamController.abort();
    streamController = null;
  }
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
};

/** @param {string} title @param {string} message */
const endSession = (title, message) => {
  stopped = true;
  stopStream();
  clearToken();
  token = null;
  pendingCode = null;
  showEnded(title, message);
};

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * @param {unknown} value
 * @returns {value is { index: number; slideNames: string[] }}
 */
const isRemoteState = (value) => {
  if (!isRecord(value)) return false;
  const names = value.slideNames;
  if (!Array.isArray(names)) return false;
  if (typeof value.index !== "number" || !Number.isInteger(value.index)) return false;
  if (value.index < 0 || value.index >= Math.max(names.length, 1)) return false;
  return names.every((name) => typeof name === "string");
};

const render = () => {
  if (currentState === null) return;
  const names = currentState.slideNames;
  const count = names.length;
  const index = count === 0 ? 0 : Math.min(Math.max(currentState.index, 0), count - 1);
  const digits = String(count).length;

  counter.textContent = count === 0 ? "" : `${String(index + 1).padStart(digits, "0")} / ${count}`;
  currentSlide.textContent = count === 0 ? "No slides" : names[index];
  previousButton.disabled = count === 0 || index === 0;
  nextButton.disabled = count === 0 || index === count - 1;
  progress.hidden = count < 2;
  progress.value = count < 2 ? 0 : (index + 1) / count;
  slideList.hidden = count === 0;
  slidesEmpty.hidden = count !== 0;

  const key = JSON.stringify(names);
  if (key !== renderedKey) {
    renderedKey = key;
    slideList.replaceChildren();
    slideButtons = names.map((name, position) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "slide";

      const number = document.createElement("span");
      number.className = "slide-number";
      number.setAttribute("aria-hidden", "true");
      number.textContent = String(position + 1).padStart(String(names.length).length, "0");

      const label = document.createElement("span");
      label.className = "slide-name";
      label.textContent = name;

      button.append(number, label);
      button.addEventListener("click", () => {
        void sendCommand({ command: "select", index: position });
        slideSheet.close();
      });
      item.append(button);
      slideList.append(item);
      return button;
    });
  }

  slideButtons.forEach((button, position) => {
    if (position === index) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  });
  slideButtons[index]?.scrollIntoView({ block: "nearest" });

  document.title = count === 0 ? "xcalidraw remote" : `${names[index]} · xcalidraw remote`;
};

/** @param {{ index: number; slideNames: string[] }} next */
const applyState = (next) => {
  currentState = next;
  render();
};

/** @param {CommandPayload} payload */
const sendCommand = async (payload) => {
  if (token === null || stopped) return;
  try {
    const response = await fetch("/api/command", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      cache: "no-store",
    });
    if (response.status === 401) {
      endSession("Session ended", "This remote session ended. Ask for a new link.");
    }
  } catch {
    // The event stream reconnects; the presenter still controls the slides.
  }
};

/** @param {number} ms */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {string} block */
const handleBlock = (block) => {
  let event = "message";
  let data = "";
  for (const line of block.split("\n")) {
    if (line.length === 0 || line.startsWith(":")) continue;
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) {
      data += (data.length > 0 ? "\n" : "") + line.slice(5).trimStart();
    }
  }
  if (data.length === 0) return;

  /** @type {unknown} */
  let payload;
  try {
    payload = JSON.parse(data);
  } catch {
    return;
  }

  if (event === "state" && isRemoteState(payload)) {
    applyState(payload);
    setStatus("Live");
    return;
  }

  if (event === "end" && isRecord(payload)) {
    endSession(
      "Session ended",
      payload.reason === "disconnected"
        ? "The presenter disconnected this phone."
        : "The presenter ended the session.",
    );
  }
};

/**
 * @param {string} input
 * @param {boolean} flush
 * @returns {string}
 */
const consumeEvents = (input, flush) => {
  let buffer = input.replace(/\r\n/g, "\n");
  let index = buffer.indexOf("\n\n");
  while (index !== -1) {
    handleBlock(buffer.slice(0, index));
    buffer = buffer.slice(index + 2);
    index = buffer.indexOf("\n\n");
  }
  if (flush && buffer.trim().length > 0) {
    handleBlock(buffer);
    return "";
  }
  return buffer;
};

const scheduleReconnect = () => {
  if (stopped || retryTimer !== null) return;
  const delay = retryDelay;
  retryDelay = Math.min(retryDelay * 2, 5000);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    startStream();
  }, delay);
};

/** @param {AbortController} controller */
const readStream = async (controller) => {
  const activeToken = token;
  if (activeToken === null) return;

  try {
    const response = await fetch("/api/events", {
      headers: {
        Accept: "text/event-stream",
        Authorization: `Bearer ${activeToken}`,
      },
      signal: controller.signal,
      cache: "no-store",
    });

    if (response.status === 401) {
      endSession("Session ended", "This remote session ended. Ask for a new link.");
      return;
    }
    if (!response.ok || response.body === null) throw new Error("stream unavailable");

    setStatus("Live");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer = consumeEvents(buffer + decoder.decode(value, { stream: true }), false);
    }
    consumeEvents(buffer + decoder.decode(), true);

    if (!stopped) scheduleReconnect();
  } catch {
    if (stopped || controller.signal.aborted) return;
    setStatus("Reconnecting");
    scheduleReconnect();
  }
};

const startStream = () => {
  if (token === null || stopped) return;
  if (streamController !== null) streamController.abort();
  const controller = new AbortController();
  streamController = controller;
  void readStream(controller);
};

const showRemote = () => {
  setStatus("Connected");
  showView("remote");
};

/** @param {string} code */
const pairWithCode = async (code) => {
  pendingCode = code;
  stopped = false;
  showConnecting("Pairing", "Linking this phone to the presentation.", false);

  /** @type {Response} */
  let response;
  try {
    response = await fetch("/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
      cache: "no-store",
    });
  } catch {
    showConnecting(
      "Could not reach the presenter",
      "Check that this phone is on the same Wi-Fi, then try again.",
      true,
    );
    return;
  }

  if (response.status === 409) {
    showConnecting(
      "The remote is full",
      "Four phones are already connected. Ask the presenter to disconnect one.",
      true,
    );
    return;
  }
  if (response.status === 401) {
    pendingCode = null;
    showConnecting(
      "This link is no longer valid",
      "Ask the presenter for a new pairing link.",
      false,
    );
    return;
  }
  if (!response.ok) {
    showConnecting("Could not pair", "Try again, or ask the presenter for a new link.", true);
    return;
  }

  /** @type {unknown} */
  let payload;
  try {
    payload = await response.json();
  } catch {
    showConnecting("Could not pair", "Try again, or ask the presenter for a new link.", true);
    return;
  }
  if (!isRecord(payload)) {
    showConnecting("Could not pair", "Try again, or ask the presenter for a new link.", true);
    return;
  }

  const nextToken = payload.token;
  const nextState = payload.state;
  if (typeof nextToken !== "string" || !isRemoteState(nextState)) {
    showConnecting("Could not pair", "Try again, or ask the presenter for a new link.", true);
    return;
  }

  token = nextToken;
  saveToken(token);
  pendingCode = null;
  applyState(nextState);
  showRemote();
  startStream();
};

const connectWithToken = async () => {
  if (token === null) return;
  showConnecting("Reconnecting", "Restoring this phone's remote session.", false);

  /** @type {Response | null} */
  let response = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      response = await fetch("/api/state", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      break;
    } catch {
      await wait(Math.min(1000 * (attempt + 1), 5000));
    }
  }

  if (response === null) {
    endSession("Session ended", "Could not reach the presenter. Ask for a new link.");
    return;
  }
  if (response.status === 401) {
    endSession("Session ended", "This remote session ended. Ask for a new link.");
    return;
  }
  if (!response.ok) {
    endSession("Session ended", "This remote session ended. Ask for a new link.");
    return;
  }

  /** @type {unknown} */
  let state;
  try {
    state = await response.json();
  } catch {
    endSession("Session ended", "This remote session ended. Ask for a new link.");
    return;
  }
  if (!isRemoteState(state)) {
    endSession("Session ended", "This remote session ended. Ask for a new link.");
    return;
  }

  applyState(state);
  showRemote();
  startStream();
};

const start = () => {
  const rawCode = location.hash.slice(1).trim().toUpperCase();
  if (rawCode.length > 0) {
    history.replaceState(null, "", "/");
    if (CODE_PATTERN.test(rawCode)) {
      void pairWithCode(rawCode);
      return;
    }
    showConnecting("This pairing link is not valid", "Ask the presenter for a new link.", false);
    return;
  }

  const stored = readToken();
  if (stored !== null) {
    token = stored;
    void connectWithToken();
    return;
  }

  showConnecting(
    "Open the pairing link",
    "Scan the QR code on the presenter's screen, or open the link they copy.",
    false,
  );
};

previousButton.addEventListener("click", () => {
  void sendCommand({ command: "previous" });
});

nextButton.addEventListener("click", () => {
  void sendCommand({ command: "next" });
});

const openSlideSheet = () => {
  if (!slideSheet.open) slideSheet.showModal();
  const current = slideButtons.find((button) => button.getAttribute("aria-current") === "step");
  if (current !== undefined) {
    current.scrollIntoView({ block: "center" });
    current.focus({ preventScroll: true });
    return;
  }
  dismissSlidesButton.focus({ preventScroll: true });
};

openSlidesButton.addEventListener("click", openSlideSheet);
dismissSlidesButton.addEventListener("click", () => slideSheet.close());

slideSheet.addEventListener("click", (event) => {
  if (event.target === slideSheet) slideSheet.close();
});

retryButton.addEventListener("click", () => {
  if (pendingCode !== null) {
    void pairWithCode(pendingCode);
    return;
  }
  if (token !== null) void connectWithToken();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || stopped) return;
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  retryDelay = 1000;
  startStream();
});

start();
