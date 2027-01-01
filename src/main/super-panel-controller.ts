import { BrowserWindow, screen } from "electron";
import { superPanelModel, type SuperAction, type SuperPanelModel } from "../core/super-panel";
import { pathExistsSoon } from "./path-probe";
import type { MouseHelper } from "./mouse-helper";
import { captureSelection } from "./selection-capture";
import type { SettingsStore } from "./settings";
import { sendToolState, SingleToolWindow } from "./tool-windows";

const WIDTH = 400;
const HEADER_HEIGHT = 62;
const ROW_HEIGHT = 44;
const VISIBLE_ROWS = 9;
const FOOTER_HEIGHT = 28;
/** Destroy the hidden panel after this long; the next summon rebuilds it. */
const HIDDEN_DESTROY_MS = 2 * 60_000;

export interface SuperActionResult {
  ok: boolean;
  message?: string;
}

export type SuperActionRunner = (action: SuperAction, context: { point: Electron.Point }) => Promise<SuperActionResult>;

/** How the panel was summoned; decides the hint shown when nothing is selected. */
export type SuperPanelTrigger = "hotkey" | "long-press";

/**
 * The super panel: a small frameless list next to the cursor with actions for
 * the current selection (text, link or Explorer files). The selection is read
 * when the hotkey fires; the actions come from src/core/super-panel.ts and are
 * carried out by the runner index.ts provides.
 */
export class SuperPanelController {
  private readonly panel: SingleToolWindow;
  private model: SuperPanelModel | null = null;
  private trigger: SuperPanelTrigger | null = null;
  private point: Electron.Point = { x: 0, y: 0 };
  private busy = false;
  private readonly blurBound = new WeakSet<BrowserWindow>();
  private blurCloseArmedAt = 0;
  private blurCloseTimer: NodeJS.Timeout | null = null;
  private hiddenDestroyTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly helper: MouseHelper,
    private readonly settings: SettingsStore,
    private readonly runner: SuperActionRunner,
    private readonly focusNative: (window: BrowserWindow) => void,
    private readonly diagnostic: (message: string) => void = () => undefined,
  ) {
    this.panel = new SingleToolWindow({
      page: "superpanel",
      title: "超级面板",
      width: WIDTH,
      height: 200,
      minWidth: 280,
      minHeight: 120,
      frame: false,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      logName: "superpanel",
      handlers: {
        run: (payload) => this.run(typeof payload === "string" ? payload : ""),
        hide: () => {
          this.hide();
          return true;
        },
      },
    });
    // Hide on any click outside the panel, also when it never got focus.
    helper.on("click", (rawPoint: { x: number; y: number }) => {
      const window = this.panel.current;
      if (!window || !window.isVisible()) return;
      const point = screen.screenToDipPoint(rawPoint);
      const bounds = window.getBounds();
      const inside =
        point.x >= bounds.x &&
        point.x < bounds.x + bounds.width &&
        point.y >= bounds.y &&
        point.y < bounds.y + bounds.height;
      if (!inside) this.hide();
    });
  }

  /**
   * Hotkey or long right-press entry point: read the selection and show the
   * panel at the cursor. Without a trigger the empty-selection hint does not
   * mention either way of summoning.
   */
  async summon(trigger?: SuperPanelTrigger): Promise<void> {
    if (this.busy) {
      this.diagnostic("summon ignored: capture already in progress");
      return;
    }
    this.busy = true;
    try {
      this.trigger = trigger ?? null;
      this.point = screen.getCursorScreenPoint();
      this.diagnostic(`summon start trigger=${this.trigger ?? "unknown"} cursor=${this.point.x},${this.point.y}`);
      const content = await captureSelection(this.helper, (stage) => this.diagnostic(stage)).catch((error) => {
        this.diagnostic(`selection failed: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      });
      const webShortcuts = this.settings.get().webShortcuts;
      // A selected path is checked asynchronously: existsSync on an offline
      // network share would freeze the main thread.
      let model = content ? superPanelModel(content, { webShortcuts, pathExists: () => true }) : null;
      if (content?.kind === "text" && model?.subject === "files" && !(await pathExistsSoon(model.preview))) {
        model = superPanelModel(content, { webShortcuts, pathExists: () => false });
      }
      this.model = model;
      this.diagnostic(
        model
          ? `selection ready subject=${model.subject} actions=${model.actions.length}`
          : "selection empty; showing diagnostic panel",
      );
      this.show();
    } finally {
      this.busy = false;
    }
  }

  private show(): void {
    this.cancelHiddenDestroy();
    const rows = this.model ? Math.min(VISIBLE_ROWS, this.model.actions.length) : 1;
    const height = HEADER_HEIGHT + rows * ROW_HEIGHT + FOOTER_HEIGHT + 10;
    const area = screen.getDisplayNearestPoint(this.point).workArea;
    const x = Math.round(Math.min(area.x + area.width - WIDTH, Math.max(area.x, this.point.x + 12)));
    const below = this.point.y + 16;
    const y = Math.round(
      below + height <= area.y + area.height ? below : Math.max(area.y, this.point.y - height - 12),
    );
    const state = { model: this.model, trigger: this.trigger };
    const existing = this.panel.current;
    if (existing) sendToolState(existing, state);
    const window = existing ?? this.panel.open(state);
    window.setBounds({ x, y, width: WIDTH, height });
    window.setAlwaysOnTop(true, "pop-up-menu");
    // RDP can report a transient blur while Electron and the native helper are
    // transferring foreground activation. Do not let that hide the panel
    // before its first painted/focused frame can be seen.
    if (this.blurCloseTimer) {
      clearTimeout(this.blurCloseTimer);
      this.blurCloseTimer = null;
    }
    this.blurCloseArmedAt = Date.now() + 600;
    if (!this.blurBound.has(window)) {
      this.blurBound.add(window);
      window.on("blur", () => {
        const remaining = this.blurCloseArmedAt - Date.now();
        if (remaining <= 0) {
          this.hide();
          return;
        }
        // A blur inside the activation grace period may be RDP transferring
        // focus, or a real click away. Recheck once the grace period expires so
        // a genuine outside click cannot leave the always-on-top panel behind.
        this.diagnostic("deferred blur during activation");
        if (this.blurCloseTimer) clearTimeout(this.blurCloseTimer);
        this.blurCloseTimer = setTimeout(() => {
          this.blurCloseTimer = null;
          if (
            this.panel.current === window &&
            !window.isDestroyed() &&
            window.isVisible() &&
            !window.isFocused()
          ) {
            this.diagnostic("panel remained blurred after activation; hiding");
            this.hide();
          }
        }, remaining);
        this.blurCloseTimer.unref?.();
      });
    }
    if (existing) {
      window.show();
      window.focus();
      this.focusNative(window);
    } else {
      window.once("show", () => this.focusNative(window));
    }
    this.diagnostic(`panel shown bounds=${x},${y},${WIDTH},${height}`);
  }

  private hide(): void {
    if (this.blurCloseTimer) {
      clearTimeout(this.blurCloseTimer);
      this.blurCloseTimer = null;
    }
    const window = this.panel.current;
    if (window && window.isVisible()) window.hide();
    this.scheduleHiddenDestroy();
  }

  private cancelHiddenDestroy(): void {
    if (this.hiddenDestroyTimer) clearTimeout(this.hiddenDestroyTimer);
    this.hiddenDestroyTimer = null;
  }

  private scheduleHiddenDestroy(): void {
    this.cancelHiddenDestroy();
    if (!this.panel.current) return;
    this.hiddenDestroyTimer = setTimeout(() => {
      this.hiddenDestroyTimer = null;
      const window = this.panel.current;
      if (window && !window.isVisible()) this.panel.destroy();
    }, HIDDEN_DESTROY_MS);
    this.hiddenDestroyTimer.unref?.();
  }

  private async run(id: string): Promise<SuperActionResult> {
    const action = this.model?.actions.find((item) => item.id === id);
    if (!action) return { ok: false, message: "该动作已失效，请重新呼出" };
    const result = await this.runner(action, { point: this.point }).catch((error: unknown) => ({
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    }));
    if (result.ok) this.hide();
    return result;
  }
}
