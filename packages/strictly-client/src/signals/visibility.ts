/**
 * Visibility / focus signal.
 *
 * Tracks tab visibility, window focus and page-hide transitions. A player who
 * is "hidden" for long stretches while their character keeps moving is a
 * corroborating hint for automation — but on its own it proves nothing (mobile
 * tabs, dual monitors, and stream overlays all cause it).
 *
 * @packageDocumentation
 */

import { on, resolveEnv } from "../env.js";
import type { ClientEnv } from "../env.js";
import type { Signal, SignalDraft, SignalOptions } from "./types.js";
import { emitDraft } from "./types.js";

/** Point-in-time visibility state. */
export interface VisibilityState {
  /** `document.visibilityState === "hidden"` (or `document.hidden`). */
  readonly hidden: boolean;
  /** Window is focused (best effort). */
  readonly focused: boolean;
  /** Timestamp when the document became hidden, or `null`. */
  readonly hiddenSince: number | null;
  /** Total accumulated hidden time in milliseconds. */
  readonly hiddenTotalMs: number;
  /** Number of hide transitions observed. */
  readonly hideCount: number;
  /** Number of focus transitions observed. */
  readonly focusEvents: number;
}

/**
 * Observes visibility and focus transitions.
 *
 * Emits `visibility.hidden`, `visibility.visible`, `focus.lost`, `focus.gained`
 * and `page.hide` drafts.
 */
export class VisibilitySignal implements Signal {
  private readonly env: ClientEnv;
  private readonly emit: ((draft: SignalDraft) => void) | undefined;
  private readonly removers: (() => void)[] = [];
  private current: VisibilityState = {
    hidden: false,
    focused: true,
    hiddenSince: null,
    hiddenTotalMs: 0,
    hideCount: 0,
    focusEvents: 0,
  };
  private active = false;

  constructor(options: SignalOptions = {}) {
    this.env = resolveEnv(options);
    this.emit = options.emit;
  }

  get running(): boolean {
    return this.active;
  }

  /** Current visibility state, with the in-progress hidden stretch included. */
  get state(): Readonly<VisibilityState> {
    return this.snapshot();
  }

  start(): void {
    if (this.active) return;
    this.active = true;

    const doc = this.env.document;
    const win = this.env.window;

    this.removers.push(
      on(doc, "visibilitychange", () => {
        const hidden = doc?.hidden === true || doc?.visibilityState === "hidden";
        this.setHidden(hidden, "visibilitychange");
      }),
      on(win, "blur", () => {
        this.current = { ...this.current, focused: false, focusEvents: this.current.focusEvents + 1 };
        emitDraft(this.emit, { code: "focus.lost", severity: "notice" });
      }),
      on(win, "focus", () => {
        this.current = { ...this.current, focused: true, focusEvents: this.current.focusEvents + 1 };
        emitDraft(this.emit, { code: "focus.gained", severity: "info" });
      }),
      on(win, "pagehide", () => {
        emitDraft(this.emit, {
          code: "page.hide",
          severity: "notice",
          detail: { hiddenTotalMs: Math.round(this.snapshot().hiddenTotalMs) },
        });
      }),
    );
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    for (const remove of this.removers.splice(0)) remove();
    this.settle();
  }

  /** Snapshot with the in-progress hidden stretch folded in. */
  snapshot(): VisibilityState {
    if (this.current.hiddenSince === null) return this.current;
    const delta = Math.max(0, this.env.now() - this.current.hiddenSince);
    return { ...this.current, hiddenTotalMs: this.current.hiddenTotalMs + delta };
  }

  /** Fold the current hidden stretch into the total (used on stop). */
  private settle(): void {
    if (this.current.hiddenSince === null) return;
    const now = this.env.now();
    const delta = Math.max(0, now - this.current.hiddenSince);
    this.current = {
      ...this.current,
      hiddenSince: null,
      hiddenTotalMs: this.current.hiddenTotalMs + delta,
    };
  }

  /** Apply a visibility transition and emit the matching draft. */
  private setHidden(hidden: boolean, source: string): void {
    if (hidden === this.current.hidden) return;

    if (hidden) {
      this.current = {
        ...this.current,
        hidden: true,
        hiddenSince: this.env.now(),
        hideCount: this.current.hideCount + 1,
      };
      emitDraft(this.emit, { code: "visibility.hidden", severity: "notice", detail: { source } });
      return;
    }

    const endedAt = this.env.now();
    const hiddenForMs =
      this.current.hiddenSince === null ? 0 : Math.max(0, endedAt - this.current.hiddenSince);
    this.current = {
      ...this.current,
      hidden: false,
      hiddenSince: null,
      hiddenTotalMs: this.current.hiddenTotalMs + hiddenForMs,
    };
    emitDraft(this.emit, {
      code: "visibility.visible",
      severity: "info",
      detail: { hiddenForMs: Math.round(hiddenForMs) },
    });
  }
}
