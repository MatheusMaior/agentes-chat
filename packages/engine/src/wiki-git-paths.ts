import { ValidationError } from "./errors";
import { validBranch } from "./git/branches";
import { type GitHostId, repoPathOn } from "./git/hosts";

/** Relative Git paths only. Never publish into hidden folders, including the repository's metadata. */
export function safeWikiPath(path: string) {
  return (
    path.length <= 500 &&
    !path.includes("\\") &&
    !/\p{Cc}/u.test(path) &&
    path.split("/").every((part) => part.length > 0 && !part.startsWith(".") && Buffer.byteLength(part) <= 255)
  );
}

export function wikiGitPathOf(page: { title: string; folder: string }) {
  const file = page.title
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-|-$/g, "");
  return [page.folder, `${file}.md`].filter(Boolean).join("/");
}

export function wikiDirectory(input = "wiki") {
  const path = input.trim();
  if (path === "." || path === "/") return ".";
  let start = 0;
  let end = path.length;
  while (start < end && path[start] === "/") start++;
  while (end > start && path[end - 1] === "/") end--;
  const folder = path.slice(start, end);
  if (!safeWikiPath(folder)) {
    throw new ValidationError("Choose a repository folder without hidden paths", "wiki.git_invalid_directory");
  }
  return folder;
}

/** Listings carry the host prefix, while host.remote expects the path on that host. */
export function wikiRepositoryPath(host: GitHostId, input: string) {
  const path = input.trim();
  const repo = repoPathOn(host, path.startsWith(`${host}:`) ? path.slice(host.length + 1) : path);
  if (!repo) throw new ValidationError("Enter a repository path on the connected host", "wiki.git_invalid_repository");
  return repo;
}

export function wikiBranch(input: string) {
  const branch = input.trim();
  if (!validBranch(branch)) throw new ValidationError("Choose a valid Git branch", "wiki.git_invalid_branch");
  return branch;
}
