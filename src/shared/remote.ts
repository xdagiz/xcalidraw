export const REMOTE_MAX_PHONES = 4;
export const REMOTE_MAX_SLIDES = 500;
export const REMOTE_MAX_SLIDE_NAME_LENGTH = 200;
export const REMOTE_PAIRING_TTL_MS = 5 * 60 * 1000;

export type RemoteStatus =
  | { running: false }
  | {
      running: true;
      address: string;
      url: string | null;
      paired: number;
      expiresAt: number | null;
    };

export type RemotePresentationState = {
  index: number;
  slideNames: string[];
};

export type RemoteCommand =
  | { type: "next" }
  | { type: "previous" }
  | { type: "select"; index: number };
