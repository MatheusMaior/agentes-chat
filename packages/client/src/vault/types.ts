/**
 * The Vault as the apps see it (ADR 0144). Never a password or a key: once saved, a value never comes back to an app
 * (§2); only agents' computers get one, sealed for them.
 */

export type VaultItemKind = "login" | "key" | "certificate" | "contact";
export type VaultScope = "personal" | "team";
export type VaultMatch = "exact" | "site";

/** Who has access to an item (or the default of a connection's items). */
export interface VaultAccess {
  /** Team items: everyone in the workspace. Ignored for personal items. */
  everyone: boolean;
  roleIds: string[];
  userIds: string[];
  /** Every agent may use it (for a personal item: any agent, when its owner is the one asking). */
  allAgents: boolean;
  agentIds: string[];
}

export interface VaultContactFields {
  fullName?: string;
  company?: string;
  /** CPF, CNPJ, VAT or any tax id. */
  document?: string;
  email?: string;
  phone?: string;
  address?: string;
  address2?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  country?: string;
}

/** A certificate as the app sends it (`file` in base64). It never comes back. */
export interface VaultCertificateInput {
  /** Ends in .pfx, .p12 or .pem. */
  fileName: string;
  file: string;
  password?: string;
}

export interface VaultItem {
  id: string;
  kind: VaultItemKind;
  scope: VaultScope;
  /** Owner of a personal item. */
  ownerUserId: string | null;
  title: string;
  description: string;
  /** Login: `https://host[:port]`. */
  website: string | null;
  match: VaultMatch;
  username: string | null;
  /** Key or certificate: the variable name. */
  keyName: string | null;
  /** Key: the last 4 characters, to tell keys apart. Certificate: its file's name. */
  keyHint: string | null;
  /** Login, key or certificate: a value is saved. */
  hasSecret: boolean;
  /**
   * A contact's fields, only on its own page (`item`): the list (`overview`) never has them, so a contact's row shows
   * its title and description. Null for logins and keys.
   */
  contact: VaultContactFields | null;
  /** null = built-in. */
  connectionId: string | null;
  /** The source's brand name when external (`1Password`). */
  sourceName: string | null;
  /** External items follow their connection's access until someone changes theirs. */
  accessFromConnection: boolean;
  /** The access that applies now (the connection's when `accessFromConnection`). */
  access: VaultAccess;
  /** Gone from its source at the last sync. */
  missing: boolean;
  createdByUserId: string | null;
  createdByAgentId: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** What the viewer may do with it. */
  can: { edit: boolean; delete: boolean };
}

export type VaultUseAction = "fill" | "key" | "read" | "create" | "edit";

export interface VaultUse {
  id: string;
  action: VaultUseAction;
  agentId: string | null;
  /** The person who showed, copied, created or edited it. */
  userId: string | null;
  /** The person an agent worked for. */
  onBehalfOfUserId: string | null;
  /** A routine's name when a routine was behind it. */
  routineName: string | null;
  /** Where a login was typed (`https://host`). */
  origin: string | null;
  at: string;
}

export interface VaultItemDetail extends VaultItem {
  uses: VaultUse[];
  /**
   * A contact whose saved fields can't be read on this server (sealed with a key it no longer has): `contact` is null,
   * and a person who manages it saves its fields again.
   */
  unreadable: boolean;
}

export type VaultConnectionStatus = "ready" | "error" | "syncing";

export interface VaultConnection {
  id: string;
  kind: string;
  /** Brand name (`1Password`). */
  name: string;
  /** Its credential may only read: agents save no new login there until it is connected again with one that writes. */
  readOnly?: boolean;
  scope: VaultScope;
  ownerUserId: string | null;
  /** What it reads (a vault's or a folder's name). */
  label: string;
  /** Non-secret settings shown on screen (server address, folder…). */
  config: Record<string, string>;
  /** Default access of its items. */
  access: VaultAccess;
  status: VaultConnectionStatus;
  /** A `VaultSourceErrorCode` when `status` is `error`. */
  errorCode: string | null;
  itemCount: number;
  /** Items where it reads that its last sync left out, and why (`organization` or `unreadable`). */
  leftOut?: { count: number; reason: "organization" | "unreadable" } | null;
  syncedAt: string | null;
  can: { edit: boolean };
}

export interface VaultConnectField {
  id: string;
  kind: "text" | "secret" | "url" | "email" | "choice";
  label: string;
  required: boolean;
  placeholder?: string;
  choices?: { value: string; label: string }[];
  initial?: string;
}

export interface VaultSourceInfo {
  kind: string;
  name: string;
  kinds: VaultItemKind[];
  steps: string[];
  fields: VaultConnectField[];
  warning?: string;
  helpUrl?: string;
}

export interface VaultOverview {
  items: VaultItem[];
  connections: VaultConnection[];
  sources: VaultSourceInfo[];
  /** The viewer may create team items and team connections (`manage_credentials`). */
  canManageTeam: boolean;
}

export interface VaultItemInput {
  kind: VaultItemKind;
  scope: VaultScope;
  title: string;
  description?: string;
  website?: string;
  match?: VaultMatch;
  username?: string;
  /** Login password or key value. */
  secret?: string;
  keyName?: string;
  certificate?: VaultCertificateInput;
  contact?: VaultContactFields;
  access?: VaultAccess;
}

export interface VaultItemPatch {
  title?: string;
  description?: string;
  website?: string;
  match?: VaultMatch;
  username?: string;
  /** A new value; absent keeps the saved one. */
  secret?: string;
  keyName?: string;
  /** A new file with its password, in place of the saved one. */
  certificate?: VaultCertificateInput;
  contact?: VaultContactFields;
  access?: VaultAccess;
  /** External items: go back to the connection's access. */
  accessFromConnection?: boolean;
}

/** A passwords file to import, or with `dryRun` to count. `access`: the new logins' (absent: the scope's default). */
export interface VaultImportInput {
  csv: string;
  scope: VaultScope;
  dryRun: boolean;
  access?: VaultAccess;
}

export interface VaultImportResult {
  added: number;
  updated: number;
  skipped: { reason: "duplicate" | "not_https" | "no_password" | "invalid"; count: number }[];
  /** The file's format, as recognized. */
  format: "chrome" | "1password" | "bitwarden" | "generic";
}

/** Several keys at once (an imported .env): one access for the new ones. A saved key keeps its own. */
export interface VaultKeysImportInput {
  scope: VaultScope;
  access?: VaultAccess;
  /** `replace`: a key already saved under this name in this scope takes the new value. Otherwise it is left. */
  keys: { keyName: string; secret: string; replace: boolean }[];
}

export interface VaultKeysImportResult {
  added: number;
  replaced: number;
  /** Already saved, and not asked to be replaced. */
  skipped: number;
}

export interface VaultConnectInput {
  kind: string;
  scope: VaultScope;
  input: Record<string, string>;
  access?: VaultAccess;
}

export interface VaultConnectionPatch {
  access?: VaultAccess;
  /** New credentials (reconnect). */
  input?: Record<string, string>;
}

/** An item the person keeps in the Vault that answers an agent's request: what they know it by, never its value. */
export interface SecretRequestSaved {
  id: string;
  title: string;
  username: string | null;
  /** On a card for several items: the one it answers. */
  index?: number;
}

/** "Save to the Vault" on a secret request's card, sent after the box was delivered. */
export interface SecretToVaultInput {
  value: string;
  /**
   * Logins: the username the person kept on the card ("" = none, even when the agent suggested one). Absent: the
   * request's own. The cards always send it for a site's password.
   */
  username?: string;
  scope: VaultScope;
  allAgents: boolean;
  agentIds: string[];
}
