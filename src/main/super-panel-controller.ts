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

export interface SuperActionResult {
  ok: boolean;
  message?: string;
}

export type SuperActionRunner = (action: SuperAction, context: { point: Electron.Point }) => Promise<SuperActionResult>;

/**
 * The super panel: a small frameless list next to the cursor with actions for
 * the current selection (text, link or Explorer files). The selection is read
 * when the hotkey fires; the actions come from src/core/super-panel.ts and are
 * carried out by the runner index.ts provides.
 */
export class SuperPanelController {
  private readonly panel: SingleToolWindow;
  private model: SuperPanelModel | null = null;
  private point: Electron.Point = { x: 0, y: 0 };
  private busy = false;
  private readonly blurBound = new WeakSet<BrowserWindow>();

  constructor(
    private readonly helper: MouseHelper,
    private readonly settings: SettingsStore,
    private readonly runner: SuperActionRunner,
    private readonly focusNative: (window: BrowserWindow) => void,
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

  /** Hotkey entry point: read the selection and show the panel at the cursor. */
  async summon(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      this.point = screen.getCursorScreenPoint();
      const content = await captureSelection(this.helper).catch(() => null);
      const webShortcuts = this.settings.get().webShortcuts;
      // A selected path is checked asynchronously: existsSync on an offline
      // network share would freeze the main thread.
      let model = content ? superPanelModel(content, { webShortcuts, pathExists: () => true }) : null;
      if (content?.kind === "text" && model?.subject === "files" && !(await pathExistsSoon(model.preview))) {
        model = superPanelModel(content, { webShortcuts, pathExists: () => false });
      }
      this.model = model;
      this.show();
    } finally {
      this.busy = false;
    }
  }

  private show(): void {
    const rows = this.model ? Math.min(VISIBLE_ROWS, this.model.actions.length) : 1;
    const height = HEADER_HEIGHT + rows * ROW_HEIGHT + FOOTER_HEIGHT + 10;
    const area = screen.getDisplayNearestPoint(this.point).workArea;
    const x = Math.round(Math.min(area.x + area.width - WIDTH, Math.max(area.x, this.point.x + 12)));
    const below = this.point.y + 16;
    const y = Math.round(
      below + height <= area.y + area.height ? below : Math.max(area.y, this.point.y - height - 12),
    );
    const state = { model: this.model };
    const existing = this.panel.current;
    if (existing) sendToolState(existing, state);
    const window = existing ?? this.panel.open(state);
    window.setBounds({ x, y, width: WIDTH, height });
    window.setAlwaysOnTop(true, "pop-up-menu");
    if (!this.blurBound.has(window)) {
      this.blurBound.add(window);
      window.on("blur", () => this.hide());
    }
    if (existing) {
      window.show();
      window.focus();
      this.focusNative(window);
    } else {
      window.once("show", () => this.focusNative(window));
    }
  }

  private hide(): void {
    const window = this.panel.current;
    if (window && window.isVisible()) window.hide();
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
