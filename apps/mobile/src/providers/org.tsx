import { keys, type OrgSummary, useApi, useMe } from "@agenteschat/client";
import { askNow } from "@agenteschat/client/lib/ask-now";
import { useLocaleSync } from "@agenteschat/client/lib/locale-sync";
import { useToolLabelSource } from "@agenteschat/client/lib/tool-labels";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { accountFailed, chooseOrg, openOrgs } from "@/lib/org-choice";
import { orgValueName, usePlace } from "@/lib/server";
import { readValueSync, writeValue } from "@/lib/storage";
import { deviceLocale, i18n, readLocaleState, rememberLocale, setLocale } from "./i18n";
import { useSession } from "./session";

export interface OrgState {
  /** The current organization (always set inside the app's screens). */
  orgId: string;
  org: OrgSummary | null;
  orgs: OrgSummary[];
  setOrgId: (orgId: string) => void;
}

interface OrgGate {
  /** Loading `me` (the remembered choice is read synchronously). */
  loading: boolean;
  /** Signed in with no workspace to open yet: none, or only one they are still setting up (`openOrgs`). */
  none: boolean;
  /**
   * `me` failed and nothing is cached (the server is down or out of reach): not "no organization", which would
   * open the first run.
   */
  unreachable: boolean;
  /** Asks for `me` now (the unreachable screen's "Tentar agora"); it ends at the first answer (`askNow`). */
  retry: () => Promise<unknown>;
  state: OrgState | null;
  /** Makes an organization the current one (an invitation accepted, a workspace created in the first run). */
  choose: (orgId: string) => void;
}

/** How many times `me` is asked again while signed in and still null, and how long apart (ms). */
const STALE_TRIES = 3;
const STALE_RETRY_MS = 700;

const OrgContext = createContext<OrgGate>({
  loading: true,
  none: false,
  unreachable: false,
  retry: async () => {},
  state: null,
  choose: () => {},
});

/**
 * The current organization's id alone (null until one is chosen): `me` changes often (a workspace's look, its standing,
 * a prefs write), and the hundreds of readers that only need the id don't draw again with it.
 */
const OrgIdContext = createContext<string | null>(null);

/**
 * The current organization: remembered on this phone for each server (ADR 0154), switched by `setOrgId` (and by a
 * push's `orgId`).
 */
export function OrgProvider({ children }: { children: ReactNode }) {
  const me = useMe();
  // The place: each server, and each account on one, remembers its own workspace.
  const server = usePlace();
  const session = useSession();
  const api = useApi();
  const client = useQueryClient();
  // The person's language here and on the server, matched once their `me` arrives (ADR 0122).
  useLocaleSync({
    user: me.data?.user,
    read: readLocaleState,
    detected: deviceLocale,
    apply: (code, store) => {
      rememberLocale(store, false);
      if (code !== i18n.language) setLocale(code);
    },
    send: (patch) => api.account.updateMe(patch),
  });
  // Each server remembers its own, read synchronously (the preferences' file): the first frame knows the workspace.
  const [chosen, setChosen] = useState(() => ({ server, orgId: readValueSync(orgValueName(server)) }));
  const current = chosen.server === server ? chosen : { server, orgId: readValueSync(orgValueName(server)) };
  if (current !== chosen) setChosen(current);
  const remembered = current.orgId;

  // `me` answered while signed out (null) a moment before the session arrived is not "no organization": that
  // opened the first run over someone with workspaces (signing in with the web's QR code). It is still loading
  // until `me` is asked again with the session (SessionProvider does it; here a few more times while it stays
  // null, then the session itself is read again, and one the server no longer knows ends there).
  const stale = session.signedIn && me.data === null;
  const tries = useRef(0);
  const { refetch } = me;
  const { refresh } = session;
  useEffect(() => {
    if (!stale) {
      tries.current = 0;
      return;
    }
    if (me.isFetching || tries.current >= STALE_TRIES) return;
    const timer = setTimeout(() => {
      tries.current += 1;
      void refetch().then((r) => {
        if (r.data === null && tries.current >= STALE_TRIES) void refresh();
      });
    }, STALE_RETRY_MS);
    return () => clearTimeout(timer);
  }, [stale, me.isFetching, refetch, refresh]);

  const setOrgId = useCallback(
    (orgId: string) => {
      setChosen({ server, orgId });
      void writeValue(orgValueName(server), orgId);
    },
    [server],
  );

  const organizations = me.data?.organizations;
  const orgs = useMemo(() => openOrgs(organizations ?? []), [organizations]);
  const orgId = chooseOrg(orgs, remembered);
  const unreachable = accountFailed(me.isError, me.data);
  // Connector tools' names in the person's language on the work lines, written for this workspace.
  useToolLabelSource(i18n, orgId, api.connectors.toolLabels);
  // From the top: one still null reads the session again at the end of its tries.
  const retry = useCallback(() => {
    tries.current = 0;
    return askNow(client, keys.me);
  }, [client]);
  const value = useMemo<OrgGate>(() => {
    const base = { unreachable, retry, choose: setOrgId };
    const loading = me.isPending || stale;
    if (loading || unreachable) return { ...base, loading, none: false, state: null };
    if (!orgId) return { ...base, loading: false, none: true, state: null };
    return {
      ...base,
      loading: false,
      none: false,
      state: { orgId, org: orgs.find((o) => o.id === orgId) ?? null, orgs, setOrgId },
    };
  }, [me.isPending, stale, unreachable, retry, orgId, orgs, setOrgId]);

  return (
    <OrgContext.Provider value={value}>
      <OrgIdContext.Provider value={value.state?.orgId ?? null}>{children}</OrgIdContext.Provider>
    </OrgContext.Provider>
  );
}

/** For the root gate: whether the organization is known yet. */
export const useOrgGate = () => useContext(OrgContext);

/** The current organization. Only inside the app's screens (the gate guarantees one). */
export function useOrg(): OrgState {
  const { state } = useContext(OrgContext);
  if (!state) throw new Error("useOrg is only available once an organization is chosen");
  return state;
}

/** Like `useOrg`, but null instead of throwing (providers that also run outside the app's screens). */
export const useOrgMaybe = (): OrgState | null => useContext(OrgContext).state;

/**
 * The current organization's id, without the rest of `useOrg` (a change of `me` doesn't draw its reader again). Only
 * inside the app's screens, as `useOrg`.
 */
export function useOrgId(): string {
  const orgId = useContext(OrgIdContext);
  if (!orgId) throw new Error("useOrgId is only available once an organization is chosen");
  return orgId;
}

/** Like `useOrgId`, but null instead of throwing (providers that also run outside the app's screens). */
export const useOrgIdMaybe = (): string | null => useContext(OrgIdContext);

const NO_ORG_CHOICE = () => {};
const NO_ORGS: OrgSummary[] = [];

/**
 * The workspace a first run is setting up, as the current one for what the first run opens inside it (connecting the
 * first agent's apps on its step, ADR 0264's addendum): the app's own sheets read their workspace from here. Nothing is
 * remembered and the gate's choice stays as it was: the workspace is chosen when the first run opens it. Null (none
 * made yet): the app's own, unchanged; the providers stay either way, so the steps under them never mount again as the
 * workspace is made.
 */
export function SettingUpOrg({ orgId, children }: { orgId: string | null; children: ReactNode }) {
  const parent = useContext(OrgContext);
  const parentId = useContext(OrgIdContext);
  const me = useMe();
  const org = (orgId && me.data?.organizations.find((o) => o.id === orgId)) || null;
  const value = useMemo<OrgGate>(
    () =>
      orgId
        ? {
            ...parent,
            state: { orgId, org, orgs: parent.state?.orgs ?? (org ? [org] : NO_ORGS), setOrgId: NO_ORG_CHOICE },
          }
        : parent,
    [parent, orgId, org],
  );
  return (
    <OrgContext.Provider value={value}>
      <OrgIdContext.Provider value={orgId ?? parentId}>{children}</OrgIdContext.Provider>
    </OrgContext.Provider>
  );
}

/** The id of the preview screens' stand-in workspace (`PreviewOrg`). */
export const PREVIEW_ORG_ID = "preview";

/**
 * Measuring builds' preview screens only (`app/preview`, drawn with no one signed in): a stand-in workspace, so the
 * pieces that read the current one (the bar's search: its recent searches and directory) draw there. Their requests
 * find nothing. `org`: what the workspace says of itself and of its reader (an owner's permissions), for a screen
 * drawn as that reader sees it. `orgs`: the stand-in workspaces the person is in, for a screen that reads them (You's
 * workspace row); the one whose id is `PREVIEW_ORG_ID` is the current one unless `org` says it. Neither by default: a
 * workspace with nothing known of it.
 */
export function PreviewOrg({
  children,
  org = null,
  orgs = NO_ORGS,
}: {
  children: ReactNode;
  org?: OrgSummary | null;
  orgs?: OrgSummary[];
}) {
  const parent = useContext(OrgContext);
  const value = useMemo<OrgGate>(() => {
    const current = org ?? orgs.find((o) => o.id === PREVIEW_ORG_ID) ?? null;
    const all = org ? [org, ...orgs.filter((o) => o.id !== org.id)] : orgs;
    return { ...parent, state: { orgId: PREVIEW_ORG_ID, org: current, orgs: all, setOrgId: NO_ORG_CHOICE } };
  }, [parent, org, orgs]);
  return (
    <OrgContext.Provider value={value}>
      <OrgIdContext.Provider value={PREVIEW_ORG_ID}>{children}</OrgIdContext.Provider>
    </OrgContext.Provider>
  );
}
