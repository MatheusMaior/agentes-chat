import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import { useConnections, useGitHubRepos } from "../api/queries";
import type {
  Connection,
  GitHubRepositories,
  WikiGitConflictDetail,
  WikiGitResolution,
  WikiGitSync,
  WikiGitSyncInput,
} from "../api/types";
import { errorCode } from "./errors";

const hosts = ["github", "gitlab", "bitbucket", "git"];
export const syncIntervals = [1, 5, 15, 30, 60];

export function teamGitAccounts(connections: Connection[]) {
  return connections.filter(
    (account) =>
      hosts.includes(account.connector) &&
      !account.ownerUserId &&
      !account.revokedAt &&
      account.status !== "needs_reconnect",
  );
}

export function gitAccountName(account: Connection) {
  return account.accountLabel && account.label !== account.accountLabel
    ? `${account.label} · ${account.accountLabel}`
    : account.label;
}

/** Only list repositories from the selected host. Its API may return host-prefixed paths. */
export function syncRepositories(host: string | undefined, listing?: GitHubRepositories) {
  if (!host || host === "git" || !listing) return [];
  const paths = new Set<string>();
  for (const account of [...listing.accounts, ...(listing.elsewhere ?? [])]) {
    if ((account.host ?? "github") !== host) continue;
    for (const { fullName } of account.repositories) {
      paths.add(fullName.startsWith(`${host}:`) ? fullName.slice(host.length + 1) : fullName);
    }
  }
  return [...paths].sort((a, b) => a.localeCompare(b));
}

export function useWikiGitSetup(orgId: string) {
  const connections = useConnections(orgId);
  const accounts = teamGitAccounts(connections.data ?? []);
  const [selected, setSelected] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [branch, setBranch] = useState("main");
  const [directory, setDirectory] = useState("wiki");
  const [interval, setInterval] = useState(5);
  const connectionId = selected || (accounts.length === 1 ? accounts[0]?.id : "") || "";
  const account = accounts.find((item) => item.id === connectionId);
  const listing = useGitHubRepos(orgId, !!account && account.connector !== "git");
  const repositories = syncRepositories(account?.connector, listing.data);
  const input = {
    connectionId,
    repoPath: repoPath.trim(),
    branch: branch.trim(),
    directory: directory.trim(),
    intervalMinutes: interval || 5,
    enabled: interval > 0,
  };
  const ready = Boolean(account && input.repoPath && input.branch && input.directory);
  return {
    accounts,
    connections,
    account,
    repositories,
    listing,
    input,
    ready,
    repoPath,
    setRepoPath,
    branch,
    setBranch,
    directory,
    setDirectory,
    interval,
    setInterval,
    selectAccount: (id: string) => {
      setSelected(id);
      setRepoPath("");
    },
  };
}

export type WikiGitAction =
  | { type: "connect"; input: WikiGitSyncInput }
  | { type: "run" }
  | { type: "interval"; sync: WikiGitSync; minutes: number }
  | { type: "toggle"; enabled: boolean }
  | { type: "resolve"; id: string; resolution: WikiGitResolution }
  | { type: "disconnect" };

export function useWikiGitStatus(orgId: string, enabled = true) {
  const { wiki } = useApi();
  return useQuery({
    queryKey: keys.wikiGitSync(orgId),
    queryFn: () => wiki.gitSync(orgId),
    enabled,
    retry: false,
    refetchInterval: (query) => (query.state.data?.running ? 2_000 : query.state.data ? 30_000 : false),
  });
}
export function useWikiGitSync(orgId: string, enabled = true) {
  const { wiki } = useApi();
  const cache = useQueryClient();
  const queryKey = keys.wikiGitSync(orgId);
  const config = useWikiGitStatus(orgId, enabled);
  const action = useMutation({
    mutationFn: async (command: WikiGitAction) => {
      switch (command.type) {
        case "connect":
          cache.setQueryData(queryKey, await wiki.configureGitSync(orgId, command.input));
          return wiki.runGitSync(orgId);
        case "run":
          return wiki.runGitSync(orgId);
        case "interval": {
          const { connectionId, repoPath, branch, directory } = command.sync;
          cache.setQueryData(
            queryKey,
            await wiki.configureGitSync(orgId, {
              connectionId,
              repoPath,
              branch,
              directory,
              intervalMinutes: command.minutes,
            }),
          );
          return;
        }
        case "toggle":
          cache.setQueryData(queryKey, await wiki.setGitSyncEnabled(orgId, command.enabled));
          return;
        case "disconnect":
          await wiki.removeGitSync(orgId);
          cache.setQueryData(queryKey, null);
          cache.removeQueries({ queryKey: ["org", orgId, "wiki-git-conflict"] });
          return;
        case "resolve":
          cache.setQueryData(queryKey, await wiki.resolveGitConflict(orgId, command.id, command.resolution));
          if (command.resolution.choice !== "git") return wiki.runGitSync(orgId);
          return;
      }
    },
    onError: async (error, command) => {
      if (command.type === "resolve" && errorCode(error) === "wiki.git_conflict_changed") {
        await cache.invalidateQueries({ queryKey: keys.wikiGitConflict(orgId, command.id) });
      }
    },
    onSettled: async (_result, _error, command) => {
      // A rejected push may still have brought in other pages. Refresh both the status and the wiki in that case.
      const changed = ["connect", "run", "resolve"].includes(command.type);
      await cache.invalidateQueries({ queryKey: changed ? keys.wiki(orgId) : queryKey });
    },
  });
  return { config, action, busy: action.isPending || !!config.data?.running };
}

export function useWikiGitConflict(orgId: string, id: string) {
  const { wiki } = useApi();
  return useQuery({
    queryKey: keys.wikiGitConflict(orgId, id),
    queryFn: () => wiki.gitConflict(orgId, id),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/** A choice only applies to the revision the reviewer saw. Preserve their draft after a stale response, but
 * never turn "keep repository version" into approval to trash a page when a newer snapshot is a deletion. */
export function useWikiGitResolution(conflict: WikiGitConflictDetail) {
  const [selected, setSelected] = useState<Pick<WikiGitResolution, "choice" | "revision">>();
  const [draft, setDraft] = useState<string>();
  const { revision, wikiBody } = conflict;
  const choice = selected?.revision === revision ? selected.choice : undefined;
  const body = draft ?? wikiBody;
  const resolution: WikiGitResolution | undefined = !choice
    ? undefined
    : choice === "merge"
      ? { choice, revision, body }
      : { choice, revision };
  return {
    body,
    choice,
    resolution,
    dirty: body !== wikiBody,
    setChoice: (choice: WikiGitResolution["choice"]) => setSelected({ choice, revision }),
    setBody: (text: string) => setDraft(text === wikiBody ? undefined : text),
  };
}
