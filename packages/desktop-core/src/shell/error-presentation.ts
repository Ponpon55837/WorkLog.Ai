import type { LaunchMode } from "./launch-mode.js";
import type { ShellFailure } from "./recent-errors.js";

export interface ErrorSurface {
  openRepairWindow(): void;
  setTrayAttention(code: string | null): void;
  notify(failure: ShellFailure): void;
}

export class ErrorPresenter {
  private readonly mode: LaunchMode;
  private readonly surface: ErrorSurface;
  private readonly notified = new Set<string>();

  constructor(mode: LaunchMode, surface: ErrorSurface) {
    this.mode = mode;
    this.surface = surface;
  }

  present(failure: ShellFailure): void {
    const { code } = failure;
    if (this.mode === "interactive") {
      this.surface.setTrayAttention(code);
      this.surface.openRepairWindow();
      return;
    }
    this.surface.setTrayAttention(code);
    if (this.notified.has(code)) return;
    this.notified.add(code);
    this.surface.notify(failure);
  }

  clear(): void {
    this.notified.clear();
    this.surface.setTrayAttention(null);
  }
}
