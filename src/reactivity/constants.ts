export { CONTRACT_SYMBOL, CONTRACT_VERSION } from "../base/global";

export enum NodeFlags {
  None = 0,

  // Keep frequent flags and their combined masks in low bits.
  Disposed = 1 << 0,
  KindComputedNode = 1 << 1,
  KindSubscriberNode = 1 << 2,
  Running = 1 << 3,
  Dirty = 1 << 4, // A computed input changed. Older v1 copies also set this on writable nodes.
  QueueModeAsync = 1 << 5,
  Pending = 1 << 6, // A Computed needs validation.
  QueuedSyncSource = 1 << 7,

  // Unvisited links are removed after each collection, so one alternating bit is sufficient.
  QueuedDisconnect = 1 << 8,
  TrackPhase = 1 << 9,
  DepsStatic = 1 << 10,
  QueuedAsyncSource = 1 << 11,
  Connected = 1 << 12, // An observer's upstream links are attached.
  Initialized = 1 << 13,
  LegacyWatchSingleWrite = 1 << 14, // Reserved for writable nodes from earlier v1 copies.
  KindEphemeral = 1 << 15,
  /** Development-only marker suppressing registry entry and spy events for internal backing nodes. */
  Internal = 1 << 16,
}

export enum LinkFlags {
  None = 0,
  Published = 1 << 0, // A Watch input has a single unconsumed change.
  PublishedMulti = 1 << 1, // A Watch input has multiple unconsumed changes.
  TrackPhase = NodeFlags.TrackPhase,
}
