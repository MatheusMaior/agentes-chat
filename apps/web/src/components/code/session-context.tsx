import { createContext, type ReactNode, Suspense, useCallback, useContext, useState } from "react";
import { lazyDialog } from "@/lib/lazy-dialog";

export interface OpenCodingSession {
  id: string;
  /** Straight to what changed. */
  review?: boolean;
  /** Straight to this step (its position). */
  at?: number;
  /** The conversation takes no more messages here: to look at only. */
  readOnly?: boolean;
  /** The conversation it was started from. */
  onThread?: (() => void) | undefined;
}

const Context = createContext<(session: OpenCodingSession) => void>(() => {});
/** Opens a coding session over whatever page is up: from its card, from its name in a message, from its thread. */
export const useOpenCodingSession = () => useContext(Context);

const LazyPanel = lazyDialog(() => import("./CodingPanel").then((m) => m.CodingPanel));

/** One session panel for the workspace: it stays while the conversation behind it moves on. */
export function CodingPanelProvider({ children }: { children: ReactNode }) {
  const [opened, setOpened] = useState<(OpenCodingSession & { press: number }) | null>(null);
  const open = useCallback(
    (session: OpenCodingSession) => setOpened((prev) => ({ ...session, press: (prev?.press ?? 0) + 1 })),
    [],
  );
  const close = useCallback(() => setOpened(null), []);
  const at = useCallback((position: number) => setOpened((o) => o && { ...o, at: position, press: o.press + 1 }), []);
  return (
    <Context.Provider value={open}>
      {children}
      {opened && (
        <Suspense fallback={null}>
          <LazyPanel key={opened.id} opened={opened} onAt={at} onClose={close} />
        </Suspense>
      )}
    </Context.Provider>
  );
}
