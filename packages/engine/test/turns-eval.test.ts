import { afterEach, expect, test } from "bun:test";
import { createAnthropicProvider, type ModelRequest, systemText } from "@agenteschat/providers";
import type { FakeReply } from "@agenteschat/providers/testing";
import { AUTONOMY_PHRASES, placeOf, type ScriptedTurn, TURNS, type TurnsWorld, turnsWorld } from "../eval/turns";
import { drainOutbox, postPersonMessage } from "../src";

/**
 * The token-trim eval on the fake provider (no model, no network): for each scripted turn the agent is still offered
 * what it needs (listed, or found with one `find_tools` search), on its first request and after a tool result, and
 * the prompt still holds every autonomy rule word for word. Plus the size of a DM "oi" and the cached start of the
 * tool list. The same turns against a real model: `bun run eval:turns` (eval/README.md).
 */

let w: TurnsWorld | undefined;
afterEach(async () => {
  const current = w;
  w = undefined;
  await current?.close();
});

const isAgentCall = (r: ModelRequest) => (r.tools?.length ?? 0) > 0 && systemText(r.system).includes("(@dev)");
const names = (r: ModelRequest) => new Set((r.tools ?? []).map((t) => t.name));
const results = (r: ModelRequest) =>
  r.messages
    .flatMap((m) => (typeof m.content === "string" ? [] : m.content))
    .flatMap((b) => (b.type === "tool_result" ? [b.content] : []))
    .join("\n");

/** The fake model: the turn's first move, one `find_tools` per tool it must reach and doesn't list, then "ok". */
function scripted(turn: ScriptedTurn) {
  let queue: FakeReply[] | null = null;
  return (request: ModelRequest): FakeReply => {
    if (!isAgentCall(request)) return { chunks: ["{}"] };
    if (!queue) {
      const listed = names(request);
      const show = request.tools?.find((t) => t.name === "show_block");
      queue = [
        ...(turn.first ? [turn.first] : []),
        ...(turn.reachable ?? [])
          .filter((r) => !listed.has(r.tool))
          .map((r) => ({ chunks: [], toolUses: [{ name: "find_tools", input: { query: r.query } }] })),
        // The blocks' manual: in show_block's description, or what a call without html answers.
        ...(show && !show.description.includes("<ac-slider")
          ? [{ chunks: [], toolUses: [{ name: "show_block", input: { title: "Planos" } }] }]
          : []),
      ];
    }
    return queue.shift() ?? { chunks: ["ok"] };
  };
}

async function play(turn: ScriptedTurn, workspaceComputer?: { billing: boolean }) {
  const reply = scripted(turn);
  const world = await turnsWorld({ reply: (r) => reply(r), workspaceComputer });
  w = world;
  const { channelId, body } = placeOf(world, turn);
  await postPersonMessage({ db: world.db, pubsub: world.pubsub }, world.owner.id, world.org.id, channelId, { body });
  await drainOutbox(world.db, world.handlers);
  return world.provider.calls.map((c) => c.request).filter(isAgentCall);
}

for (const turn of TURNS) {
  test(`${turn.title}: offered what it needs, every autonomy rule word for word`, async () => {
    const requests = await play(turn);
    expect(requests.length).toBeGreaterThan(0);
    if (turn.first) expect(requests.length).toBeGreaterThan(1);
    for (const request of requests) {
      const listed = names(request);
      for (const tool of turn.listed) expect(listed.has(tool), `${turn.id}: ${tool} listed`).toBe(true);
      const system = systemText(request.system);
      for (const phrase of AUTONOMY_PHRASES) expect(system, `${turn.id}: autonomy rule`).toContain(phrase);
    }
    const last = requests.at(-1) as ModelRequest;
    for (const { tool } of turn.reachable ?? []) {
      const found = names(last).has(tool) || results(last).includes(tool);
      expect(found, `${turn.id}: ${tool} reachable in one search`).toBe(true);
    }
    if (turn.id === "approval") expect(results(last)).toContain("deploy_service (asks a person's approval");
    if (turn.id === "block") {
      const show = last.tools?.find((t) => t.name === "show_block");
      expect(show?.description).toContain("Use it on your own whenever using something beats reading about it");
      expect(`${show?.description}\n${results(last)}`).toContain('"type":"slider"');
    }
  }, 60_000);
}

/** Characters of the system prompt and the tools' definitions as sent. */
const size = (r: ModelRequest) =>
  systemText(r.system).length +
  JSON.stringify(
    (r.tools ?? []).map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
  ).length;

/**
 * A DM "oi" with every production tool source: 51,124 characters before the token trim (B1–B11), 37,694 after, 40,756
 * with `ask_choices`, `request_approval` and the plain-words line that came next, 44,076 with the rule that a step
 * needing the person is handed over, never a blocker (ADR 0097 addendum), 44,466 with skills that update from their
 * links (`offer_install_skill` and `update_skill_from_source` load on demand), 44,789 with the right hand's cards named in
 * the setup group's label (ADR 0137 §4), 44,982 with the plain-words rule that leads with what the person must do and
 * `set_reply_style` named in the rarer tools' label (ADR 0147), 44,969 with `react` reaching an older message by its
 * author and a key used before an app connection, once two rules stopped repeating each other, 44,966 with rules people
 * gave (`remember` kind rule, ADR 0120), the private card for passwords and codes and @todos, once two more rules
 * stopped repeating others, and 45,669 with a send to someone else settled from the conversation before it goes
 * (no assumption on what can't be undone), nothing offered or promised beyond the list and files on `send_dm`, 45,475
 * with `request_permission` down to one reason (`why`) and the task board on by default, 45,803 with `ask_user`'s
 * `person` and the rule that what is said in a DM stays there, 45,216 with the `ask_user` rule leaving to its
 * description what that says already, 45,437 with each choice question's written answer (`ask_choices`, its
 * other words tightened for it), 45,482 with feedback named in the rarer tools' label (ADR 0160 §11), about 46,450
 * with an approval asked by the action itself, a question answered directly, numbers computed with code, a chart for
 * compared numbers, earlier messages linked, mentions only to ask, an ok answered by a reaction alone and a question
 * card's question never written twice (ADR 0089 addendum 2026-11-10), and about 46,770 with team memory (`remember`'s
 * `for: "team"`) and a result claimed only when a call made it (ADR 0167), and about 46,970 with an agent asking for
 * its own settings on its card (`request_settings_change` named, its definition on demand: up front it would add 3,800,
 * ADR 0137), and 47,631 with recall reading the asker's own DM with the agent from anywhere they ask, an empty search
 * never told as "the first time", and the DM rule saying what may be said of it elsewhere. Where each workspace gets its
 * own computer, `workspaceComputerText` adds 447 to that (48,078); and a sign-in whose link or
 * code goes to a mailbox the agent reads being its own work adds 360; the live files' group (ADR 0196 §6) named with
 * the others, in the prompt and in `find_tools`, adds about 170 (48,834 on the Cloud), and `ignore_usage_limit`, for a person telling the agent to go past
 * its usage pause, adds 356 (49,190), and `say_now`, one short line before slow work (ADR 0207), its definition and
 * its line in "# How you work" add about 765 (about 49,955), and a question getting its answer instead of unasked work
 * (its line in "# How you work" and `tell_agent`) adds 572 (50,720), and the reply rule following the person, not the
 * message, adds 46, and history sent as it was on Claude's own API with lean wakes adds about 150 (50,918 on the Cloud),
 * and the memory guard taking an admin's own words with the plainer nudges adds about 140, and `say_now` named the very
 * first call before slow work (ADR 0207 addendum of 2026-11-21) adds 9, and the end-of-turn check (reread the reply: a
 * promise, a running command, a rule to save), where a result no call of this turn made came from, no list of what's
 * missing and the other ways in after a closed one add 165 (50,741; 51,188 on the Cloud), and `say_now` once more for a
 * message that corrects or adds to the task (ADR 0207 addendum of 2026-11-24) adds 63 (50,804; 51,251 on the Cloud), and
 * a progress line per new phase of long work (ADR 0207 addendum of 2026-11-24b) adds 42 (50,846; 51,293 on the Cloud),
 * and work set out in steps being the agent's to finish (its line in "# How you work") adds 271 (51,564 on the Cloud),
 * and code for a platform the agent can't run (its line in "# How you work", `write_file`'s syntax check and `append`)
 * adds 389 (51,953 on the Cloud), and a connected app's tools before its site in the browser adds 112 (52,065 on the
 * Cloud), and the chart line naming a bar's columns and stacks and drawing the style asked for adds about 400 (52,464
 * on the Cloud), and the short map of the app every agent reads (`PRODUCT_TOUR`) adds 291 (52,755 on the Cloud), and
 * that a rule or memory never stops an approval card, only "Aprovar sempre" or the level a person applies
 * (`STOP_ASKING_LINE`, and a word of it on `remember`), adds about 300 (53,052 on the Cloud), and "# People here" (the
 * workspace's people by name and @handle, those the agent DMed for this person marked, and who a "her" or "him" is)
 * adds 237 for the one person of this workspace (53,254 on the Cloud); the app's places a prompt names, in the person's
 * words with their links (`placesNote`), and `request_secret` asking at once add about 400, and Plan and billing named
 * through AI and usage's page, where it is, adds 52 (53,793 on the Cloud); `web_fetch`'s `offset` and `find` for a
 * long page adds 357 (54,152 on the Cloud); the approvals line naming its level as the app does and where "Aprovar
 * sempre" is and isn't offered adds about 180 (about 54,340 on the Cloud); reading back before building on something
 * not shown above (its line in "# How you work") adds about 200 (about 54,540 on the Cloud); steps in another product
 * read from its current docs and given click by click (its line in "# How you work") adds 185 (54,729 on the Cloud);
 * only independent approvals asked together, a dependent one after its decision (`ASK_APPROVALS_TOGETHER`), adds about
 * 200 (54,937 on the Cloud); a memory's `link` on `remember` and `update_memory` (link, don't copy) adds 290 (55,227
 * on the Cloud with both); what was made going with the reply as itself (its line in "# How you work"), taste work's
 * concepts going on with the recommended one (`ASK_CHOICES_LINE`, `ask_choices`' `recommended` and `go_on`), and how a
 * change was checked and pictures of what people see (`SAY_HOW_CHECKED`, `SHOW_VISUAL_CHANGES`) add 799 (56,084 on the
 * Cloud); concepts only for work left open, drafts first when a redo would waste hours, and `ask_choices` saying where
 * `go_on` doesn't end the turn add 143 (56,227 on the Cloud); the browser kept for pages that need one (web search and
 * `web_fetch` first, files through the file tools) and planning asks ending at the plan add 559 (56,786 on the Cloud);
 * `ask_user` saying a text to approve goes in the question or whole before the call adds 230 (57,016 on the Cloud); the
 * colleague line letting a reply read at a glance (its points as bold sentences, never labels, things of a kind in a
 * list, what to type in code) adds 248 (57,264 on the Cloud); the language line putting the agent's instructions first
 * and a turn no person started in the language people write in where it posts adds 230 (57,585 on the Cloud);
 * `ask_choices` and `ask_user` saying a plan, text or file to approve is posted whole or sent before the ask adds 131
 * (57,716 on the Cloud); a person's @handle being for what needs them, and their name for the rest (the reply line, and
 * who else can do a thing), adds 618 (58,334 on the Cloud); text written between tool calls never being posted, a text
 * to send going alone in a code block, nobody hearing a command that ends after the turn, a key typed in the chat never
 * being repeated and long skills read page by page add about 360 (about 58,700 on the Cloud); where the sidebar
 * lists agents by department (`PRODUCT_TOUR`) adds 93, and where roles, the Vault, the language and the theme are adds
 * about 50; the ceiling leaves a little room above them.
 */
const OI_CEILING_CHARS = 59_000;

test("a DM 'oi' stays under the size ceiling", async () => {
  const [request] = await play(TURNS.find((t) => t.id === "greet-dm") as ScriptedTurn);
  if (!request) throw new Error("no call");
  const chars = size(request);
  console.log(`DM 'oi': ${chars} chars (system ${systemText(request.system).length}, ${request.tools?.length} tools)`);
  expect(chars).toBeLessThan(OI_CEILING_CHARS);
}, 60_000);

test("a DM 'oi' on the Cloud, with what it says about the workspace's computer, stays under it too", async () => {
  const [request] = await play(TURNS.find((t) => t.id === "greet-dm") as ScriptedTurn, { billing: true });
  if (!request) throw new Error("no call");
  expect(systemText(request.system)).toContain("# The computer");
  console.log(`DM 'oi' on the Cloud: ${size(request)} chars`);
  expect(size(request)).toBeLessThan(OI_CEILING_CHARS);
}, 60_000);

/** The Anthropic request body a captured request becomes (the transport refuses after reading it: no network). */
async function anthropicBody(request: ModelRequest): Promise<Record<string, unknown>> {
  let body: Record<string, unknown> = {};
  const fetcher = (async (_url: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body ?? "{}"));
    throw new Error("captured");
  }) as unknown as typeof fetch;
  await createAnthropicProvider({ fetch: fetcher, maxRetries: 0 })
    .stream(request, { apiKey: "k", onDelta: () => {} })
    .catch(() => {});
  return body;
}

test("two runs with different tool groups send the same bytes up to the core tools' cache point", async () => {
  let issues = 0;
  w = await turnsWorld({
    judge: (kind, _id, _state, q) =>
      kind === "tool_groups" && JSON.stringify(q.instructions).includes("Issues") ? issues : 0,
    reply: () => ({ chunks: ["ok"] }),
  });
  const world = w;
  const say = (body: string) =>
    postPersonMessage({ db: world.db, pubsub: world.pubsub }, world.owner.id, world.org.id, world.general.id, { body });
  await say("@dev oi");
  await drainOutbox(world.db, world.handlers);
  issues = 0.9;
  await say("@dev quais issues estão abertas?");
  await drainOutbox(world.db, world.handlers);
  const [a, b] = world.provider.calls.map((c) => c.request).filter(isAgentCall);
  if (!a || !b) throw new Error("two calls expected");
  expect(names(b).has("list_issues")).toBe(true);
  expect(names(a).has("list_issues")).toBe(false);
  const [one, two] = await Promise.all([anthropicBody(a), anthropicBody(b)]);
  const upTo = (body: Record<string, unknown>) => {
    const tools = body.tools as Record<string, unknown>[];
    const at = tools.findIndex((t) => t.cache_control);
    expect(at).toBeGreaterThan(0);
    return JSON.stringify(tools.slice(0, at + 1));
  };
  expect(upTo(two)).toBe(upTo(one));
}, 60_000);
