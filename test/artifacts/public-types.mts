// Compile against the packaged declarations after the build. Never executed.

import {
  AbstractScope,
  computed,
  type Emitter,
  type EventChannel,
  emitter,
  event,
  type Listener,
  type Owned,
  type OwnedScope,
  type Readable,
  type ReadonlyEmitter,
  type ReadonlyEventChannel,
  reactiveList,
  reactiveMap,
  reactiveSet,
  remit,
  type Scope,
  scope,
  scopeMap,
  scopeOne,
  scopeSet,
  watch,
  writable,
} from "embra";
import {
  formatTree,
  inspect,
  type LeakReport,
  type LeakSnapshot,
  type LeakTracker,
  type NodeSnapshot,
  type RecordResult,
  record,
  type ScopeSnapshot,
  spy,
  trackLeaks,
} from "embra/debug";
import { bindAttr, bindValue, cls, type DynamicFragment, each, match, type View, viewScope, when } from "embra/dom";
import { Reactive, useComputedValue, useDerived, useDerivedValue, useValue, useWatch, useWritable } from "embra/react";

// Core lifecycle & reactivity packaged types
const ownedS: OwnedScope = scope();
const borrowedS: Scope = ownedS;
const _ss = scopeSet();
const _sm = scopeMap<string>();
const _so = scopeOne();
void [_ss, _sm, _so, AbstractScope, watch];

// @ts-expect-error Embra scopes do not emit [Symbol.dispose]
ownedS[Symbol.dispose]();
// @ts-expect-error borrowed Scope hides dispose()
borrowedS.dispose();

// Collection views expose only supported operations, including inside forEach.
const map = reactiveMap<string, number>();
const roMap = map.$.get();
const mapCopy: Map<string, number> = new Map(roMap);
map.set("a", 1).replace(mapCopy);
map.forEach((value, key, current) => {
  current.set(key, value);
  // @ts-expect-error The callback receives the reactive map, not a native Map.
  current.getOrInsert(key, value);
});
roMap.forEach((value, key, current) => {
  // @ts-expect-error The readonly callback cannot write to the map.
  current.set(key, value);
});
// @ts-expect-error Native insertions bypass change notifications.
map.getOrInsertComputed("a", () => 1);

const set = reactiveSet<number>();
const roSet = set.$.get();
const setCopy: Set<number> = new Set(roSet);
set.add(1).replace(setCopy);
set.forEach((value, _, current) => {
  current.add(value);
  // @ts-expect-error Native set operations are outside the reactive contract.
  current.union(setCopy);
});
roSet.forEach((value, _, current) => {
  // @ts-expect-error The readonly callback cannot write to the set.
  current.add(value);
});
// @ts-expect-error The readonly view also excludes native set operations.
roSet.intersection(setCopy);

// Core event packaged types & DOM global non-collision
declare const domEvent: Event;
declare const domListener: EventListener;
void [domEvent, domListener];

const pingEv: Owned<EventChannel<void>> = event();
pingEv.emit();
const msgEv: Owned<EventChannel<string>> = event<string>();
const borrowedEv: EventChannel<string> = msgEv;
const roEv: ReadonlyEventChannel<string> = borrowedEv;
const _evListener: Listener<string> = (s) => void s;
const _hasEv: boolean = roEv.has();
void _hasEv;
roEv.on(_evListener, { once: true });
msgEv.emit("ok");
// @ts-expect-error EventChannel does not emit [Symbol.dispose]
msgEv[Symbol.dispose]();
// @ts-expect-error borrowed EventChannel hides dispose()
borrowedEv.dispose();
// @ts-expect-error ReadonlyEventChannel hides emit()
roEv.emit("nope");
// @ts-expect-error ReadonlyEventChannel hides clear()
roEv.clear();
// @ts-expect-error ReadonlyEventChannel cannot be passed to remit()
remit(roEv, () => {});
const { emit: detachedEvEmit } = msgEv;
// @ts-expect-error Detached EventChannel.emit requires receiver
detachedEvEmit("nope");

interface BusEvents {
  ready: void;
  msg: string;
  count: number;
}
const bus: Owned<Emitter<BusEvents>> = emitter<BusEvents>();
const borrowedBus: Emitter<BusEvents> = bus;
const roBus: ReadonlyEmitter<BusEvents> = borrowedBus;
const _hasBus: boolean = roBus.has() && roBus.has("msg");
void _hasBus;
bus.emit("ready");
bus.emit("msg", "hello");
// @ts-expect-error Missing required payload for "msg"
bus.emit("msg");
// @ts-expect-error Emitter does not emit [Symbol.dispose]
bus[Symbol.dispose]();
// @ts-expect-error borrowed Emitter hides dispose()
borrowedBus.dispose();
// @ts-expect-error ReadonlyEmitter hides emit()
roBus.emit("ready");
// @ts-expect-error ReadonlyEmitter cannot be passed to remit()
remit(roBus, () => {});
// @ts-expect-error ReadonlyEmitter is not assignable to ReadonlyEventChannel
const _wrongAssign: ReadonlyEventChannel<any> = roBus;
void _wrongAssign;
const { emit: detachedBusEmit } = bus;
// @ts-expect-error Detached Emitter.emit requires receiver
detachedBusEmit("ready");

roBus.onAny((payload) => {
  if (payload.event === "count") {
    const _n: number = payload.data;
    void _n;
  }
});

// Generic forwarding works cleanly without deferred conditional rest-tuple errors
function _forwardOne<T>(ch: EventChannel<T>, data: T) {
  ch.emit(data);
}
function _forwardBus<E, K extends keyof E>(target: Emitter<E>, key: K, data: E[K]) {
  target.emit(key, data);
}
void [_forwardOne, _forwardBus];

// Remit overloads (single, named, bus-wide, sync and async)
remit(msgEv, (emit, ctx) => {
  if (!ctx.aborted) emit("hi");
  return () => {};
});
remit(bus, "msg", async (emit, ctx) => {
  void ctx.signal.aborted;
  emit("async");
  return scope();
});
remit(bus, (emit, ctx) => {
  if (!ctx.aborted) {
    emit("ready");
    emit("count", 1);
  }
});

// Unified debug packaged types (5 exports)
const _scopeSnap: ScopeSnapshot | null = inspect(ownedS);
const _scopeTree: string = formatTree(ownedS);
const label = writable("title");
const active = writable(true);
const _nodeSnap: NodeSnapshot<string> | null = inspect(label);
const lazy = inspect(computed(() => 42));
// @ts-expect-error Lazy values may not have been evaluated yet.
lazy?.value.toFixed();
if (lazy?.initialized) lazy.value.toFixed();

const list = reactiveList([1]);
const listSnap = inspect(list.$);
// @ts-expect-error Collection snapshots contain a shallow copy.
listSnap?.value.get(0);
if (listSnap?.kind === "list") {
  const _items: number[] = listSnap.value;
}
const mapSnap = inspect(map.$);
if (mapSnap?.kind === "map") {
  const _entries: Map<string, number> = mapSnap.value;
}
const setSnap = inspect(set.$);
if (setSnap?.kind === "set") {
  const _values: Set<number> = setSnap.value;
}
inspect(writable(list))?.value.get(0);

// A collection source can be passed to a consumer through a narrower read interface.
const lookup: Readable<{ get(index: number): number | undefined }> = list.$;
const lookupSnap = inspect(lookup);
if (lookupSnap?.initialized) {
  // @ts-expect-error A list snapshot is an array even if the input exposes only get().
  lookupSnap.value.get(0);
}
const store: Readable<{
  get: (key: string) => number | undefined;
  onChanged(fn: (keys: readonly string[]) => void): () => void;
}> = map.$;
const storeSnap = inspect(store);
if (storeSnap?.initialized) {
  // @ts-expect-error A native Map snapshot has no reactive listener API.
  storeSnap.value.onChanged(() => {});
}
if (storeSnap?.kind === "map") {
  // @ts-expect-error The partial interface does not establish the map's value type.
  const _price: number | undefined = storeSnap.value.get("x");
}
const membership: Readable<{
  has: (value: number) => boolean;
  onChanged(fn: (values: readonly number[]) => void): () => void;
}> = set.$;
const membershipSnap = inspect(membership);
if (membershipSnap?.initialized) {
  // @ts-expect-error A native Set snapshot has no reactive listener API.
  membershipSnap.value.onChanged(() => {});
}
if (membershipSnap?.kind === "set") {
  // @ts-expect-error The partial interface does not establish the set's element type.
  const _members: Set<number> = membershipSnap.value;
}
const iterable: Readable<Iterable<number>> = list.$;
const iterSnap = inspect(iterable);
if (iterSnap?.kind === "list" || iterSnap?.kind === "set") {
  const _items: unknown[] | Set<unknown> = iterSnap.value;
}
// @ts-expect-error Map entries are pairs, not numbers.
iterSnap?.kind === "map";
const unknownSource: Readable<unknown> = map.$;
const unknownSourceSnap = inspect(unknownSource);
if (unknownSourceSnap?.kind === "map") {
  const _map: Map<unknown, unknown> = unknownSourceSnap.value;
}
const observer = inspect<number>();
if (observer?.initialized) {
  // @ts-expect-error A running watch has no computed value.
  observer.value.toFixed();
}
if (observer?.kind === "watch") {
  const _effectValue: undefined = observer.value;
}
if (observer?.kind === "computed" && observer.initialized) observer.value.toFixed();
// @ts-expect-error A collection cannot be the current observer.
observer?.kind === "list";
// @ts-expect-error Subscription callbacks run without tracking.
observer?.kind === "subscribe";
const _nodeTree: string = formatTree(label, "subs");
const _watchStop = watch(() => void label.get());
const _unknownSnap: ScopeSnapshot | NodeSnapshot | null = inspect(_watchStop);
if (_unknownSnap && _unknownSnap.kind === "scope") {
  const _children: readonly ScopeSnapshot[] = _unknownSnap.children;
  void _children;
}
if (_unknownSnap && _unknownSnap.kind === "watch") {
  const _deps: readonly unknown[] = _unknownSnap.deps;
  void _deps;
}
const _tracker: LeakTracker = trackLeaks({ exclude: [ownedS] });
const _active: boolean = _tracker.active;
const _leaks: LeakSnapshot[] = _tracker.leaks();
// @ts-expect-error LeakTracker does not emit [Symbol.dispose]
_tracker[Symbol.dispose]();
const _leakReport: LeakReport<number> = trackLeaks(() => 1, { exclude: [ownedS] });
const _asyncLeakReport: Promise<LeakReport<number>> = trackLeaks(async () => 1);
const _rec: RecordResult<number> = record(() => 1, { filter: label });
const _asyncRec: Promise<RecordResult<string>> = record(async () => "ok");
const _neverRec: RecordResult<never> = record(() => {
  throw new Error("boom");
});
const _stopSpy = spy({ filter: _watchStop });
void [
  _scopeSnap,
  _scopeTree,
  _nodeSnap,
  _nodeTree,
  _active,
  _leaks,
  _leakReport,
  _asyncLeakReport,
  _rec,
  _asyncRec,
  _neverRec,
  _stopSpy,
];

// React packaged types
function _ReactSmoke() {
  const w$ = useWritable(0);
  const d$ = useDerived(w$, (n) => n + 1);
  const v: number = useValue(d$);
  const text$: Readable<string> = useDerived([w$, 2, "px"], (n, scale, unit) => (n * scale).toString() + unit);
  const text: string = useDerivedValue([w$, 2, "px"], (n, scale, unit) => (n * scale).toString() + unit);
  const length: number = useComputedValue(() => text$.get().length, [text$], { sync: false });
  // @ts-expect-error Even signal-only computations declare their React dependencies with [].
  useComputedValue(() => w$.get());
  // @ts-expect-error Options follow the required dependency list.
  useComputedValue(() => w$.get(), { sync: true });
  void [text, length];
  useWatch(() => {
    void w$.get();
  });
  void [v, Reactive];
}
void _ReactSmoke;

// DOM packaged types
const s = viewScope();
declare const optional: { active?: Readable<boolean> };
declare const open: Record<string, Readable<boolean>>;
declare const numeric: Record<number, Readable<boolean>>;
declare const names: Readable<string>[];
declare const maybe: string | Readable<string>;
declare const child: View<HTMLInputElement>;
declare const flag: boolean;
declare function Select<T>(props: { items: T[]; key: (v: T) => string }): View<HTMLSelectElement>;

const input: HTMLInputElement = s.h("input", { setup: (node, scope) => scope.use(bindValue(node, label)) });
let ref: HTMLInputElement;
s.h("input", { setup: (node) => (ref = node) });
const button: HTMLButtonElement = s.h(
  "button",
  {
    className: cls("btn", { active }),
    disabled: active,
    attrs: { title: label },
    style: { color: label },
    on: { click: (e) => e.clientX },
  },
  [label, [input]],
);
const _select: HTMLSelectElement = s.h(Select({ items: [{ id: "1" }], key: (v) => v.id }));
const _nullable: HTMLInputElement | null = s.h(flag && child);
const _staticName: string = cls(["btn", false, { active: true }]);
const _dynamic: Readable<string> = cls("btn", [[label]]);
const _viewSnap = inspect(child);
const _viewTree: string = formatTree(child);
void [_select, _nullable, _staticName, _dynamic, _viewSnap, _viewTree];
bindAttr(button, "class", cls({ active }));
function checkMaybe(value: string | Readable<string>) {
  return value;
}
checkMaybe(cls(maybe));
// @ts-expect-error Open records may be empty
const _fromRecord: Readable<string> = cls(open);
// @ts-expect-error Numeric records may be empty
const _fromNumbers: Readable<string> = cls(numeric);
// @ts-expect-error Array may be empty
const _fromList: Readable<string> = cls(names);
// @ts-expect-error Optional fields do not guarantee a signal
const _fromOptional: Readable<string> = cls(optional);
// @ts-expect-error Conditional signal
const _conditional: Readable<string> = cls(flag && label);
// @ts-expect-error Class switches require a key
cls(active);
// @ts-expect-error Switches must be boolean
cls({ active: label });
const { h: detached } = s;
// @ts-expect-error Receiver is required
detached("div");
// @ts-expect-error Raw views cannot be children
s.h("main", child);
// @ts-expect-error Components must be invoked
s.h(Select);
// @ts-expect-error Wrong property signal
s.h("button", { disabled: label });
// @ts-expect-error Use cls to combine class names
s.h("div", { className: ["btn"] });
// @ts-expect-error Text signals only
s.h("p", writable([input]));
each(
  writable([1]),
  (v) => v,
  // @ts-expect-error Dynamic row roots are unsafe
  (row) => row.h(when(active, () => input)),
);
const _dynamicMarker: DynamicFragment[EmbraTypeSymbols["DYNAMIC_ROOT"]] = true;
void _dynamicMarker;
declare const page: Readable<null | (() => View<HTMLElement>)>;
match(page, (branch, Page) => Page && branch.h(Page()));
declare const state: Readable<{ status: "a"; name: string } | { status: "b"; count: number } | null>;
match(state, "status", { a: (b, v) => b.h("p", v.get().name), b: (b, v) => b.h("p", v.get().count) });
// @ts-expect-error Wrong discriminant
match(state, "missing", {});
declare const recordState: Readable<{ status: "a" | "b"; name: string }>;
match(recordState, "status", { a: (b, v) => b.h("p", v.get().name) });

declare const numericState: Readable<{ key: number; title: string }>;
match(numericState, "key", { NaN: (branch, data) => branch.h("span", data.get().title) });
declare const response: Readable<{ code: 200; ok: string } | { code: 404; err: string } | null>;
match(response, "code", {
  200: (branch, data) => {
    const _ok: string = data.get().ok;
    const _code: 200 = data.get().code;
    // @ts-expect-error err does not exist on 200 branch
    data.get().err;
    return branch.h("span", _ok, _code);
  },
  404: (branch, data) => branch.h("span", data.get().err),
});
declare const singleNumeric: Readable<{ code: 1 | 2; title: string }>;
match(singleNumeric, "code", {
  1: (branch, data) => {
    const _c: 1 = data.get().code;
    return branch.h("span", _c, data.get().title);
  },
});
declare const mixedKey: Readable<{ code: "ok"; a: string } | { code: number; b: number }>;
match(mixedKey, "code", {
  ok: (branch, data) => branch.h("span", data.get().a),
  NaN: (branch, data) => branch.h("span", data.get().b),
});
// @ts-expect-error Removed primitive case table
match(label, { a: () => button });
// @ts-expect-error Use s.h(child) for adoption
s.view(child);
