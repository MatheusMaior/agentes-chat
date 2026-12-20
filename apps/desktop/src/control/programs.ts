import type { AppProgram, AppProgramInfo } from "@agenteschat/adapters/runner-control";
import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { useHost, useStore } from "../app";
import { listNames } from "../ui/time";
import { pairedHomes } from "./store";

/** The optional setup, in display order. More coding programs are available in Folders and tools. */
export const SETUP_PROGRAMS: AppProgram[] = ["tools", "browser", "claude", "codex", "desktop"];
export const canInstall = (row: AppProgramInfo) => row.state !== "ready" && row.state !== "manual";

const COMMANDS = { git: "Git", rg: "ripgrep", python3: "Python 3", node: "Node.js" };
export function programName(t: TFunction, id: AppProgram) {
  if (id === "desktop" || id === "tools") return t(`desktop.programs.${id}`);
  return t(`desktop.tools.${id}Name`);
}
export function programDetail(locale: string, row: AppProgramInfo) {
  if (row.id === "tools")
    return listNames(row.missing?.length ? row.missing.map((name) => COMMANDS[name]) : Object.values(COMMANDS), locale);
  if (row.id === "desktop") return "TigerVNC (Xvnc) + XFCE";
  if (row.id === "browser") return row.state === "manual" ? "Google Chrome" : "Chrome for Testing";
  if (row.id === "claude" && row.needsGitBash) return "Git Bash (MinGit)";
  return "";
}

/** One prompt for Linux packages. Each other choice gets its own result, even if the one before failed. */
export function batches(rows: AppProgramInfo[]): AppProgram[][] {
  const apt = rows.filter((p) => p.state === "apt").map((p) => p.id);
  return [...(apt.length ? [apt] : []), ...rows.filter((p) => canInstall(p) && p.state !== "apt").map((p) => [p.id])];
}

/** Nothing about installing a program changes any workspace's permissions. */
export function usePrograms() {
  const host = useHost();
  const store = useStore();
  const [rows, setRows] = useState<AppProgramInfo[] | null>(null);
  const [checking, setChecking] = useState(true);
  const [pending, setPending] = useState<AppProgram[]>([]);
  const [failed, setFailed] = useState<AppProgram[]>([]);
  const current = useRef(0);
  const working = useRef(false);

  const refreshHomes = async () => {
    const homes = pairedHomes(store.getSnapshot());
    await Promise.allSettled(homes.map((h) => store.request(h.homeId, { type: "executors.check" })));
    await Promise.allSettled(homes.map((h) => store.refresh(h.homeId)));
  };

  const check = useCallback(async () => {
    if (working.current) return;
    const seq = ++current.current;
    setChecking(true);
    const found = await host.appPrograms([]).catch(() => null);
    if (seq !== current.current) return;
    setRows(found);
    setFailed([]);
    setChecking(false);
  }, [host]);

  useEffect(() => {
    void check();
    return () => {
      current.current++;
    };
  }, [check]);

  const install = async (chosen: AppProgramInfo[]) => {
    if (working.current || checking) return false;
    const seq = ++current.current;
    working.current = true;
    const previous = failed.filter((id) => !chosen.some((row) => row.id === id));
    const failures: AppProgram[] = [];
    setFailed(previous);
    try {
      for (const group of batches(chosen)) {
        if (seq !== current.current) return false;
        setPending(group);
        const result = await host.appPrograms(group).catch(() => []);
        if (seq !== current.current) return false;
        setRows((before) => before?.map((p) => result.find((r) => r.id === p.id) ?? p) ?? null);
        for (const id of group) if (!result.some((r) => r.id === id && r.state === "ready")) failures.push(id);
        setFailed([...previous, ...failures]);
      }
      // The user may have several workspaces open, or have none on a fresh install.
      await refreshHomes();
      return seq === current.current && !failures.length;
    } finally {
      working.current = false;
      if (seq === current.current) setPending([]);
    }
  };

  return { rows, checking, check, refreshHomes, failed, install, pending, busy: pending.length > 0 };
}
