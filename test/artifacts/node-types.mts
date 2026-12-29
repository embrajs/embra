// Verify that `embra` and `embra/debug` declarations compile without DOM lib types. Never executed.

import { derived, emitter, event, remit, scope, watch, writable } from "embra";
import { formatTree, inspect, record, spy, trackLeaks } from "embra/debug";

const s = scope();
const a$ = s.use(writable(1));
const b$ = derived(a$, (n) => n * 2);
s.use(
  watch(() => {
    void b$.get();
  }),
);
const ev = s.use(event<string>());
const bus = s.use(emitter<{ ready: void; msg: string }>());
s.use(ev.on((v) => void v, { once: true }));
s.use(bus.on("msg", (v) => void v));
s.use(bus.onAny((p) => void p.event));
void [ev.has(), bus.has(), bus.has("msg")];
s.use(
  remit(ev, async (emit, ctx) => {
    if (!ctx.aborted) emit("hi");
    void ctx.signal.aborted;
  }),
);
s.use(remit(bus, "msg", (emit) => void emit("ok")));
s.use(remit(bus, (emit) => void emit("ready")));
const _snap1 = inspect(s);
const _snap2 = inspect(b$);
const _tree1: string = formatTree(s);
const _tree2: string = formatTree(b$);
const _tracker = trackLeaks({ exclude: [s] });
const _report = trackLeaks(() => 1);
const _asyncReport = trackLeaks(async () => 1);
const _rec = record(() => 1, { filter: a$ });
const _stopSpy = spy({ filter: b$ });
void [_snap1, _snap2, _tree1, _tree2, _tracker, _report, _asyncReport, _rec, _stopSpy];
