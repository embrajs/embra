import { writable } from "embra";
import {
  Reactive,
  useComputed,
  useComputedValue,
  useDerived,
  useDerivedValue,
  useValue,
  useWatch,
  useWritable,
} from "embra/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

describe("SSR (node environment)", () => {
  it("renders all hooks and <Reactive> cleanly via renderToString", () => {
    const count$ = writable(3);

    function App() {
      const localW$ = useWritable(10);
      const val = useValue(count$);
      const plain = useValue("ok");
      const compVal = useComputedValue(() => count$.value + localW$.value, []);
      const derVal = useDerivedValue([count$, 10], (c, w) => c + w);
      const factor = 2;
      const compNode$ = useComputed(() => count$.value * factor, [factor]);
      const derNode$ = useDerived([count$, 3], (c, factor) => c * factor);
      useWatch(() => undefined);

      return (
        <div>
          {`${val}|${plain}|${compVal}|${derVal}|${useValue(compNode$)}|${useValue(derNode$)}|`}
          <Reactive>{() => count$.value * 10}</Reactive>
        </div>
      );
    }

    const html = renderToString(<App />).replaceAll("<!-- -->", "");
    expect(html).toContain("3|ok|13|13|6|9|30");
  });
});
