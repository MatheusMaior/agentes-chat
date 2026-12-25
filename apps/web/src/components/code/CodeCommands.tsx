import { type CodeCommand, type CodeSession, codeKeys, useCodeCommands } from "@agenteschat/client";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { formatDuration } from "@agenteschat/client/lib/work";
import { PixelSpinner, useNow } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useStreams } from "@/realtime/context";
import { conversationName } from "./SessionTabs";
import "./code-commands.css";

/*
 * The overview's Commands (ADR 0215 §4): what the session's agent runs on its computer, as a terminal reads, while it
 * runs. Each command is its prompt line (`$ bun test`), what it printed under it, and how it went: running for how
 * long, how long it took, its exit code. The running ones are the session's live events (`agent.step` with its CLI's
 * line, `agent.tool.output` with what it prints, live from a brain that streams it, else once it ended); the ones before
 * the page opened come from its runs' steps (`GET …/commands`), the start of what each printed. Read only: the agent
 * never types here, and the person's own shell is the Terminal section.
 */

/** One line of the log: a command, running or ended. */
export interface CommandLine {
  id: string;
  command: string;
  threadId: string | null;
  running: boolean;
  failed: boolean;
  output: string;
  /** When it started, by this device's clock (running ones). */
  since?: number;
  ms?: number;
  exit?: number;
  passed?: number;
  failedTests?: number;
}

/** The terminal's own codes (colors, the cursor's moves) never show as text: what it printed reads plain. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape character is what these codes start with
const ESCAPES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const plain = (text: string) =>
  text
    .replace(ESCAPES, "")
    // A progress bar redraws its line with a carriage return: only what it last drew stays.
    .split("\n")
    .map((line) => line.slice(line.lastIndexOf("\r") + 1))
    .join("\n");

export const fromHistory = (c: CodeCommand): CommandLine => ({
  id: c.id,
  command: c.command,
  threadId: c.threadId,
  running: false,
  failed: !c.ok,
  output: c.output ?? "",
  ...(c.ms !== undefined ? { ms: c.ms } : {}),
  ...(c.meta?.exit !== undefined ? { exit: c.meta.exit } : {}),
  ...(c.meta?.passed !== undefined ? { passed: c.meta.passed } : {}),
  ...(c.meta?.failed !== undefined ? { failedTests: c.meta.failed } : {}),
});

/**
 * The session's commands, oldest first: the ones its runs kept, then the ones heard live since the page opened (kept
 * here once their run's live state is gone, until the read of its steps has them). What a command printed live is
 * longer than the start its step keeps: the longer one shows. A run ending reads the steps again.
 */
function useSessionCommands(session: CodeSession, orgId: string): CommandLine[] {
  const history = useCodeCommands(orgId, session.id).data?.commands;
  // Live ones, as one string per change: only a new line, a new piece of output or an end draws again.
  const live = useStreams(
    (s) => {
      const lines: CommandLine[] = [];
      for (const run of Object.values(s.runs)) {
        if (run.channelId !== session.channelId) continue;
        for (const w of run.work ?? []) {
          if (w.kind !== "call" || w.cli?.verb !== "run" || !w.cli.target) continue;
          lines.push({
            id: w.id,
            command: w.cli.target,
            threadId: run.threadId,
            running: w.running,
            failed: w.failed === true,
            output: w.output.map((o) => o.text).join(""),
            ...(w.since !== undefined ? { since: w.since } : {}),
            ...(w.ms !== undefined ? { ms: w.ms } : {}),
            ...(w.cli.meta?.exit !== undefined ? { exit: w.cli.meta.exit } : {}),
            ...(w.cli.meta?.passed !== undefined ? { passed: w.cli.meta.passed } : {}),
            ...(w.cli.meta?.failed !== undefined ? { failedTests: w.cli.meta.failed } : {}),
          });
        }
      }
      return JSON.stringify(lines);
    },
    (a, b) => a === b,
  );
  const heard = useRef(new Map<string, CommandLine>());
  return useMemo(() => {
    for (const line of JSON.parse(live) as CommandLine[]) heard.current.set(line.id, line);
    return mergeCommands(history ?? [], heard.current);
  }, [live, history]);
}

/**
 * The kept commands, then the ones heard live that they don't have yet, in the order heard; a kept one heard live
 * shows the longer of the two outputs (its step keeps only the start). Once kept, a command is no longer held here.
 */
export function mergeCommands(history: readonly CodeCommand[], heard: Map<string, CommandLine>): CommandLine[] {
  const kept = new Map(history.map((c) => [c.id, fromHistory(c)]));
  const out: CommandLine[] = [...kept.values()];
  for (const line of heard.values()) {
    const saved = kept.get(line.id);
    if (!saved) out.push(line);
    else if (line.output.length > saved.output.length) saved.output = line.output;
  }
  for (const id of kept.keys()) heard.delete(id);
  return out;
}

/** A command's state, in words: running for how long, how long it took, its tests, its exit code. */
function stateWords(t: TFunction, line: CommandLine, now: number) {
  if (line.running) return t("codeSessions.commands.running", { time: formatDuration(t, now - (line.since ?? now)) });
  const parts: string[] = [];
  if (line.passed !== undefined) parts.push(t("codeSessions.commands.passed", { count: line.passed }));
  if (line.failedTests) parts.push(t("codeSessions.commands.failedTests", { count: line.failedTests }));
  if (line.failed && line.exit !== undefined) parts.push(t("codeSessions.commands.exit", { code: line.exit }));
  else if (line.failed && parts.length === 0) parts.push(t("codeSessions.commands.failed"));
  if (line.ms !== undefined) parts.push(formatDuration(t, line.ms));
  return parts.join(" · ");
}

/**
 * What the section's header says (`commandsSummary`): the command running now, else how many the session's runs kept.
 * Cheap, for the panel, which is always there: a run of the session ending (gone from the live state) reads the steps
 * again, the section open or folded.
 */
export function useCommandsLine(session: CodeSession, orgId: string): { running: string | null; count: number } {
  const qc = useQueryClient();
  const count = useCodeCommands(orgId, session.id).data?.commands.length ?? 0;
  const running = useStreams((s) => {
    let last: string | null = null;
    for (const run of Object.values(s.runs)) {
      if (run.channelId !== session.channelId) continue;
      for (const w of run.work ?? [])
        if (w.kind === "call" && w.running && w.cli?.verb === "run" && w.cli.target) last = w.cli.target;
    }
    return last;
  });
  const runs = useStreams((s) => Object.values(s.runs).filter((r) => r.channelId === session.channelId).length);
  const before = useRef(runs);
  useEffect(() => {
    if (runs < before.current) void qc.invalidateQueries({ queryKey: codeKeys.commands(orgId, session.id) });
    before.current = runs;
  }, [runs, qc, orgId, session.id]);
  return { running, count };
}

/** The section's body: the session's commands, live (its own subscription: the panel never draws again for them). */
export function CommandsPane({
  session,
  orgId,
  agentName,
}: {
  session: CodeSession;
  orgId: string;
  agentName: string;
}) {
  const lines = useSessionCommands(session, orgId);
  const kept = useCodeCommands(orgId, session.id);
  const { t } = useTranslation();
  // Which conversation ran it, only while the session has more than one open.
  const open = (session.conversations ?? []).filter((c) => !c.closed);
  const names = new Map(open.map((c) => [c.rootId, conversationName(t, c)]));
  const conversationOf = (threadId: string | null) =>
    open.length > 1 && threadId ? (names.get(threadId) ?? null) : null;
  if (lines.length === 0 && !kept.data)
    return kept.isError ? (
      <ErrorState error={kept.error} onRetry={() => void kept.refetch()} />
    ) : (
      <LoadingLine width={240} />
    );
  return <CommandsLog lines={lines} agentName={agentName} conversationOf={conversationOf} />;
}

/** The log, scrolled to its end as new lines come, unless the person scrolled up to read. */
export function CommandsLog({
  lines,
  agentName,
  conversationOf,
}: {
  lines: CommandLine[];
  agentName: string;
  /** A command's conversation by name, when the session has more than one open; null otherwise. */
  conversationOf: (threadId: string | null) => string | null;
}) {
  const { t } = useTranslation();
  const now = useNow(lines.some((l) => l.running) ? 1000 : false);
  const box = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);
  const size = lines.reduce((n, l) => n + l.output.length + 1, 0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new line or more output moves the end
  useLayoutEffect(() => {
    const el = box.current;
    if (el && pinned) el.scrollTop = el.scrollHeight;
  }, [size, lines.length, pinned]);
  if (lines.length === 0)
    return <p className="code-empty">{t("codeSessions.commands.empty", agentGrammar(agentName))}</p>;
  return (
    <div
      ref={box}
      className="code-term code-cmds"
      role="log"
      aria-live="polite"
      aria-label={t("codeSessions.commands.label", agentGrammar(agentName))}
      onScroll={(e) => {
        const el = e.currentTarget;
        setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
      }}
    >
      <ol className="code-cmds__list">
        {lines.map((line) => {
          const words = stateWords(t, line, now);
          const where = conversationOf(line.threadId);
          const output = plain(line.output).replace(/\s+$/, "");
          return (
            <li
              key={line.id}
              className="code-cmds__item"
              data-state={line.running ? "run" : line.failed ? "fail" : "ok"}
            >
              <div className="code-cmds__line">
                <span className="code-cmds__ps" aria-hidden="true">
                  $
                </span>
                <span className="code-cmds__cmd">{line.command}</span>
                <span className="code-cmds__state">
                  {line.running && <PixelSpinner size={14} label={t("codeSessions.commands.runningLabel")} />}
                  {where && (
                    <>
                      <span className="code-cmds__where" title={where}>
                        {where}
                      </span>
                      {words && <span aria-hidden="true">·</span>}
                    </>
                  )}
                  {words && <span>{words}</span>}
                </span>
              </div>
              {output && <pre className="code-cmds__out">{output}</pre>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
