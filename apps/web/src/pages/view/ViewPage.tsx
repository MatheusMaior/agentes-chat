import { type ApiClient, ApiError } from "@agenteschat/client";
import { upcomingAt } from "@agenteschat/client/lib/format";
import {
  type SurfaceView,
  type ViewApi,
  type ViewEnd,
  viewApiOf,
  viewEnd,
  viewSlug,
} from "@agenteschat/client/lib/surface-view";
import { Button } from "@agenteschat/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { OpenAgentesButton } from "@/components/AuthLayout";
import { type LocaleCode, setLocale } from "@/i18n";
import { viewLinkToken } from "@/lib/view-link";
// In this page's chunk, not one of its own: a chunk that reaches only part of a shared chunk splits it and grows the
// app's first load. noVNC still loads apart, when a screen first shows (`ScreenView`).
import { ApprovalView } from "./ApprovalView";
import { ConnectView } from "./ConnectView";
import { PlanView } from "./PlanView";
import { Said } from "./Said";
import { ScreenView } from "./ScreenView";
import { SecretView } from "./SecretView";
import { BoardView, TaskView } from "./TaskViews";
import "./view.css";

/** The app's own connect-AI flow, which the app's dialog loads apart too: out of the page's first chunk. */
const ConnectAiView = lazy(() => import("./ConnectAiView").then((m) => ({ default: m.ConnectAiView })));

/**
 * The tab's own storage: it lasts as long as the chat app's browser keeps the page, and no other tab reads it. Holds
 * `<session>.<token>`: the session, and the link it came from.
 */
const KEPT = "agentes.view";
const kept = () => {
  try {
    const [session, token] = window.sessionStorage.getItem(KEPT)?.split(".") ?? [];
    return session ? { session, token: token ?? null } : null;
  } catch {
    return null;
  }
};
const keep = (session: string, token: string) => {
  try {
    window.sessionStorage.setItem(KEPT, `${session}.${token}`);
  } catch {
    // A browser with no storage trades the link again on a reload.
  }
};

type Opened = { session: string; view: SurfaceView; token: string | null };

/**
 * The page's session: the one this tab already holds for the same link while it stands (a reload, back, or the link
 * tapped again in the tab that opened it), or else the link's token traded for a new one, which works again and again
 * while the link lasts (another tab, another phone).
 */
async function openPage(views: ApiClient["views"], token: string | null): Promise<Opened> {
  const held = kept();
  if (held && (!token || held.token === token)) {
    // Only a session that ended trades the link again: any other failure (no network) is said as it is.
    const view = await views.me(held.session).catch((error: unknown) => {
      if (!token || !(error instanceof ApiError && error.code === "view.gone")) throw error;
      return null;
    });
    if (view) return { session: held.session, view, token: held.token };
  }
  if (!token) throw new ApiError(404, "view.gone", "");
  const opened = await views.open(token);
  keep(opened.session, token);
  return { ...opened, token };
}

/**
 * The `/v/<kind>` route's page (and the old `/v`'s, which goes on to its kind's path), its task from the address, and
 * `paid` when the billing service sent the person back.
 */
export function ViewRoutePage() {
  const { task, paid } = useSearch({ strict: false }) as { task?: string; paid?: boolean };
  const { kind } = useParams({ strict: false }) as { kind?: string };
  return <ViewPage task={task} paid={paid} slug={kind ?? null} />;
}

/**
 * A page of ours opened from a link in the outside chat (ADR 0187 §12), in the chat app's own browser: one view, a
 * slim bar that says whose it is and until when it works, and nothing that leads anywhere else. No sign-in: the
 * link's token, after the `#` (`viewLinkToken`), is traded for the session this tab keeps. The token stays in the
 * address, and the path names the view (`/v/board`): an older `/v` link goes on to it, keeping what follows the `#`.
 */
export function ViewPage({ task, paid = false, slug }: { task?: string; paid?: boolean; slug: string | null }) {
  const { t, i18n } = useTranslation();
  const [token] = useState(viewLinkToken);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { views } = useApi();
  const openKey = ["surface-view", "open", token];
  const opened = useQuery({
    queryKey: openKey,
    queryFn: () => openPage(views, token),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
  /** What the page shows now: the screen's page changes once its person takes control. */
  const [changed, setChanged] = useState<SurfaceView | null>(null);
  const [ended, setEnded] = useState<ViewEnd | null>(null);
  const view = changed ?? opened.data?.view ?? null;
  const session = opened.data?.session ?? null;
  const linkToken = opened.data?.token ?? null;
  const api = useMemo(() => (session ? viewApiOf(views, session) : null), [views, session]);
  const reopening = useRef(false);
  /** Opening the link again failed on the way (no network): the link may still stand, so it is tried again. */
  const [stuck, setStuck] = useState(false);
  const reopen = useCallback(
    (link: string) => {
      if (reopening.current) return;
      reopening.current = true;
      setStuck(false);
      views.open(link).then(
        (again) => {
          reopening.current = false;
          keep(again.session, link);
          qc.setQueryData<Opened>(["surface-view", "open", token], { ...again, token: link });
          // What the ended session read goes: the view, keyed by the new session, reads it again.
          qc.removeQueries({ queryKey: ["surface-view", "data"] });
          setChanged(null);
        },
        (e: unknown) => {
          reopening.current = false;
          const end = viewEnd(e, true);
          if (end) setEnded(end);
          else setStuck(true);
        },
      );
    },
    [views, qc, token],
  );
  const failed = useCallback(
    (error: unknown) => {
      const end = viewEnd(error, true);
      if (end !== "closed" || !linkToken) return end && setEnded(end);
      // The link may still stand while this page's session ended: another page of it did what it is for, or newer
      // opens pushed this one out. Opening the link again says which, and goes on with a new session if it can.
      reopen(linkToken);
    },
    [linkToken, reopen],
  );

  const locale = view?.locale;
  useEffect(() => {
    if (locale && locale !== i18n.language) setLocale(locale as LocaleCode, i18n);
  }, [locale, i18n]);
  // Its time is shown in the bar: when it comes, the page says so instead of failing on its next read.
  useEffect(() => {
    if (!view) return;
    const timer = setTimeout(() => setEnded("closed"), view.closesInMs);
    return () => clearTimeout(timer);
  }, [view]);
  // Nothing read as the person outlives the page.
  useEffect(() => {
    if (ended) qc.removeQueries({ queryKey: ["surface-view", "data"] });
  }, [ended, qc]);
  // On the view's own path, with the link's token in the address: a reload, back and another tab open it again. What
  // a return put after the `#` (a provider's answer) stays there for its page to read.
  const want = opened.data ? viewSlug(opened.data.view.kind) : null;
  useEffect(() => {
    if (!want || want === slug) return;
    const hash = window.location.hash.slice(1) || (linkToken ? `t=${linkToken}` : "");
    void navigate({ to: "/v/$kind", params: { kind: want }, search: (prev) => prev, hash, replace: true });
  }, [want, slug, linkToken, navigate]);

  const end = ended ?? (opened.isError ? viewEnd(opened.error, false) : null);
  // Back from paying in a tab that no longer holds its page: the payment still counts.
  if (end && paid)
    return (
      <Said title={t("surface.view.plan.paidNoSession")}>
        <OpenAgentesButton />
      </Said>
    );
  if (end) return <Ended end={end} surface={view?.surface ?? ""} />;
  if (opened.isError || stuck) {
    const retry = () => (stuck && linkToken ? reopen(linkToken) : void opened.refetch());
    return (
      <Said title={t("surface.view.failed.title")}>
        <Button variant="primary" size="lg" block onClick={retry}>
          {t("common.retry")}
        </Button>
      </Said>
    );
  }
  if (!view || !api || !session || want !== slug) return <Said title={t("surface.view.opening")} busy />;
  // Keyed by its session: a page that went on with a new one (`failed`) reads everything again with it.
  return (
    <ViewBody
      key={session}
      view={view}
      api={api}
      session={session}
      task={task}
      paid={paid}
      linkToken={linkToken}
      onView={setChanged}
      onError={failed}
    />
  );
}

/** The view itself, on its session. */
function ViewBody({
  view,
  api,
  session,
  task,
  paid,
  linkToken,
  onView,
  onError,
}: {
  view: SurfaceView;
  api: ViewApi;
  session: string;
  task: string | undefined;
  paid: boolean;
  linkToken: string | null;
  onView: (view: SurfaceView) => void;
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  // A plan's page, a secret's, a connect page and an approval are one step each, in the sign-in screen's look: no bar.
  if (view.kind === "plan") return <PlanView api={api} paid={paid} onError={onError} />;
  if (view.kind === "secret")
    return <SecretView api={api} orgId={view.orgId} orgName={view.orgName} onError={onError} />;
  if (view.kind === "connect_ai")
    return (
      <Suspense fallback={<Said title={t("surface.view.opening")} busy />}>
        <ConnectAiView api={api} orgId={view.orgId} onError={onError} />
      </Suspense>
    );
  if (view.kind === "connect") return <ConnectView api={api} token={linkToken} onError={onError} />;
  if (view.kind === "approval") return <ApprovalView api={api} onError={onError} />;

  return (
    <div className="sv" data-view={view.kind}>
      <ViewBar view={view} />
      <main className="sv__main">
        {view.kind === "screen" ? (
          <ScreenView api={api} session={session} view={view} onView={onView} onError={onError} />
        ) : view.kind === "task" || task ? (
          <TaskView api={api} taskId={view.taskId ?? task ?? ""} onBoard={view.kind === "board"} onError={onError} />
        ) : (
          <BoardView api={api} onError={onError} />
        )}
      </main>
    </div>
  );
}

/** The slim bar: the view's name, then whose workspace it is and until when the page works. */
function ViewBar({ view }: { view: SurfaceView }) {
  const { t, i18n } = useTranslation();
  return (
    <header className="sv-bar">
      <h1 className="sv-bar__title">{view.title}</h1>
      <p className="sv-bar__sub">
        <span>{view.orgName}</span>
        <span className="sv-bar__closes tabular">
          {t("surface.view.closes", { when: upcomingAt(t, i18n.language, view.expiresAt) })}
        </span>
      </p>
    </header>
  );
}

/** An ended page says what to do next: the way on is in the chat, where a new link comes from. */
function Ended({ end, surface }: { end: ViewEnd; surface: string }) {
  const { t } = useTranslation();
  const key = end === "closed" && surface ? "closed" : end === "done" ? "done" : "gone";
  return (
    <Said
      title={t(`surface.view.${key}.title`)}
      lead={t(key === "done" ? "surface.view.connected.lead" : "surface.view.gone.lead")}
    >
      <OpenAgentesButton />
    </Said>
  );
}
