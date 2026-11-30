export interface IdleStopOptions {
  /** True while something still needs the server: an open app window, a capture, a sign-in window. */
  isBusy: () => boolean;
  /** How long it must stay idle before stopping. Covers a page reload or closing and reopening the window. */
  graceMs: number;
  /** How often to look. */
  checkMs: number;
  onIdle: () => void;
}

export interface IdleStop {
  /** Something just used the server (a request came in): start the grace period again. */
  touch(): void;
  stop(): void;
}

/**
 * Calls `onIdle` once, after the server has been idle for `graceMs`.
 * Used only when the server was started on demand (`pnpm run start`, or opening the installed app), which sets DC_AUTO_STOP=1.
 */
export function startIdleStop({ isBusy, graceMs, checkMs, onIdle }: IdleStopOptions): IdleStop {
  let idleSince = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    if (isBusy()) {
      idleSince = now;
      return;
    }
    if (now - idleSince >= graceMs) {
      clearInterval(timer);
      onIdle();
    }
  }, checkMs);
  timer.unref();

  return {
    touch: () => {
      idleSince = Date.now();
    },
    stop: () => clearInterval(timer),
  };
}
