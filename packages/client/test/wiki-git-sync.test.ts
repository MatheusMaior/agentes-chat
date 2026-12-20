import { expect, test } from "bun:test";
import type { Connection, GitHostAccount } from "../src/api/types";
import { gitAccountName, syncRepositories, teamGitAccounts } from "../src/lib/wiki-git-sync";

function account(host: string | undefined, fullName: string): GitHostAccount {
  return {
    host,
    login: "workspace",
    type: "Organization",
    repositories: [{ fullName, private: true, name: "guide", owner: "workspace", updatedAt: null }],
  };
}

test("the wiki repository list is scoped to the selected host and accepts older listings", () => {
  const github = account(undefined, "workspace/guide");
  const gitlab = account("gitlab", "gitlab:team/docs/guide");
  const listing = {
    connected: true,
    truncated: false,
    accounts: [github, account("github", "workspace/guide")],
    elsewhere: [gitlab, account("bitbucket", "bitbucket:team/guide")],
  };
  expect(syncRepositories("github", listing)).toEqual(["workspace/guide"]);
  expect(syncRepositories("gitlab", listing)).toEqual(["team/docs/guide"]);
  expect(syncRepositories("bitbucket", listing)).toEqual(["team/guide"]);
  expect(syncRepositories("git", listing)).toEqual([]);
  expect(syncRepositories("github", undefined)).toEqual([]);
});

test("only active team accounts appear, without duplicated labels", () => {
  const team: Connection = {
    id: "team",
    label: "GitHub",
    connector: "github",
    revokedAt: null,
    accountLabel: null,
    serverUrl: "https://github.com",
    authType: "oauth",
    tokenExpiresAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    ownerUserId: null,
  };
  expect(
    teamGitAccounts([
      team,
      { ...team, ownerUserId: "private" },
      { ...team, revokedAt: "now" },
      { ...team, status: "needs_reconnect" },
      { ...team, connector: "mail" },
    ]),
  ).toEqual([team]);
  expect(gitAccountName(team)).toBe("GitHub");
  expect(gitAccountName({ ...team, accountLabel: "workspace" })).toBe("GitHub · workspace");
});
