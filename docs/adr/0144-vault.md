# 0144. The Vault: logins, keys and contacts agents use, personal or the team's, from any source

- Status: Accepted (built: the server, the runner, the web and the phone app)
- Amended 2026-11-12: §2, a routine's own run uses the keys its creator allowed for it
- Amended 2026-11-16: §2, a run a routine's work or report woke uses the keys listed for that routine
- Addendum, 2026-11-10: §9, logins agents save in a connected password manager (sources may write)
- Addendum, 2026-11-11: §11, keys from a .env file, and moving an item between Personal and Team
- Addendum, 2026-12-10: a key's owner approves one command with it; refusals say the real reason
- Amended 2026-12-08: §6, the card asks at once, takes a username, and shares what the person already keeps; §7, the
  Vault is a line of Settings of its own
- Addendum, 2026-12-25: a new team item starts with every agent
- Date: 2026-11-03
- Amends: ADR 0027 (§7: a site's password is kept in the runner's memory only, never in `store.json`; a request may
  carry a username and ask for a code; the card can save the value to the Vault), ADR 0040 and 0054 (the browser
  types a Vault login), ADR 0133 (Chrome's own password manager is off in agent profiles)
- Builds on: ADR 0007 (sealed values at rest), ADR 0002 (adapters and modules), ADR 0053 (who is behind a run),
  ADR 0085 and 0125 (roles as an audience), ADR 0110 (browser profiles), ADR 0117 (injection hardening)
- Code: schema `packages/db/src/schema/vault.ts` (`vault_items`, `vault_connections`, `vault_uses`), migration
  `0214_vault`; engine `packages/engine/src/vault/*` (access, items, connections, sync, CSV import, keys import,
  uses, the agent tools in `tools.ts`); sources `packages/adapters/src/vault/*` (the port `source.ts`, the site rule `site.ts`,
  `onepassword.ts`, `bitwarden.ts`); the box's additional data `vaultAad` in `packages/adapters/src/secret-box.ts`;
  protocol 45 (`VAULT_PROTOCOL`, `vault.key`, `agentes:type_vault`, `exec.vault`), protocol 48 (`vault.password`) and
  the runner's in-memory store
  `apps/server/runner/vault.ts`; routes `apps/server/src/routes/app/vault.ts`; client `packages/client/src/vault/*`;
  web `apps/web/src/components/vault/*`; phone `apps/mobile/src/features/vault/*`

## Context

Agents sign in to sites, call APIs and fill in forms for people. Until now each password or key reached them through
a request card (`request_secret`, ADR 0027): typed by one person, for one run, kept on the computer. Nothing was kept
for next time, nothing could be shared with a team, and the values people already keep in a password manager
weren't reachable. A site's password also sat in the runner's `store.json` as plain text.

People need one place for what agents use, which works for a team (who may use what, on whose behalf) and for one
person (my own logins, used only when I ask), and which reads the password manager a company already has.

## Decision

### 1. What the Vault holds

- **Login**: website, where it may be typed (`exact`, the default: that origin only; or `site`: any HTTPS page of
  the same registrable domain, by the public suffix list with private suffixes, so one `*.github.io` site never fills
  another's), username, password.
- **Key**: a variable name (`SECRET_NAME`, never a reserved name), a description, the value.
- **Certificate**: a `.pfx`, `.p12` or `.pem` file with its password (addendum of 2026-12-25 on certificates).
- **Contact**: name, company, tax id, email, phone and address. Not a secret: agents read the fields and type them.
  Still sealed at rest, as personal data.

No authenticator seed is stored: a login that keeps its second factor next to its password stops being two factors.
A code from a text message or an email is asked of the person when it's needed (§6).

### 2. Personal or the team's, and one rule for use

Each item is **personal** (its owner alone sees, edits and deletes it) or **the team's** (created and edited
with `manage_credentials`; its audience, everyone or roles or people, says who sees it). Each item also lists the
agents that may use it, or all of them.

An agent may use an item in a run when:
- the agent is on the item's list; and
- personal: the person behind the run (who asked, else the routine's creator, ADR 0053) is the owner;
- team: that person is in the audience, or nobody is behind the run and the audience is everyone.

The check runs at every use, with no cache: someone who leaves a role or the workspace stops counting at once. A
person who leaves takes their personal items and connections with them. New team items start open to everyone and
to every agent (amended 2026-12-25, addendum below); an item saved from a request card, or from the
page an agent sends to an outside chat (ADR 0187), starts with the agents that card or page names.

**A saved value never comes back to a person.** Once a password or a key is saved, no answer carries it to anyone:
not its owner, not the people who manage credentials. An item's page says one is saved (a key, by its last four
characters), and changing it means typing a new one. Only an agent's computer gets it, sealed for one use (§4), so a
value leaves a person's screen once, as it is typed, and never comes back to one. A contact isn't a secret:
whoever sees the item reads it.

Two narrower rules:
- **Routines type logins but give no key to a command.** A run a routine feeds (ADR 0053 §3: its own run, or one its
  report or work woke) never sends a credential, and a command holding a key could send it anywhere, so `run_code`
  with `keys` is refused there ("A routine can't use Vault keys in commands…"). A saved login it may still type in
  the browser: that value never reaches the model or a command.

  *Amended 2026-11-12:* a routine's own run may put a key in a command when its creator allowed that key for it, the
  same way its connected-app actions are its own (ADR 0053 §2 addendum of 2026-11-03). The allowed keys are kept with
  its own actions as `vault:NAME` (`routines.own_actions`, no migration): set by `create_routine`/`update_routine`'s
  `keys` (who decides the agent's approvals, as for `own_actions`), or kept from a card by "Sempre nesta rotina". A
  key it wasn't given asks a person first: the Tool Gateway opens the card for that command (`routineKeysAllowed`,
  `routineKeysKind`), the run waits, "Permitir" runs that one command with the keys and "Sempre nesta rotina" adds them
  to the routine. At "Nunca perguntar" (ADR 0173) any key its creator may use goes without a card; at "Sempre
  perguntar" every key asks. `vaultKeysFor` checks again (the last line): the creator still decides the agent's
  approvals and every key is listed, or a person approved this command. Values go as before: released for the
  routine's creator, sealed to one command, redacted, its use recorded. A run that what a routine read woke (an
  inbound email, a webhook, a report) still gets none, now with one way out ("Ask for it in the routine's
  conversation"). The routine's page lists its keys ("Chaves do Vault que usa", web and phone), each taken out with
  its ×.

  *Amended 2026-11-16:* a run that a routine's work or report woke may put a key in a command when that key is listed
  for the routine (`vault:NAME`), whichever agent runs the command: the routine's own, in the conversation its report
  woke, or a teammate its run handed a step to (`tell_agent`, `ask_agent`, a message). A routine that splits its job
  between agents (one plans, another runs the script that calls an API) otherwise stopped at that step every run,
  whatever its creator had set up, and the refusal's words ("Ask for it in the routine's conversation") made the
  agent ask for a go-ahead in the chat that no message could give. The conditions (`routineKeysLent`, checked in
  `vaultKeysFor`): every key of the command is listed for the routine the run's chain roots in (`authority.brief`,
  followed through the server's links, never text) and its creator still decides its agent's approvals. The Vault's
  own rule stays on top: the key is released for the routine's creator and only to an agent it is shared with.
  "Nunca perguntar" opens no other key there, and a key off the list is refused with what a person sets up once
  (`ROUTINE_KEYS_NOT_LENT`); an agent at "Sempre perguntar" asks a person for the command as for any other, and the
  one a person approves runs with its keys. What this accepts: text from outside that reached the routine's work can now reach a
  command holding a listed key in a teammate's run, as it already could in the routine's own run; the list is the
  creator's choice of which keys carry that risk, per routine.
- **A shared browser profile (ADR 0110) takes only what all its agents may use, for anyone.** A session signed in
  there is every granted agent's, whoever each one works for, so a personal login is never typed in one, nor a team
  login open only to some people or roles; a team login open to everyone, only when it is shared with all agents or
  with each agent the profile is granted to (the grants read at the fill).

What agents change: a contact they keep for the person behind the run, a login's username, an item's description,
on that person's own items, or on the team's only when that person manages credentials, as in the app. An agent
deletes only what it saved itself; everything people saved, people delete in Settings › Vault.

### 3. Sources

A source (`VaultSource`, `packages/adapters/src/vault/source.ts`) connects, lists metadata and reveals one value on
demand; one that can also keeps a new login and changes one it holds (§9). Nothing else knows which source an item comes from: access, history, the box to the computer and the
runner's checks are the same for all.

- **Built-in**, always on, needs only Postgres: values sealed like every org credential (ADR 0007), with additional
  data that binds org, item, owner and version (`vault-item|org|item|owner|version`), so a row moved or restored onto
  another owner doesn't open.
- **1Password**: a service account the person creates with access to one vault only (the connection refuses one
  that sees more). Overviews are listed every 10 minutes; a full item is read only when it's new or changed, since
  service accounts have read limits. Passwords are read at use and kept nowhere.
- **Bitwarden and Vaultwarden**: a client of their API written here (no CLI to download), with the account's API key
  and master password, reading the logins of one folder. The master password opens the whole account, so the screen
  asks for an account made only for agents. A self-hosted server's address is typed by a person, so every request
  goes through the server's guarded fetch (`publicHttpsFetch`): https only, every address the host resolves to
  public, the socket pinned to the address checked, no redirect; a refused address is `invalid_input`. The key
  derivation the account's server asks for is capped (Argon2id's memory times its iterations at most 256 MiB, e.g.
  64 MiB with 4 iterations; heavier is `unsupported`) and runs one at a time per workspace, two at most across the
  process; every call into a source has a 60 s deadline.
- **Modules** add sources through `AgentesModule.adapters()` (`vaultSources`, merged by kind).

A source's items are indexed (`vault_items`, metadata only) and follow the connection's default access until someone
changes theirs. An item gone from its source is marked missing, not deleted, so its history stays. The workspace's
item limit counts them too: at it, the items already indexed stay and new ones wait, the connection showing
`too_many_items` ("Remove items before syncing more") until a later sync finds room; what is missing is decided by
the source's list alone.

### 4. Filling without asking

A saved login is typed without a person's yes each time. The guards are elsewhere:

1. **The model never gets a value.** Tools return names, sites and usernames; a value never enters a tool argument
   or result, a message, a log, an audit row, an event or an outbox payload.
2. **A one-use key in the computer's memory.** For each fill the engine asks the agent's runner for a key
   (`vault.key`, protocol 45). The runner keeps the private key in memory only, for 2 minutes and one opening, in the
   agent's own worker in system mode, so root never sees the value. The server seals the password to it with the
   ADR 0027 box and additional data `agentes-vault|v1|key|agent|fill:<rule>`, which the runner rebuilds from its own
   record: a box replayed to another key, agent or site rule doesn't open.
3. **The runner checks the frame that owns the field, when it types.** In one browser invocation it focuses the
   field, checks that its frame's origin and every ancestor's match the rule, that it is a password field and that
   neither its form nor a submit button of it (`formmethod`) sends by GET, marks that field with a one-time
   attribute, fills the element carrying the mark (a page that moved on has none) and takes the mark off. The value
   is dropped when the batch ends. The page's own scripts can patch the DOM the check reads; they can't fake
   `location`, `ancestorOrigins` or `top`, so what the check guarantees is the origins the value goes to, and the
   field checks catch honest mistakes (a script of the rule's own site could read the field anyway). A field inside
   an embedded frame (the ref is the frame itself) gets nothing (`in_frame`): the agent asks the person to sign in
   there through the browser hand-off (`browser_ask_person`).
4. **A typed value doesn't leave in an address.** Before a password is typed, its Chrome pauses every request and
   the fill waits until Chrome acknowledged that on every page and frame, those opened since an earlier fill too
   (unconfirmed, or refused by one still open: nothing is typed); for 2 minutes then, a request whose URL carries
   the value (raw or encoded) is stopped, and the agent is told. A fill that was refused takes the guard back.
   A dedicated worker has no `Fetch` of its own and its requests pause on its page's session, so it isn't asked;
   an audio or paint worklet neither. A session Chrome dropped without a detach ("Session with given id not found")
   is forgotten (a tab or a browser-level worker is attached again). A DevTools connection that closed while Chrome
   runs is made again before the guard is armed, with the guards, page size and passkey refusal it held; when it
   can't be made within the guard's 3 s, Chrome restarts on its page and the agent is told to read the page and type
   again (`browser_restarted`), with no person needed. The runner logs once why a connection closed (its code) and
   why a guard wasn't ready (which kind of target and Chrome's error, never an address).
5. **Replies are redacted.** For 10 minutes the value is removed from every browser reply and error, browser
   profiles' included.
6. **Chrome keeps nothing.** Its own password manager, sign-in and form autofill are off in every agent profile.
7. **Every use is recorded** on the item (who, where, for whom) and in the audit log.

Keys follow the same path to step 2, then go into the environment of one command only (`run_code` with `keys`,
`exec.vault`), with its output redacted, and are kept nowhere; in a run a routine feeds, only on §2's terms. Computer brains,
whose own shells can't take a value for one command, reach the same path through a tool. A key's use is recorded
once the computer took the command with it: an answer came back (any exit code), or none did (the link dropped, no
answer in time). Not when the command never reached the computer or the runner refused it before opening the keys
(the command policy, a switch, a key it couldn't open).

What agents read of an item (its title, username, description, a contact's fields) was written by people, agents,
password managers or CSV files: `vault_list` gives each item's text in its own `untrustedBlock` and counts as
reading outside text (ADR 0117). No other tool text carries it: refusals, `vault_save`'s answers and a browser plan's
report name an item by its id and what the server checked when it was saved, a login's site and a key's variable
name (`vaultItemName`: "Typed the Vault login for github.com"). `vault_list` records a read only for the contacts it
shows.

### 5. What it doesn't protect against

- **The agent's own code on the same computer.** A key exists for its commands to use. A typed password sits in the
  page, which a script running as the same user can read through Chrome's debugging port. Redaction, the outbound
  checks (ADR 0117) and the field going unreadable to the agent's tools narrow it; running the browser as another
  system user would close it, and is left for when browser profiles move to their own users (ADR 0110, phase 2).
- **The server itself.** It opens built-in values and uses the connections' credentials, as it does for model keys.
  The database alone opens nothing; the database and the server's key together open everything. A module can keep
  that key in a KMS (ADR 0007).
- **An agent already signed in** can do wrong things with the session, as a person could. Sensitive actions keep
  asking for approval (ADR 0015).
- **A session stays in the agent's browser.** A session an agent opens stays in its own browser for its later work,
  so on an agent several people use, people give it logins meant to be shared, not personal ones.

### 6. The request card

`request_secret` keeps its card and gains:
- **Save to the Vault**, checked by default for a site's password and for a key, never for a file or a code:
  personal or the team's (the team's only with `manage_credentials`), and the agents that may use it, starting with
  the one that asked. The card delivers the box as before and then sends the value once, over TLS, to be sealed in
  the Vault: the only moment the server gets a value a person typed.
- A **username** the agent gives when it knows it, shown on the card and kept with the login.
- A **label** in the agent's words ("Senha da Conta Google"). The `name` is the agent's own: people read the label, or
  one the apps derive from the kind and site, on the card, in notifications, the Vault, the audit and Atividade.
- A **code** mode (`digits`), with one box per digit, typed by the runner into one field or one field per digit.

*Amended 2026-12-08:* what an agent needs from a person is one ready card, never steps. An agent that lacks a login or
a key calls `request_secret` in the same turn, and every refusal of the Vault's says so instead of "save it in
Settings". A site's login asked with no username takes the username on the card too, beside the password: it goes to
the agent with the delivery and to the saved login (`typed_username`), never into the card others read. When the person
already keeps a login for that site (of that username, when given) or a key of that name, which they manage and the
agent can't use yet, the card lists it first: one press shares it with that agent and answers the request
(`vault_item_id`, nothing sent to the computer), and "Type another one" opens the fields. One the Vault already shares
with the agent opens no card at all: the agent hears to use it, once per run, and a second ask opens the card.

*Amended 2026-12-24:* the card also offers, after those, a key whose name differs only by generic endings (API, KEY,
TOKEN, SECRET, ACCESS: `ACME_TOKEN` for `ACME_API_KEY`), including one the agent may already use. Its title carries the
key's own name, since it may be the other half of a pair. It is never used without the press, and the agent then hears
that name.

*Amended 2026-12-08:* a value now gets in a third way, besides Settings, Vault and the request card: a page opened
from a link in an outside chat (ADR 0187 §12, the `secret` view). For the Vault, the right hand names what is saved
(a login or a key, its site or variable name, personal or the team's, the agents) and the person types only the value
there; for an agent's request, the page delivers and saves as this card does. Either way it is the same single TLS
send, sealed on arrival, and never in the chat.

A site's password from a request is no longer written to `store.json`: the runner keeps it in memory for 15
minutes (`SITE_SECRET_TTL_MS`, the protocol's), and drops any site entry left in the file when it loads. The server
counts it gone after the same 15 minutes: the agent isn't told it still holds it, the agent's page doesn't list it,
a new request doesn't "replace" it, and an agent that tries to type it hears plainly that it was kept in memory only
and is gone (ask again, or save it to the Vault). Keys and files asked with `request_secret` (`env`, `file`) are
unchanged.

### 7. Screens

In Portuguese the feature is called **Cofre**; every other language keeps **Vault** as its name.

Settings › Vault, on the web and the phone, a line of its own in the main list (*amended 2026-12-08*: it was a tab of
Connectors, and people looking for it didn't find it there; its address is the same): Team, Personal and Connections, each item with who may use it and its
last use (a contact by its title and description: the list carries no contact's details, so it opens no contact's
seal); an item's page with its fields (a password or a key always behind its dots, §2; a contact whose saved
details don't open on this server says so, and is never changed on top of nothing, for a person to save them again),
who has access in one sentence and its recent uses; a new item on that same page, empty (its kind and fields, who may
use it beside them); a CSV import from a browser or password manager export (web), which keeps nothing of the file;
and one card per source to connect, generated from what the source describes.
The apps reload the Vault on `vault.changed`, sent when an item, a connection or an access changes, never for a use
alone (a fill, a key or a read): agents at work don't make every open app reload it.

### 8. Passwords agents make

An agent making an account of its own needs no person: asked to invent a password, a person gives one the agent can't
keep, and a form sent with a password nobody kept is a locked account. `browser_make_password` (browser and `vault:write`
scopes) and, for what a command uses, `vault_make_password` (a key, through `run_code`'s `keys`):

1. The engine makes a key pair for this one call and sends `vault.password` (protocol 48, `VAULT_PASSWORD_PROTOCOL`)
   with its public half, the agent's rules (`length`, `classes`) and a request id. An older runner never gets it, and
   the agent reads that its computer needs an update.
2. In the agent's own process (its worker in system mode) the runner makes the password from the OS's random source,
   at least one character of each class, and answers it sealed with the ADR 0027 box, bound by `madePasswordAad`
   (request and agent). Root, the hub and anything relaying hold a box. No command line, log, argument or tool result
   carries the value, and the model never sees it.
3. The engine opens the box in memory and seals the value into the Vault, as the card's "Save to the Vault" does for a
   person's value (§5: the server sees built-in values, the database alone opens nothing). Only then is it typed.
4. Typing is the ordinary login path of §4 (`agentes:type_vault`, once per field, password and confirmation): the same
   origin, frame and field checks, guard, redaction and use record.

Saving comes first so no form can go out with a value the Vault doesn't hold. A save that fails types nothing. A fill
that leaves a field empty puts the Vault back as it was and says not to send the form. A password that replaces another
keeps the old one sealed behind it (`previous_secrets`, its own version in its own seal, 5 at most): the site may have
turned the new one down, or a retry may have run after an accepted change, so `undo` brings the old one back. Past 5,
the oldest stays: it is what the site had before any of these tries, and a page's words reach the agent. `undo` puts
what it replaces at the far end, so more of them step through every value and none is lost, and `vault_list` says when
an item has some. A person's new value clears them.

What it makes: for a login, the page's own origin with `match: site`, since sign-up and sign-in are often on different
hosts of one site, and the `username` it must give. The same login again (the person's own first, then the team's) takes the
new value, on the terms of §2, and an agent may always change what it made. A new one is the team's, open to everyone
and to every agent as any new team item (amended 2026-12-25), so a shared browser profile takes it too: the session it
opens stays in the agent's browser for all its work (§5), so the agent's next run needs it whoever asked. It shows in
Settings, Vault with its site and username, where people replace it as any other, and the value comes back to nobody
(§2). Every step is in the audit log, never with the value. Desktop apps stay out: nothing types a password there.

### 9. Logins agents save in a connected password manager

A workspace whose agents' logins all live in 1Password expects a login an agent makes to land there too, and an agent
that can't tell where an item is kept tells people the wrong place. So places are named, and sources may write.

**Every item says where it is kept.** `vault_list` puts the place on each item (`kept in the Vault`, `kept in
1Password · "Agents"`: the brand and what the connection reads, as one short quoted line) and, when a password manager
is connected, lists the places with whether each takes a new login and where a login the agent makes will go. The
tools that answer about one item (`vault_save`, `browser_make_password`) name its place the same way.

**Where a new login goes** (`destinationFor`, `packages/engine/src/vault/agents.ts`), for a password an agent makes
(§8):

1. The place the person named (`save_in` on `browser_make_password`: `vault`, or a connected password manager by its
   name, what it reads, both, or its id). A place that can't take it is refused, saying why; nothing goes elsewhere
   quietly.
2. Else the one connected password manager the run uses by default (the connection's own access gives this agent use
   for the person behind the run) that takes new logins: that is where the agent's logins live.
3. Else the Vault: no password manager, more than one that takes new logins (the agent is told to name one), only
   read-only ones, or one a shared browser profile couldn't type from (§2: the connection must be the team's, open to
   everyone, for every agent of the profile).

The answer always names the place and, when a rule chose it, why. The same site and username again changes the login
where it is: in a password manager when its source can change one (the old password is read first and sealed behind
the row here, `previous_secrets`, so `undo` writes it back, as for a Vault item); when it can't, the new password is
kept in the Vault as a new login and the answer says the one in the password manager still has the old password. A
login made in a password manager follows that connection's access, like everything read from it, and is indexed from
the write's own answer (`indexSourceItem`), so it shows at once, without waiting for the next sync. A key
(`vault_make_password`) is always the Vault's. `vault_save` changes a login's username in a password manager that
takes changes, on the same terms as in the Vault (the owner's own, or the team's for who manages credentials).

Nothing is deleted from a password manager, ever. A login made there whose form was never filled stays, and the next
call replaces its password.

**The same permission as the Vault.** Writing to a password manager needs what writing to the Vault needs (the
`vault:write` scope checked by the tools, §8), replaces only what the run could replace in the Vault (its own, the
person's, or the team's for who manages credentials), and leaves the same trail: `vault.item_created` and
`vault.item_changed` in the audit log with the source's kind, a use on the item, never a value. No value is in a
source's answer, an error or a log: a source returns metadata, and its failures are our words (§3).

**Read-only connections.** A source refuses a write its credential may not make as `read_only`. The engine remembers
it on the connection (`config.readOnly`, cleared when a person connects it again, since `connect` returns a new
config), the connection shows "read-only" in Settings, Vault, Connections, `vault_list` says so, and the rule stops
trying it. The refusal the agent gets says the cause and the way out: the token can only read, and someone who
manages the connection reconnects it with one that also writes. Nothing tells a read-only credential from one that
writes before the first write (1Password's SDK shows no permissions), so it is found then.

What each provider allowed, read in its documentation on 2026-11-10 (no live account was used: the request shapes
are the documented ones, exercised against fakes):

- **1Password, service account token** (what a connection holds). Creates and edits items through the SDK
  (`items.create`, `items.put`; `@1password/sdk` 0.5.0) when the service account was made with read and write access
  to the vault ("Read & Write" on the Developer page; `--vault name:read_items,write_items` in the CLI). Permissions
  can't be changed after creation: a read-only one is replaced by a new service account. A login is created as the
  documented `Login` item (`username` Text and `password` Concealed built-in fields, a website with its autofill
  behavior, notes); a change puts back the item exactly as read with one field's value changed. A refused write is
  recognised by 1Password's words about permissions (documented: "don't have the right permissions"), or a bare 403.
  Docs: <https://www.1password.dev/sdks/manage-items/>, <https://www.1password.dev/service-accounts/get-started/>,
  <https://www.1password.dev/service-accounts/security/>.
- **Bitwarden and Vaultwarden, personal API key and master password.** The API key is the whole account's (scope
  `api`), and the master password gives the account's key, so there is no read-only kind. A new login is a
  `POST /ciphers` as Bitwarden's own clients send it (`CipherRequestModel` in bitwarden/server,
  `cipher.request.ts` in bitwarden/clients): every text an EncString of type 2 under the account's key
  (`bitwarden-crypto.ts`, the primitives the reads use, round-tripped in tests), in the agents' folder, a website
  with its checksum. That endpoint is the product's own API, not a documented public one (the public API covers
  organizations, not items; the documented way is the CLI's `bw create item`, <https://bitwarden.com/help/cli/>),
  as the reads already are. A login already there is **not** changed: `PUT /ciphers/{id}` replaces the whole login
  (passkeys, attachments, custom fields, history), and what this client doesn't read it can't send back.

Left out: saving a person's typed password from the request card (§6) into a password manager (the card's "Save to
the Vault" still means the Vault: where it goes and who may use it are the person's choices on that card, and a
password manager's access is the connection's); keys in a password manager; changing a Bitwarden login; deleting or
archiving anything; a description or notes on a made login; telling a read-only credential before the first write.

### 10. A connection starts open to every agent, and an agent can tell "connected" from "no access"

A team connection used to start with no agent, like a team item, and connecting asked only "the team's or personal".
The person finished connecting, asked an agent for a login, and the agent answered as if nothing were connected: its
empty answer was the same in both cases. The product's defaults are open, and admins narrow them.

- **Default at connect.** A connection made without an access gets `DEFAULT_ACCESS`: `allAgents` for both
  scopes (a team one: everyone in the workspace asks, any agent uses, a personal one: its owner asks, any agent
  uses). `allAgents` is a standing choice, not a list taken that day, so an agent created later is in. Items saved
  by hand kept a team default of no agent until 2026-12-25 (addendum below).
- **The end of connecting.** The same as a tool's: "<name> connected", one sentence on who can use it (the access
  sentence the server's rule gives), "Ajustar" (the connection's default access) and "Pronto". On the phone, the
  same note and buttons on the connect screen.
- **Connections made before.** Nothing changes for them. One no agent may use (`allAgents` off and no agent picked)
  says so on its row, with the way to its access for who manages it.
- **What an agent is told.** `vault_list` adds, for each connection the person behind the run may know of (their
  own personal one, a team one whose audience they are in) that this agent is not shared with: the manager's name
  and the connection's label, team or personal, whether any item was read from it ("has items", never how many),
  and who gives access (its owner, or whoever manages credentials). No item of it, in any form. A connection the run
  may not know exists (§2's `hidden`) is never named.
- **Who changes it.** Unchanged: its owner for a personal one, `manage_credentials` for a team one, checked on the
  server. Anyone else gets "not found".
- The right hand has no Vault tools (`vault:read` is not among its fixed grants), so it gets this only once that
  scope is granted to it. Amended 2026-11-12 (ADR 0137): it holds `vault:read` and `vault:write` like any agent, and
  uses a person's own items and the team items of their audience only in that person's own DM with it.

### 11. Keys from a .env file, and moving an item between Personal and Team

**Import .env.** A project's keys already sit in a `.env` file, and typing them one by one is where people gave up.
In Settings, Vault, "Import" offers the passwords file (§7) and "Import .env", which a new key's form offers too. On
the web and the phone:

1. The person picks or drops a file, or pastes its text. The app reads it there (`parseEnvFile`,
   `packages/client/src/lib/vault.ts`): `NAME=value` lines, an `export ` before a name, `#` comments, blank lines,
   values in double quotes (with `\n`, `\t`, `\"`, `\\`), single quotes or backticks (as written), a quoted value
   over several lines, CRLF, a byte order mark. A JSON object of names and values (text, numbers, booleans) is read
   too. A name written twice keeps its last value, and the review says which. At most 512 KB and 200 keys. A text
   with no such line is refused in place. The server never sees the file.
2. A review lists each key: its name, its value behind dots until asked, and whether it is new, already saved in
   the chosen scope (left as it is unless the person ticks Replace, per key), or can't be a key (a name that isn't
   `UPPER_SNAKE`, a reserved one, no value, a value over 16 KB). Names are not rewritten: a command asks for a
   variable by its exact name.
3. Personal or Team once for all of them (Team only for who holds `manage_credentials`: others get no choice), and
   which agents may use them, with the control a single key has.
4. One request saves them (`POST /vault/keys`, `importVaultKeys` in `packages/engine/src/vault/keys.ts`): every key
   checked as a single one is, all written in one transaction or none. A saved key that is replaced takes the new
   value only: its access and its note stay, since the batch's access was chosen for the new ones. A saved key left
   as it is isn't sent at all. One audit line (`vault.keys_imported`: the scope and the counts) and a use on each
   item, never a value and never a name's value in an error.

**Move.** An item kept here (not a password manager's: those follow their connection) moves between Personal and
Team from its page (`POST /vault/items/{id}/move`, `moveVaultItem`):

- Who: someone who edits the item and holds `manage_credentials`. To the team, that is the permission to write
  there. From the team, it is the permission to edit what is there. So a member's own items stay personal, and a
  team item is taken only by who could have deleted it.
- To Personal it becomes the mover's own, whoever saved it, and nobody else sees it.
- To Team it starts seen by everyone, as a new team item does. People narrow it afterwards on its page.
- Its agents stay as they were, both ways. Moving is how a key someone set up for their own agents becomes the
  team's, and the agents already using it shouldn't stop. What changes is for whom they use it: for its owner
  alone, or for whoever is in its audience (§2). The confirmation says so in one sentence before anything moves.
- A key's name is unique per scope: a move onto a name already there is refused (`vault.key_name_taken`).
- The seal names the owner (§3), so the value and the earlier ones kept behind it (§8) are opened and sealed again
  for the new owner, at a new version, in the same write. A value that no longer opens here stops the move
  (`vault.unreadable`): saved again first, then moved.
- An audit line (`vault.item_moved`: kind, title, from, to) and an edit on the item.

Left out: moving several items at once, moving a password manager's item, renaming keys on import, importing a
`.env` into a password manager, and other file formats (YAML, TOML, a shell script's logic).

### 12. An import's access, and many items at once

A passwords file of a thousand logins imported into the team used to come in open to everyone (the default of §2),
with no way to narrow them but one page at a time. Two changes close that:

- **The passwords import asks for the access** of its new logins, with the control a single item has (the web's
  review step; `access` on `POST /vault/import`, absent meaning the scope's default). A login already saved keeps
  its own, as a replaced `.env` key does (§11).
- **Select** in a tab of items (web and phone) turns the rows into choices, with "Select all" over what the search
  and kind filter show. "Change access" gives every chosen item one access (`PUT /vault/items/bulk/access`,
  `setVaultItemsAccess`); "Delete" deletes them after one confirmation (`POST /vault/items/bulk/delete`,
  `deleteVaultItems`). Each item is checked as a single one is: a personal item takes only the agents, an external
  one stops following its connection's access, and a password manager's item still in it isn't deleted. What the
  person doesn't manage is left and counted in `kept`, never refused as a whole. One audit line per call
  (`vault.items_changed`, `vault.items_deleted`: the count and the first 50 ids) and an edit on each changed item.

Left out: undoing an import as one step (rows carry no import id; selecting and deleting them does the same).

## Consequences

- Agents find what they need before asking (`vault_list`), and a password typed once in a card can serve the next
  time.
- Old runners (protocol < 45) never receive a Vault value; the agent is told the computer needs an update.
- More values pass through the server than with request cards alone. The Vault is opt-in per item, and the card says
  so.
- Left for later: the browser under its own system user, usage alerts to an item's owner (first use on a new site,
  bursts), Bitwarden organization collections, 1Password's desktop app as a source.

## Addendum (2026-12-02): keys for a local MCP server, through the runner

An MCP server that runs as a program on the agent's computer (stdio, picked per agent: ADR 0032, addendum 2026-12-02) often needs a token. Until now it got one only from the owner's inline `env` in `~/.claude.json`, or from files and wrapper scripts the agent's shell could read.

- **What can be given.** Per picked stdio server, Vault keys by variable name (`agents.own_mcp_servers[].keys`, at most 10). Only whoever connected the computer adds one, only to an agent that may see the Vault (`vault:read`), and only a key shared with that agent that the person may hand on (the team's or their own); anyone who manages the agent takes one away. The page suggests the server's `needs`.
- **Released per turn** (`ownMcpFields`): for the person behind the run, as a command's keys are (`releaseVaultKeys`); each use recorded (`recordVaultUse`, action `key`). A run a routine feeds gets only the keys the routine lends (`routineKeysAllowed`, `routineKeysLent`). A server whose keys aren't released is left out of that turn. A warm start releases nothing and isn't sent when a server has keys.
- **Sealed to its use.** One `vault.key` per turn; each box is bound to the server and the variable (`VaultUse` kind `mcp`, `vaultAad` `mcp:<server>:<name>`), so it never opens as a command's `env`, for another server, another agent or another key.
- **Opened on the runner, given to that server only.** The runner opens the boxes when the turn arrives (`openLocalKeys`, in memory) and writes the server into the turn's config as `agentes-runner mcp --relay-local <name> --task <process>` with the bridge's token. That relay dials the runner's socket; the runner checks the token and starts the real server in the agent's folder with the keys in its environment only (`serveLocal`): never in Claude Code's environment, the config file, an argument list or a log. A `${VAR}` in the server's command or arguments is filled from the computer's own environment only, never from a key, as any local user can read a process's arguments; the page suggests keys for the env's variables alone. Each line it answers goes back with the opened values hidden (`[secret:NAME]`), also as JSON escapes them. Its stderr goes nowhere. The values stay in that runner's memory for the life of the Claude Code process; another value of a key starts a new process.
- **The stated weakness.** Where agents don't work as their own OS users (single-user mode), the server runs as the same user as the agent's shell, so a determined command can still read its environment or memory (`ps eww`, `/proc`). The key picker's ⓘ says so. Real isolation needs system mode, which has no local servers yet, or an agent with no shell. Hiding the values misses one the server rewrote (encoded, split across lines).

## Addendum (2026-12-02): a webhook's run uses nobody's Vault

§2's "else the routine's creator" no longer holds for a run that a plain webhook's calls feed (ADR 0106): anyone who holds the address writes what that run reads, so it can't stand in for the creator.

- **Which runs.** The routine run whose event is the calls to its address, and a run its report or work woke (`fedByWebhook`, set on the brief as `webhook` when it fires). A connector's event (ADR 0130) reaches a routine through an address too, but keeps its creator, since its routine uses the creator's own connection. Scheduled, manual and email routines are unchanged.
- **What it changes.** `vaultPersonOfRun` names nobody, so no personal item is listed, checked or released, for the right hand or any agent. Items shared with the agent for the team still work, and a key still goes to a command only as the routine lends it. A personal mailbox and a person's own connection serve nobody either (`personOfRun`, the mail tools' `nobody`), and the creator's memory and rules stay out of its prompt (ADR 0137 §13 addendum).
- **The web asks.** `web_search`, `web_fetch` and `image_search` ask a person in such a run (`toolPolicy`), unless its agent never asks (ADR 0173), since an address it opens can carry out what it read.
- **Said where it shows.** The routine's page says under Webhook that its runs work without the creator's mail, Vault and memory. The run's prompt says so too, and that the web asks first.

## Addendum (2026-12-05): a webhook's run still loads the agent's own MCP servers

The addendum above also emptied the agent's own MCP servers in a webhook's run: a server's picked keys are released through `vaultPersonOfRun`, which named nobody, so the server was left out of the turn without a word and the model found none of its tools.

- **The exception.** Keys for the agent's own MCP servers (`ownMcpFields`, the addendum of 2026-12-02 on local servers) were released for the routine's creator in any run a routine feeds, a webhook's included, while that creator was a member who may manage routines. They go sealed to the server, never to the model or a command, and only as the routine lends them, as before. Everything else in the Vault stays nobody's in such a run. Since 2026-12-09 a run a webhook's calls feed loads none of the owner's servers (ADR 0252, addendum of 2026-12-09), so this exception no longer reaches it: a routine's other runs keep it.
- **The outside-app rule stays.** A run an integration app's message starts on its own (ADR 0252) loads none of them. A routine's run is never such a run, whatever fired it.
- **Said in the run.** A turn that loads fewer of these servers than the agent has gets a line in its prompt naming each and why (`ownMcpMissingNote`), and the run's trail keeps them as a `context` step (`ownMcpMissing`).

## Addendum (2026-12-10): a key's owner approves one command with it; refusals say the real reason

A personal key works only in runs its owner is behind. A run nobody is behind (a webhook's, an agent's own message) or that someone else started refused it with "No key named X is shared with you… call request_secret now", even when its owner had shared it with that agent, and even in a run where `request_secret` is held back. The agent then sent the owner to share a key that was already shared.

- **The owner's approval releases it for that call.** When a person approves a call on its card (`runApproved`, `ToolContext.approvedBy`), and the run may not use a key that call names, that person's own personal key by that name, shared with the agent, goes with that one command (`releaseVaultKeys`). Only the approver's keys, only while they are an active member, only that call: the next command asks again. The card says so before anyone decides: its title names the keys, and its text says approving puts the approver's own personal key in the command, above the code shown whole. Code longer than the card shows whole (`VAULT_APPROVED_CODE_MAX`) releases nothing of the approver's. Its use is recorded for them (`vault_uses.on_behalf_of_user_id`, the audit line's `releasedBy: "owner_approval"`). A call a saved rule, a held command run the approved way, or an agent that never asks let through releases nothing of anyone's, and an agent's own MCP servers never get a key this way.
- **The real reason.** A personal key of someone other than the person behind the run, whose owner picked this agent for it (`agentIds`, not the all-agents default), is named with its owner: it works in their runs, they may make it a team key, and, only when the call came through a card, in a command they approve. A key shared only through the all-agents default, or not with this agent, stays as if it did not exist: a refusal never lists every member's key names and owners. A right hand's run away from the asker's DM (ADR 0137) tells the asker to ask in their DM, where their own key works, never to make it a team key (`refuse.ownAway`).
- **No card a run can't open.** A run whose policy holds `request_secret` back (a routine's run, one a routine feeds) is never told to call it: a refusal says which key is needed and that someone adds it in the Vault (`VaultRunPerson.mayAsk`, read from `toolPolicy`).
- **Keys stay with their command.** A Vault key is opened by the runner into that one command's environment, never into the runner's own or a file, as before. Whatever that command leaves running in its process group is ended when it exits (`ExecOptions.endGroup`): a background process would keep the key in its environment past the redaction window. Out of reach: a process that started a session of its own (`setsid`), and on Windows anything left once the command ended. A secret a person typed into a `request_secret` card for an environment variable is a different thing (ADR 0027): it is kept on the agent's computer and set in every command of that agent, whether or not the card also saved a copy to the Vault.

## Addendum (2026-12-20): a Bitwarden folder's organization logins

A login a Bitwarden organization owns can sit in the agents' folder (folders are per account, so the account files a
shared login there itself), and the Bitwarden source used to drop every one of them without a word, so agents saw
only the account's own logins there and asked people for the rest. Such a login is encrypted with its organization's key, not the account's. The account gets that key
from its membership: the sync's `Profile.Organizations[].Key`, an EncString of type 4 (RSA-2048-OAEP-SHA1; type 3,
OAEP-SHA256, is read too) under the account's public key, opened with `Profile.PrivateKey` (PKCS#8, under the user
key). The source now opens those logins (listed and revealed like the account's own) and keeps the organization keys
on the session, so they leave memory with the user key.

A login that still can't be read is counted, never dropped silently: `list` may answer `{ items, leftOut }`
(`leftOut: { count, reason }`), each sync keeps it on the connection's config (`leftOut`, `leftOutReason`, merged in
SQL so a read-only mark written meanwhile stays), and the connection shows it (`VaultConnection.leftOut`) on the web
and the phone with a way out: `organization` (a membership not confirmed yet, so no key: an organization admin
confirms the account, then sync) or `unreadable` (encryption this client doesn't read: save a copy in the password
manager, then sync). Choosing a collection instead of a folder is still left for later.

## Addendum (2026-12-25): a new team item starts with every agent

A team password, key or contact used to start shared with no agent, while a personal item and a connection (§10) started with every one. The person saved a key, asked an agent to use it, and the agent couldn't, until someone opened the item and picked.

- **One default for all of them.** `DEFAULT_ACCESS` is `allAgents` for both scopes, and a connection uses it too. It holds wherever an access isn't given: the API, a login or key an agent makes (§8), an imported passwords file (§12) and an imported `.env` (§11). The web's forms start from `defaultAccess` (`packages/client/src/lib/vault.ts`), its mirror, and show it before saving, so whoever saves can narrow it there.
- **What it lets through.** A team item open to everyone is also used by runs nobody is behind (§2), as "all agents" already meant when picked by hand: a schedule's, and those outside text starts (a webhook, an app's message). One that shouldn't be is narrowed to some agents or to some people.
- **A name is one service's.** With every agent reaching every team key, an agent making a key under a name already taken would replace another service's value. It is refused unless that agent made the one there, and picks another name, also when the one there is shared with picked agents only or comes from a password manager: a command takes the newest of a name, so a second one would answer for the first. A login is not: the same site and username is the same account.
- **Unchanged.** Items already saved keep their access. An item saved from a request card starts with the agent that asked, one saved from the page an agent sends to an outside chat with the agents that page names, and a plugin's key with the agent the plugin was installed for, or with none when only the server signs with it.

## Addendum (2026-12-25): certificate files

Signing an installer or signing in to an API with a client certificate takes a file and, most often, its password. People had nowhere to keep one but the agent's folder. A certificate is a fourth kind, and it is a key with a file: its audience, its agents, its scopes, a routine's list (`vault:NAME`) and its recorded uses are a key's. Payment cards stay out of the Vault.

- **Kept.** A `.pfx`, `.p12` or `.pem` of at most 32 KB, sealed as one value with its password (`CertificateValue`). The row holds its variable (`key_name`) and its file's name (`key_hint`), so nothing changed in the database. The file isn't parsed: an old tool's cipher this server can't read may be fine where it is used. It never comes back to a screen; a new file with its password takes its place.
- **Used in one command** (`run_code`'s `keys`). `$NAME` is the path of the file and `$NAME_PASSWORD` its password, set empty when it has none. That second name is the certificate's too: in one scope a key can't take it, typed, made by an agent or imported (`vault.certificate_password_name`), and a command that names both is refused. A person's own item goes before the team's of the same name, whichever of the two is the certificate, as with keys. Nothing but a command takes one: a local MCP server's keys, a request card and an imported `.env` never do.
- **On the computer** (protocol 127, `CERTIFICATE_PROTOCOL`, `ExecVault.keys[].file`). The box is sealed for its own use (`cert:NAME`), so it doesn't open as a variable. The runner writes the file with mode 0600 in a new 0700 folder of the agent's own user, and deletes it when the command ends, fails, runs out of time or is stopped, or as the runner itself stops. One a killed runner left behind goes when its agent's process next starts (`sweepCertificates`), also after the computer restarted: its folder names the boot. Output hides the password, when it has 4 characters or more as for any value, and each base64 line of a `.pem`, but a short one that isn't its block's last. An older runner would put the file in a variable, so it is refused before anything is sealed.
- **Each use asks.** A certificate signs as the company or the person it names. A command that takes one asks a person first at "Only what is risky" and "Always ask", under the title "Use the certificate NAME", with the command on the card (past 1,500 characters its start, marked as cut, and the whole of it under "Details") and no "Always approve": a saved rule for commands doesn't cover it either. Only the certificates that title names go: any other name finds none, whatever it would find by then, the approver's own certificate included. It is approved by itself, never with "Approve all". An agent that never asks doesn't ask (ADR 0173). A routine's own work uses one its creator listed for it without asking, as with keys, unless the agent always asks.
- **What it doesn't protect against.** As with a key, a command can copy what it was handed, and a `.pfx` it prints in another form isn't recognised. The card shows the command for that reason, and where it can't be shown whole the request is only named: the watch sends the person to the iPhone, an outside chat to the app.
- **Not here.** Signing in to a website with a certificate in the agent's browser: Chrome takes it from the system's own store, which is another build.
