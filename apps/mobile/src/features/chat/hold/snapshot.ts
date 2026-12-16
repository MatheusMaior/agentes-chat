import { makeImageFromView } from "@shopify/react-native-skia";
import type { RefObject } from "react";
import type { NativeView } from "./store";

/**
 * A picture of a view as it is drawn now, its very pixels (Skia finds the view by its tag, which a native view's ref
 * gives on both systems).
 */
export const snapshotOf = (ref: RefObject<NativeView | null>) =>
  makeImageFromView(ref as unknown as RefObject<number | null>);
