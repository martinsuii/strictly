/**
 * Tamper / hook signal.
 *
 * Cheap, opt-in checks for the most common monkey-patching tricks:
 *
 * - `Function.prototype.toString` itself replaced (hides every other hook),
 * - native globals (`fetch`, `WebSocket`, ...) replaced with JS implementations,
 * - viewport deltas that suggest an open developer-tools pane.
 *
 * These checks are **trivially bypassable** by anyone who can run code first.
 * They exist to make casual tampering *visible to the server as a hint*, not to
 * prevent it. Never escalate on this evidence alone.
 *
 * @packageDocumentation
 */

import { resolveEnv } from "../env.js";
import type { Signal, SignalDraft, SignalOptions } from "./types.js";
import { emitDraft } from "./types.js";

/** Options for {@link TamperSignal}. */
export interface TamperSignalOptions extends SignalOptions {
  /** Re-run checks on this interval while started. @default 10_000 */
  readonly intervalMs?: number;
  /** Global functions whose `[native code]` identity should be verified. */
  readonly functionNames?: readonly string[];
  /** Report a developer-tools viewport heuristic. @default true */
  readonly checkDevtools?: boolean;
  /** Viewport delta (px) above which devtools are suspected. @default 160 */
  readonly devtoolsThresholdPx?: number;
}

/** Result of one tamper check. */
export interface TamperReport {
  readonly drafts: readonly SignalDraft[];
  /** `true` when no hints were found. */
  readonly clean: boolean;
}

/** One-shot + periodic tamper checks. */
export class TamperSignal implements Signal {
  private readonly options: Required<
    Pick<
      TamperSignalOptions,
      "intervalMs" | "functionNames" | "checkDevtools" | "devtoolsThresholdPx"
    >
  > &
    SignalOptions;
  private timer: ReturnType<typeof setInterval> | null = null;
  private active = false;

  constructor(options: TamperSignalOptions = {}) {
    this.options = {
      intervalMs: Math.max(250, options.intervalMs ?? 10_000),
      functionNames: options.functionNames ?? ["fetch", "WebSocket", "addEventListener"],
      checkDevtools: options.checkDevtools ?? true,
      devtoolsThresholdPx: options.devtoolsThresholdPx ?? 160,
      ...options,
    };
  }

  get running(): boolean {
    return this.active;
  }

  start(): void {
    if (this.active) return;
    this.active = true;

    // First pass immediately, then periodically.
    this.runChecks();

    const globalTimers = globalThis as {
      setInterval?: (callback: () => void, ms: number) => ReturnType<typeof setInterval>;
    };
    if (typeof globalTimers.setInterval === "function") {
      this.timer = globalTimers.setInterval(() => {
        this.runChecks();
      }, this.options.intervalMs);
      (this.timer as { unref?: () => void }).unref?.();
    }
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Run every enabled check once.
   *
   * Pure with respect to the environment: no listeners, no timers.
   */
  check(): TamperReport {
    const drafts: SignalDraft[] = [];

    if (!isNative(Function.prototype.toString)) {
      drafts.push({
        code: "tamper.toString_hooked",
        severity: "warn",
        detail: { target: "Function.prototype.toString" },
      });
    }

    const globals = globalThis as Record<string, unknown>;
    for (const name of this.options.functionNames) {
      const candidate = globals[name];
      if (typeof candidate !== "function") continue;
      if (!isNative(candidate)) {
        drafts.push({
          code: "tamper.native_replaced",
          severity: "warn",
          detail: { target: name },
        });
      }
    }

    if (this.options.checkDevtools) {
      const env = resolveEnv(this.options);
      const win = env.window;
      if (win !== undefined && win !== null) {
        const widthDelta = (win.outerWidth ?? 0) - (win.innerWidth ?? 0);
        const heightDelta = (win.outerHeight ?? 0) - (win.innerHeight ?? 0);
        if (
          widthDelta > this.options.devtoolsThresholdPx ||
          heightDelta > this.options.devtoolsThresholdPx
        ) {
          drafts.push({
            code: "tamper.devtools_hint",
            severity: "info",
            detail: { widthDelta, heightDelta },
          });
        }
      }
    }

    return { drafts, clean: drafts.length === 0 };
  }

  private runChecks(): void {
    let report: TamperReport;
    try {
      report = this.check();
    } catch {
      return;
    }
    for (const draft of report.drafts) emitDraft(this.options.emit, draft);
  }
}

/** `true` when a function reports `[native code]` in its source. */
const isNative = (fn: unknown): boolean => {
  if (typeof fn !== "function") return false;
  try {
    const source = Function.prototype.toString.call(fn);
    return /\{\s*\[native code\]\s*\}/.test(source);
  } catch {
    return false;
  }
};
