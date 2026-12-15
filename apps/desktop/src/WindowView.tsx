import { Button, EmptyState } from "@agenteschat/ui";
import { type ComponentType, lazy, Suspense, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import type { WindowName } from "./host/types";

const windows = {
  app: () => import("./layer/AppLayer").then((m) => ({ default: m.AppLayer })),
  notch: () => import("./windows/Notch").then((m) => ({ default: m.Notch })),
  popover: () => import("./windows/Popover").then((m) => ({ default: m.Popover })),
};
const screens = { app: lazy(windows.app), notch: lazy(windows.notch), popover: lazy(windows.popover) };

/** Render an already fetched screen directly. Even a resolved import suspends on React.lazy's
 * first render, delaying a second reveal (the app layer's route) behind the first one. */
export function preloadWindow(name: WindowName) {
  // On failure retry through React.lazy, so the window's error boundary can report it.
  return windows[name]().then(
    (module) => module.default,
    () => undefined,
  );
}

/** One entry, three code-split screens: each web view only parses and executes its own screen. */
export function WindowView({ name, ready }: { name: WindowName; ready?: ComponentType | undefined }) {
  const Screen = ready ?? screens[name];
  useLayoutEffect(() => {
    document.body.dataset.window = name;
  }, [name]);
  return (
    <Suspense fallback={null}>
      <Screen />
    </Suspense>
  );
}

/** A window that broke while drawing (main.tsx's boundary): what happened, and drawn again from the start. */
export function WindowError() {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon="alert"
      actions={
        <Button variant="primary" icon="refresh" onClick={() => window.location.reload()}>
          {t("desktop.common.retry")}
        </Button>
      }
    >
      {t("desktop.common.error")}
    </EmptyState>
  );
}
