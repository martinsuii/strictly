/**
 * Hidden-entity filtering for official clients.
 *
 * `strictly-mirage` adds decoy entities to outbound world state with
 * `hidden: true`. The official client **must** exclude them from rendering,
 * collision, aim assist, audio and UI. A client that renders them turns a
 * canary into a false positive.
 *
 * @packageDocumentation
 */

/** Minimal shape needed to decide whether an entity should be visible. */
export interface HidableEntity {
  /** Authoritative flag; anything `true` must not be rendered or targeted. */
  readonly hidden?: boolean;
}

/**
 * Drop every entity flagged `hidden: true`.
 *
 * Preserves input order and returns the original objects (no cloning).
 *
 * @example
 * ```ts
 * const visible = filterHiddenEntities(world.entities);
 * render(visible);
 * ```
 */
export const filterHiddenEntities = <T>(entities: readonly T[]): T[] =>
  entities.filter((entity) => (entity as HidableEntity | null) !== null && (entity as HidableEntity).hidden !== true);

/** `true` when an entity is safe for the official client to show. */
export const isVisibleEntity = (entity: HidableEntity): boolean => entity.hidden !== true;
