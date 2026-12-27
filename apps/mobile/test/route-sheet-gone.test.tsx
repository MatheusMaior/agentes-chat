import { expect, test } from "bun:test";
import { join } from "node:path";
import "./render";

const { routeSheetListeners } = await import("../src/ui/Sheet");
// TrueSheet's own router, which its package doesn't export.
const { getTrueSheetStateForAction } = await import(
  join(
    import.meta.dir,
    "../node_modules/@lodev09/react-native-true-sheet/lib/module/navigation/createTrueSheetRouter.js",
  )
);

interface Route {
  key: string;
  name: string;
  closing?: boolean;
}

test("a screen pushed while a sheet goes down by hand stays once that sheet is gone", () => {
  let state = {
    key: "sheets",
    index: 1,
    routes: [
      { key: "main", name: "(main)" },
      { key: "a", name: "new" },
    ] as Route[],
  };
  const act = (action: object) => {
    state = getTrueSheetStateForAction(state, action);
  };
  const navigation = { getState: () => state, goBack: () => act({ type: "GO_BACK" }) };
  const { sheetWillDismiss } = routeSheetListeners({ navigation, route: { key: "a" } });
  sheetWillDismiss();
  state = { ...state, index: 2, routes: [...state.routes, { key: "b", name: "call/[callId]" }] };
  // Said again, as of a sheet the app closed: the one that came since isn't closed for it.
  sheetWillDismiss();
  act({ type: "REMOVE", source: "a" });
  expect(state.routes.map((r) => r.key)).toEqual(["main", "b"]);
  expect(state.routes[1]?.closing).toBeUndefined();
});
