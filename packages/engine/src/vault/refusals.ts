import { SECRET_NAME, vaultRule, vaultRuleLabel } from "@agenteschat/adapters";
import { cutText } from "../format";
import { place as appPlace } from "../places";
import type { ToolOutput } from "../tools/types";
import { neutralizeUntrusted } from "../untrusted";
import type { VaultPlace } from "./service";

/**
 * Why the Vault refused an agent (ADR 0144). The message is English, for the model, and says what to do next. It
 * never says that an item the run may not see exists: an item hidden from the person behind the run (or from a run
 * nobody is behind) is `not_found`, the same as one that never existed.
 */
export type VaultRefusalCode =
  | "not_found"
  | "not_shared"
  | "wrong_site"
  | "missing"
  | "no_value"
  | "source_error"
  | "no_person"
  | "not_allowed"
  | "read_only";

export class VaultRefusal extends Error {
  constructor(
    readonly code: VaultRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = "VaultRefusal";
  }
}

/** What `vaultItemName` reads of an item: only what the engine checked when it was saved. */
export interface VaultItemNaming {
  id: string;
  kind: string;
  website: string | null;
  match: string;
  keyName: string | null;
}

/**
 * How the agent's tool text names an item outside `vault_list`'s blocks (ADR 0144 §4, ADR 0117): its kind and id, a
 * login's site (the host of its rule, parsed from the saved HTTPS origin) and a key's or a certificate's variable name
 * (checked against `SECRET_NAME`). Never its title, description or username, which people, agents, password managers and CSV files
 * write: those reach the model only in an `untrustedBlock`. Lowercase, for the middle of a sentence (`named`
 * capitalizes it).
 */
export function vaultItemName(item: VaultItemNaming): string {
  if (item.kind === "login") {
    const rule = item.website ? vaultRule(item.website, item.match === "site" ? "site" : "exact") : null;
    return rule ? `the login ${item.id} for ${vaultRuleLabel(rule)}` : `the login ${item.id}`;
  }
  if (item.kind === "key") {
    return item.keyName && SECRET_NAME.test(item.keyName)
      ? `the key ${item.keyName} (${item.id})`
      : `the key ${item.id}`;
  }
  if (item.kind === "certificate") return `the certificate ${item.keyName} (${item.id})`;
  return `the contact ${item.id}`;
}

/** `vaultItemName` at the start of a sentence. */
export const named = (item: VaultItemNaming) => {
  const name = vaultItemName(item);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
};

/**
 * A place in plain words, for the agent's tool text: `the Vault`, or `1Password · "Agents"`. The label is what the
 * people who run the workspace's password manager called their vault or folder, so it is shown, but as one short
 * quoted line with every envelope marker neutralised (ADR 0117).
 */
export function vaultPlaceName(place: VaultPlace): string {
  if (!place.connectionId) return place.name;
  const label = cutText(
    neutralizeUntrusted(place.label ?? "")
      .replace(/\s+/g, " ")
      .trim(),
    60,
  );
  return label ? `${place.name} · ${JSON.stringify(label)}` : place.name;
}

/**
 * The longest code an approval may lend its approver's personal key to: the card shows it whole, with room for the
 * line that says what approving lends (`APPROVAL_DETAIL_CHARS`).
 */
export const VAULT_APPROVED_CODE_MAX = 1500;

/** The way on when a login or a key is missing: the card itself, in the same turn (`request_secret`), never steps. */
export const ASK_CARD =
  "Need a login or a key that isn't here: call request_secret now, in this turn. Its card asks for it, or offers the one the person keeps in the Vault to share with you in one press.";

/** The way on for a run that can't open that card (`request_secret` is held back in it): a person adds it. */
export const ASK_PERSON = `request_secret isn't yours to use in this run, so don't call it: tell the person which login or key is needed and that someone adds it in ${appPlace("vault")}.`;

/** `ASK_CARD` when the run may open the card, else `ASK_PERSON`. */
export const askLine = (mayAsk: boolean) => (mayAsk ? ASK_CARD : ASK_PERSON);

/** The way on for an item when no card gets it: a certificate, or a run that may not open one. */
const noCard = (item: VaultItemNaming) =>
  item.kind === "certificate"
    ? "request_secret never takes a certificate, so don't call it."
    : "request_secret isn't yours to use in this run, so don't call it.";

const NOT_FOUND = `No Vault item like that is shared with you. Look with vault_list. ${ASK_CARD}`;

export const refuse = {
  notFound: (message = NOT_FOUND) => new VaultRefusal("not_found", message),
  notShared: (item: VaultItemNaming, mayAsk: boolean) =>
    new VaultRefusal(
      "not_shared",
      mayAsk && item.kind !== "certificate"
        ? `${named(item)} is in the Vault but not shared with you. Call request_secret for it now: when the person manages it, its card shares it with you in one press. Otherwise someone who manages it adds you in ${appPlace("vault")}.`
        : `${named(item)} is in the Vault but not shared with you. Someone who manages it adds you in ${appPlace("vault")}: tell the person. ${noCard(item)}`,
    ),
  /**
   * A key personal to someone who isn't behind this run, who picked this agent for it. `byCard`: the call came
   * through a card, so another call brings one its owner may approve (`VAULT_APPROVED_CODE_MAX`).
   */
  personalOf: (item: VaultItemNaming, owner: string, byCard: boolean) =>
    new VaultRefusal(
      "not_shared",
      `${named(item)} is ${owner}'s personal key: it works only in runs ${owner} starts${byCard ? `, or in a command of at most ${VAULT_APPROVED_CODE_MAX} characters that ${owner} approves on its card` : ""}. Ask ${owner} to make it a team key shared with you, or to write to you here. It is already shared with you, so don't ask anyone to share it.`,
    ),
  /** The asker's own key, in a right hand's run away from their DM (ADR 0137). */
  ownAway: (item: VaultItemNaming, owner: string) =>
    new VaultRefusal(
      "not_shared",
      `${named(item)} is ${owner}'s personal key. Here you answer where others read along, so a person's own keys stay out: tell ${owner} to ask you in your direct messages, where it works. Don't suggest making it a team key.`,
    ),
  keyNotFound: (name: string, mayAsk: boolean) =>
    new VaultRefusal(
      "not_found",
      mayAsk
        ? `No key named ${name} is shared with you in the Vault. Call request_secret now: its card asks for it, or offers the one they keep there to share in one press.`
        : `No key named ${name} is shared with you in the Vault for this run. ${ASK_PERSON}`,
    ),
  wrongSite: (label: string, host: string) =>
    new VaultRefusal("wrong_site", `This login is for ${label}. The page is on ${host}, so it isn't typed there.`),
  noWebsite: () =>
    new VaultRefusal("wrong_site", "This login has no HTTPS website saved, so it can't be typed anywhere."),
  missing: (item: VaultItemNaming, source: string) =>
    new VaultRefusal(
      "missing",
      `${named(item)} is gone from ${source} since the last sync. Ask the person to put it back, or use another one.`,
    ),
  noValue: (item: VaultItemNaming, mayAsk: boolean) =>
    new VaultRefusal(
      "no_value",
      item.kind === "certificate"
        ? `${named(item)} can't be read here. Tell the person: someone saves its file again in ${appPlace("vault")}.`
        : mayAsk
          ? `${named(item)} has nothing saved to use. Call request_secret for it now.`
          : `${named(item)} has nothing saved to use. ${ASK_PERSON}`,
    ),
  sourceError: (source: string, reason: string) =>
    new VaultRefusal("source_error", `Couldn't read it from ${source}: ${reason}`),
  sourceWrite: (place: VaultPlace, reason: string) =>
    new VaultRefusal("source_error", `Couldn't save it in ${vaultPlaceName(place)}: ${reason} Nothing was saved.`),
  readOnly: (place: VaultPlace) =>
    new VaultRefusal(
      "read_only",
      `This ${place.name} token can only read, so nothing was saved or changed in ${vaultPlaceName(place)}. Tell the person: someone who manages that connection creates a token that can also write there and reconnects it in ${appPlace("vault_connections")}. Until then, new logins go in the Vault (\`save_in\`: "vault").`,
    ),
  noPerson: () =>
    new VaultRefusal(
      "no_person",
      "Nobody is behind this run, so there is no one to save it for. Do it when a person asks.",
    ),
  notAllowed: (why: string) => new VaultRefusal("not_allowed", why),
};

/**
 * A Vault refusal as a tool's answer, in its own words (which never say an item hidden from the run exists) with its
 * code (`vault.<code>`); null for any other error, which the tool answers its own way.
 */
export function vaultRefusalOutput(error: unknown): ToolOutput | null {
  if (!(error instanceof VaultRefusal)) return null;
  return { content: error.message, isError: true, data: { code: `vault.${error.code}` } };
}
