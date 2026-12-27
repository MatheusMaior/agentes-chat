# 0079. Billing hooks: billing holds, limits and a signed link

- Status: Accepted. Amended 2026-10-30 by ADR 0088 (§2: a workspace being deleted waits for no plan, and restoring one keeps the rule). Amended 2026-11-06 (§6, §7: the wall is the first send to an agent, and a key is no way around a hold)
- Date: 2026-10-27
- Extends: ADR 0002 (the core knows no plans), ADR 0056 (operator API, standing, external provisioning)
- Code: `packages/engine/src/standing.ts` (`BILLING_HOLDS`, `setBillingHold`), `packages/engine/src/organizations.ts` (`createOrganization`, `manage_billing`), `packages/engine/src/billing-link.ts`, `packages/engine/src/limits.ts`, `apps/server/src/routes/app/billing.ts`, `apps/server/src/operator/limits.ts`, `packages/client/src/lib/billing.ts`, `apps/web/src/components/BillingLinkButton.tsx`, `apps/web/src/routes/org.$orgId.onboarding.tsx`

## Context

Whoever runs an instance for paying customers (agentes.chat Cloud is one) needs four things from the server: a workspace that hasn't paid has to stop its agents, what a plan includes (people, files, the platform's own AI) has to be enforced, its owners need a way to pay, and none of it may change a self-hosted server. ADR 0002 rules out plans, prices or a payment processor inside the server process: a separate billing service owns them, and the operator's own services apply its decisions through the operator API (ADR 0056 §7, pulled, never pushed).

ADR 0056 already gives every hook but one: a hold stops a workspace's agents and keeps its people reading and writing, which is exactly what an unpaid workspace needs. What it lacks is a way to tell a hold for payment apart from a hold for review (they must never undo each other, and people must read different words), numbers to enforce, and a way into the billing service that proves who is asking.

## Decision

### 1. Billing holds are standing holds with a code

- A **billing hold** is a `hold` with the notice `shown` whose reason is one of three codes: `payment` (no plan yet), `unpaid` (its payment failed) and `ended` (its plan ended). Every other hold, and every suspension, is a **trust hold**.
- They stop exactly what any hold stops (ADR 0056 §8): the Model Gateway, new computer work, the judge and the router, routines and invitations. People still read and write, and a held workspace is never a computer request (ADR 0056 §10).
- They are set and lifted only through `PUT /api/operator/v1/orgs/{orgId}/billing-hold` with `{ hold: payment | unpaid | ended | null }`, which answers `{ applied, standing }`. It never replaces nor lifts a trust hold or a suspension (`applied: false`, as when it is already so), while a hold set through `PUT …/standing` replaces a billing hold as it replaces any hold: the billing service puts its own back once the trust hold is lifted. A hold set there with one of these reasons and the notice shown reads as a billing hold, so the operator's own tools leave the codes to the billing service.
- `setBillingHold` writes through the same path as `setOrgStanding`, in one transaction on the workspace's locked row: the audit row, the dropped computer wait, the `org.standing` event, the cache and the notification to owners and admins on a move. The notification carries the code (`latest.billingHold`) in place of a reason, and every app says each code in the person's words (`standing.billing.*`), never as it comes.

### 2. Creating a workspace

- Billing holds on a person's workspaces never stop them creating another, with one exception: owning a workspace on a `payment` hold refuses a new one with `org.create_unpaid` (403, `params.orgId` the oldest such workspace), so a person has at most one workspace waiting for its first plan. The check runs in the create's transaction under a lock per person, so two creates at once start one. The web app sends them to that workspace's plan instead, and the phone app only says that workspace isn't active yet.
- A trust hold or a suspension on any workspace they are in still refuses (`org.create_refused`), and so does a blocked account.
- With `BILLING_HOLD_NEW_WORKSPACES=true` a new workspace starts on a `payment` hold, written in the row's insert: no audit row and no notification, since nothing moved. The server refuses to start with it unless `BILLING_URL`, `BILLING_LINK_SECRET` and `OPERATOR_API_TOKEN` are set, because only the billing service lifts it. The computer provisioning keeps one reason (`capacity`): a workspace waiting for payment simply isn't a request.
- *Amended 2026-10-30 (ADR 0088):* a workspace being deleted waits for no plan. `org.create_unpaid` ignores it, so deleting the workspace that waits lets its owner make another at once. Restoring a workspace that waits for its first plan is refused with `org.create_unpaid` (`params.orgId`, the other one) while the person restoring owns another that waits, under the same lock per person as a create, so a person still has at most one. A trust hold or a suspension on a workspace being deleted still refuses a new one (`org.create_refused`). Billing holds never keep a deletion waiting past its date, and the billing service reads the deletion's events (ADR 0056 §5): on agentes.chat Cloud the plan stops renewing when the deletion is asked for and renews again at a restore.

### 3. A signed link to the billing service

- `POST /api/app/organizations/{orgId}/billing-link` with `{ from }` answers `{ url, expiresAt }` for owners and admins (`manage_billing`); a suspended workspace refuses it (`org.suspended`), a held one doesn't, since paying is how a billing hold ends, nor one being deleted (ADR 0088 §3), whose payer still reaches its invoices and card. Without `BILLING_URL` it answers 404 `billing.off`, and `GET /api/app/auth-config` says `billingUrl: null`.
- The URL is `BILLING_URL/link?t=<token>`, with `token = "v2." + nonce + "." + ciphertext + "." + tag`, each part base64url: the claims as UTF-8 JSON sealed with AES-256-GCM, a fresh random 12-byte nonce per link, the associated data `"v2"`, a 16-byte tag, under the key HKDF-SHA256(`BILLING_LINK_SECRET`, salt `"agentes.chat"`, info `"agentes.chat/link-token/v2"`, 32 bytes) (`sealLinkToken` in `packages/engine/src/billing-link.ts`). The billing service opens it with a tag of exactly 16 bytes, which authenticates it, before it parses anything. A test vector (the key, nonce and claims, and the token they give) is asserted on both sides.
- *Amended 2026-11-24:* the token was `"v1." + payload + "." + signature`, the claims in base64url JSON signed with HMAC-SHA256: signed, not encrypted, so anyone who saw the address (a browser's history, a synced device, a screenshot) read the person's name, email and workspace. `v2` carries the same claims under the same checks and shows nothing. Deploy order: the billing service first, accepting `v1` and `v2`, then this server, which mints `v2` only. A `v1` link lives minutes, so the billing service can drop `v1` in a later release, once no server that mints it is left.
- The claims: `aud: "agentes-billing"`, a random `jti`, `iat` and `exp` (seconds, `exp = iat + 300`), the workspace's id and name, the person's id, email, name, role (`owner` or `admin`) and language, `from` (`settings`, `hold`, `onboarding`, `new_workspace`, `invite_full`, `upload_full`, `storage`: the billing service opens on what it came for), `return` (the path on this server it sends the person back to) and `usage`: people, agents, stored bytes (null on the workspace's own bucket), `messages` (in every conversation a person can read, agent-only rooms left out), `channels` (named and not archived), `files` (Drive's, the trash left out), `wikiPages`, `issues` (not canceled) and `since` (when the workspace was created, in seconds). Counts only: never a name or a word of content, never per channel or per person. Messages are counted per conversation on an index without reading one (ADR 0009), so a thread's first message deleted before any reply still counts. *Amended 2026-11-26:* `usage` also carries `team` (its agents' names, roles and looks), `routines` and `month` (see the amendment of that date).
- `return` is always an app path under the workspace, `/org/{orgId}` or one of its pages: `/settings/billing` for `settings`, `/settings/storage` for `storage`, `/members` for `invite_full`, and `/onboarding` for `onboarding`, the onboarding's computer step. That one opens the onboarding again at the first step still waiting for the person: the furthest step the server keeps, or further where the workspace shows it was passed (its team made, with the import picked before it in; then, with the workspace's own computer and nothing held over it, the computer step too), and the AI step for a workspace with no step kept. The web app reads the workspace, its context and its agents back from the server (the tab keeps only which agents the import made, and their models), and says the plan is active only once nothing is held over the workspace. The person can land before the billing service lifts the `payment` hold, so the page asks again every few seconds until then. A workspace it can't read back opens as it is. The billing service sends people to `return` after Checkout, adding `?paid=1` when the payment went through. That is the address's word, not the server's: until the hold lifts, the hold banner says the payment arrived, asking again every few seconds too, and the onboarding says the payment is being confirmed, with the computer step's offer held back, for a minute at most; then the server's standing decides, with the offer back while the workspace still waits for its plan. The billing service accepts only such paths, on this server. Since 2026-11-03 the web app also sends the page the link was opened from (`returnTo`): when it is one of this workspace's pages (`/org/{orgId}/…`, lowercase letters, digits, `-` and `/` only, since the billing service refuses the whole link over any other `return`), `return` is that page's path, without its search or hash, instead of the entry point's default, so paying from a channel (an upload past the limit, the hold banner) lands back in that channel. Anything else (another workspace, another host, the onboarding outside the workspace) is ignored.
- The billing service accepts 30 seconds of clock skew, refuses a link that claims more than 10 minutes, accepts each `jti` once, and refuses a link whose `aud` isn't its own, `agentes-billing` (*amended 2026-11-17, ADR 0192*: the referral link can be signed with the same secret, and `aud` is what tells the two apart). The web app mints the link on the click and only ever navigates to it, so it lands in no history or log of ours.
- `BILLING_LINK_SECRET` (at least 32 characters) is shared with the billing service. Rotating it means setting the new value on both sides together: links minted just before fail once and are minted again.

### 4. Four limits, null meaning none

`PUT /api/operator/v1/orgs/{orgId}/limits` sets `{ members, membersMax, payerUserId, storageBytes, uploadBytesPerDay, platformUsdPerMonth, connectorUsdPerMonth }`, each a number or null (no limit; `membersMax`, `payerUserId` and `connectorUsdPerMonth` may be left out, as null); `GET /orgs/{orgId}` answers them with `updatedAt`, and the meters. A change (never the same limits set again) sends the workspace's apps `org.limits`, with no payload, and they read their limits again, so a new plan shows within seconds. A self-hosted server never sets any, so nothing is enforced there.

| Limit | Counts | Enforced |
| --- | --- | --- |
| `members` | every membership row, blocked accounts included; never agents, invitations or requests to join | when someone joins (accepting an invitation, an approved request), under the workspace's `org-members` lock, so it holds exactly; and before an invitation is sent, resent or a request approved, so a full workspace sends none that can't be accepted (`org.members_full`, 409) |
| `membersMax` | not a limit: the most people the plan takes with seats added. `GET /api/app/organizations/{orgId}/limits` answers it as `members.max`, with `members.canAddSeats` below it. In a full workspace, whoever manages billing reads that a seat can be added in Plan and billing, or at the top that the plan can change; anyone else reads to ask them. The people meter counts against it, with the seats paid for under it | never |
| `payerUserId` | not a limit: the user id of whoever pays for the plan, the only one the billing service lets add seats or change plans (it refuses anyone else with `not_payer`). Stored as `organizations.payer_user_id`, with no foreign key: an id not in the workspace means no one here pays. The app's limits answer it per viewer as `members.payer`, `{ you, name }` or null when not said; `name` only to anyone else who manages billing, while the payer is in the workspace. In a full workspace the payer reads the words above; anyone else who manages billing reads "Ask {{payer}}, who pays for this workspace, to add a seat" (or to switch plans at the top), "whoever pays" without a name; members read as before. Not said (a billing service older than it): everyone who manages billing reads the words above | never |
| `storageBytes` | the bytes of the files a workspace keeps on this server's storage, files in the trash left out | before any file is written (chat and Drive uploads, a computer's uploads, mail attachments, every version, skill files), as `used + incoming > limit` (`storage.full`, 409); skipped for a workspace on its own bucket. Also before a file comes back from the trash and before files are copied back from the workspace's own bucket, which would otherwise bring back more than the limit |
| `uploadBytesPerDay` | the bytes written to that storage in the last 24 hours, rolling | where files are written (`storage.daily_full`, 409); never for files that come back, which keep the day they were first written |
| `platformUsdPerMonth` | usage billed to the platform this UTC calendar month | §5 |
| `connectorUsdPerMonth` | what vendors that bill this server per call (X, ADR 0170) charged for the workspace's connector calls this UTC calendar month, estimated from their price lists when each call answers (`connector_usage_days.cost_nano_usd`, from the tool's `costNanoUsd`); a failed call adds nothing. The operator reads it as `meters.connectorUsdThisMonth`, the app as `connectors` on its limits, and Plan and billing shows it as a share alone ("X this month: 30% used") once the month has any | before each priced call, as `spent + the most the call may cost > limit` (`connector.capped`: "X budget for this month used: …", nothing done, until the 1st UTC), with no lock: calls at the same moment may pass it by their own prices |

Bytes count in GiB (1024³), the unit the apps print. The storage check takes no lock: uploads at the same moment may pass the line by at most their own sizes, where a lock would serialize every upload of a workspace. The refusals tell agents in plain English what happened and what a person can do.

### 5. The platform's own AI, capped per month

- Over `platformUsdPerMonth`, the platform's judge (Jev) is skipped and the workspace's own cheap model answers in its place, the path a Jev outage already takes; what only Jev does (images and boxes for computer use) fails like an outage. The router starts no run (`platform_cap`, stored like `no_ai`, before any step of the chain of ADR 0074), and the app says to mention an agent with @, which still starts it.
- The spend is read from usage records with a 60-second cache, so it may run up to a minute of calls past the cap.
- The operator's events feed gets `platform_ai.threshold` (`{ month, percent: 50 | 100, spentUsd, limitUsd }`) the first time a month's spend reaches each threshold, once per workspace, month and threshold.

### 6. What people see

- The server's words name no plan, price or currency. A billing hold says its code's words, and owners and admins get the button that fixes it on the billing service; other members read that whoever runs the workspace can. Settings gets "Plan and billing" for owners and admins only where `billingUrl` is set.
- A plan a hold stops says so where it would sign in, on every plan and every screen that offers one (`planGate`'s `billing`, `PlanHold`): owners and admins get the button, others read that whoever runs the workspace can. *Amended 2026-11-06:* no screen offers an API key on a hold, since a hold stops the Model Gateway, keys included: Connect shows `PlanHold` in place of its picker, wherever it was opened from, and Settings › keys says keys open with the plan (`connectAi.key.closed`). `createCredential` and `rotateCredential` refuse too (`credentials.plan_hold`, 403). A key saved before the hold stays listed, and can only be removed. A self-hosted server never gets this (`planHoldOf`, which counts a hold until the edition is known, so no moment of Connect shows first).
- The phone app shows the words and never a button or a link to pay: the stores allow paying only through their own purchase flow. The desktop app loads the site and gets the site's buttons. A full workspace's note on the phone never names Plan and billing, a seat to add or a plan to change (App Store 3.1.1): on a server with a billing service it says only that every paid seat is taken and, to anyone but the payer, to talk to whoever pays (`membersFullWhoPhone`); without one, the words of every app.

### 7. The wall (2026-11-06)

An unpaid workspace runs no agent and makes no model call, with or without a key. It meets the wall at the first send that would start an agent: a DM, an @mention, or a channel message in a channel with agents. Everything before it is open and costs no model call: Lodi's DM, the team templates, the team card, Criar o time, agents, channels, Drive, the wiki and setting up routines.

- **The run.** On a billing hold `executeRun` ends with `no_ai` and the agent's card with `reason: plan_hold`, no judge read included (`postNoAiCard`). Trust holds end as before, saying why, and so does what has no person's message to keep: background work and one agent's call to another. The card is `KeptCard` on the web and the phone, and every no-AI card on a hold reads as it, so a Connect from before leads nowhere. On `unpaid` and `ended` it says the hold's own words and button.
- **Keeping the message.** A `no_ai` run can be restarted, which is why the card goes down that path: after the plan and an AI, the same message is answered. `answerNow` refuses first while a workspace may not work (`assertCanWork`), since a key saved earlier reads as ready. A second message within the card's 6 hours gets no card, and its receipt reads "Guardada". A channel message nobody mentioned, on `payment` and with agents there, is stored as a `no_ai` decision (`routeMessage`, `held`), and its receipt says so with the plan's button (`kept`, from the decision's `strategy`). With no agent there nothing is stored, and on `unpaid` and `ended` the router skips as before.
- **After paying.** `keptCardState`: the wall; back with `?paid=1` the button hides and the banner says the payment arrived, on every route (`usePaidReturn` reads the address itself and keeps it for the tab); with the hold lifted and no AI, Connect for the whole team; with an AI, connected from anywhere, opening the conversation starts the answer with no click, and if that start is refused "Responder agora" stays. Agents called together share a card, and every one of them answers (`answeringRuns`). A `kept` channel message is routed when its author opens the conversation. The `computer_ready` email's button opens the conversation with the newest kept message (`keptUrl`).
- **Lodi's DM.** `introCards` and `offersTeamSetup` take `held`: no Connect, no style card and no "Montar o time". Amended 2026-11-07 (ADR 0155 §6): the owner's first-run checklist holds the setup. Rows 1 and 2 stay open on a hold (the context is saved and "Criar o time" makes a template's team at once, with no model call), the AI row leads to the plan (words only on the phone), apps and people read "Abre com o plano." with no button, and its asks wait for the plan. A saved key reads as ready, so the hold is checked first. The tap kept as a message (`meta.templateTap`) and the 30-day card are gone. Primeira tarefa shows a labelled example for the template's first agent (`params.example`), never posted.
- **The banner.** On `payment`: none while the workspace has only its right hand, then one line with the plan's button. `unpaid` and `ended` keep theirs.
- **Also closed.** Invitations (the form gives way to a line), Rodar agora and a routine's webhook Testar (refused at once, since a slot on hold passes silently), embeddings (`gateway.embed` answers null, so search falls back to full text).
- **Coming back.** `queuePlanWaiting`, on the first team or kept message (a channel's included), queues `plan.waiting` an hour and three days later, deduped per workspace and step. The job checks at send: still on `payment`, to whoever may `manage_billing`, at a confirmed address. Its link is `/org/<id>/settings/billing`, not an app link, so a phone opens the website, the one place it can pay.
- **The phone** shows the same cards, in words only: "Choose one on the web" for whoever pays, who can for anyone else (§6).

The words name no price (§6). A self-hosted server never gets any of it: holds don't exist without `BILLING_URL`, and the screens go through `planHoldOf`.

## Consequences

- A self-hosted server changes nothing: without `BILLING_URL` there is no billing anywhere, and without limits nothing is enforced.
- A trust hold put over a billing hold, then lifted, leaves the workspace active until the billing service sets its hold again, so the operator's services re-sync billing whenever they lift a hold.
- The link is a credential for five minutes. It is minted only on a click, carried only in the address bar, and used once by the billing service.
- One secret seals every link, with no overlap when it changes.
- Billing's numbers reach the server only through the operator API: when the billing service is down, workspaces keep their last holds and limits.

## Amendment (2026-11-08): the plan picked in the app, and one way to the plan per place (§3, §7)

ADR 0162: the billing link may carry `plan`, the billing service's own key for the plan picked in the onboarding,
passed on unread so the billing service opens that plan's Checkout. The plan's name and price come to the browser from
the billing service's public `plans.json`, never from this server. On a hold, the hold's banner is the workspace's one
way to the plan: the right hand's card and the first-task card offer none.

## Amendment (2026-11-20): past the platform AI, agents keep their tools and go on (§5)

A workspace past `platformUsdPerMonth` with no AI key of its own lost more than routing: every Jev call was refused, so
runs loaded only the tool groups their thread's previous run used, and turn ends closed as `judge_error` with no nudge.
Now:

- **Tool groups.** A refused or failed tool-group judge loads every group the agent is granted, the reason on the run's
  `context` step (`toolGroups.reason`, `platform_cap` here). A slow judge still starts with the kept groups, and so
  does a server with no Jev key (`JevOffError`) or a confidential thread's run, where no run is ever judged: there,
  loading every group would only add cost and latency.
- **Turn ends.** The judge falls back to the workspace's small model as before. When the workspace has none and the
  refusal is the platform cap, the run gets one self-check turn per run (`uncheckedNudge`, step `nudged: unchecked`):
  its reply is held, posted as it is if it adds nothing. Any other failure ends as done as before (`judge_error`): no
  Jev key and no small model (no judge at all), a small model that fails, a check that only ran out of the turn end's
  wait. When the fallback fails before calling a model, `withJudgeFallback` throws the primary's error, so a turn end
  tells the platform cap from a server with no Jev.
- **Routing.** The router's Jev step is skipped past the cap (`platformCapRouter`), so the workspace's own small model
  picks; only with none is nothing picked (`platform_cap`).
- **Not told.** The allowance is platform plumbing, not something a person acts on: no notice, and the receipt under
  an unrouted message stays as it was (mention an agent with @). The operator's feed still hears 50% and 100%.
- **A routine's resume.** A routine's background run may set `follow_up` for work it is blocked on; at its time the
  agent wakes where the routine reports, in a run that keeps the routine's bounds.

## Amendment (2026-11-21): moving a plan to another workspace (§3, §6)

A plan belongs to one workspace, and deleting that workspace stops it renewing. Someone who pays for a workspace's plan
and also manages billing in another workspace with no plan in force can move it there instead of losing it:

- The billing service names the payer in the limits it sets (`payerUserId`, only while the plan pays). `GET /me` marks
  the workspaces whose plan the person pays for (`paysPlan`).
- `POST /api/app/organizations/{orgId}/plan-move` (`requestPlanMove`) takes the workspace it goes to. This server checks
  that the person is the payer, manages billing in both workspaces, and that the other workspace is on a billing hold
  and isn't being deleted. It then records `organization.plan_move_requested` on the feed (`data.to`). It is allowed
  while the workspace it leaves is being deleted. The billing service moves the same subscription (same card, same paid
  period: nothing is charged again and nothing is refunded) and sets both workspaces' holds and limits, all within a
  minute. 404 `billing.off` without a billing service, so a self-hosted server never offers it.
- The apps offer the move where a plan would be lost: in the dialog that deletes the workspace, and on the line of a
  workspace being deleted, to its payer, for each other workspace they manage billing in that has a billing hold.

## Amendment (2026-11-26): the team and its month on the billing link (§3)

The billing service's price page now speaks of the workspace's own agents ("Caio is ready to take care of Acme's
billing", or "Acme's 4 agents are ready to work") and its plan page shows the team's month. A link's `usage` gains
three fields (`BillingTeamAgent`, `BillingMonth` in `packages/engine/src/billing-link.ts`):

- **`team`**: the workspace's first 5 agents, oldest first (agents made at the same moment by name, then by id, as the
  agents' list orders them, so every link names the same ones in the same order), archived ones and its right hand left
  out (every workspace has one, ADR 0137), each with `name` and `role` (cut to 80 UTF-16 units without splitting a character, and trimmed
  again after the cut; an empty role is null) and `look`: `color`, `eyes` and `accessory` as the agent engine names them (a preset or `#rrggbb`; the app's
  default `sky` and `round` for an agent that never picked a look or kept a value the app no longer draws; `accessory`
  null for none). This lifts §3's "never a name" for agents only: their names and roles are the workspace's own words
  about its team, shown back to the owner or admin who opened the link, and the sealed token (`v2`) keeps them out of
  the address. The billing service keeps them, with the rest of `usage`, in the store of the session the link opens
  (two hours), until its hourly prune of expired sessions deletes that session. No other person's name, no message,
  file or page goes.
- **`routines`**: the routines that are on, counted as an agent's cap counts them (`checkRoutineCap`): repeating ones
  that start runs; one-offs, reminders and widgets' left out.
- **`month`**: this calendar month so far in the workspace's time zone (`organization_settings.timezone`, UTC without
  one): `start` (its 1st at 00:00 there, in seconds), `days` (messages per local day from the 1st to today, today last,
  at most 31), `messages` (their sum), `agentActions` (the messages agents wrote themselves: a line the server wrote for
  an agent is left out, so a workspace where no agent worked shows none. That is `SYSTEM_LINE_META` in `router.ts`,
  such as an approval card, a notice or a line from a code like "no AI connected", and the lines the server posts as an
  agent with no model call that the router has no reason to skip, `SERVER_LINE_META` in `billing-link.ts`: the team's
  hello in #general (`meta.greeting`, ADR 0162), which every team workspace gets once its first plan starts, a
  reminder's line, the card a run waits on while a device is away, the hidden first message of a task's or a file's
  conversation, and the sticker or GIF added after a reply, ADR 0091 §4; counted up to 10,000, `MONTH_ACTIONS_MAX`),
  and the Drive `files`, `wikiPages` and `issues` created in it, counted as the totals count them (the trash, deleted
  pages and canceled tasks left out). Messages are counted where `messages` counts them, per conversation on each
  month's `(channel_id, created_at)` index without reading a row (ADR 0009), the days told apart by their local
  midnights computed on this server, so a day a DST change makes 23 or 25 hours long is still one day. The agents' own
  lines are the only ones read: from each agent's messages on the `author_agent_id` index of the month's partitions,
  never a person's, stopping at the cap, since the billing service only asks whether there is one. One statement for the
  messages, one beside it for the agents' lines and the rest (on indexes that start with `org_id`); the month reads its
  time zone on its own, so the link waits for it beside the totals, not after them.

The billing service shows the month only when the team did something in it (`agentActions` of at least 1): without
real use, no numbers. With the longest team (five names and roles of 80 three-byte characters) and a 31-day month a
link is under 5 KB, well inside the 8 KB request line servers and proxies take; a usual one is under 2 KB.

Deploy order: the billing service first, reading the three fields as optional so a server from before them still opens
every page, then this server. The shared test vector (§3) carries them.

## Amendment (2026-12-03): what a referral takes off, on the plan step (§3, §6)

The onboarding's plan step shows the discount the workspace's referral gives before Checkout takes it off, in the look
the site's prices and the billing service's own pages give it: the plan's own price struck before the lowered one, a
green chip that says how much and for how long, and the fine line that Checkout applies it. This server still names no
plan nor price. The chip, the struck price and Checkout's coupon come from one decision, the billing service's, for this
workspace and this person:

- **`GET /api/app/organizations/{orgId}/billing-offer`** (owners and admins, `manage_billing`, as the billing link)
  answers `{ url, expiresAt }`: `url` is `<BILLING_URL>/offer.json?t=<token>`, the token sealed as a link's (§3: the
  same AES-256-GCM under the key derived from `BILLING_LINK_SECRET`, by `sealLinkToken`, its claims `BillingOfferClaims`
  in `packages/engine/src/billing-link.ts`): `aud: "agentes-billing-offer"`, which no link has, so it never opens a
  session, `iat` and `exp` (`iat + 300`), `orgId` and `userId`. The billing service opens it under §3's checks of tag,
  clock and lifetime, refuses any other `aud`, and may read it more than once while it lasts: it has no `jti`, since it
  only reads. 404 `billing.off` without a billing service, so a self-hosted server never asks.
- **The browser reads `url`** with `locale` added (the app's language, as `plans.json` takes it) and its cookies
  (`credentials: "include"`). Before its first billing link a workspace is nobody's referral yet: only the billing
  service's own cookie knows the link the person came by. The billing service answers as the next billing link would
  decide with that click, so the plan step and Checkout agree. They agree within one browser only: the desktop app's
  window never holds that cookie (a referral link and the billing link both open in the person's browser), so there the
  step shows the plan's own price while Checkout, in the browser, may still take the discount off. Reading it writes
  nothing: the workspace is still attributed at its billing link, as before.
- **It answers** `{ "offer": { "discount_percent", "months", "prices": { "<plan key>": "<price>" } } }`, or
  `{ "offer": null }` whenever Checkout would take nothing off: the percent Checkout's coupon takes off on the plan
  list's period, its months, and each plan's price meanwhile, written as `plans.json` writes prices, with no tax words
  (the plan list's own prices carry none either, so a strike never runs through them). It never names whose link it
  was. Headers: `access-control-allow-origin` this server's origin alone, never `*` nor any other origin,
  `access-control-allow-credentials: true`, `cache-control: no-store`. It is rate limited as the billing service's
  other public addresses are. Any failure leaves the step at the plan's own price.
- **One fixture, both sides**: `packages/engine/test/fixtures/billing-offer.v1.json` holds the claims, key, nonce and
  token (the same bytes on both sides) and the answers for a workspace a 10% referral brought, in English and
  Portuguese, and for one with none. This server's tests seal and open the token and read the answers
  (`planDiscountOf`), the billing service's open the token and give the answers.

Deploy order: either. Until the billing service answers the address, the step shows the plan's own price.

## Amendment (2026-12-08): paying from an outside chat (§3)

- `from` also takes `surface`: the plan view a person opens from an outside chat while the workspace is on a billing
  hold (ADR 0187 §12). Its `return` is exactly `/v`, the page they came from, outside any workspace, never anything
  else. The app's own `returnTo` can't name it (`linkReturnPath` still takes `/org/{orgId}/…` alone).
- The billing service accepts `/v` as a `return` besides the workspace's paths, and sends the person back there with
  `?paid=1` as it does elsewhere. Deploy order: the billing service first, then this server.

## Amendment (2026-12-12): a bigger computer while agents wait for room (§3, §4)

- `PUT /orgs/{orgId}/limits` takes `biggerComputer` (`{ cpus, memoryGb }`, null or left out: none): not a limit, the
  computer another plan gives. The billing service sets it for a paying workspace whose plan has a smaller one. This
  server still names no plan or price, only the computer's numbers.
- A computer's line says `full` when it is a provider's computer, not away, and a run waits because its memory is
  short, never for a sign-in's limit, the spacing between agents' asks, or a line held by either. Each waiting row
  says `since`, when it started waiting for room.
- While `full` and `biggerComputer` is set, the web app's line dialog says it: whoever pays gets the way there (`from`
  `computer_full`), other owners and admins read whom to ask, anyone else reads the fact. On a waiting agent's turn,
  past 60 seconds of waiting, whoever pays gets a link on one wait a day, hidden for 14 days by "Not now", kept in
  that browser. The phone says nothing of it (App Store 3.1.1), and a self-hosted server never has it.
- Deploy order: the billing service first (it accepts `computer_full` and sends `biggerComputer`, which an older
  server drops), then this server.

## Amendment (2026-12-13): a bigger disk once the computer's disk is almost full

- `PUT /orgs/{orgId}/limits` takes `biggerDisk` (`{ gb }`, null or left out: none): not a limit, the computer's disk another plan gives, in GB. The billing service sets it for a paying workspace whose plan has a smaller one. This server still names no plan or price.
- Once the workspace's own computer's disk passes 95% (ADR 0115), its email says it, and the web app's Storage gives whoever pays the way there (`from` `disk_full`, back to Settings › Storage) and tells other owners and admins whom to ask. The phone says nothing of it (App Store 3.1.1), and a self-hosted server never has it.
- Deploy order: this server first (an older one drops `biggerDisk`), then the billing service, which accepts `disk_full`
  in the same release that starts sending `biggerDisk`, so no link to it is offered before it can open one.

## Amendment (2026-12-16): past the platform AI, a key that refuses the small model (§5)

The amendment of 2026-11-20 sent Jev's judgments to the workspace's own small model past `platformUsdPerMonth`. When
the workspace's key refuses that model (a provider's guardrail or a model the key may not use: a 4xx that a retry won't
change), every judgment failed with the provider's raw error: turn ends closed as `judge_error` on every turn, so agents
stopped mid-work, and `browser_do` checks handed the agent the provider's words. Now:

- **The same cap.** `platformCapFallback` (`limits.ts`) wraps the judge: past the cap, a small-model call refused by the
  workspace's key throws `PlatformCapRefusedError` (`platform-cap.ts`), which `isPlatformCapError` reads as the cap. A
  turn end takes the cap's path (one self-check per run, `untried`), tool groups load as for the cap (`platform_cap`),
  and a calibrated or image request that never reaches the key carries that month's refusal too. A timeout, overload
  or rate limit stays the failure it was, and under the cap nothing changes. So does a refusal on the server's own key
  (`platformKey`: the small model on the platform's key, when the workspace has none that serves): that one is ours to
  fix, so nobody in the workspace is told and no words blame its key (`refusedByOwnKey`).
- **Said to the agent.** A screen check, a match by words and a find on a screen fail with plain words: the platform AI
  for the month is used up, the workspace's key refused the model (with the provider's reason), and the person should
  be told (`platformCapWords`). A wait stops at once instead of polling a refused judge.
- **Told to the workspace.** This replaces "Not told" of 2026-11-20 for this case: who manages billing or AI keys gets
  `platform_ai_refused` once a month (`notifyPlatformAiRefused`, group `platform_ai_refused:<month>`), with the model and
  the provider's reason, and the way out: raise the platform AI in Plan and billing, or allow the model on the key. On
  the phone only the key's way out is said (App Store 3.1.1). The cap alone, with nothing refused, is still not told.

## Amendment (2026-12-25): the plan picked before signing up (§3, §6)

Someone who picks a plan and a period on the billing service's price page, or on a site that sends them through it,
finds the onboarding's plan step open on that plan and period. This server and its app carry nothing through sign-up,
so the e-mail code, a provider's sign-in and a reload can't lose it: the billing service keeps the pick in a cookie of
its own, says when it ends, and names it in the answer the plan step already reads (`billing-offer`, amendment of
2026-12-03).

- **The answer** may add `"choice": { "plan", "period", "price", "billed" }`: the plan's key in `plans.json`, `month` or
  `year`, its price a month on that period and, on a yearly one, what the year is billed, in the billing service's words
  and the app's language. `offer`'s percent and prices are then that period's. Left out: nothing was picked. The app
  drops one that doesn't read whole (`planChoiceOf`) or whose plan the list doesn't have, and shows the recommended plan
  as before (`openingOfferOf`).
- **The plan step's button** opens the billing link with `plan`, as before, and `&period=month|year` beside the token
  when the step opened on a pick: outside the sealed claims, like the theme, since it grants nothing and Checkout shows
  the period before anyone pays. Every plan stays one click away, and nothing opens or charges without a click.
- Without a billing service nothing is asked, so a self-hosted server changes nothing. The desktop app's window never
  holds the billing service's cookie, so it shows the recommended plan. The phone app shows no plan (§6).
- Deploy order: the billing service first, then this server. An older app ignores `choice`.
