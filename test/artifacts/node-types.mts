// Verify that `embra` and `embra/debug` declarations compile without DOM lib types. Never executed.

import { derived, scope, watch, writable } from "embra";
import { createLeakTracker, formatTree, getNodes, inspect, record, trackLeaks } from "embra/debug";

const s = scope();
const a$ = s.use(writable(1));
const b$ = derived(a$, (n) => n * 2);
s.use(
  watch(() => {
    void b$.get();
  }),
);
const _snap1 = inspect(s);
const _snap2 = inspect(b$);
const _tree1: string = formatTree(s);
const _tree2: string = formatTree(b$);
const _nodes = getNodes();
const _tracker = createLeakTracker();
const _report = trackLeaks(() => 1);
const _rec = record(() => 1);
void [_snap1, _snap2, _tree1, _tree2, _nodes, _tracker, _report, _rec];
