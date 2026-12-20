# 0319. Synchronize wiki pages with a Git repository

- Status: Accepted
- Date: 2026-12-18
- Amends: ADR 0023 (wiki pages and versions), ADR 0227 (Git hosts)

## Context

Teams want to edit Markdown both in the wiki and with Git tools. An import is a one-time copy. Repeating an import
cannot distinguish a local edit from a remote edit, preserve their common base or safely handle a missing file.

## Decision

### Connecting an existing wiki

Migration 0476 adds two empty tables. It neither updates wiki pages nor sets up a connection. Existing imports,
links, versions, audiences and trash continue to work independently. There is no Git activity for an unconnected wiki.

A workspace member with both `edit_wiki` and `manage_connectors` opens **Wiki → More → Git sync**. They choose
a team account, repository, branch, folder and interval, then select **Connect and sync**. Repository discovery
uses the connected host when it supports listing. The path can also be entered by hand. One workspace can have one
destination. The default is `main` and `wiki/`. Enter `.` for the repository root. An empty repository can start on
the selected branch. A nonempty repository must have that branch already.

The selected folder is on the Git side. The first sync can publish **all eligible pages in the wiki** and import
all eligible Markdown files in that folder. Review who can read the repository before connecting. Changes to
repository access are managed on the Git host. Disconnect before changing the target to avoid carrying common
versions to an unrelated repository.

Because the repository can have a different audience, a manager controls publication in the app. Connecting,
changing the schedule, disconnecting, running a manual sync and resolving conflicts stay out of MCP and Lodi's
tools. Scheduled runs use the permissions of the member who configured sync.

### What travels

- Only live, unlocked pages with no reader, agent or editor restrictions are eligible. Recheck eligibility when
  applying edits, returning conflicts and before publishing. Skip imports into folders that would restrict the new
  page. Restricting an already published page stops future updates. Its earlier Git history remains on the host.
- Only regular UTF-8 `.md` and `.markdown` files travel. Hidden paths, symbolic links, submodules and other files
  stay out. Sync preserves frontmatter as text. It does not copy attachments, permissions or structured metadata.
- A file's initial path supplies its folder and title. A new wiki page gets a path from its folder and title.
  Store that path against the page ID, so a later title change keeps the file stable. A Git rename appears as a
  new file and a missing old path. The old page needs review.
- Limit each side to 2,000 notes, 200,000 bytes per note and 20,000,000 bytes of Markdown in total. Reject invalid
  content or an oversized sync. A partial tree must never count as a set of remote deletions.

### Reconciling changes

Each run fetches the branch and compares Git and wiki text with their last common version. Equal text on first
contact links the two histories. Different text at a matching path requires review, including an empty version.
After that, one-sided edits propagate. Independent changes can merge by line. Overlapping changes wait for review
while other files keep moving.

A reviewer can compare both full versions and the common base, keep either version, or edit a combined copy.
A revision check rejects a decision based on a stale page or a more recent conflict observed by sync. A missing
file in Git needs an explicit choice to restore it or move the page to the wiki trash. Trashing a page in the
wiki leaves its Git file in place. The normal trash purge clears the stored Markdown and conflict copies. The
path stays reserved until disconnect so the next run cannot silently recreate a permanently deleted page.

Write imported edits through the normal wiki version, link and audit paths. Record the observed Git base in the
same transaction as incoming changes. After a successful push record the published bases. A failed push leaves
local edits pending for a fresh comparison on retry. Multiple changed pages share one ordinary fast-forward
commit by `agentes.chat Wiki`. A concurrent push can reject it. Never force-push or create empty commits.

### Scheduling, storage and deployment

- The worker checks every minute. An automatic interval is 1, 5, 15, 30 or 60 minutes. A pause or manual-only
  setup still permits **Sync now**. A database lease prevents concurrent runs from advancing the same base.
  Scheduled runs recheck the configuring member's permissions and the team connection.
- PostgreSQL stores the destination, schedule, run state, path mappings, common Markdown bodies and any
  outstanding conflict texts. Only an authorized request for an individual conflict returns those texts.
  Disconnect deletes the configuration and mappings, including unresolved comparisons. Both histories remain.
- A [workspace reset](0201-resetting-a-workspace.md) stops new runs. Active workers check for a reset before
  importing pages and before pushing. Reset erases the schedule, file mappings and conflict texts. The team
  account and Git history remain. A manager must reconnect the wiki before sync can resume.
- The server uses the existing team credentials for GitHub, GitLab, Bitbucket or a connected HTTPS Git host.
  They stay out of the wiki tables, command arguments, responses and logs. Refreshing a team credential on the
  same server preserves mappings. A server change cannot redirect an existing sync.
- The container includes Git. Other installations need Git with `http.curloptResolve` and a writable temporary
  directory. The server checks for this option before network access, pins the validated public address and
  disables redirects. Each operation uses a temporary bare repository and index, with no filesystem checkout.
  The server requests a shallow, filtered fetch. Hosts that ignore filters may transfer other blobs as well.

## Consequences

Users get a manual run, a last successful sync and commit, a count and sample of pending pages, and a list of
conflicts. Sync is periodic, so remote changes become visible after a run. A repository with a protected branch
requires a writable branch or a change to its Git host permissions. Disconnecting and reconnecting starts a new
comparison without the previous common bases.

## References

- [Git fetch](https://git-scm.com/docs/git-fetch)
- [Git push](https://git-scm.com/docs/git-push)
