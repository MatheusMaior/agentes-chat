import { type ApiClient, ApiProvider, keys, type WidgetDetail, type WidgetUpdate } from "@agenteschat/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { WidgetScreen } from "@/features/dashboards/WidgetScreen";
import {
  PREVIEW_AGENT,
  PREVIEW_AGENT_ROW,
  PREVIEW_CATALOG,
  PREVIEW_ME,
  PREVIEW_ME_ROW,
  PREVIEW_MEMBER,
  PREVIEW_OTHER_MEMBER,
  PREVIEW_ROLES,
} from "@/features/preview/approval-states";
import { useTour } from "@/features/preview/tour";
import { SheetHostProvider } from "@/features/shared/SheetHost";
import { useOrgId } from "@/providers/org";

/** The stand-in widget, on a stand-in board. */
const WIDGET_ID = "preview-widget";
/** How long its one step stays in view; `?ms=` holds it longer where pictures come slowly (the iOS 26 runner's). */
const STEP_MS = 6000;

/** Today at this hour on the phone's clock, `days` from now. */
function at(hour: number, days = 0): string {
  const when = new Date();
  when.setDate(when.getDate() + days);
  when.setHours(hour, 0, 0, 0);
  return when.toISOString();
}

/** The last days' updates, newest first: enough rows that the page runs under the field at its foot. */
const HISTORY: WidgetUpdate[] = [0, 1, 2, 3, 4, 5, 6, 7].map((day) => ({
  id: `preview-update-${day}`,
  at: at(8, -day),
  status: "ok",
  summary: day === 0 ? "Vendas subiram 12% sobre outubro." : "Vendas do dia somadas ao mês.",
  alert: null,
  failureCode: null,
  change: null,
  costUsd: null,
}));

/** A month's sales as a number, kept by the agent each morning; the reader may ask it for a change. */
const WIDGET: WidgetDetail = {
  id: WIDGET_ID,
  dashboardId: "preview-board",
  agentId: PREVIEW_AGENT,
  title: "Vendas de novembro",
  prompt: "Some as vendas de novembro e compare com outubro.",
  format: "kpi",
  kind: "kpi",
  spec: {
    kind: "kpi",
    value: 128400,
    prefix: "R$ ",
    delta: { text: "+12% sobre outubro", up: true },
    note: "Puxadas pelo plano anual",
    spark: [82, 90, 88, 97, 104, 111, 118, 128],
  },
  sources: [],
  layout: { position: 0, w: 4, h: 2 },
  schedule: "day",
  alert: { enabled: false, condition: "" },
  status: "ok",
  failure: null,
  wait: null,
  refreshedAt: at(8),
  nextRunAt: at(8, 1),
  routineId: null,
  sourceMessageId: null,
  createdBy: { kind: "person", id: PREVIEW_ME },
  draft: false,
  lastCostUsd: null,
  createdAt: at(8, -20),
  updatedAt: at(8),
  dashboard: { id: "preview-board", kind: "board", title: "Vendas" },
  canEdit: true,
  step: null,
  history: HISTORY,
};

/** The chart, two score layouts and a speaking agent. The timing run keeps its original fixture. */
function example(sample?: string): WidgetDetail {
  if (sample === "sales") return { ...WIDGET, look: { ground: "plum", voice: "display", texture: "plain" } };
  if (sample === "score" || sample === "totals") {
    const totals = sample === "totals";
    return {
      ...WIDGET,
      title: "Atendimento",
      prompt: "Mostre quantos chamados estão abertos e quantos já foram resolvidos.",
      dashboard: { ...WIDGET.dashboard, title: "Suporte" },
      format: "stats",
      kind: "stats",
      spec: {
        kind: "stats",
        items: [
          { label: "Resolvidos", value: totals ? 1280 : 28 },
          { label: "Abertos", value: totals ? 12 : 4 },
        ],
        note: "Cuidei dos últimos quatro.",
      },
      look: { ground: "lime", voice: "mono", texture: "plain", layout: "score" },
      history: [],
    };
  }
  if (sample === "digits") {
    return {
      ...WIDGET,
      title: "Cadastros hoje",
      prompt: "Compare os cadastros de hoje com os de ontem.",
      spec: { kind: "kpi", value: 128, delta: { text: "+12%", up: true }, note: "Melhor dia do mês!" },
      look: { ground: "sun", voice: "mono", texture: "plain", layout: "score" },
      history: [],
    };
  }
  if (sample !== "launch") return WIDGET;
  return {
    ...WIDGET,
    title: "Acme 2.0",
    prompt: "Conte os dias para o lançamento.",
    dashboard: { ...WIDGET.dashboard, title: "Lançamento" },
    format: "custom",
    kind: "custom",
    schedule: "manual",
    nextRunAt: null,
    spec: {
      kind: "custom",
      parts: [
        { type: "countdown", to: at(18, 2), done: "Já estamos no ar!" },
        { type: "caption", text: "Lançamento às 18h" },
      ],
      note: "Os convites já foram enviados.",
      buttons: [{ label: "Abrir plano", primary: true, action: { open: "https://example.com/plan" } }],
    },
    look: { ground: "night", voice: "display", texture: "dots" },
    history: [],
  };
}

/**
 * Measuring builds only: a widget's own screen (`WidgetScreen`, as its board pushes it) over a stand-in widget, with
 * "Ask Ada for a change" at its foot, the page running under it. Nothing reaches the server: the screen has a cache of
 * its own with the widget in it, and an API that never answers.
 */
export default function PreviewKitWidget() {
  const { ms, sample } = useLocalSearchParams<{ ms?: string; sample?: string }>();
  const orgId = useOrgId();
  const [cache] = useState(() => previewCache(orgId, example(sample)));
  const [api] = useState(silentApi);
  useEffect(() => () => cache.clear(), [cache]);
  useTour([
    { name: "widget-rest", ms: Number(ms) > 0 ? Number(ms) : STEP_MS },
    { name: "done", ms: 0 },
  ]);
  return (
    <QueryClientProvider client={cache}>
      <ApiProvider client={api}>
        <SheetHostProvider>
          <WidgetScreen id={WIDGET_ID} />
        </SheetHostProvider>
      </ApiProvider>
    </QueryClientProvider>
  );
}

/** The screen's own cache: the widget and who the stand-ins are, never read again from the server. */
function previewCache(orgId: string, widget: WidgetDetail): QueryClient {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false } },
  });
  cache.setQueryData(keys.widget(orgId, WIDGET_ID), widget);
  cache.setQueryData(keys.me, PREVIEW_ME_ROW);
  cache.setQueryData(keys.agents(orgId), [PREVIEW_AGENT_ROW]);
  cache.setQueryData(keys.formerAgents(orgId), []);
  cache.setQueryData(keys.members(orgId), [PREVIEW_MEMBER, PREVIEW_OTHER_MEMBER]);
  cache.setQueryData(keys.roles(orgId), PREVIEW_ROLES);
  cache.setQueryData(keys.machines(orgId), []);
  cache.setQueryData(keys.catalog, PREVIEW_CATALOG);
  return cache;
}

/** An API whose every call waits for good: what the cache doesn't hold stays as it is while loading. */
function silentApi(): ApiClient {
  const waits = () => new Promise<never>(() => {});
  const call: unknown = new Proxy(waits, {
    // Not a promise itself (`then`), nor a value to print: any other name is another call.
    get: (_target, key) => (typeof key === "symbol" || key === "then" ? undefined : call),
    apply: waits,
  });
  return call as ApiClient;
}
