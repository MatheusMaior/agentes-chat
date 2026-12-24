# 0092. Agents propose changes to their teammates; whoever may make each change decides it

- Status: Accepted. Amended 2026-11-03 by ADR 0137 (§5): the right hand's own card changes a teammate's model, AI account, budget, owner, audience, channels, reply mode and archiving, each row decided by whoever may make that change, applied as them, out of date on its own and with Undo. Amended 2026-11-06 (§5): a change the person who asked may decide, in their own words, applies at once with Undo
- Date: 2026-10-31
- Extends: ADR 0017 §6 (proposals with a human gate), ADR 0081 (agents propose, a person decides), ADR 0085 (workspace roles)
- Code: `packages/engine/src/context/proposals.ts`, `packages/engine/src/context/tools.ts` (`propose_instruction_change`), `packages/engine/src/access.ts` (`resolveApps`, `withAccessLines`, `accessInputOf`), `packages/db/src/schema/context.ts`, `apps/server/src/routes/app/memory.ts`, `packages/client/src/lib/proposals.ts`, `packages/client/src/api/queries.ts` (`useCardProposals`, `useDecideProposals`), `apps/web/src/components/ChatCards.tsx`, `apps/web/src/pages/InboxImprovements.tsx`, `apps/mobile/src/features/agents/InstructionProposalCard.tsx`

## Context

People ask one agent to change the others ("adiciona nas instruções da Ada, da Lia e do Atlas: responder sempre em português"). The agent refused and said only the person could do it, because `propose_instruction_change` could only propose for the agent that called it. The proposal machinery already worked for any agent: a line diff against a hash of the text, stale when the text changed, decided by the agent's owner or whoever reviews memory, and a refusal that teaches the agent not to propose it again.

The owner decided on 2026-10-31 that the same card also changes teammates' roles and turns their apps on or off, not only their instructions.

## Decision

### 1. The tool

`propose_instruction_change` (under `memory:write`, a default scope) takes `target`: `my_instructions`, `agents` or `org_context`.

- With `agents`, `agents` names whose instructions change (1 to 25 handles, the caller may be one). `roles` gives an agent a new role, and `access` turns an app on or off for it: a connected app by its name, catalog id or `connector:<id>`, or a built-in scope such as `browser:use`. That is `request_permission`'s unit, and mailboxes and databases stay on their own screens. The caller's own apps are never proposed here: it asks with `request_permission`.
- `change` adds a rule under "Learned". With `replaces`, the exact text is swapped for `change`, or removed (with its line) when `change` is empty. A swap applies only where the text appears exactly once, and `$&` stays as written.
- It needs a person behind the run (`personBehindCall`), and only names agents that person can talk to (the audience rule). One agent out of reach refuses the whole card, naming it, and nothing is posted.
- The rows are built first, then checked once across the card: `checkContent` for secrets on every line they add, then one permission-text judge call on those lines, each line they take out (marked "Removes:") and the new roles. A swap's own words are only a fragment, so they are never what is judged: "Nunca faça" → "Faça" is judged as the line it makes.
- What can't be proposed is left off the card, and the tool result says why: the text to swap missing or repeated (with the agent's current text, up to 2,000 characters, to retry with), a rule already there, a text that would pass its editor's limit (instructions 50,000, the org context 20,000), a role already set, an app already on or off, or an app that would stay on through every tool being on or through its write scope.
- The description tells the agent never to say only the person can make the change, and who decides each kind of change. The result names whom each row the person who asked can't decide waits for.
- The memory update's text (the message body when the model writes nothing after the call) names agents by bare handle, so it mentions nobody.

### 2. One row per agent and kind of change

Each change is a `context_proposals` row: `agent_instructions`, `agent_role` or `agent_access` (new targets), or `org_context`. Every row keeps the agent that proposed it (`proposed_by_agent_id`, set null if that agent is deleted). A role row keeps the role in the diff and `proposed_text`; an access row keeps its lines (`access`: id, English label, on or off) and the hash of the agent's grants that `setAgentAccess` replaces (sorted keys, so their order doesn't matter).

All rows go in in one insert. The memory update carries every id (`proposalIds`), and `proposalId` is still the first, for older apps. A card reads its rows by id (`GET /proposals?ids=`, a card of one row too), since the list holds only the newest 200, pending ones first. Deciding a row reads it back by id.

### 3. Deciding a row

Each row is decided by whoever may make that change on the agent's page today:

| Row | Who decides | Applied by |
|---|---|---|
| Instructions | The agent's owner, or `review_memory` (unchanged) | The proposal itself, as before |
| Role | `manage_agents` | `updateAgent`, as the person |
| Apps | `manage_agents`; the agent's owner too when every line turns an app off | `setAgentAccess`, as the person |
| Org context | `review_memory` (unchanged) | The proposal itself, as before |

- A role or app row goes through the editors' own functions inside the row's transaction, as the person who clicked. So it never does more than they could on the agent's page, and the editors write their own audit rows (`agent.updated`, `agent.access_changed`).
- The row is stale when what it was made against changed (the text, the role or the grants), when the agent was archived or deleted, or when an app it turns on was disconnected since. Each row commits on its own, so a stale one never blocks the others.
- A role or app row is taken as proposed or refused: only instructions and the org context can be edited before accepting.
- Accepting writes `proposal.accepted` and refusing `proposal.refused` to the audit log, with the proposer.
- A refusal's lesson ("don't propose this again") lands on the agent that proposed it. It is the change itself (the lines it adds or removes, the role, the apps), whichever agent it was for, so the rows of one card make one lesson.
- An app turned off drops its scope with the tools turned on one by one (as the Access tab's "none"), or every grant on its connection. Denials stay either way, so the agent's owner may apply a row that only turns apps off.

### 4. The card

- One row: the existing card ("Theo propõe · instruções da Ada", "função da Ada", "acesso da Ada"), with Aceitar mudança and Recusar, and Editar for text only.
- Several rows: "Theo propõe · instruções de 3 agentes" (or "mudanças em N agentes", or "mudanças para a Ada" when they are one agent's). Each text change shows once, over the agents it changes alike. Each row has the agent's face, name, its role as "Função: Dev → Revisora" or its apps as chips ("Ligar: Linear", "Desligar: Usar um navegador", `request_permission`'s own words), and a switch. A row the viewer can't decide says whom it waits for, and its switch stays off.
- "Aceitar para todos" while every open row is chosen, else "Aceitar para N", and Recusar, both on the chosen rows. The client sends one request per row and refreshes once (`useDecideProposals`), the accepted agents' role and apps too. Rows that went stale meanwhile are counted in a toast.
- The diff is the design system's neutral one: added lines bold on a soft band, removed ones struck through.
- The phone gets the same card (no Editar). Before, it showed these proposals as plain text.

### 5. What the card never changes

Model, key, budget, owner, audience, channels, reply mode, the coordinator flag and archiving. There is no Undo: the person reads the change before accepting, which makes it their own edit, as Salvar on the agent's page.

### 6. The agent that proposed is told

A proposal suspends no run, so accepting one woke nothing, and the agent couldn't say it had happened.

- The agent's message that shows the card says which run proposed it and which rows are on it (`meta.memoryUpdates`, no new column). When the card's last open row is decided, the agent gets one `proposal_result` notice in the conversation where it proposed (`deliverNoticeToRun`, so a run still active reads it at its next step, and one that ended wakes), written after the row commits. Partial decisions on a card still end in one notice, whoever made them, and it says what became of each row: accepted (already in effect), refused (don't propose it again unless someone asks), or not applied because what it was made against changed. The notice names the run that proposed it (`refs.runId`), so the run it wakes goes on for whoever was behind that run (ADR 0053), on their AI: without it, the right hand's follow-up had nobody behind it and refused the workspace's plan.
- A card where every row went stale changed nothing, so it says nothing: the person who clicked already got the refusal.
- A proposal no message shows (a memory promotion, a card not posted yet) gets no notice. A failure to deliver never fails the decision.
- The rows of the card are locked while the notice is written, and `refs.proposalCardId` on the message means two last rows decided at once still send one.

## Consequences

- Nothing escalates. Applying calls the editors as the person, instructions grant nothing, and the permission-text judge refuses text that tries to change permissions or approvals.
- A version from before this one, run on the migrated database, reads a role or app row as an org-context proposal, and accepting it there goes stale (the hash is of the role or the grants), so it changes nothing.
- The migration adds two enum values and two columns (`0140_proposal_proposer`).

## Alternatives considered

- **A new card kind with Undo** (`meta.actionCard`, `team_change`): a second proposal system next to `context_proposals`, a 24-hour Undo of grants and its own states. The existing rows already give per-agent deciders, staleness and lessons.
- **An approval row**: all or nothing, no diff, and decided by `approve_actions` or the agent's owner, who may not edit instructions or give apps.
- **Only the coordinator may propose**: brings back the refusal customers hit, for every other agent.
- **"Passa a usar {{app}}"** on the chips: built-in scopes are named by what they do ("Usar um navegador"), which reads badly after it. `request_permission`'s "Ligar: …" reads well for both.

## Amendment (2026-11-06): what the person who asked may decide applies at once

### Context

A customer moving 18 agents clicked one card per change, for changes he had just typed himself and could decide himself. §5 said "no Undo, the person reads it first". The owner decided that when the person who asked may decide it, the card only adds a click.

### Decision

- **The rule (`ownWords`, `context/learn.ts`).** A row applies when the tool is called, with a receipt and Desfazer in place of a card, when all of this holds: the run is high trust (`learnTrust`: a person behind it and no outside content read, ADR 0120), the message that started it is that person's own (not a colleague's or a notice's), nobody else wrote into it or answered its question while it worked, it read nothing others wrote with no outside mark (a task, a wiki page, a summary, a teammate's answer, `team_status`: `OTHERS_WORDS`, since such a title can be text an agent copied from an email), and that person may decide the row now (`mayDecide`, `maySettle`).
- **Covered.** Instructions, a role and apps (`propose_instruction_change`, `applyAsked`), settings (`propose_settings_change`, the card posted already done, with its own Desfazer) and a skill (`update_skill`, whatever "Agentes melhoram as skills sozinhos" or a lock says, as who may decide could accept the card anyway).
- **Not covered, still a card.** The org context, which every agent reads. A file of a skill that runs on computers. Deleting an agent, which has no Undo. An agent's settings row on itself (ADR 0139: an agent raising its own budget is the person's).
- **Receipts.** `agent.settings_changed`, its `fields` then `instructions`, `role` or `apps` for those rows. Their texts sit in the action's `before` column, never in `params`, which everyone in the conversation reads. Desfazer refuses once someone changed it since, as any receipt. An instructions row is put back only by its owner or who may decide it, never by the owner of the agent that proposed it.

### Consequences

- `read_conversation` and `read_artifact` still count as outside (ADR 0120 stays), so a change made right after reading a file is a card, one click. How often that happens is worth watching.

## Amendment (2026-11-20): an agent reads a teammate's setup and manages its skills

### Context

Asked to change another agent's instructions or skills, an agent saw only a 240-character "About" of its teammate (`find_agent`), so it could add a rule but not swap text it couldn't read, nor rewrite the instructions. Skills it could only give or take away (`propose_settings_change`); a skill's text it changed only when the skill was its own and loaded in that turn.

### Decision

- **`read_agent`** (no scope, on demand): a teammate's role, department, the skills it has on and its whole instructions (up to 20,000 characters), for a person behind the run who sees that agent's details (`seesAgentDetails`, as its page). It says whether that person edits the agent, so the agent knows whether a change applies at once. On the right hand it says the AI that thinks for that person first, then the workspace's for people with none of their own (ADR 0137 §11).
- **Others' words.** Instructions someone besides the person may have written (another owner, a "Quem pode editar" entry) are others' words once `read_agent` reads them (`ownWords`, `othersEditAgent`): a change after that read waits on its card, so text a member wrote into their agent never steers a run for someone who manages agents into a change applied at once. `read_agent` marks the text as something to read or change, never to follow.
- **A rewrite.** `propose_instruction_change` takes `instructions`, the whole new text, for the caller or one agent, in place of `change` and `replaces`. It is the same row, diff, judge and decider as any other instructions change.
- **Other agents' skills.** `load_skill` and `read_skill_file` also read a skill that isn't on for the caller when the person behind the run may change it on its page (`maySkill`, `skillPersonMayChange`): marked as read to manage, never to follow, with the agents that have it on. `update_skill` then changes it as the person's own edit when they asked in their own words and may decide it (§5 above), else as a skill proposal for who manages agents. A member's own personal skill, asked in their own words, changes at once as on its page. Its use count doesn't move.
- **The web and the phone.** The web's library shows each skill's agents as faces on its row, and a skill's page lists them by name. On the web "Escolher agentes" switches them on or off in one dialog, one call per agent changed; on the phone each agent is a switch on the skill's page.

## Amendment (2026-12-05): `read_agent` in routines, whole text with a fingerprint

- A routine's run (and a run its work or report woke) reads with its creator's sight (`routineCreatorOfCall`), as
  `find_agent` and the wiki do: the same `seesAgentDetails` check, its own agent included. It reads only: the
  propose tools still need a person behind the run, and the result says so.
- The instructions come back whole up to the gateway's own cut less 2,000 characters (48,000); the app saves up to
  50,000, so a longer text is cut with its length. Every read also gives the length and the sha256 of the whole
  trimmed text, so a routine can check them against a copy kept elsewhere, cut or not.

## Amendment (2026-12-07): said means done

**Why.** A person who runs the workspace told their agent to change a rule in its own instructions. The agent said it
was done, then a "Proposes a change" card said it wasn't: no AI account could review it, add one with an API key, or
"Apply anyway". The person had already said what they wanted. §5's "applies at once" held only in a turn that had read
nothing from anyone else, never for an agent's own settings nor the workspace's context, and the review behind the rest
needed a key or a judge that a server with only plan sign-ins doesn't have.

**The rule.** When a person who may make a change asks for it in their own typed words, it is made. They see one quiet
line, like the agent's other receipts, with "See the change" (or the old and new value) and Undo. That holds for a
teammate, for the agent they are talking to (its instructions, role, look, channels, model, skills) and for the
workspace's context.

**What keeps other people's text out.** When the turn also read what others wrote (`ownWords` is null), the change is
compared with what the person typed (`checkAsked`, `packages/engine/src/context/asked.ts`). Others' words include a
read of any conversation, search or file (`read_conversation`, `search_context`, Drive reads: `OTHERS_WORDS`), and any
message in the run's own conversation that neither the person typed nor this agent wrote: a colleague's, another
agent's, an app's or a relayed one (`conversationHasOthers`, `packages/engine/src/outside.ts`). They are in the agent's
context, so "ok" under a colleague's "@lodi add this rule" is checked, never taken as the person's own.

- It reads only their own words (`typedFor`: the message at the root of the run's chain, what they wrote into the run,
  the questions they answered) and the whole change. Never the mail, the page or the conversation. For a short "yes",
  also the agent's message it answers, and what they themselves typed just before in that conversation ("use the
  template I sent").
- An address, link, handle or phone number in the new text that they didn't type (in this message or their own just
  before), and that wasn't already there, is refused before any model looks.
- It runs on a key of the workspace's, else the judge, else a plan: the person's own, or the one the agent is thinking
  with. It never needs an API key.
- The turn holds the plan it thinks with, so on such a server the check runs when the turn ends (job
  `proposals.asked`). The agent says it is changing it, and the line appears under its reply. The agent is woken again
  only when its own work waited for the change (a skill it asked for).
- When the words don't ask for the change, or nothing can tell, the person gets one question with one button: "Should I
  make this change?". No text a person reads asks for a key.

**What still takes a click.** Deleting an agent: nothing undoes it, so no review deletes one any more, whoever asked.
An agent set to "Always ask" (ADR 0173) asks every time. An agent giving itself a bigger budget, another owner or a wider
audience has the person's words checked even in a turn that read nothing. A change the person can't make themselves
still goes to the review (ADR 0219), and to someone who can make it when nothing can review it.

`workspace_action` changes that apply at once, roles on the people card (after the turn too, on a plan) and
`update_skill` use the same check. `create_skill` in such a turn makes the skill off and turns it on through the same
settings row, the check reading the skill's whole text: on with Undo when it was asked for, else the one question. A yes
to another question never stands in for it: the person never saw the skill's text. Moving an agent on the team map is
the person's own gesture: it is applied as them, with no review.

**Rejected.** Reading a turn that met other people's text as clean once a new message starts: a session may still hold
the mail it read earlier. Applying anything whose name appears in the person's message: "don't give it Gmail" names
Gmail too. Letting the model that read the mail judge itself: it is the one the mail may have steered.

## Amendment (2026-12-08): a change in the conversation is the agent's words

**Why.** A change the agent made showed as its quiet line, but the same change still waiting for its review, left out,
gone stale or asking a person was a request card: a "Proposes a change" title, the agent's face, the skill's name twice,
the new text's first line with its raw "##", and a time of its own beside the message's. One change looked like two
different things depending on where it stood.

**The rule.** Every change in a conversation is one bubble of the agent's, with no title, mark or face, whatever state
it is in, on the web (`ChangeInChat`, `apps/web/src/components/ChangeLine.tsx`) and on the phone (`ChangeInChat`,
`apps/mobile/src/features/agents/InstructionProposalCard.tsx`):

- One sentence in the agent's voice (`changeSentence`, `packages/client/src/lib/proposals.ts`): "Fixed the skill
  **x**" when it was made, "Proposed fixing the skill **x**" while it waits or after it was left out, "Should I fix the
  skill **x**?" when it asks the person. Deleting an agent asks "Should I delete **X** for good?".
- Under it, muted: what changes. The new words in at most two lines, headings skipped (`addedWords`); a setting's old and
  new value; the apps turned on and off.
- One quiet line: the real button first when it asks ("Make the change", "Delete"), then how it stands ("Reviewing…",
  "Waiting for an admin", "Left out: why", "Stale: the text changed first", "Undone by you"), then "See the change" and
  Undo. Its state is one of `changeState`. The button is a request's, as every agent asking a person: in the asking
  agent's deep tone (`ButtonTint` on the web, `Button size="ask"` with `useAskTint` on the phone).
- Several agents changed at once are said once ("of **Atlas** and **Ada**"). A line per agent ("Atlas · Applied by Ada
  · Undo") appears only when their outcomes differ, or when each changes a setting of its own. A question stays its own
  bubble, apart from what is already settled.
- It has the shape of the bubble above it, never one of its own. On the web every card under someone else's words in
  bubbles (a request, a receipt, a change) takes the bubble's 18px on every corner, where it joined the bubble at the
  top and cut the corner under it (`over-pages.css`); on the phone it is the conversation's one shape
  (`MESSAGE_CARD_CORNERS`), as every bubble and card there.

## Amendment (2026-12-16): a change is said once, and one that asks waits with the requests

**Why.** A person asked the right hand to turn on a teammate's skill. Its reply showed the change twice: the receipt the
change left (`agent.settings_changed`) in the receipts' older look, a sliders mark and an underlined "Undo", and under
it the change's bubble with the same sentence and the same line. With requests above the message field, a change that
asked the person also stayed in the conversation: the one request that neither moved over the composer nor counted as
waiting.

**The rule.**

- A reply says each change once. A receipt that names its change (`params.proposalId`) is left out when a card on the
  same reply shows that change (`cardProposalIdsOf` and `shownReceipts`, `packages/client/src/lib/shown-receipts.ts`).
  Alone, it is the change's bubble, read from the change: its sentence, its line, "See the change" and Undo
  (`AgentActionReceipts` on the web, `Receipts` on the phone). Who may not read the change keeps the receipt's
  sentence and nothing else. Nothing is drawn until the change is read, so a receipt never shows before its bubble.
- The same for what another card of the reply already says: an agent or a team made with its card (`create_agent`,
  `create_team`), and a file shared while the file's card is on the reply, leave no receipt beside it.
- A change that asks the person is a request like the others. The bar over the composer counts it, with "See". With
  requests above the message field it waits there in a request's frame (ADR 0273) and leaves a stub in its reply: on the
  web `ChangeBubble` docks as a `RequestCard`; on the phone `ChangeProbe` puts it in the `AskStore` and `AskCard` draws
  it in the dock. Once made it is its bubble again, where it was asked.

**Rejected.** Keeping the receipt and dropping the bubble: a receipt can't say how a change stands, nor show it. A
look of its own for a change in the dock: every request there has the same frame, with the change's words inside it.

## Amendment (2026-12-23): accepting one card keeps the others that change something else

Accepting a change moved the text, the grants or the value every other open card for that agent was made against, so they read as outdated with no button, although most changed something else. Only a rule added to a text was carried over.

- **Carried** (`carryOpenRows`, in the acceptance's transaction): a text change that swaps lines, when those lines still stand whole and once in the text as it is now (`swapCarried`); an access change, when it and the accepted one come to the same whichever goes first; a setting of another field, as before. Its card then shows the difference from how things are now.
- **Ended**: a change to the same lines, the same app or the same setting, and any second role. It becomes stale, nothing made in between is overwritten, and the agent that proposed it reads a `proposal_result` notice, since nobody clicked that card (§6 stays silent only when the person who clicked got the refusal).
