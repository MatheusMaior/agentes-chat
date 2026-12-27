import {
  keys,
  type SurfaceLink,
  type SurfaceLinks,
  useAgents,
  useConfirmSurfaceLink,
  useMeetingGoogle,
  useRemoveSurfaceLink,
  useSetSurfaceNudge,
  useSetSurfaceWorkspace,
  useSurfaceLinks,
} from "@agenteschat/client";
import { formatTimeLeft } from "@agenteschat/client/lib/actions";
import { isHttpsUrl } from "@agenteschat/client/lib/custom-tools";
import { errorCode, errorText } from "@agenteschat/client/lib/errors";
import { rightHandName, rightHandSays } from "@agenteschat/client/lib/right-hand";
import {
  CODE_TTL_MS,
  codeDeadline,
  DAY_HOURS,
  hourLabel,
  isSurfaceLinkResult,
  LINK_POLL_MS,
  linkConfirmReady,
  NUDGE_AFTER_HOURS,
  newlyLinked,
  RENEW_BEFORE_MS,
  type SurfaceEntry,
  type SurfaceLinkResult,
  surfaceEntryOf,
  surfaceMarkUrl,
  surfaceReturnLine,
  surfaceRowOf,
  surfacesOf,
  surfaceWorkspaceChoice,
  surfaceWorkspacesOf,
} from "@agenteschat/client/lib/surface-links";
import { formatPhone } from "@agenteschat/i18n/format";
import {
  Alert,
  Avatar,
  Button,
  Card,
  CodeInput,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  MenuItem,
  MoreMenu,
  PixelSpinner,
  QrCode,
  Select,
  SettingRow,
  SettingRows,
  Switch,
  useNow,
} from "@agenteschat/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { Step } from "@/components/devices/Step";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { MeetingGoogleRow } from "@/components/MeetingGoogle";
import { useOrg } from "@/components/org-context";
import { useImageLoads } from "@/hooks/useImageLoads";
import { inDesktopApp } from "@/lib/desktop";
import { useOpenParam } from "@/lib/open-param";
import { useToast } from "@/lib/toast";

/**
 * Refusals a fresh code gets past: the link ran out, was canceled (typed digits that confirm none of the
 * requests asked for from the surface cancel them), or its sender is linked to as many accounts as it can be and one
 * was unlinked meanwhile.
 */
const NEW_CODE_FIXES = new Set([
  "surface.link_gone",
  "surface.code_gone",
  "surface.accounts_full",
  "surface.digits_wrong",
  "surface.digits_shared",
]);
/** Refusals to make a code that a retry can't get past: the way out is elsewhere, so the dialog offers Close. */
const MINT_FINAL = new Set(["surface.off", "surface.not_allowed", "surface.no_assistant", "surface.no_workspace"]);

/**
 * The surface's mark as one of the kit's glyphs: the `Icon` box at `size`, in the text's color, the brand's logo
 * inside the kit's 20 grid where its strokes sit (3 clear on each side), so it weighs what the glyphs beside it do. A
 * plain chat glyph while the logo loads, or when the surface's id names no file.
 */
export function SurfaceMark({ id, size = 16, muted = false }: { id: string; size?: 14 | 16; muted?: boolean }) {
  const url = surfaceMarkUrl(id);
  const loads = useImageLoads(url);
  const mask = `surface-mark-${useId().replace(/[^\w-]/g, "")}`;
  if (!loads || !url) return <Icon name="message" size={size} tone={muted ? "muted" : undefined} />;
  return (
    <svg
      viewBox="0 0 20 20"
      className={muted ? "ac-icon ac-icon--muted" : "ac-icon"}
      style={{ width: size, height: size }}
      aria-hidden="true"
      focusable="false"
    >
      <mask id={mask} style={{ maskType: "alpha" }}>
        <image href={url} x="3" y="3" width="14" height="14" />
      </mask>
      <rect width="20" height="20" fill="currentColor" stroke="none" mask={`url(#${mask})`} />
    </svg>
  );
}

/**
 * The built-in assistant of workspace `orgId` by name, null (the generic words) only once its agents loaded without
 * one, undefined while they load: the consent line records this name, so it never shows a stand-in that may change.
 */
function useAssistantName(orgId: string): string | null | undefined {
  const agents = useAgents(orgId).data;
  return agents ? rightHandName(agents) : undefined;
}

/**
 * Settings › Your account › Linked accounts: one row per surface the server bridges and lets this account link
 * (ADR 0187, ADR 0322), each with its own settings under it, then the Google account Lodi knows them by in meetings.
 * The tab is the title.
 */
export function LinkedAccountsSection() {
  const { t } = useTranslation();
  const links = useSurfaceLinks();
  const google = useMeetingGoogle();
  return (
    <Card aria-label={t("settings.section.links")}>
      {links.isLoading || google.isLoading ? (
        <LoadingLine width={320} />
      ) : (
        <>
          {links.isLoadingError && <ErrorState error={links.error} onRetry={() => void links.refetch()} />}
          <SettingRows>
            {surfacesOf(links.data).map((entry) => (
              <SurfacePrefRow key={entry.id} entry={entry} />
            ))}
            {google.data?.available && <MeetingGoogleRow google={google.data} />}
          </SettingRows>
        </>
      )}
    </Card>
  );
}

/**
 * One outside chat surface, only for an account the server lets link it. None: Link. A sender waiting on the person's
 * confirm: the line opens the dialog at that step. Linked: the sender as the surface shows it (with their picture when
 * the surface sent one), with the workspace that answers there (for someone in several) and Unlink. A surface whose
 * replies stay in the app (`reply: "app"`) says so in its own words and has no unread reminder. Back from a surface's
 * own sign-in page (`?surface=<id>&result=`), its dialog opens on what happened there.
 */
function SurfacePrefRow({ entry }: { entry: SurfaceEntry }) {
  const { t } = useTranslation();
  const toast = useToast();
  const remove = useRemoveSurfaceLink();
  const { org } = useOrg();
  const assistant = useAssistantName(org.id) ?? null;
  const chat = entry.reply === "chat";
  // The emailed links (`?link=1`, `?link=asked`) are the chat surface's: only it is asked for from its own chat.
  const [param, setParam] = useOpenParam("link");
  const [named] = useOpenParam("surface");
  const [result] = useOpenParam("result");
  const navigate = useNavigate();
  const returned = named === entry.id;
  const [appOpen, setAppOpen] = useState(false);
  const open = returned ? "1" : chat ? param : appOpen ? "1" : null;
  // Closing takes every way it was opened out of the address, so a reload leaves it closed.
  const dropParams = (keep: "result" | null) =>
    void navigate({
      to: ".",
      replace: true,
      search: (({ link: _link, surface: _surface, result: _result, ...rest }: Record<string, unknown>) =>
        keep === "result" ? { ...rest, surface: named } : rest) as never,
    });
  const setOpen = (value: number | null) => {
    if (value === null) {
      setAppOpen(false);
      dropParams(null);
    } else if (returned) dropParams("result");
    else if (chat) setParam(value);
    else setAppOpen(true);
  };
  const [unlinking, setUnlinking] = useState<SurfaceLink | null>(null);
  const row = surfaceRowOf(entry);
  if (row.kind === "hidden") return null;
  const rowId = chat ? "notice-surface" : `notice-surface-${entry.id.replace(/[^\w-]+/g, "-")}`;
  const { surface } = row;
  const sender =
    row.kind === "active"
      ? [row.link.display && formatPhone(row.link.display), row.link.profileName].filter(Boolean)
      : [];
  const face = row.kind === "active" && row.link.avatarUrl ? row.link : null;

  return (
    <>
      <SettingRow
        id={rowId}
        lead={<SurfaceMark id={entry.id} />}
        title={surface}
        hint={
          row.kind === "active"
            ? rightHandSays(t, chat ? "surface.row.hint" : "surface.app.hint", assistant, { surface })
            : row.kind === "none"
              ? rightHandSays(t, chat ? "surface.row.none" : "surface.app.none", assistant, { surface })
              : undefined
        }
        status={
          row.kind === "pending" ? (
            t(chat ? "surface.row.pending" : "surface.app.pending")
          ) : sender.length > 0 ? (
            <SenderLine sender={sender} face={face} />
          ) : undefined
        }
        onOpen={row.kind === "pending" ? () => setOpen(1) : undefined}
      >
        {row.kind === "active" ? (
          <MoreMenu label={t("members.moreOf", { name: surface })}>
            <MenuItem icon="block" danger onSelect={() => setUnlinking(row.link)}>
              {t("surface.row.unlink")}
            </MenuItem>
          </MoreMenu>
        ) : (
          <Button size="sm" icon="link" onClick={() => setOpen(1)}>
            {t("surface.row.link")}
          </Button>
        )}
      </SettingRow>
      {row.kind === "active" && (
        <SurfaceWorkspaceRow id={`${rowId}-workspace`} link={row.link} surface={surface} data={entry} />
      )}
      {row.kind === "active" && chat && <SurfaceNudgeRows link={row.link} surface={surface} assistant={assistant} />}
      <SurfaceLinkDialog
        surfaceId={entry.id}
        open={open !== null}
        asked={open === "asked"}
        result={returned && isSurfaceLinkResult(result) ? result : undefined}
        onStartAgain={() => setOpen(1)}
        onClose={() => setOpen(null)}
      />
      <Dialog
        open={unlinking !== null}
        onOpenChange={(o) => !o && !remove.isPending && setUnlinking(null)}
        title={t("surface.row.unlinkTitle", { surface })}
        description={rightHandSays(
          t,
          !chat
            ? "surface.app.unlinkText"
            : unlinking?.shared
              ? "surface.row.unlinkTextShared"
              : "surface.row.unlinkText",
          assistant,
          { surface },
        )}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button onClick={() => setUnlinking(null)} disabled={remove.isPending}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() =>
              unlinking &&
              remove.mutate(unlinking.id, {
                onSuccess: () => {
                  toast.show(t("surface.row.unlinked", { surface }));
                  setUnlinking(null);
                },
                onError: (e) => toast.show(errorText(t, e), "error"),
              })
            }
          >
            {t("surface.row.unlink")}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

/**
 * The workspace that answers on the linked surface, chosen here and saved at once, for someone with more than the one
 * it answers in. Only the workspaces whose assistant may talk to them are offered (`surfaceWorkspacesOf`).
 */
function SurfaceWorkspaceRow({
  id,
  link,
  surface,
  data,
}: {
  id: string;
  link: SurfaceLink;
  surface: string;
  data: SurfaceLinks | undefined;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { me } = useOrg();
  const save = useSetSurfaceWorkspace();
  const workspaces = surfaceWorkspacesOf(data, me.organizations);
  if (!surfaceWorkspaceChoice(link, workspaces)) return null;
  return (
    <SettingRow id={id} title={t("surface.workspace.title")} hint={t("surface.workspace.hint", { surface })}>
      <Select
        size="sm"
        // A workspace that is gone, or can no longer answer, is nothing chosen: the select then says to choose one.
        value={workspaces.some((w) => w.orgId === link.orgId) ? (link.orgId ?? "") : ""}
        placeholder={t("surface.workspace.choose")}
        onValueChange={(orgId) =>
          save.mutate({ linkId: link.id, orgId }, { onError: (e) => toast.show(errorText(t, e), "error") })
        }
        options={workspaces.map((w) => ({ value: w.orgId, label: w.name }))}
        disabled={save.isPending}
        aria-label={t("surface.workspace.title")}
      />
    </SettingRow>
  );
}

/**
 * The unread nudge under a linked surface (ADR 0234): on or off, after how long, and the quiet hours, each saved at
 * once. When and whether one goes is the server's call.
 */
function SurfaceNudgeRows({
  link,
  surface,
  assistant,
}: {
  link: SurfaceLink;
  surface: string;
  assistant: string | null;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const save = useSetSurfaceNudge();
  const { nudge } = link;
  const change = (input: Partial<SurfaceLink["nudge"]>) =>
    save.mutate({ linkId: link.id, ...input }, { onError: (e) => toast.show(errorText(t, e), "error") });
  const hours = DAY_HOURS.map((h) => ({ value: String(h), label: hourLabel(i18n.language, h) }));
  return (
    <>
      <SettingRow
        id="notice-surface-nudge"
        title={t("surface.nudge.title")}
        hint={rightHandSays(t, "surface.nudge.hint", assistant, { surface })}
      >
        <Switch
          checked={nudge.on}
          onCheckedChange={(on) => change({ on })}
          disabled={save.isPending}
          aria-label={t("surface.nudge.title")}
        />
      </SettingRow>
      {nudge.on && (
        <>
          <SettingRow id="notice-surface-nudge-after" title={t("surface.nudge.after")}>
            <Select
              size="sm"
              value={String(nudge.afterHours)}
              onValueChange={(v) => change({ afterHours: Number(v) })}
              options={NUDGE_AFTER_HOURS.map((h) => ({
                value: String(h),
                label: t("surface.nudge.hours", { hours: h }),
              }))}
              disabled={save.isPending}
              aria-label={t("surface.nudge.after")}
            />
          </SettingRow>
          <SettingRow
            id="notice-surface-nudge-quiet"
            title={t("surface.nudge.quiet")}
            hint={t("surface.nudge.quietHint")}
          >
            <Select
              size="sm"
              value={String(nudge.quietFrom)}
              onValueChange={(v) => change({ quietFrom: Number(v) })}
              options={hours}
              disabled={save.isPending}
              aria-label={t("surface.nudge.quietFrom")}
            />
            <Select
              size="sm"
              value={String(nudge.quietTo)}
              onValueChange={(v) => change({ quietTo: Number(v) })}
              options={hours}
              disabled={save.isPending}
              aria-label={t("surface.nudge.quietTo")}
            />
          </SettingRow>
        </>
      )}
    </>
  );
}

/**
 * Linking the surface, in three steps like the desktop hand-over: a code to send from it (a QR of the surface's own
 * link with the code typed in), the wait for it to arrive, then the person checks the sender that sent it and
 * confirms. The code answers in the workspace these settings are in. A sender who asked from the surface instead
 * (`asked`, where the request's email opens this with `?link=asked`) lands on the confirm step, which then takes the
 * two digits the chat there shows. Opened from that email after the request ran out, the code step says so first;
 * once the person starts again (Não sou eu, or a new code after a refused confirm) it is no longer that request, and
 * `onStartAgain` drops `asked`.
 *
 * A surface whose replies stay in the app links through its own sign-in page, opened in this tab: no code to type or
 * scan. That page sends the person back here (`result`): waiting on their confirm, the confirm step shows as it would
 * have; anything else, or a confirm no longer waiting, opens the first step with what happened there over the way to
 * open it again. The desktop app opens that page in the browser, so there the dialog waits as for a chat surface.
 */
export function SurfaceLinkDialog({
  surfaceId,
  open,
  asked = false,
  result,
  onStartAgain,
  onClose,
}: {
  /** The surface's id (`surfacesOf`). */
  surfaceId: string;
  open: boolean;
  asked?: boolean;
  /** How the surface's own sign-in page ended, when it just sent the person back here. */
  result?: SurfaceLinkResult;
  onStartAgain?: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const qc = useQueryClient();
  const { org } = useOrg();
  const links = useSurfaceLinks();
  const confirm = useConfirmSurfaceLink();
  const remove = useRemoveSurfaceLink();
  const [sent, setSent] = useState(false);
  const [linked, setLinked] = useState<SurfaceLink | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [digits, setDigits] = useState("");
  // The active links when the dialog opened: one more, confirmed on another device, ends it as linked.
  const [before, setBefore] = useState<string[] | null>(null);
  const data = surfaceEntryOf(links.data, surfaceId);
  const chat = data?.reply !== "app";
  useEffect(() => {
    if (!open) {
      setSent(false);
      setLinked(null);
      setFailure(null);
      setDigits("");
      setBefore(null);
    } else if (data) setBefore((b) => b ?? data.links.filter((l) => l.status === "active").map((l) => l.id));
  }, [open, data]);

  useQuery({
    queryKey: keys.surfaceLinks,
    queryFn: () => api.surfaces.list(),
    enabled: open,
    refetchInterval: LINK_POLL_MS,
  });
  const row = surfaceRowOf(data);
  const surface = row.kind === "hidden" ? "" : row.surface;
  const pending = row.kind === "pending" ? row.link : null;
  const done = linked ?? (before && newlyLinked(data, before));
  const step = done ? "done" : failure ? "failed" : pending ? "confirm" : sent ? "wait" : "code";
  // Back from the sign-in page, the list decides the step: until it loads, no first step and no code.
  const awaitsList = result !== undefined && !links.data;
  const resultLine = surfaceReturnLine(result, Boolean(links.data), Boolean(pending));
  // The desktop app opens other sites in the browser, which the sign-in page returns to: the dialog waits here instead.
  // Its links in a dialog see their clicks in the capture phase only (`routeNewWindowLinks`).
  const desktop = inDesktopApp();
  // The link answers in its own workspace, which may not be the one these settings are in (a code made elsewhere).
  const assistant = useAssistantName((done ?? pending)?.orgId ?? org.id);
  const named = assistant ?? null;

  const code = useQuery({
    queryKey: ["surfaceLinkCode", org.id, surfaceId],
    queryFn: async () => {
      const minted = await api.surfaces.mintCode(org.id, surfaceId);
      return { ...minted, endsAt: codeDeadline(minted, Date.now()) };
    },
    enabled: open && !awaitsList && (step === "code" || step === "wait"),
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    refetchInterval: (q) =>
      q.state.data && !q.state.error ? Math.max(1000, q.state.data.endsAt - RENEW_BEFORE_MS - Date.now()) : false,
    refetchOnWindowFocus: (q) =>
      q.state.data && !q.state.error && q.state.data.endsAt - RENEW_BEFORE_MS <= Date.now() ? "always" : false,
  });
  const now = useNow(open && code.isSuccess && 1000);
  const busy = confirm.isPending || remove.isPending;
  // A sender still waiting (one linked to someone else, or not the person's) would bring the confirm back: it is
  // canceled first, and the step stays until it is gone, out of the cache too, so its card never comes back meanwhile.
  const startAgain = () => {
    const fresh = () => {
      if (pending)
        qc.setQueryData<SurfaceLinks>(
          keys.surfaceLinks,
          (d) =>
            d && {
              ...d,
              links: d.links.filter((l) => l.id !== pending.id),
              surfaces: d.surfaces?.map((e) => ({ ...e, links: e.links.filter((l) => l.id !== pending.id) })),
            },
        );
      setFailure(null);
      setSent(false);
      onStartAgain?.();
      void code.refetch();
    };
    if (!pending) return fresh();
    remove.mutate(pending.id, {
      onSuccess: fresh,
      onError: (e) => (errorCode(e) === "surface.link_gone" ? fresh() : setFailure(e)),
    });
  };

  const title =
    step === "done"
      ? t("surface.link.doneTitle", { surface })
      : step === "confirm"
        ? t("surface.link.confirmTitle", { surface })
        : rightHandSays(t, chat ? "surface.link.title" : "surface.app.title", named, { surface });
  const steps = (
    <ol className="dv-steps">
      <Step
        state={step === "code" ? "current" : "done"}
        live={false}
        title={t(chat ? "surface.link.stepScan" : "surface.app.stepOpen", { surface })}
      />
      <Step
        state={step === "code" ? "waiting" : step === "wait" ? "current" : "done"}
        title={t(chat ? "surface.link.stepSend" : "surface.app.stepSignIn", { surface })}
        text={step === "wait" ? t(chat ? "surface.link.stepSendText" : "surface.app.stepSignInText") : undefined}
      />
      <Step
        state={step === "confirm" ? "current" : "waiting"}
        live={false}
        title={t(chat ? "surface.link.stepConfirm" : "surface.app.stepConfirm")}
      />
    </ol>
  );
  const openUrl = code.data && isHttpsUrl(code.data.openUrl) ? code.data.openUrl : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && !busy && onClose()}
      title={title}
      closeLabel={t("common.close")}
      size="sm"
    >
      {step === "done" ? (
        <>
          <DialogBody>
            <p className="surface-link__text">
              {rightHandSays(t, chat ? "surface.link.doneText" : "surface.app.doneText", named, { surface })}
            </p>
          </DialogBody>
          <DialogFooter>
            <Button variant="primary" onClick={onClose}>
              {t("surface.link.done")}
            </Button>
          </DialogFooter>
        </>
      ) : step === "failed" ? (
        <>
          <DialogBody>
            <Alert>{errorText(t, failure)}</Alert>
          </DialogBody>
          <DialogFooter>
            {NEW_CODE_FIXES.has(errorCode(failure) ?? "") ? (
              <Button variant="primary" loading={remove.isPending} disabled={remove.isPending} onClick={startAgain}>
                {t("surface.link.newCode")}
              </Button>
            ) : (
              <Button onClick={onClose}>{t("common.close")}</Button>
            )}
          </DialogFooter>
        </>
      ) : step === "confirm" && pending ? (
        <>
          <DialogBody className="surface-link">
            <div className="surface-sender">
              <span className="small muted">
                {pending.asked ? t("surface.link.askedBy") : t(chat ? "surface.link.sentBy" : "surface.app.sentBy")}
              </span>
              {pending.avatarUrl ? (
                // With a picture, the kit's face line: the name and the handle on one line beside it, never a column.
                <div className="ac-mediarow">
                  <span className="ac-mediarow__face">
                    <Avatar
                      size="sm"
                      name={pending.profileName ?? pending.display ?? ""}
                      imageUrl={pending.avatarUrl}
                    />
                  </span>
                  <span className="ac-mediarow__head">
                    <b>
                      <bdi dir="auto">{pending.profileName ?? pending.display}</bdi>
                    </b>
                    {pending.profileName && pending.display && (
                      <span className="ac-mediarow__meta">
                        <bdi dir="auto">{pending.display}</bdi>
                      </span>
                    )}
                  </span>
                </div>
              ) : (
                <SenderWords link={pending} />
              )}
              {pending.orgName && (
                <span className="small muted surface-sender__line">
                  {t("surface.link.workspace", { workspace: pending.orgName })}
                </span>
              )}
            </div>
            <p className="small surface-link__text">
              {pending.asked ? t("surface.link.onlyIfAsked", { surface }) : t("surface.link.onlyYou")}
            </p>
            {pending.shared && <p className="small surface-link__text">{t("surface.link.shared", { surface })}</p>}
            {pending.asked ? (
              <>
                <CodeInput
                  length={2}
                  value={digits}
                  onChange={setDigits}
                  label={t("surface.link.digits")}
                  boxLabel={(n, total) => t("vault.card.codeBox", { n, total })}
                  disabled={busy}
                  autoFocus
                />
                <p className="small muted surface-link__text">{t("surface.link.digitsHint", { surface })}</p>
              </>
            ) : null}
            {assistant !== undefined && (
              <p className="small muted surface-link__text">
                {rightHandSays(t, chat ? "surface.link.consent" : "surface.app.consent", assistant, { surface })}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" loading={remove.isPending} disabled={busy} onClick={startAgain}>
              {t("surface.link.notMe")}
            </Button>
            <Button
              variant="primary"
              loading={confirm.isPending}
              disabled={busy || assistant === undefined || !linkConfirmReady(pending, digits)}
              onClick={() =>
                confirm.mutate(pending.asked ? { linkId: pending.id, digits } : { linkId: pending.id }, {
                  onSuccess: setLinked,
                  onError: setFailure,
                })
              }
            >
              {t("surface.link.confirm")}
            </Button>
          </DialogFooter>
        </>
      ) : awaitsList ? (
        <DialogBody className="surface-link">
          <PixelSpinner size={24} label={t("common.loading")} />
        </DialogBody>
      ) : code.isError ? (
        <DialogBody className="surface-link">
          <Alert>{errorText(t, code.error)}</Alert>
          {MINT_FINAL.has(errorCode(code.error) ?? "") ? (
            <Button onClick={onClose}>{t("common.close")}</Button>
          ) : (
            <Button loading={code.isFetching} disabled={code.isFetching} onClick={() => void code.refetch()}>
              {t("common.retry")}
            </Button>
          )}
        </DialogBody>
      ) : (
        <DialogBody className="surface-link">
          {asked && links.data && step === "code" && (
            <Alert tone="neutral">{t("surface.link.askExpired", { surface })}</Alert>
          )}
          {resultLine && step === "code" && (
            <Alert tone="neutral">{t(`surface.app.result.${resultLine}`, { surface })}</Alert>
          )}
          {step === "code" && chat && (
            <div className="phone-code">
              <div className="phone-code__qr" data-loading={!openUrl || undefined}>
                {openUrl ? (
                  <QrCode text={openUrl} label={t("surface.link.qr", { surface })} />
                ) : (
                  <PixelSpinner size={24} label={t("surface.link.making")} />
                )}
              </div>
            </div>
          )}
          {code.data && chat && (
            <p className="small muted surface-link__code">
              <span>{t("surface.link.code", { code: code.data.code })}</span>
              <span>
                {t("openOnPhone.validFor", {
                  time: formatTimeLeft(Math.min(CODE_TTL_MS, Math.max(0, code.data.endsAt - now))),
                })}
              </span>
            </p>
          )}
          {steps}
          {openUrl &&
            (chat ? (
              <Button asChild block>
                <a href={openUrl} target="_blank" rel="noreferrer" onClickCapture={() => setSent(true)}>
                  <Icon name="external" size={16} />
                  {t("surface.link.open", { surface })}
                </a>
              </Button>
            ) : (
              // Its sign-in page sends the person back to this dialog, so it opens here, not in another tab.
              <Button asChild block variant="primary">
                <a
                  href={openUrl}
                  rel="noreferrer"
                  target={desktop ? "_blank" : undefined}
                  onClickCapture={desktop ? () => setSent(true) : undefined}
                >
                  <SurfaceMark id={surfaceId} />
                  {t("surface.link.open", { surface })}
                </a>
              </Button>
            ))}
          {!openUrl && !chat && (
            <Button block variant="primary" loading disabled>
              {t("surface.link.open", { surface })}
            </Button>
          )}
          {step === "wait" && (
            <Button variant="ghost" onClick={() => setSent(false)}>
              {t("surface.link.showCode")}
            </Button>
          )}
        </DialogBody>
      )}
    </Dialog>
  );
}

/**
 * The sender as the surface shows them: what it shows (a number formatted, a handle) large, then their own name. Both
 * are the surface's untrusted words: they wrap anywhere, never cut.
 */
function SenderWords({ link }: { link: SurfaceLink }) {
  return (
    <>
      {link.display && (
        <bdi className="surface-sender__display" dir="auto">
          {formatPhone(link.display)}
        </bdi>
      )}
      {link.profileName && (
        <bdi className="surface-sender__line" dir="auto">
          {link.profileName}
        </bdi>
      )}
    </>
  );
}

function SenderLine({ sender, face }: { sender: readonly (string | null | undefined)[]; face: SurfaceLink | null }) {
  return (
    <span className={face ? "surface-sender__line ac-iconline" : "surface-sender__line"}>
      {face && <Avatar size="xs" name={face.profileName ?? face.display ?? ""} imageUrl={face.avatarUrl} />}
      <span>
        {sender.map((s, i) => (
          <span key={s}>
            {i > 0 && " · "}
            <bdi>{s}</bdi>
          </span>
        ))}
      </span>
    </span>
  );
}
