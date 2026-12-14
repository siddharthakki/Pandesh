/**
 * The user's global operator keys (owner directive Priority 4): Stop = Ctrl+Alt+Esc, Pause/Resume = Ctrl+Alt+Space, from any
 * app while Pandesh runs. Registered with Electron's globalShortcut (injected here so tests use a fake), unregistered on quit.
 * A key another program already owns is logged and reported (Settings and the tray show it); it never crashes the app.
 *
 * Nothing here polls or writes: the module acts only when a key is pressed or a menu item is clicked.
 */

export interface ShortcutApi {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

export interface OperatorHotkeyHandlers {
  /** Cancels Pandesh's running operator / desktop work (the chat Stop path) and releases held keys. */
  stop(): void | Promise<void>;
  pause(): void | Promise<void>;
  resume(): void | Promise<void>;
}

export interface HotkeyState { accelerator: string; label: string; registered: boolean; error?: string }
export interface OperatorHotkeyStatus { stop: HotkeyState; pause: HotkeyState; paused: boolean }

export const STOP_ACCELERATOR = 'Control+Alt+Escape';
export const PAUSE_ACCELERATOR = 'Control+Alt+Space';

export class OperatorHotkeys {
  private paused = false;
  private stopState: HotkeyState = { accelerator: STOP_ACCELERATOR, label: 'Ctrl+Alt+Esc', registered: false };
  private pauseState: HotkeyState = { accelerator: PAUSE_ACCELERATOR, label: 'Ctrl+Alt+Space', registered: false };

  constructor(
    private readonly shortcuts: ShortcutApi,
    private readonly handlers: OperatorHotkeyHandlers,
    private readonly log: (message: string) => void = () => undefined,
    private readonly onChange: () => void = () => undefined,
  ) {}

  /** Registers both keys; a refusal is recorded, never thrown. Safe to call again. */
  register(): OperatorHotkeyStatus {
    this.stopState = this.tryRegister(this.stopState, () => { void this.stop(); });
    this.pauseState = this.tryRegister(this.pauseState, () => { void this.togglePause(); });
    this.onChange();
    return this.status();
  }

  private tryRegister(state: HotkeyState, callback: () => void): HotkeyState {
    if (state.registered) return state;
    try {
      const ok = this.shortcuts.register(state.accelerator, callback);
      if (ok) return { ...state, registered: true, error: undefined };
      const error = `${state.label} could not be registered (another program may use it)`;
      this.log(`operator hotkey: ${error}`);
      return { ...state, registered: false, error };
    } catch (err) {
      const error = `${state.label} could not be registered: ${(err as Error).message}`;
      this.log(`operator hotkey: ${error}`);
      return { ...state, registered: false, error };
    }
  }

  /** Unregisters only what this module registered. */
  dispose(): void {
    for (const s of [this.stopState, this.pauseState]) {
      if (!s.registered) continue;
      try { this.shortcuts.unregister(s.accelerator); } catch (err) { this.log(`operator hotkey: unregister ${s.label} failed: ${(err as Error).message}`); }
    }
    this.stopState = { ...this.stopState, registered: false };
    this.pauseState = { ...this.pauseState, registered: false };
  }

  status(): OperatorHotkeyStatus { return { stop: { ...this.stopState }, pause: { ...this.pauseState }, paused: this.paused }; }

  async stop(): Promise<void> {
    this.paused = false;
    try { await this.handlers.stop(); } catch (err) { this.log(`operator stop failed: ${(err as Error).message}`); }
    this.onChange();
  }

  async togglePause(): Promise<void> {
    try {
      if (this.paused) { await this.handlers.resume(); this.paused = false; }
      else { await this.handlers.pause(); this.paused = true; }
    } catch (err) { this.log(`operator pause/resume failed: ${(err as Error).message}`); }
    this.onChange();
  }
}
