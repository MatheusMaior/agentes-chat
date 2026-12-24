import type { WidgetBoardMode } from "@agenteschat/ui/widgets/look";
import { useState, useSyncExternalStore } from "react";

/** Remember only the widgets this reader wants in color. Home and the dashboard share the widget id. */
export function widgetModeKey(userId: string, orgId: string, widgetId: string, server = ""): string {
  return JSON.stringify([server, userId, orgId, widgetId]);
}

/** Local to this device. A viewer can change this without writing to the shared dashboard or its widgets. */
export function createWidgetModes(read: () => string | null, write: (value: string) => void) {
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  let last: string | null | undefined;
  let colorful = new Set<string>();
  function current() {
    const stored = read();
    if (stored !== last) {
      last = stored;
      try {
        const keys: unknown = JSON.parse(stored ?? "[]");
        colorful = new Set(Array.isArray(keys) ? keys.filter((key) => typeof key === "string") : []);
      } catch {
        colorful = new Set();
      }
    }
    return colorful;
  }
  const get = (key: string): WidgetBoardMode => (current().has(key) ? "colorful" : "clean");
  function set(key: string, mode: WidgetBoardMode) {
    if (get(key) === mode) return;
    if (mode === "colorful") colorful.add(key);
    else colorful.delete(key);
    write(JSON.stringify([...colorful]));
    // If the device couldn't persist the choice, keep it in memory for this session.
    last = read();
    for (const listener of listeners) listener();
  }
  return {
    get,
    set,
    useMode(key: string) {
      const mode = useSyncExternalStore(subscribe, () => get(key));
      return { mode, setMode: (value: WidgetBoardMode) => set(key, value) };
    },
  };
}

/** In the editor, a local choice is a draft too. Save it only after any shared changes succeeded. */
export function useWidgetModeDraft(preference: { mode: WidgetBoardMode; setMode: (value: WidgetBoardMode) => void }) {
  const [initial] = useState(preference.mode);
  const [mode, setMode] = useState(initial);
  const dirty = initial !== mode;
  return {
    mode,
    setMode,
    dirty,
    save() {
      if (dirty) preference.setMode(mode);
    },
  };
}
