import { Button, MorphRoom } from "@agenteschat/ui";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { STORAGE_KEYS, sessionStore } from "@/lib/storage";

/** A notice the person closed: gone from this tab. `id` says which, so another one still shows. */
export function useNoticeClosed(id: string) {
  const key = `${STORAGE_KEYS.noticeClosed}.${id}`;
  const [closed, setClosed] = useState<string | null>(null);
  return {
    closed: closed === key || sessionStore.get(key) !== null,
    close: () => {
      sessionStore.set(key, "1");
      setClosed(key);
    },
  };
}

/**
 * The notices on top of the work area, `children` in order of urgency: the first shows, and "+2 more" opens the rest.
 * Each notice decides by itself whether it has anything to say, so the rows drawn are what is counted.
 */
export function NoticeStack({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const list = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(0);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const count = () => setMore(Math.max(0, el.querySelectorAll(".outage").length - 1));
    count();
    const watch = new MutationObserver(count);
    watch.observe(el, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  const folded = more > 0 && !open;
  return (
    <MorphRoom pace="panel" className="shell__notices">
      <div className="shell__notices-stack" data-folded={folded || undefined}>
        <div ref={list} className="shell__notices-list">
          {children}
        </div>
        {more > 0 && (
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t("shell.fewerNotices") : t("shell.moreNotices", { count: more })}
          </Button>
        )}
      </div>
    </MorphRoom>
  );
}
