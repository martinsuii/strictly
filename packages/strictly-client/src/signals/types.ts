/**
 * Shared types for client signals.
 *
 * A signal observes the local environment and produces {@link SignalDraft}s.
 * Drafts are *hints*: they are batched by the reporter, stamped
 * `trust: "untrusted"`, and sent to the server, where they may only corroborate
 * authoritative evidence.
 *
 * @packageDocumentation
 */

import type { DocumentLike, WindowLike } from "../env.js";

/** Severity hint for the server; never a verdict. */
export type SignalSeverity = "info" | "notice" | "warn";

/** A signal observation, not yet sequenced or stamped. */
export interface SignalDraft {
  /** Stable code, e.g. `"input.synthetic"`. */
  readonly code: string;
  /** Structured evidence. */
  readonly detail?: Readonly<Record<string, unknown>>;
  /** Severity hint. */
  readonly severity?: SignalSeverity;
}

/** Common options accepted by every signal. */
export interface SignalOptions {
  /** Window to observe; defaults to the global when present. */
  readonly window?: WindowLike | null;
  /** Document to observe; defaults to `window.document`. */
  readonly document?: DocumentLike | null;
  /** Monotonic clock injection (tests). */
  readonly now?: () => number;
  /** Called for every draft the signal produces. */
  readonly emit?: (draft: SignalDraft) => void;
}

/** A signal that can be started and stopped. */
export interface Signal {
  /** Begin observing. Idempotent. */
  start(): void;
  /** Stop observing and release listeners. Idempotent. */
  stop(): void;
  /** `true` while observing. */
  readonly running: boolean;
}

/** Helper: emit a draft, swallowing listener errors. */
export const emitDraft = (
  emit: ((draft: SignalDraft) => void) | undefined,
  draft: SignalDraft,
): void => {
  try {
    emit?.(draft);
  } catch {
    // Telemetry must never break the host.
  }
};
