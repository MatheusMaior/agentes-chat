# 0296. Usage overview: will the AI last, and how much was used

- Status: Proposed. Amended 2026-12-21 (AI and usage opens on the accounts; usage is its third tab) and 2026-12-25 (an
  amount is what the API keys were charged; usage by department)
- Date: 2026-12-11
- Amends: 0063 (Settings › AI and usage opens on Usage, which gains an overview of its own)
- Code: `packages/engine/src/usage-overview.ts` (`orgUsageOverview`, `overviewSpan`, `forecastOf`), what it reads the
  way the usage views do from `plan-usage.ts`; route `GET /api/app/organizations/{orgId}/usage/overview?period=`
  (`apps/server/src/routes/app/plan-usage.ts`); words and chart data shared by the apps in
  `packages/client/src/lib/usage-overview.ts`; web `apps/web/src/components/usage/UsageOverview.tsx` (a tab of
  `UsageTabs`); phone `apps/mobile/src/features/usage/overview.tsx` (Consumo, `UsageTab` of `UsageScreen`)

## Context

The usage views (ADR 0063) show each account's windows and each agent's month, and the API per agent. Nothing in
them answers what a person opening "AI and usage" wants to know first: will the agents still have AI until it
renews? The plan accounts sit in AI accounts, each in its own detail; what the period cost and which models it went
to show nowhere. A screen holding every number at once was tried and read as noise: the overview has to say one
thing first and keep the rest short.

## Decision

**Usage is the first tab of AI and usage** (web, open by default) and the phone's Summary, for everyone. What bills per
use (the API per agent, the report by kind, Composio's calls, the default budget) stays under the overview.

**First, the answer.** For each plan account a non-archived agent thinks with now, every weekly or monthly window
(five hours renew before anyone needs to plan for them) goes on at the pace it had since it started (`forecastOf`:
percent per hour since the window's start, nothing under an hour in): when it reaches 100% before it renews, else where
it ends. On the API, the month's spend of the agents on it (or that spent on it this month) against the sum of their
budgets. The answer is whichever reaches its limit first; if none does, the plan that ends fullest; else the API's.

- In words: "Will run out" or "All good", then when ("The team's Claude reaches its limit Saturday, around 23:00", to
  the hour: a pace is no more exact), how long before it renews and which agents think with it; or that it lasts,
  where it ends; on the API, what the month ends at. "Connect another account" only when a plan runs short and the
  person may connect one.
- Its chart: the window so far, from 0 at its start to its percent now, shaped by the account's use hour by hour
  priced at the API's list price (as each agent's part of a window, ADR 0063); then a dashed line at this pace to the
  limit or to when it renews, the limit's line, "now" and where it ends. The chat charts' dithered area and line.
- The workspace's other accounts, one line each with the kit's compact meter (its week's and month's percent): the
  ones agents think with now first, then those none does (their limits still matter to whoever moves an agent onto
  one), as Uso's list by account has them; and the API key's spend against its budgets. With several accounts the
  answer above is the one that runs out first, so the screen still answers in one sentence.
- The API's month is UTC's, as its budgets count it (`budgetPeriodOf`): its name and its chart's days are written in
  UTC, so behind UTC its month never reads as the one before, nor its chart starts on that one's last day.

**Then how much was used, over one period** (this month, the last 7 or 30 days, last month: the people view's
periods), the screen's one choice, in a menu:

- the period's tokens, its answers (runs that called a model) and the change against the span before it (this month:
  the same days and hours of the last one);
- for who sees money: everything at the API's price (an estimate for the plans, said with "≈"), and what the keys
  charged;
- the tokens by day, stacked by model (the four biggest, the rest as one), in the usage chart's stripes; this month's
  days still to come dotted up to the usual of a weekday or a weekend day so far, and a weekday's average as a line;
- by model and by agent, a card each, side by side (one under the other on a phone, inside its card there). Each
  summary has up to five rows with tokens, a coloured bar, share and cost. The model summary is the chart's legend.
  A longer list opens in full from “See more” (a dialog on the web, a sheet on the phone), with each model named
  separately. Searching the list keeps each share relative to the whole period.
  A model's mark and name come from the catalog, else from the coding plan's list that sells it
  (MiniMax M3 through Claude Code is MiniMax's, though the row's provider is the account's kind); a computer brain
  that named no model shows as its program ("OpenCode");
- the tokens by kind: input, read from the cache (with its part of everything the models read), written to the cache,
  output.

No switch between tokens and cost or between models and agents: both show at once.

**What it counts and who sees what.** The rows the usage views read: plans' rows and the agents' own calls, never the
web tools' usage or Jev's and the router's calls for an agent. Everyone sees tokens and percentages; money only with
`view_usage`, and without it only the agents whose details the person sees. Days are UTC, as the other usage views.

## Consequences

- One request draws the screen; the server works out the outlook and its points, the apps only words and pixels.
- The forecast is a straight pace since the window started: a busy morning early in a week reads as a short week until
  the pace settles. It says "around" and rounds to the hour for that reason.
- Tests: engine `packages/engine/test/usage-overview.test.ts`, the shared words `packages/client/test/usage-overview-lib.test.ts`,
  web `apps/web/test/usage-overview.test.tsx`.

## Addendum (2026-12-13): who used it, at the limit, and the other accounts as one list

Code: `orgUsageOverview` adds each agent's part (`parts` on the outlook and on `api`, the windows' `agents` on each
account, through `plan-usage.ts`'s `planWindowParts` and `planUsageForView`) and the API's pace (`api.ends`,
`api.full`); the apps' words in `packages/client/src/lib/usage-overview.ts` (`whoUsed`, `burnAxis`, `burnLabels`,
`limitFrom`, `overviewAccounts`, `apiPace`); where the chart's words go on the web `apps/web/src/components/usage/burn-marks.ts`.

1. **Who used it.** "At its limit" asked at once who got it there. Under the chart, each agent's part of the answer's
   window ("Who used it so far: Mila 62% · Sol 30%"); under each other account's bar, the same for its week or month;
   under the API's, each agent's spend against the sum of the budgets. Five at most, the rest as one ("+2 agents ·
   7%"). It is ADR 0063's estimate: the window's percent split by each agent's use in it at the API's list price. A
   plan never says who used it, so use made outside agentes.chat with the same account counts as its agents'.
2. **At the limit** the state reads "At the limit", not "Will run out", and nothing goes on at a pace: no dashed line,
   a red stretch from where the window reached its limit to when it renews, and its words say when it renews.
3. **The chart's time** is the reader's calendar: a line at each midnight, the day's name in the middle of each day
   with half a day or more on the plot, today's in bold; a month by weeks. The title and the chart round one instant
   the same way ("Saturday, around 00:00" is "Sat ~00:00", never "Fri ~23:40"). The line between hourly points is a
   monotone curve (the kit's `smoothPath`, every line chart): it never shows more than was used, nor a dip that
   wasn't. Its words never cover one another, the limit's tag or the plot's edges: placed by their measured widths,
   else left to the chart's tip.
4. **The other accounts** are one list: one seat's logins as one row (as AI accounts has them, "2 logins"), accounts of
   one name side by side and told apart under the name by their computer or their owner ("Team · on the Server"); a
   row with no numbers says why (its maker doesn't tell them here, nobody used it yet); a reading older than six
   hours says when it was read ("week: last read Sep 28"); those no agent thinks with now under their own heading.
   The API's line takes a meter as thin as a plan's compact one (the kit's `Meter size="sm"`) and where its month
   ends at this pace ("~US$ 6.60 by the end of the month", or the day it passes the budgets).

## Addendum (2026-12-14): every account, or one

Code: `orgUsageOverview` takes an account (`GET …/usage/overview?period=&account=`) and lists where the period's
tokens went in every view (`sources`, each with its key, kind, account, agents, windows or the API's budget, tokens,
answers and cost) and each day's tokens by source (`days[].sources`); the apps' words in
`packages/client/src/lib/usage-overview.ts` (`overviewSources`, `sourceSeries`, `sourceState`, `sourceLine`,
`sourceSubline`, `sourcePickLine`, `sourceNote`, `outlookSource`, `accountLost`); web `UsageOverview.tsx`
(`AccountPick`, `AccountView`, `AccountList`), phone `overview.tsx` (`Choices`, `SourceList`) and `logic.ts`
(`overviewShown`). Tests: the ones above and the phone's `apps/mobile/test/features/usage-overview.test.ts`.

1. **Why.** Uso answered for the account that runs out first and gave the others a line each: someone with several
   accounts could not see how much each one used, nor one account's own window unless it was the answer. A usage
   dashboard opens on everything and narrows to one source, and Uso now does too.
2. **Every account or one**, picked beside the period (the web's toolbar, a list at the top on the phone): "All
   accounts", then each account by its logo and name, with its plan and what tells two of one name apart. The server
   narrows every number to the account picked and still lists them all, so the picker never empties.
3. **Every account's view**: the answer (its chart moves into the account's own view, which "See details" opens), then
   how much was used, by day and account (the four biggest, the rest as one), the list by account, by model and agent,
   and by kind of token. The list by account takes the place of the other accounts' lines: each account by its share
   of the period (its tone in the chart, tokens, share, cost and answers), where it stands now in its level's colour
   (a plan's tightest windows and alert, the API's month and pace, or why no numbers show), what it is (its plan,
   where it is, who thinks with it, its logins), and the accounts the period didn't use under their own heading. A row
   opens that account's view from its start.
4. **One account's view**: its own window so far and at this pace (the fullest of its week and month, whether agents
   think with it now or not, or the API's month against its budgets), else one line on why there is none (no agent on
   the API, a maker that doesn't tell, no reading yet, an account removed, use from before accounts were recorded).
   Then its limits now, every window as AI accounts shows them, and its own use in the period by day and model, by
   model and agent, and by kind.
5. **What a source is.** A plan account, one seat's logins as one (keyed by its first login: any login of the seat
   narrows to it), the API, an account removed since (its use stays counted), and a plan's use from before accounts
   were recorded (`plan:<kind>`). An account the server no longer knows narrows to nothing, and the apps go back to
   every account.
6. **Older apps.** Every account's view still sends `outlook`, `accounts` and `api` as before, and one account's view
   sends neither list. A phone app reading a server that lists no `sources` shows the overview as it was.

## Addendum (2026-12-21): AI and usage, four tabs

Code: web `pages/SettingsPage.tsx`, `components/PeopleUsage.tsx` (`UsageTabs`), `components/ai/AiHub.tsx`,
`components/ai/AgentsAiTab.tsx`; phone `features/usage/UsageScreen.tsx`, `features/ai/AccountsTab.tsx`,
`features/ai/AgentsAiTab.tsx`; the rules both share `packages/client/src/lib/ai-hub.ts`.

People come to AI and usage to do something: add an account, put agents on it, see which one is at its limit. Opened on
Usage, the screen led with a report and kept what they came for a tab away, and nothing on it listed the agents with the
AI each one thinks with. This supersedes "Usage is the first tab of AI and usage".

1. **Accounts** (Contas), where it opens. Every AI the agents think with in one list: the person's accounts, the team's,
   the computers' own sign-ins, the API keys. A row has its limits as the compact meter and a button that says how many
   agents use it, which opens "Who uses it?" (ADR 0061, addendum of the same day). The row itself opens the account:
   its limits, its agents, its use and its three permissions (ADR 0059 §3). At the list's end, the person's agents with
   no AI and one button to choose theirs, without the ones that only wait for the person to sign in again to their
   account. On top, only what needs a press: an account signed out with agents waiting for it ("Sign in again"), and one
   at its limit, with its agents offered to the person's account on that computer that has the most room. Below, what
   happens when an account reaches its limit: the order of use and the API key's switch.
2. **Agents** (Agentes): each agent with what it thinks with, which opens where that changes. Checked, one by one or all
   at once, they change together ("Change AI", ADR 0094).
3. **Usage** (Consumo): this record's overview. Who uses an account now counts as the accounts' tab does: the team's
   right hand is among them where a person's own AI for it is that account (ADR 0137 §11), though one person's
   conversation never makes an account the answer. The API is a source only when an agent has a key to call it with, or
   something was spent on it.
4. **People** (Pessoas), or one's own month for whoever doesn't see money, as before.

"Add AI" is on every tab, for whoever has one to add, and once on the screen: on the page's bar, or, with no AI at all
(no account, no computer's own sign-in, no key), as the one button of the accounts' empty state. The phone has the same
four, in a segmented control over the page. Each has its address: `?tab=` on the web (`accounts`, `agents`, `usage`,
`people`), kept as the person moves between them, so a reload stays; on the phone `/ai-accounts` opens the accounts and
`/usage` the usage, or `?view=agents` and `?view=people`. A link names the tab it is about: a sign-in or a plan's limit
the accounts, a budget or Composio's calls the usage, a person's limit the people.

## Addendum (2026-12-23): Usage as one page, and the pictures people share of it

Code: `UsagePart` in `packages/engine/src/usage-overview.ts` (`runHours`, `savedNano`; `days[].agents`,
`models[].agents`; `GET …/usage/overview?zone=`); the page's parts, readings and words in
`packages/client/src/lib/usage-parts.ts`; the drawing both apps share in `packages/ui/src/usage/*` (`days.ts` the
columns, `tones.ts`, `posters.ts` and `city.ts` the pictures, `pen.ts` what they draw with); web
`apps/web/src/components/usage/*`, phone `apps/mobile/src/features/usage/*` (`Period.tsx`, `UsageShare.tsx`,
`UsageRecap.tsx`, `poster-pen.ts`; route `/usage-recap`). Tests: `packages/client/test/usage-parts-lib.test.ts`,
`packages/ui/test/usage-pictures.test.ts`, `apps/web/test/usage-overview.test.tsx`,
`apps/mobile/test/features/usage-page.test.tsx`.

1. **Why.** Usage answered with a report: an outlook chart, a chart by model, three lists and the kinds of token, each a
   card of its own to read alone. Nothing on it said who did the work, nothing changed when it was pressed, and nobody
   had a reason to show it to anyone.
2. **One page.** Whether the AI lasts is one line on top. Then the period's number, its days as columns of squares (each
   a round number of tokens) across the whole width, and under them who used them, by agent, model or account, each with
   its part of the period in the same squares where there is room. Beside the chart the list left both of them narrow on
   a laptop. One of them pressed is left alone on the page: the number, the columns, the facts, the hours and the kinds
   are then its own, with no request (`UsagePart`: every part carries its runs, kinds, hours and savings). Under the
   finger a day reads in the number's place, and under a pointer in the chart's tip. The outlook's chart opens from its
   line; every account's limits stay in the list by account.
3. **Ink first.** The page is ink on the page's own ground, and colour means someone: an agent keeps its colour, and
   models and accounts, which have none, are steps of the ink. Only the status line takes the danger tone.
4. **New numbers.** The week's hours, on the reader's clock, count each run once, at its first model call. What the
   cache spared is the API's price of everything read as if nothing had been cached, less what it cost with the cache,
   for who sees money. A member still gets only the agents whose details they see, by day too: the rest is one gray part.
5. **Pictures.** The period as a city (a building a day), as the team (who carried it), as the night's answers and as a
   receipt, in three formats, by day or at night. They are drawn on the person's own device from numbers already on the
   screen: no server renders one, none is stored and none has an address. The person chooses whether the workspace, the
   agents' names and the cost are on it (the cost starts off), then saves it, hands it to the system's share sheet or
   sends it to a conversation as any file of theirs.
6. **The recap** plays those pictures one after the other, where a story's gestures work: the picture alone over the
   page on a large screen, the whole screen on a phone. With reduced motion they stand still and wait for a press. One
   account's view has neither pictures nor recap: they tell the team's story.
7. **Older servers.** Without `days[].agents`, `hours` or `savedUsd` the page leaves out what it can't say: the columns
   are one tone, and the hours and those facts don't show. With no `sources` there is no account to pick. This replaces
   point 6 of the addendum of 2026-12-14 for the phone, which no longer keeps the older page.

## Addendum (2026-12-25): dollars are what was paid, and usage by department

Code: `add` in `packages/engine/src/usage-overview.ts`; `departmentCuts` and `usageFacts` in
`packages/client/src/lib/usage-parts.ts`; web `apps/web/src/components/usage/*`. Tests: the ones above.

1. **An amount is a real charge.** A plan is paid whole, so what its use would have cost through the API is money
   nobody spent, and "≈" beside it still read as a bill. `usd` now sums only what the API keys were charged, `null` where
   nothing went through one, and `savedUsd` what the cache spared of that. The page's fact is "Paid through the key", and
   absent on plans alone; the full lists and the receipt follow. Plans show tokens and shares. The API's price of a
   plan's use stays inside, where it weighs each agent's part of a window. This supersedes "everything at the API's
   price" above and in the addendum of 2026-12-23.
2. **Older apps and servers.** `usd` keeps its place and `estimate` is always false, so an installed app shows the same
   without an update. An app reading an older server leaves out an amount marked as an estimate.
3. **By department**, between agents and models, only where a department holds an agent who used something, for
   whoever sees the page: each department in its own colour and mark, biggest first, then the agents in none, then what agents out of sight
   used, so it adds up to the period. Tokens and shares only: on plans a department's money would read zero. The app
   adds up what it already has of each agent (`UsagePart`), with no other read. An agent counts, with all its past, in
   the department it is in now. The phone doesn't offer it yet.
