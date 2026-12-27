import type { ReactNode } from "react";
import "./fold.css";

/** What a line opens under itself: it grows open and closes back, out of reach while closed. */
export function Fold({ id, open, children }: { id: string; open: boolean; children: ReactNode }) {
  return (
    <div className="fold" id={id} data-open={open || undefined}>
      <div className="fold__clip" inert={!open}>
        {children}
      </div>
    </div>
  );
}
