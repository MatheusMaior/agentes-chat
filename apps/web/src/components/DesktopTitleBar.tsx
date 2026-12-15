import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { Button } from "@agenteschat/ui";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { desktopPlatform } from "@/lib/desktop";
import { useNavDrawer } from "./NavDrawer";
import { useOrg } from "./org-context";
import { WorkspaceSky } from "./Sky";
import { useSidebarCollapsed } from "./sidebar-state";

/**
 * The desktop app's title bar (ADR 0036): room for a Mac's own buttons, the sidebar toggle, back and forward, and
 * nothing else. ⌘K and Agora stay in the sidebar, as on the web (only its collapse goes, desktop.css), so nothing sits
 * at the bar's right end, where the site draws Windows' minimize, maximize and close (`DesktopWindowButtons`, ADR 0306)
 * and Linux keeps the system's title bar. Anywhere that isn't a button drags the window (`data-tauri-drag-region`), and
 * a double click maximizes it. In the workspace only; elsewhere `DesktopDragStrip` keeps the top draggable.
 */
export function DesktopTitleBar() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const router = useRouter();
  const [collapsed, toggleSidebar] = useSidebarCollapsed();
  // A window narrow enough for the drawer (the app's minimum is under it): the same button opens and closes it.
  const drawer = useNavDrawer();
  const inDrawer = !!drawer?.compact;
  const shown = inDrawer ? drawer.open : !collapsed;
  const navLabel = inDrawer
    ? t(drawer.open ? "shell.closeNav" : "shell.openNav")
    : t(collapsed ? "shell.expandNav" : "shell.collapseNav");
  // The keys that go back and forward: Alt+← and Alt+→ on Windows (WebView2's own, as in its browser), ⌘[ and ⌘]
  // elsewhere (below).
  const windows = desktopPlatform() === "windows";
  const backKeys = windows ? "Alt+←" : "⌘[";
  const forwardKeys = windows ? "Alt+→" : "⌘]";

  // ⌘[ and ⌘], as in every Mac app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
      if (e.key === "[") router.history.back();
      else if (e.key === "]") router.history.forward();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  return (
    <header className="titlebar" data-tauri-drag-region="deep" data-layout={isPersonal(org) ? undefined : "column"}>
      {/* Over the sidebar, the workspace's sky goes on up behind the window's buttons (one sky with its header). */}
      <WorkspaceSky part="bar" rail={collapsed} />
      <nav className="titlebar__nav">
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="sidebar"
          data-sidebar-toggle=""
          aria-label={navLabel}
          title={navLabel}
          aria-expanded={shown}
          onClick={inDrawer ? drawer.toggle : toggleSidebar}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="chevronLeft"
          aria-label={t("shell.titleBar.back")}
          title={`${t("shell.titleBar.back")} (${backKeys})`}
          onClick={() => router.history.back()}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="chevronRight"
          aria-label={t("shell.titleBar.forward")}
          title={`${t("shell.titleBar.forward")} (${forwardKeys})`}
          onClick={() => router.history.forward()}
        />
      </nav>
    </header>
  );
}
