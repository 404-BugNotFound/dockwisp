/** The helper side of the eyedropper, as the session tracker needs it. */
export interface EyedropperHelperPort {
  readonly running: boolean;
  startEyedropper(zoom: number, timeoutMs: number, session: number): Promise<{ cursor: boolean; already: boolean } | null>;
  /** Without a session id the helper ends whatever runs; with one, only that session. */
  stopEyedropper(session?: number): Promise<void>;
  restoreCursorsAfterCrash(): void;
}

/** The fields of a helper `eyedropper` event the tracker looks at. */
export interface EyedropperEventHead {
  event: string;
  session?: unknown;
}

/**
 * Ties helper eyedropper events to the Electron-side session they belong to.
 * Every start gets a fresh id that the helper echoes in its events; events of
 * another session are dropped. A start that times out or fails is stopped
 * explicitly, because the helper may still start it later, and frames or picks
 * that arrive with no session at all stop the helper session they came from.
 */
export class EyedropperSessionTracker<T> {
  private current: { id: number; data: T } | null = null;
  private nextId = 0;
  private strayStopped: number | null | undefined = undefined;

  constructor(
    private readonly helper: EyedropperHelperPort,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  get active(): boolean {
    return this.current !== null;
  }

  get currentId(): number | null {
    return this.current?.id ?? null;
  }

  /** Null when the helper is missing, refused, failed or timed out. */
  async start(data: T, zoom: number, timeoutMs: number): Promise<{ cursor: boolean; already: boolean } | null> {
    if (!this.helper.running) return null;
    const id = ++this.nextId;
    this.current = { id, data };
    this.strayStopped = undefined;
    let started: { cursor: boolean; already: boolean } | null = null;
    try {
      started = await this.helper.startEyedropper(zoom, timeoutMs, id);
    } catch (error) {
      this.log(`eyedropper start failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!started || this.current?.id !== id) {
      // Failed, timed out, or replaced by a newer start meanwhile. The helper
      // may still run (or later run) this start; end exactly it.
      if (this.current?.id === id) this.current = null;
      void this.helper.stopEyedropper(id).catch(() => undefined);
      return null;
    }
    return started;
  }

  /** The session an event belongs to, or null when it must be dropped. */
  accept(message: EyedropperEventHead): T | null {
    const id = typeof message.session === "number" && Number.isInteger(message.session) ? message.session : null;
    const current = this.current;
    if (!current) {
      if ((message.event === "frame" || message.event === "pick") && id !== this.strayStopped) {
        // A helper session Electron does not know about is taking input.
        this.strayStopped = id;
        void this.helper.stopEyedropper(id ?? undefined).catch(() => undefined);
      }
      return null;
    }
    // Events without an id come from an older helper build; take them.
    if (id !== null && id !== current.id) return null;
    return current.data;
  }

  /** Forget the current session and return it. */
  take(): T | null {
    const current = this.current;
    this.current = null;
    return current?.data ?? null;
  }

  /**
   * The helper process exited. Whatever Electron believed, the pipette cursor
   * may still be installed; the restore run only acts when the helper's marker
   * file says so, so it is always safe.
   */
  helperExited(): T | null {
    this.helper.restoreCursorsAfterCrash();
    return this.take();
  }
}
