import type { LiveRun, Message } from "@agenteschat/client";
import { ApiError, cacheContinued, continuedRunIdOf, keys, useContinuedRun, workingSinceOf } from "@agenteschat/client";
import { activityVerb, toolActivity } from "@agenteschat/client/lib/activity";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import { cutAnswer, workRequester } from "@agenteschat/client/lib/long-work";
import { playSound } from "@agenteschat/client/lib/sounds";
import { PixelStop, Spinner } from "@agenteschat/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { useLive, useLiveStore } from "@/realtime/context";

/** Still working (thinking, writing or running a tool), not stopped yet. */
export const isStoppable = (r: LiveRun) =>
  !r.provisional && (r.status === "thinking" || r.status === "queued" || r.status === "running");

/** What decides who may stop (or continue) a run: its agent and the message that started it. */
type RunOwner = Pick<LiveRun, "agentId" | "channelId" | "threadId"> & { triggerMessageId?: string | null };

/**
 * "Parar" for a run: who may press it (the person whose message started it,
 * the agent's owner, who manages it) and the stop itself. Stopping is immediate (no
 * confirmation): what the agent did stays, and "Continuar" picks it up again.
 */
export function useStopRun() {
  const { org, me } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const live = useLiveStore();
  const dir = useDirectory(org.id);
  const stop = useMutation({
    mutationFn: (runId: string) => api.agents.cancelRun(org.id, runId),
    onMutate: (runId) => live.stopping(runId, me.user.id),
    onError: (err, runId) => {
      // 409 `run_finished`: it ended on its own meanwhile; its message is on the way (or already here).
      if (err instanceof ApiError && err.status === 409) {
        const r = live.get().streams.runs[runId];
        live.dismiss(runId);
        if (r) void qc.invalidateQueries({ queryKey: keys.messages(org.id, r.channelId) });
        return;
      }
      live.unstopping(runId);
    },
  });
  const startedByMe = (r: RunOwner, report?: Message) => {
    const list = qc.getQueryData<Message[]>(keys.messages(org.id, r.channelId)) ?? [];
    if (report && (report.meta?.workEnd || cutAnswer(report.meta))) {
      const replies = report.threadId
        ? qc.getQueryData<Message[]>(keys.thread(org.id, r.channelId, report.threadId))
        : null;
      return workRequester(report, replies ? [...list, ...replies] : list) === me.user.id;
    }
    const root = list.find((m) => m.id === (r.triggerMessageId ?? r.threadId));
    return root?.author.type === "person" && root.author.id === me.user.id;
  };
  const canStop = (r: RunOwner, report?: Message) => {
    const agent = dir.agentById.get(r.agentId);
    // Its owner, or whoever holds the role that answers for it (ADR 0085, addendum of 2026-11-21).
    return (
      managesAgent(agent) ||
      (!!agent && ownsAgentAs(agent, me.user.id, dir.rolesOf(me.user.id))) ||
      startedByMe(r, report)
    );
  };
  return {
    canStop,
    stop: (r: LiveRun) => {
      playSound("stop");
      stop.mutate(r.runId);
    },
  };
}

/**
 * "Continuar" under a stopped answer: a new run of the same agent picks up
 * from where it stopped. The button goes away for everyone once it is
 * continued (`run.continued`, or `meta.canceled.continuedRunId` on reload).
 */
export function useContinueRun(report?: Message) {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const live = useLiveStore();
  const toast = useToast();
  return useMutation({
    mutationFn: (runId: string) => api.agents.continueRun(org.id, runId),
    onSuccess: (out, runId) => {
      live.continued(runId, out.runId);
      if (report) cacheContinued(qc, org.id, report.channelId, report.id, out.runId);
    },
    onError: (err, runId) => {
      // Busy is a temporary conflict. Keep Continue available for when the agent finishes its other answer.
      if (err instanceof ApiError && err.code === "run.not_continuable") {
        live.continued(runId, null);
        if (report) {
          const key = report.threadId
            ? keys.thread(org.id, report.channelId, report.threadId)
            : keys.messages(org.id, report.channelId);
          void qc.invalidateQueries({ queryKey: key });
        }
      }
      toast.show(errorText(t, err), "error");
    },
  });
}

/** This stopped run was already continued (here, by someone else, or before a reload). */
export function useWasContinued(runId: string | null | undefined, message?: Pick<Message, "id" | "meta">) {
  const here = useLive((s) => (runId ? s.continued[runId] : undefined));
  const heard = useContinuedRun(message?.id ?? "");
  return here !== undefined || Boolean(heard) || Boolean(message && continuedRunIdOf(message));
}

/** "rodando código há 2 min", "escrevendo a resposta", "pensando há 1 min". */
export function runContext(t: TFunction, run: LiveRun, now = Date.now()) {
  const ago = (since: number | undefined) => {
    const min = Math.floor((now - (since ?? now)) / 60_000);
    return min < 1 ? t("run.ctx.lessThanMin") : t("run.ctx.minutes", { count: min });
  };
  const call = [...(run.work ?? [])].reverse().find((w) => w.kind === "call" && w.running);
  if (call?.kind === "call") {
    const doing = toolActivity(call.tool, call.connector, call.detail, call);
    return call.code || doing.kind === "runningCode"
      ? t("run.ctx.code", { time: ago(call.since) })
      : t("run.ctx.tool", { doing: activityVerb(t, doing), time: ago(call.since) });
  }
  if (run.status === "running") return t("run.ctx.writing");
  return t("run.ctx.thinking", { time: ago(workingSinceOf(run)) });
}

/**
 * The small "Parar" (a pixel stop square; a danger tint only on hover). A
 * click stops right away; it spins with "Parando…" until the server says so.
 * The chat stops from its composer too; this one sits on a run's row and bar.
 */
export function StopButton({ run, onStop }: { run: LiveRun; onStop: (r: LiveRun) => void; place?: string }) {
  const { t } = useTranslation();
  return (
    <span className="stop-run-wrap">
      <button
        type="button"
        className="stop-run"
        title={t("run.stopHint")}
        aria-label={run.stopping ? t("run.stopping") : t("run.stop")}
        disabled={run.stopping}
        data-stopping={run.stopping || undefined}
        onClick={() => onStop(run)}
      >
        {run.stopping ? <Spinner size={14} /> : <PixelStop size={12} />}
      </button>
      {run.stopping && (
        <span className="stop-run__label small muted" aria-hidden="true">
          {t("run.stopping")}
        </span>
      )}
    </span>
  );
}
