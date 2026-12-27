# 0135. Dashboards and widgets: numbers agents keep up to date, on boards people share

- Status: Accepted
- Date: 2026-11-03
- Extends: ADR 0053 (routines and unattended work: a widget is redone by a routine of its own), 0085 (roles and permissions: who sees a board), 0108 (Home: "My Home" is its board), 0113 (live blocks: what is pinned is a chart, not a live block), 0125 (an audience by role, the same model), 0071 (notifications: alerts and requests wait on the person)
- Code: `packages/db/src/schema/dashboards.ts` (`dashboards`, `dashboard_widgets`, `dashboard_widget_updates`), migration `0199_dashboards.sql`; `packages/ui/src/widgets/spec.ts` (`@agenteschat/ui/widgets/spec`: `WidgetSpec`, `validateWidgetSpec`, `chartBlockToWidgetSpec`, schedules, sizes, caps); `packages/engine/src/dashboards/*` (`access.ts`, `service.ts`, `pin.ts`, `cost.ts`, `suggestions.ts`, `refresh.ts`, `proposals.ts`, `tools.ts`, `events.ts`, `types.ts`), `routines.ts` and `routine-ledger.ts` (the `widget` target), `tools/run-policy.ts` (a widget's refresh run), `notifications.ts` (`widget_alert`, `widget_failed`, `dashboard_proposal`); server `routes/app/dashboards.ts`, `dashboard-schemas.ts`; client `packages/client/src/dashboards/*`; web `packages/ui/src/widgets/*`, `pages/HomePage.tsx` (the mural), `pages/DashboardsPage.tsx`, `pages/DashboardPage.tsx`, `components/dashboards/*`; phone `app/(app)/dashboards.tsx` (pushed from `src/features/chats/DashboardsEntry.tsx` on the home), `src/features/dashboards/*`

## Context

Agents already answer with numbers and charts: a ```chart block in a message is drawn as a chart (bars, a line, a
pie, one big number) with a fine dither in the agent's tones, and routines run their work on a schedule. What people
ask next is to keep that number where they look every morning, kept up to date without anyone asking again, and to
put a few of them together for a team: "today's sales vs. yesterday", "open tickets", "pull requests waiting for
review". Today that is a routine that posts the same chart in a channel every hour, which buries the conversation and
leaves the latest number somewhere in its scroll.

Three questions shape the design: what keeps a widget fresh without filling the chat, who sees data that an agent
fetched with its own connections, and how an agent can build such a page for someone without showing it to more
people than asked.

## Decision

1. **A widget is a block, the agent that looks after it and a routine that redoes it in place.** Its data is a
   `WidgetSpec` of one of twelve kinds (§21): `kpi` (one number with its move, a note and a small trend), `stats` (two
   to four numbers of one subject side by side), `goal` (progress to a goal), `bars`, `rank` (a ranking with bars lying
   down), `line`, `days` (a number per day over weeks, as pixels), `status` (services and their last checks),
   `funnel` (steps that lose people on the way), `share` (parts of a whole), `list` (rows with a word each, `ok` or
   `warn`) and `text` (a few sentences). The spec is data only, checked by one function every package shares
   (`validateWidgetSpec` in `@agenteschat/ui/widgets/spec`): the kind's fields, text trimmed and clipped at a word's
   end, numbers finite, one value per label, at most 24 points, 8 rows, 6 sentences, half a year of days; a `note` is
   one short sentence on one line, at most 72 characters, 28 on a card a quarter of the board wide (§17, §23).
   The person asks for a kind or `auto` (the agent picks). A chat chart reads as a widget (`chartBlockToWidgetSpec`:
   `number` → kpi, `bar` and `pie` → bars, `line` → line). Big numbers use the app's sans font, bold, tabular figures;
   charts are the chat's own drawing (a clean stroke in the agent's deep tone over a 2-pixel dither in its light tone).
2. **A dashboard is a board of widgets.** A grid of fixed cells on the web, two columns on the phone; a widget's size
   is cells, width × height (§23), and its place is one order on the board (`position`), packed by the grid.
   "Organize" drags to reorder and changes sizes; the phone shows a widget half the board wide or more across the row. A board holds at most 24 widgets; a workspace at most
   200 boards (people's home boards apart).
3. **Where a widget comes from.** "+ Widget" (beside "Organize", small buttons in the page header: Início's and a board's): the dialog is the
   widget itself, and the card is the form. What to follow is written in its body (with three suggestions per agent,
   asked once a day of the workspace's cheap model from the agent's role and the connections it may read); the
   agent's face in its footer opens a dialog of the agents the person can talk to (each with its role and the
   connectors it reads with); beside it how often it updates; the bell in its head an alert on or off with its
   condition ("drops 20% below yesterday"); its size in cells (§23); the format a dropdown; the board under the card. Nothing
   shows example data: Test builds the card in place (§16). "Pin" on a chart an agent sent (on the chart in the message, or "Pin from chat" in the dialog): the
   widget keeps the chart's data as it was and the message's agent looks after it; updating it is optional ("No, just
   pin" is `manual`). Agents make widgets too (§10).
4. **The routine that redoes it is a routine.** A widget that updates has its own row in `routines` (made the first
   time it needs one: a schedule, its first build, "Update now") with the target
   `{ type: "widget", widgetId, dashboardId }`: its name is the widget's title, its instructions what the person asked,
   its creator its person (accountable, never behind its run, ADR 0053 §1; addendum of
   2026-12-26). Everything ADR 0053 built holds as is:
   firing with `FOR UPDATE SKIP LOCKED`, one run at a time, a computer away, the ledger closed on every ending, the
   failure streak that pauses after five, the standing checks, the budget and plan pauses. Its background run works in
   the routine's own room; its `deliverTo` is its creator's DM with the agent, only for the rare card it may raise.
   Widget routines show in Routines while they update on a schedule, tagged with their widget and opening it (their
   schedule and instructions change from the widget), and don't count in the 20 active routines an agent may have: the workspace's cap on scheduled widgets
   holds them (§7). Deleting the routine leaves the widget updating only when asked. A dedicated scheduler was
   considered and dropped: it would have repeated the firing rules, the ledger and every pause and recovery path for
   one more kind of background run.
5. **It speaks only through `update_widget`; nothing goes to the chat.** A widget's refresh run is read-only: it reads
   (built-in reads, connections' reads, the web, the browser's reads) and hands its data to `update_widget` (`data`,
   a one-line `summary`, the `sources` it read, an `alert` when the condition was met, or `failed` with why in the
   person's words). Everything else is refused by the run policy with why, `hand_off` included: a refresh posts nothing,
   ever. The call is checked (`validateWidgetSpec`), applied once per run, closes the routine run as `reported` and
   changes the widget in place. The kind changes only on a first build with `auto` or when a person asked for a change.
   A run that ends without the call fails the widget (`no_update`); a failed run carries its routine code
   (`budget_exceeded`, `waiting_computer`, `creator_left`…). "Ask for a change" queues a run with the person's words; it
   may change the title, the kind and the standing instructions.

   Addendum (2026-12-19): a refresh also runs commands on its agent's computer (`run_code`, a skill's script) and reads
   its screen (`desktop_read`, `desktop_screenshot`, `apps_read`), with the limits and approvals of a routine's run (an
   agent that always asks asks for each command; no background task, no driving the screen). An agent can build a
   widget whose only source is a command (a query over SSH, a script on its computer); refusing it there left such a
   widget failing on every update. The refresh is told to run only commands that read, and to fail with why in the
   person's words and the way out when its computer is away or a command is refused. `create_widget` tells the agent
   at once when its run read with a tool the updates can't use (a connected app's tool that isn't a read, a tool the
   run policy doesn't know, asking another agent; `widgetRefreshCantUse`, marked on the call's step), so it switches
   the source or tells the person before the first scheduled update fails.

   Addendum (2026-12-23): "Allow" on the widget. An agent that asks only before what is risky reads a connected app in a
   conversation with a person there to approve; its widget's refresh has nobody, so a tool the app doesn't mark as a
   read was refused and the widget kept failing, with nothing on it that solved it. Such a tool is now offered to the
   refresh's agent marked as needing the person's word, and a call to it is refused as before, the refusal keeping what
   "Always approve" would keep (`data.widgetGrant` on the call's step; no arguments). While that refusal is what the
   last update failed on, the widget says what would solve it (`failure.allow`: the app, the tool and, for SQL, the
   queries' target), and "Allow" stands in Resolve's place. It opens what is covered from now on, that it holds in
   conversations too, and that the app may be changed when the tool isn't marked as a read.
   Confirming keeps the same rules as "Always approve" (ADR 0015), audited the same way, and redoes the widget
   (`POST …/widgets/{id}/allow` with the keys shown; `widget.allow_changed`, 409, when they are no longer what it
   lacks).

   The refresh itself gains nothing: it runs what a kept rule covers, as it did. Allow is shown only to someone who may
   edit the widget and decides its agent's approvals; for a person's own connection, to that person alone (ADR 0099);
   never for an agent that always asks, whose rules aren't kept. For SQL it covers only queries proven to read. A tool
   whose name says it changes something (create, delete, send) is never offered: a refresh only reads. A widget that
   failed before this has no refusal kept: Resolve runs it once more, and Allow appears if that is what it lacks.
   Such a refusal is a person's to lift, so the widget never retries by itself (§6, addendum of 2026-12-24).
6. **States, history, alerts.** A widget is `building` (its first run), `ok`, `updating` (a run is redoing it; the last
   data stays on screen) or `failed` (a human reason and "Resolve", which runs it again, takes the routine over when its
   creator can no longer run it, and resumes it when it paused itself: failures, its creator gone or out of the board).
   A routine a person paused on purpose in Routines stays paused: "Update now", "Resolve" and "Ask for a change" run
   once, and only Resume in Routines brings the schedule back. While it is `building` or `updating`, a widget whose run
   waits carries what for (`wait`: paused near its plan's or budget's limit, at that limit, a limit of its model alone
   with that model's name, its computer away or, after 10 minutes in its line, out of room, or its AI provider down,
   with when it picks up by itself or tries again), and the apps say it in place of the spinner ("Waiting for Theo's
   plan to reset at 13:00", a model's own limit in the brain card's words), its data as it was. A budget held only by
   the agent's other runs reads as a moment's wait, never as the month's. The run's event goes out when it parks, when
   it goes on and when a long wait for room ends, never on each ask for room, and nothing polls a waiting widget.
   "Update now" and "Resolve" on a waiting widget never do nothing: a pause near the limit goes on now, for Continuar
   agora's people and by its rule (ADR 0118; anyone else sees Continue now greyed and is refused with
   `run.continue_forbidden`, and `wait.canContinue` says which), and any other wait is refused with its cause and when
   it picks up (`widget.waiting`, 409). Beside the cause, the one thing that ends it sooner, for who may do it: a higher
   budget (admins), another model for a model's own limit (its owner and admins), or its computer opened. A refresh
   is never long work, whatever its size, so it never pauses near the limit (ADR 0118, addendum of 2026-11-23). Each
   update or failure is kept with what it showed (`dashboard_widget_updates`, the latest 20), shown in the widget's
   panel. When the alert is on and the agent says its condition was met, the person who set the alert hears it as an
   unread notice in the inbox, pushed to their devices with routines (`widget_alert`, one row per widget merging while
   unread); never in "Waiting on you", which holds only what the person must decide or answer, and never in the
   chat (amended 2026-12-11: alerts were waiting before). A widget that stops updating tells its creator once per
   failure streak (`widget_failed`, inbox only), resolved by its next good update.

   Addendum (2026-12-24): one more try. A scheduled widget that stopped after five failures in a row stayed stopped once
   the cause was gone. It now gets one try by itself (`retryStoppedWidgets`), 20 hours after it stopped: longer than
   most outages and a day's limits, and before a daily widget's next slot. The 30-minute resume of ADR 0177 no longer
   reaches widgets: it would spend the one try while a longer outage still lasts, and start every widget the outage
   stopped at the same slot. The routine goes back on with its count left at five: a good update clears it and the
   schedule goes on, one more failure stops it again past five, and from there only a person's action (Resolve, Allow, a
   change) starts it. So the try costs one run, never five, and can't loop. No try when a person has to act: the last
   failed run's error is its key, plan, model or budget (`PERSON_RUN_ERRORS`), or a call in it was refused for want of a
   permission or an access, found a connection to reconnect, or was `update_widget` with `needs_person`. None either for
   a widget updated only when asked, one stopped for another reason, one stopped over 30 days ago, or a workspace with
   "Look after the team" off. At most 10 are looked at every 10 minutes, the longest stopped first, and each starts then
   rather than at its next slot, so many stopped on one day start over hours. Widgets that stopped before this get their
   try the same way.
7. **Schedules, the floor, the cap and the cost.** Every 30 minutes (`half`), every hour, every day at 08:00, every
   Monday at 08:00 (in the time zone of whoever set it up), or only when asked (`manual`): never more often than every
   30 minutes, so the 15-minute floor of routines never binds. A workspace keeps at most 60 widgets updating on a
   schedule (`widget.scheduled_cap`; manual ones don't count): a sane ceiling for a team's boards that bounds what
   unattended refreshes cost. The estimate (`GET …/widget-cost`) is runs a day × the agent's average cost of a routine
   run in its last 30 days (at least three runs), else its model's price for a typical refresh (8,000 tokens in, 1,000
   out), "≈ US$ X a day of <agent>'s budget" (a week for weekly ones); on a computer brain's plan it says the plan
   pays. The New widget dialog lists only the schedules, without it: a price beside each choice read as a bill for a
   choice that is the agent's budget either way.
   The Model Gateway's budget check still holds every run, and usage is recorded with the agent and the workspace as
   for any run.
8. **Who sees and who edits a board.** `workspace` (every member), `roles` (whoever holds one of its roles at the time,
   ADR 0085, the model of ADR 0125) or `private` (its owner alone). Admins (`administrator`) see every board but private
   ones, and may edit, share, pin and delete what they see; a private board and a home board are their owner's alone,
   admins included. Who edits (`edit_policy`): `viewers` (whoever sees it), `owner` (its owner and admins) or `roles`
   (besides its owner and admins, whoever sees it and holds one of `edit_role_ids` at the time, ADR 0085). Editing isn't
   seeing: an edit role whose people don't see the board gives them nothing, so the apps offer such a role disabled
   ("Doesn't see this dashboard"), and narrowing who sees it drops the edit roles that no longer see it (none left:
   `owner`). Edit roles are checked like the audience's (1 to 100 custom roles), a deleted role leaves them as it leaves
   the audience (none left: `owner`), and choosing who edits never needs `post`. The apps pick it from one dropdown (the
   web) or a row with a pick menu and a pushed screen for the roles (the phone), named by what is picked ("Sales and
   Board", "3 roles"). Editing is the board's title and description, its widgets, their order and sizes, refreshing them
   and asking for changes; sharing, pinning first and deleting are its owner's and admins'. Showing a board to others
   needs `post` (who may speak to the workspace may show it something); a private one needs only membership. A `roles`
   board with no role left (a role deleted) is its owner's alone until shared again.
9. **"My Home".** Every person has a home board (`kind` `home`, always private, made the first time it is read): the
   widgets of their Home. On the web Home shows it as a mural of four columns where "Waiting on you" and "Working
   now" are fixed tiles among the widgets (`home_tiles`), moved and resized with them in Organize.
10. **Agents make boards and widgets.** Built-in tools, listed for every agent like the chat's own: `list_dashboards`,
    `create_dashboard`, `create_widget` (on a board the person behind the run edits, by default the one they asked it
    to build or their home, with data at once when the agent has it) and `share_dashboard`. A board an agent makes is
    owned by the person it is for (the person behind the run, else the routine's creator or the agent's owner), shown
    as "created by <agent>", and starts private. `create_dashboard` and `share_dashboard` also set who edits (`edit`,
    `edit_roles` by name), at once: editing isn't seeing, so it never waits on the person (§11). New dashboard makes
    an empty board and says an agent builds one when asked in a chat: asking happens there, not in the dialog.
11. **An agent never shows a board to more people by itself.** When it would show a board to more people than whoever
    asked (a wider audience on `create_dashboard` or `share_dashboard`, any widening by a routine's or an unattended
    run), the board keeps its audience and the request waits on the person it was made for: a banner on the board and
    a row in "Waiting on you" (`dashboard_proposal`): "Theo wants to publish the dashboard “Black Friday” to the
    workspace", with Publish and Keep only for me. Only that person decides (publishing needs `post`); narrowing
    applies at once. The request is kept on the board (`dashboards.proposal`), not as an approval: nothing waits on it,
    so the agent's run goes on and the person decides when they look.
12. **What whoever sees a board sees.** A widget shows what its agent fetched with its own connections, scopes and
    credentials. Whoever sees the board sees that data, even without access to the account it came from: that is what
    a dashboard is for. The apps say so where an audience is chosen (Share, New dashboard), and an agent's widening
    always asks the person first (§11). Pinning a chart from a private conversation onto a wider board is the
    person's choice, made where they see the audience.
13. **Live.** Ids only go out (`dashboard.changed`, `dashboard.widget` with the widget's status): a private or home
    board's events to its owner alone, any other's to the workspace, and a change that took a board away from people
    to everyone; the apps fetch what they may see again.
14. **On the web.** Home shows "My Home" as the mural (§9) under no title of its own (the greeting is the page's one):
    Organize, "+" (a new widget) and "Painéis" (Dashboards) sit in Início's page header; a
    board has no add tile of its own. "Dashboards" is always in the sidebar's "More" menu, like the task manager (no
    fixed row; the open page shows under "More" while you are on it), and in ⌘K; it opens the Dashboards page: "My
    Home", then the boards grouped "Workspace", "Your roles" and "Only yours", each with a dithered thumbnail of its
    widgets' tones, and "New dashboard" (with only "My Home", a line under it points there instead of an empty
    state). A board's page has its back link, title, Share, Organize and "+", a line with who sees it, who made it,
    how many widgets and when it was updated, an agent's request (§11), the grid and an empty state with "Add
    widget". A widget opens in a side panel: the widget big, how it updates (its routine and next run, its alert,
    what the agent reads), its latest updates, remove, and a composer to ask its agent for a change. Removing a
    widget, from anywhere, asks first: its routine stops and its history goes. Charts in messages get "Pin".
15. **On the phone.** Dashboards open from the home screen: at the top of Chats, what Início shows (My Home, or the
    board chosen for it, §18) heads a strip of its widgets side by side, each at its size (a small one takes one
    column, a medium or large one two, as on a board), that scrolls sideways (with none
    yet, one card asks for a widget), and at its end "Add" (for who edits that board) beside "See all", which pushes the list, `/dashboards`. The tab bar is unchanged (Chats, Threads,
    Agents, Activity and Search): a sixth tab would push search out of Android's bar, which holds five at most. The
    list shows "My Home" first, then the same groups. Everything is a pushed screen with a back button, never a sheet:
    the list, a board (two columns, a widget half the board wide or more across the row), a widget (big, how it updates, history, remove,
    ask for a change), a new widget (the card on top holds only its title and the ask with its suggestions; agent,
    format, size, schedule, alert and board are rows under it, each a finger's target, and Test, then Add, sit at the
    screen's foot over the keyboard: a form squeezed inside the card left 24-point controls on a phone),
    share and a new board.
    A strip card is 152 points tall and breathes 16 all round, 8 under its title. Its text has four roles: the title a
    label (13 semibold); what it shows leads (the number, a line's last value with its unit, a summary's first sentence
    at 17 semibold); text at 15 (a list's rows, a summary's other sentences, quieter); the detail at 13 (the change
    semibold, notes and times quieter). Sentences show only whole: one that doesn't fit isn't drawn and stays on the
    widget's screen. A chart's unit is a word (at the title line's end on the strip), never a tag. Updating, waiting
    and a failure are a mark beside a number or a goal's share, else at the title line's end.
16. **Test before creating.** "+ Widget" asks the agent first and creates after: "Test" makes a draft
    (`dashboard_widgets.draft`) that its agent builds at once with real data, through the same refresh run as any
    widget (`update_widget`, a history row, failure reasons, its cost recorded); the card shows it building in place,
    then the real result (the ask folds into one line that opens it again), or why it failed with "Try again". A test
    whose run waits says what for and when it picks up, with Stop and the dialog's close (§6). Only when it worked
    does "Create widget" confirm it (`POST …/widgets/{id}/confirm`; `widget.not_tested`, 409, before that): it goes
    first on the board chosen then, with the size, schedule and alert chosen then, keeping the tested data and its
    history (no second build), and its routine gets its schedule. Changing the ask, the agent or the format makes the
    test stale; schedule, alert, size and board don't. A draft is on no board, under no cap, in no list (boards, Home,
    Routines, the agents' tools), raises no alert or notice, and is its creator's alone: anyone else gets
    `widget.not_found`, and its events go to the creator's own topic. Its routine never has a schedule. Testing again or
    closing the dialog deletes it with its routine and stops its run; a person keeps five at most (the oldest go), and
    the server's workers delete those nobody confirmed within a day. Its build is a person's work in the job lanes
    (ADR 0053 §10): its routine's firing and its run take a person's slots, never the background ones, since its creator
    watches the preview. Pinning a chart needs no test: its data is already real. Agents' `create_widget` is unchanged.
17. **Who names a widget, and notes that fit.** The ask is never the title. The agent names the widget on its first
    build (a draft's test included): `update_widget` requires a short `title` then (at most 20 characters, so a small
    card on the phone shows it whole; sentence case, in the person's language, no period at the end) and refuses a longer one rather than cutting it; it may rename
    it again only on a change request, and never once a person named it (`dashboard_widgets.title_set_by_user`: a title
    given on create, a different title on confirm, or Rename). Until it is named the apps show a generic "New widget".
    A `note` is what the agent says about the data, on one line of the card's foot beside its name: longer than its
    card allows (72 characters, 28 on a card 2 cells wide: `noteLimitFor`, the refresh run is told which) is a tool error
    the agent fixes, never cut. A card narrowed later ends it in "…" and shows it whole on hover and in the panel;
    text the server keeps is clipped only at a word's end.
18. **A board on Início.** "Use on Home" in any board's menu shows that board on the person's Início instead of My
    Home, for them alone (`organization_members.home_dashboard_id`, `PUT …/dashboards/home-choice`); seeing the board
    is enough, since Início only shows it. The fixed tiles stay (they are My Home's), the board's widgets follow them,
    and "+" and Organize change that board when the person edits it. The choice has no foreign key: a board deleted or
    no longer shown to them reads as none, and Início is My Home again. Meanwhile My Home opens as a board page of its
    own (Dashboards' first card), whose menu brings Início back to it; the chosen board's card says "On Home". Home's
    head says "See all", which opens Dashboards, on the web and the phone.
19. **A build says what it is doing.** While a widget is `building` or `updating`, its page (`GET …/widgets/{id}`,
    under the same access check, so a draft's is its creator's alone) carries `step`: the tool call its run is in (the
    name, the connected app's label and service, when it started; never the input), null between calls. The apps say it
    in the chat's own words for a call, never a tool's name, with the time it has taken and a Stop that deletes the
    draft and keeps the ask; the draft's poll and its events refresh it. A board's list carries the same `step` on
    each widget being built or updated, so a card's foot says it after the agent's name ("Atlas reading GitHub").
    The run starts with what it needs in hand:
    on Claude Code, whose ToolSearch holds our tools back by default, the bridge's list marks `update_widget`, the web
    and the connected apps' reads (60 at most) to be listed from the first round (`widgetUpFront`), and its prompt
    forbids arithmetic and waiting in a shell.
20. **No build starts that is sure to fail.** A widget whose agent has no AI to think with for background work (no
    key for its model, a computer brain signed out, missing or with no computer: `backgroundAiState`, never standing
    in on the model brain) gets no run. The right hand's build thinks for a person, as its run will (`widgetAi`, ADR
    0137 §11 as amended 2026-11-12): who asked the change it carries, then the widget's person, then its routine's
    creator, the first still seeing the board whose AI can think, else the workspace's own AI for nobody. A plan
    that serves only its owner takes no work of anyone else's (`plan_not_shared`, which its run calls
    `plan_unattended` when nobody set the work up), and since it never waits for its plan (ADR 0137 §7), that plan's computer away or at
    its limit is no AI either (its plan line: `computer_away`, `plan_limit`…), unless the computer is only asleep,
    which its run wakes. On create, a test, Update now, Resolve, a change request or a scheduled slot, it waits for
    one instead, `failed` with `missing_credential` and the reason as its detail (`no_key`, `not_signed_in`,
    `no_computer`, `cli_missing`, `plan_not_shared`, a plan line), said once while it waits and again when the reason
    changes (quietly while it never had data, with the one `widget_failed` of a streak once it had, the reason in its
    `latest.detail`, apart from the `text` the island, the push and the phone show as it is). A run that finds no AI
    after all keeps why the same way (its routine run's detail). A person who asked hears it (`widget.needs_ai`, 409,
    whose words point to the widget, which says the cause); a slot is `skipped` (`no_ai`), never a failure, so the
    routine doesn't tire and pause. The AI status says, per agent, what its background work thinks with where that
    differs from what it shows (`background`: a computer brain ready only through the fallback, the right hand shown
    with the viewer's own AI), and for the right hand's widgets, which of those waiting or stopped for the lack of
    an AI can build now (`widgetsReady`), and the apps read both. One that stopped after failing in a row for the
    lack of an AI starts by nobody's ask: it shows Connect while there is none, then Resolve. They show the widget as waiting for an AI with its real cause,
    and Connect in place of Resolve for whoever may set the agent's AI (the workspace's, for the right hand, opening on
    a key where its plan can't take a build); anyone else reads who can. They start the build by themselves once the
    agent has one, by an AI status read after the widget started waiting (one read before may still call it ready),
    each widget once per app session unless the server still finds no AI (`widget.needs_ai`), as nobody's ask
    (`auto`): it only queues, never taking the routine over or resuming it, so a routine paused (by itself: its
    reason; by a person: `stopped`) or whose creator no longer fits makes the widget say that instead, for a person's
    Resolve. New widget's test does the same and tests again by itself once.
    A widget's run that reaches its end without `update_widget` taking its data is told once, in the same run, that
    only that call reaches the widget (ADR 0097's one extra turn of a routine); still without it, it fails as
    `no_update`.
21. **The card (2026-12).** Every card has the same parts in the same places, on the web and the phone: the small
    title with when its data was read in its corner (the card's buttons take that corner under the pointer, the time
    gone first); how a number moved on its own line; a chart's unit as a quiet word; a number's trend edge to edge,
    as tall as the card's free height (no empty band between the number and its line), its dither faded out 10 over
    the foot; and the agent's foot, one line on the card itself under a hairline, last on every card: its face, its
    name and its note. The face has the same room over, under and beside it, the foot's height kept (16 on the web,
    14 on a phone's board, 12 on its strip). Every line's dither, the chat's charts' too, starts in the line's own
    cell, solid a few cells deep, and is cut on the curve, so it meets the stroke with no gap and no steps; a widget's
    last point is a square ringed in the card's color. "Ask for a change" names its agent in the field's own chip.
    The time, the numbers and the bars' ends close on one edge. Building or updating, a light in the agent's tone runs round the card's
    edge and the foot says what the agent is doing (`step`, else building/updating), its face in its aura (ADR 0084 §25); a
    first build shows the agent's dither wave, an update keeps the last data readable and only its trend breathes.
    Under the pointer the card stays put and its agent, on its own with no tile, peeks over the top edge. The board
    was first a mosaic of cards as tall as what they held (in steps of 24); §23 replaced it. The newer kinds draw in the agent's
    tones: `stats` (each number with its move and trend), `rank` (fixed columns, so every bar starts and ends at the
    same x), `days` (a column per week, months and weekdays in the reader's language, today outlined), `status` (one
    grid for every row, the checks as ticks, the state in words in the attention tone), `funnel` (each step's bar the
    first step's width: those who got there full, those that step lost light; its number at the edge, the share that
    went on beside its name) and `share` (one bar cut in the agent's dither, densest first, and a legend in percent).
22. **The agent comments on its data (2026-12).** The foot of §21 goes: what the agent says is a balloon right after
    the block, in the chat's bubble tone (the ink at 6% on the card, 10% on dark), its face in its small tile inside
    (16), one line ending in "…" with the whole sentence on hover (the panel shows it whole). Under a number it sits
    right under it and how it moved, its corner by the number tight, and the trend runs after it edge to edge down to
    the card's bottom, so a number's card is a step shorter (252 for 276 on the web); after any other block it closes
    the card. Its name is read to a screen reader before its words, not shown: the face says who. Building or updating,
    the balloon says the step. With nothing to say, its face and name close the card; a failure or a wait says why in
    the same place, and no card has a hairline over its foot. On the phone the same balloon closes a board's card and
    the strip's (16 both). The charts are lighter: the dither's cell is 1 point (2 before), its tones a step nearer the
    card, solid 2 cells under the line and then thinning, near and far tones mixed on one threshold, out by the
    bottom; the line is 1.5 on a card (1.8 in the chat, 2.25 big), the bars' tile 1 px and their edge 1. On the phone a trend that closes the card (under the balloon, or on a card with no foot of the agent's) runs into
    the card's bottom edge with its dither held solid the last two rows and its end columns filled, so no empty band
    is left under it; only over the agent at rest does it end 6 over it, thinned out by then.

    Addendum (2026-12-09): a failure is the agent's word too, in the same balloon, never a warning line in the foot.
    The balloon says one short line, on a card and on the widget's own screen alike: "I couldn't update this", or "I
    need an AI to update this" while its agent has none; the way out stands beside it (Resolve, or Connect for the AI,
    or nothing for whoever can't), or under it on a card with no room for both. The reason, often a paragraph the agent
    wrote, never goes in the balloon: on the web it is behind the ⓘ beside the balloon and in the panel's history line;
    on the phone, the history on the widget's screen. A wait (a plan's reset, a paused budget) still says why in the
    foot, as before.
23. **Sizes are cells (2026-12-09).** The mosaic of §21 let a card's height follow what it held: a two-line wait, a
    balloon or none moved a card by a step, and the cards around it broke out of line by a few pixels. A board is now a
    grid of fixed cells: 8 columns (4 on a narrow window, 2 on a phone-sized one) and rows 120 high, 12 between cells
    both ways (`BOARD_COLUMNS`, `BOARD_ROW`, `BOARD_GAP`). A widget's size is `w` × `h` cells: 2 wide (a quarter of the
    board), 4 (half) or 8 (all of it), and 2, 3 or 4 rows tall, nine sizes written "4 × 3" (`WIDGET_SIZES`, `"4x3"` in
    the API and the agents' tools). A card is exactly as big as its cells, whatever it holds: a number's trend, a line
    and bars take the free height; content past the cells fades out under "See more", which opens the widget whole.
    Organize changes a size from a menu on the card's size (each size drawn on the board's cells), not by cycling. A
    new widget starts at its kind's size (`defaultSize`): a number or a goal 2 × 2; a list, a ranking, checks, a funnel,
    text or days 4 × 3; charts and the rest 4 × 2; Home's fixed tiles 4 × 3. The old sizes became cells (migration): S is
    2 × 2, M 4 × 2 (4 × 3 for the tall kinds above), L 4 × 4. The phone keeps its two columns with heights from the
    content: a widget 4 or more cells wide takes the row. The short note limit (§1, §17) goes with the 2-wide card.

24. **Choosing and folding on Home (2026-12-14).** Home offers the dashboards the member can see, a way back to
    My Home and a link to the full list. An administrator can set one dashboard already shared with the whole
    workspace as the default, or clear it. A partial unique index permits one default per organization. Deleting
    that board or narrowing its audience clears the flag in the same write. Setting a default never grants access
    or changes anyone's widgets.

    This extends §18. A membership with no choice follows the workspace default, including existing members and
    people who join later. A personal choice takes precedence while the board is visible. Choosing My Home stores
    the member's own home board id. The API still accepts and returns null for My Home. Choosing the workspace
    default again clears the preference. The list returns the effective board, the default and whether the member
    follows it. With no visible choice and no default, Home shows the person's own board.

    On the web the five Home sections fold independently, remembered in the browser per member and organization.
    Folding fixed tiles frees their cells for widgets. Organize temporarily restores the tiles to their saved
    places. On a phone the board switcher stays beside the title even when the widget strip is folded.

## Consequences

- One more kind of routine: Routines lists widget routines with their widget, and the routine code paths branch on the
  `widget` target in a few places (firing, the ledger's end, the agent's routine tools, which refuse to change them).
- A widget's refresh costs the agent's budget like any routine run; the cap of 60 scheduled widgets per workspace and
  the 30-minute floor bound it, and the Model Gateway checks the budget before every run.
- Data an agent fetched reaches whoever sees the board (§12). Agents can't widen that by themselves (§11), and a
  routine never does.
- No new permission: showing a board needs `post`, deciding everything else follows the board's own rules and
  `administrator`.
- Someone leaving the workspace loses their home board and private boards (their widgets' routines are deleted);
  boards others see stay, and admins manage them. Widget routines whose creator left pause (`creator_left`) until an
  editor presses Resolve.
- Migration 0199 adds the three tables, with `draft` and `title_set_by_user` on widgets (§16, §17) and
  `edit_role_ids` on dashboards (§8); notifications gain three kinds.
- Live blocks (ADR 0113) are not pinnable: they are for using now, and run code a board shouldn't keep running.

## Alternatives considered

- **A scheduler of its own on `dashboard_widgets`.** Simpler to read in isolation, but a second copy of firing, the
  ledger, the pauses for a computer, a plan or a budget, and the failure streak (§4).
- **The widening as an approval (ADR 0015).** An approval holds the agent's run and expires in 24 hours; a board can
  wait days for its owner to look, and nothing needs to wait for it (§11).
- **Posting the refreshed chart in a channel.** What people do today, and what this replaces: the latest number gets
  buried, and the conversation fills with reports nobody asked to read.

## Addendum (2026-12-22): the phone's strip has no title

§15's strip was headed by its board's name, with a chevron to fold it and another to switch boards. Every card already
says what it is, so the strip stands alone and is named only to a screen reader. What there is to do with it is at its
end: add a widget, switch boards when there is more than one, see them all. A board with no widget yet is one row in
the list's own shape, "Acompanhe seus números", and nothing at all for someone who can't add one and has no other board
to switch to. While it loads the strip holds its cards' place, so the list under it never moves.

Its cards are 176 points tall and grow with the person's text size, up to 1.3 times, as the words in them do
(`stripCardHeight`). At one height, larger words pushed the chart at a card's foot out of it.

## Addendum (2026-12-25): New dashboard asks who sees it

A dashboard a person made started private, and showing it meant opening Share afterwards. On the web, New dashboard now
asks "Who sees it" under the name: everyone in the workspace, already picked, or only the person. Under it stays the
line Share shows, that whoever sees a board sees its data (§12), with the rest behind the ⓘ: a board open from the
start has no Publish step before an agent's widget shows on it. Roles stay in Share, and who edits still starts as its
owner and admins.

Someone without `post` isn't asked: their dashboard is private, as the server requires, and the dialog says so.

A dashboard an agent makes still starts private and waits for the person's Publish (§10, §11), because it can carry
what one person's own connections returned. Dashboards that exist keep their audience.

## Addendum (2026-12-26): a widget runs as its person, and reads a person's own things only for their own words

A routine reaches what its creator reaches, so in Routines only its creator changes its instructions or where it
reports, and anyone else takes it over first (ADR 0053). A board's editors are several people, and a widget is changed
in place, so there the change is the taking over: whoever writes its instructions, gives it to another agent or moves it
to another board becomes the widget's person and its routine's creator, in the same transaction, and must be able to
talk to its agent.

**Who wrote it is kept** (`dashboard_widgets.prompt_by`, `alert_by`). Each firing compares them with who it runs as. When
part of what it asks is someone else's (their instructions after a move or a new agent, their alert condition, a change
asked on their instructions, a routine Resolve took over), the update works for nobody in particular, as a webhook's
does (ADR 0144): no one's own connections, mailboxes, Vault items, devices or pages limited to people, only what the
team shares with the agent. The agent is told, so a widget that needs one of those says who can make it theirs: whoever
has that access edits it and writes its instructions, and its alert's condition when that is someone else's. An update
keeps the words it fired with when someone else's come in meanwhile.

An agent that rewrites the instructions for someone (a change request, `edit_widget`) folds what they asked into the
words it read, so those keep their writers too, the alert's included. Words that aren't one known person's have no
writer (`prompt_by` empty) and count as someone else's: a chart pinned from an answer to somebody else, or a widget an
agent makes or edits in a run other people wrote into, that text from outside feeds, or that nobody asked for.

- **An alert's condition** takes someone who may talk to the agent and leaves the widget with its person.
- **A schedule** changes how often and not what, so it keeps the person too; setting one takes someone who may talk to
  the agent, as pinning a chart with a schedule does (§3). Turning it off takes only the right to edit.
- **"Update now"** changes nobody: the same words run again as the same person.
- **"Ask for a change"** runs as who asked, and two people's asks waiting at once make two runs. The widget changes
  hands when that run rewrites its instructions, which are then both people's words. An asker who can no longer talk to
  the agent or see the board ends their ask alone; the routine goes on.
- **Its name and its board's**, size, look and order stay any editor's and hand nothing over: the agent reads names as
  data.
- **An update of someone else's under way** when the instructions change stops and is made again, a change request with
  its words and its asker; what still waits in line stays there.

Widgets from before have their person and their routine's creator as the writers of their instructions, and whoever last
set the alert as the writer of its condition.

A task that starts when another is done ("Depois de") follows the same rule: it starts in the name of who set the order
or last changed what it asks, the files added in its conversation included, or which agents have it. Changed by an agent
with nobody behind it, it doesn't start by itself. Undo on a routine someone took over since brings back its earlier
instructions only for its creator now.
