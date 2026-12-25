import { escapeRegExp } from "../format";
import type { JudgeAnswer, JudgeQuestion } from "../judge";

/**
 * Who answers a person's turn in a call (`POST /api/voice/v1/who`), in any language, instead of word lists. The
 * deciders read the same rules and examples: the own AI of an agent of the call (`decideOnOwnAi`), or, where the voice
 * service's switch leaves the workspace out (`VOICE_WHO_MODEL`), the calls' reply model, both asked for a short JSON
 * list (`whoPrompt`, `parseWho`), or the router's fast judge, as one choice (`whoQuestion`, `whoAnswer`). The voice
 * service acts on the answer; when it fails or is slow, nobody answers.
 *
 * What stays the same through a call comes first and is cached: the instructions, then the agents and the people.
 * Only the recent lines and the turn change per turn.
 */

const EVERYONE_KEY = "everyone";
const NOBODY_KEY = "nobody";
const ASIDE_KEY = "aside";

const RULES = `How to decide:
- The lines come from speech recognition: punctuation is missing and names can be misheard. A question often comes without its question mark: read a line shaped as a statement as the question it may be, above all right after an agent answered the speaker. A word that sounds like an agent's name (a near spelling, a nickname, a wrong first letter, an extra or missing letter, the name split in two) is that agent. "Possibly said" (possiblySaid) names the agent whose name was heard in the line: when the line asks or tells something with that sound at its start or end, it is for that agent.
- Called by name or by role: when the new line asks or tells an agent something, by its name anywhere in the line or by its role ("finance", "infra", "o financeiro", "soporte"), that agent answers. Being called by role counts as being named.
- To the room, about one agent's job: a question or problem raised to nobody in particular that one agent's role clearly covers goes to that agent.
- Follow-up: after an agent speaks, the next lines usually carry on with it. A line that names nobody goes to the agent that just spoke when it doubts, corrects, decides, approves or answers what that agent said ("hold on, that one is paid already?", "no, not that one, the other", "não era essa", "you mean next week?", "send the email then", "dale, hazlo", "pode sim"), or gives it a detail to act on. A reaction or a conclusion said aloud ("so the bug was ours all along", "ok at least it is fixed"), a bare backchannel ("aham", "ok", "nossa", "kkk") or a remark to another person gets nobody.
- When a line could be either a reaction or a request to the agent, it is for the agent only when it asks, decides or tells something; otherwise nobody.
- Pronouns refer back to the names in the recent lines: "ask her", "pergunta pra ele", "dile a él" mean the agent named last that fits.
- Relay: when the speaker asks agent A to ask or tell agent B something ("A, ask B ...", "A pergunta pro B ..."), both answer, A first: A asks B aloud, then B answers aloud. When the speaker tells a person to ask an agent, that agent answers.
- About an agent: a line about an agent that calls on its knowledge or action ("X set that up, she knows better", "does he still have the numbers") gets that agent; small talk or jokes about it, and naming it while describing what one did or sees, get nobody.
- Any agent: a question or request put to any one of the agents ("can any agent ...", "algum agente ...", "¿algún agente ...?") gets exactly one agent, never nobody: the one whose role fits it best, else the one that spoke last, else the first listed.
- Floor back: an invitation to go on ("go on", "fala aí", "sigue") right after an agent spoke or was talked over gives that agent the floor.
- People to each other: while the people talk to each other, a request one makes of another ("you", the other person) is for that person, even when an agent's role covers it: nobody.
- A line that names a person (one of the people) is for that person, even when it holds an approval or a question an agent could answer.
- A line that calls by name someone who is not one of the agents (a person outside the call, an assistant or a tool that is not in it) is for them: nobody. That holds right after an agent spoke too, and when the line complains about the agents here.
- Everyone: a greeting to the whole room or a roll call gets every agent, in the order they are listed. So does a question each agent must answer for itself.
- Nobody: opening a standup or a round ("let's go, what did everyone do yesterday") is said to the people, who report in turn. So are people talking among themselves, thinking aloud, jokes to the room, recapping the plan to the people, and wrapping up the meeting ("anything else?", thanks and goodbyes).
- Keep out: when the line tells the agents to stop talking or stay out ("let's keep this between us", "we'll sort this one out ourselves"), or the people say they are discussing it among themselves, nobody answers and the agents keep out of the talk until someone calls one of them by name. A new line that itself names an agent and gives it something to do is for that agent instead, even when it also says the people are talking among themselves ("max keep it running while we decide").`;

/** Made-up examples, in the three languages calls are heard in most: none taken from a real call. */
const EXAMPLES: { recent?: string; from: string; line: string; answer: ("Ada" | "Max")[] | "everyone" | "aside" }[] = [
  {
    recent: "Max: The backup finished at two, no errors.",
    from: "Tom",
    line: "two it usually runs till four",
    answer: ["Max"],
  },
  { from: "Luísa", line: "ada pergunta pro max quanto custou o servidor novo", answer: ["Ada", "Max"] },
  { from: "Tom", line: "morning all can everyone hear me", answer: "everyone" },
  { from: "Luísa", line: "bora gente rapidinho cada um fala o que fez ontem", answer: [] },
  { from: "Inés", line: "tom tú revisaste el contrato del proveedor", answer: [] },
  { from: "Inés", line: "oye maks se cayó la web otra vez", answer: ["Max"] },
  { from: "Luísa", line: "hada quanto falta pra fechar o caixa do mês", answer: ["Ada"] },
  { from: "Tom", line: "a da did the refund go out", answer: ["Ada"] },
  { from: "Luísa", line: "o pessoal da infra consegue ver por que o site tá lento", answer: ["Max"] },
  { recent: "Max: Subo a correção agora ou espero o fim do dia?", from: "Luísa", line: "sobe agora", answer: ["Max"] },
  {
    recent: "Tom: ada mentioned a refund this morning",
    from: "Luísa",
    line: "can she tell us how much",
    answer: ["Ada"],
  },
  {
    recent: "Ada: Puedo devolver los cuarenta euros. Necesito que alguien lo apruebe.",
    from: "Inés",
    line: "tom lo apruebas tú verdad",
    answer: [],
  },
  {
    recent: "Max: The errors come from the card network, not from us.",
    from: "Tom",
    line: "ok so not our bug at least",
    answer: [],
  },
  { from: "Tom", line: "oscar can you water the plants while I'm on this", answer: [] },
  {
    recent: "Max: I can look at the logs for you.",
    from: "Luísa",
    line: "max essa decisão fica com a gente",
    answer: "aside",
  },
  { from: "Inés", line: "agentes esta parte la resolvemos nosotros", answer: "aside" },
  {
    recent: "Tom: we'll settle this one between us",
    from: "Luísa",
    line: "ada vai somando as notas enquanto a gente decide aqui",
    answer: ["Ada"],
  },
  { recent: "Ada: I opened the March invoice.", from: "Tom", line: "not that one the one from may", answer: ["Ada"] },
  {
    recent: "Max: Reiniciei o servidor de testes.",
    from: "Luísa",
    line: "beatriz esses agentes nunca acertam de primeira",
    answer: [],
  },
  { recent: "Ada: The refund went out.", from: "Tom", line: "jarvis that's wrong send it again", answer: [] },
  { recent: "Luísa: tom, did ada pay the supplier?", from: "Luísa", line: "can you find out for me", answer: [] },
  { from: "Tom", line: "can any of the agents check if the site is up", answer: ["Max"] },
  { from: "Luísa", line: "algum agente sabe quando vence a fatura", answer: ["Ada"] },
  {
    recent: "Ada: The invoice went out this morning.",
    from: "Luísa",
    line: "e o boleto já foi junto",
    answer: ["Ada"],
  },
  { recent: "Max: The deploy finished at two and the", from: "Tom", line: "sorry go on", answer: ["Max"] },
  { from: "Inés", line: "moví el cuadro de max a la izquierda para ver el gráfico", answer: [] },
  {
    recent: "Tom: I'm on the laptop now",
    from: "Luísa",
    line: "ok and send me that spreadsheet after the call",
    answer: [],
  },
];

const EXAMPLE_CALL = "agents: a1 = Ada, finance; a2 = Max, infrastructure; people: Luísa, Tom, Inés";
const exampleLine = (e: (typeof EXAMPLES)[number], answer: string) =>
  `${e.recent ? `Recent: "${e.recent}" ` : ""}New line from ${e.from}: "${e.line}" → ${answer}`;

/** The instructions of a model that answers in words: the same on every turn, the head of the cached prefix. */
const systemFor = (
  asked: string,
  shown: (ids: string[], aside: boolean) => string,
  only: string,
) => `You decide which AI agents answer in a live voice call between people and AI agents. Given the call's agents and people, the recent lines and the new line a person just said, return the ids of the agents that should speak now, in the order they should speak, or an empty list when no agent should answer. ${asked}

${RULES}

Examples (${EXAMPLE_CALL}):
${EXAMPLES.map((e, i) => {
  if (e.answer === "aside") return `${i + 1}. ${exampleLine(e, shown([], true))}`;
  const ids = e.answer === "everyone" ? ["a1", "a2"] : e.answer.map((n) => (n === "Ada" ? "a1" : "a2"));
  return `${i + 1}. ${exampleLine(e, shown(ids, false))}`;
}).join("\n")}

${only}`;

/** The calls' reply model's instructions. */
export const WHO_SYSTEM = systemFor(
  'Answer as JSON: {"answer": [ids]}, with "aside": true added when the agents should keep out.',
  (answer, aside) => JSON.stringify({ answer, ...(aside ? { aside } : {}) }),
  "Reply with the JSON only.",
);

/**
 * An agent's own AI's instructions. A bare list: a CLI's process that answers in words is told, on its next message,
 * that people heard nothing of them.
 */
export const WHO_LIST_SYSTEM = systemFor(
  `Answer as a JSON list of ids and nothing else: ["a1"], [] for nobody, ["${ASIDE_KEY}"] when the agents should keep out.`,
  (ids, aside) => JSON.stringify(aside ? [ASIDE_KEY] : ids),
  "Reply with the JSON list only. No other word, no thinking aloud.",
);

/** The router's judge's instructions: the same rules, answered as one of the question's options. */
export const WHO_INSTRUCTIONS = `A voice call between people and AI agents. \`turn\` is what \`speaker\` just said, from speech recognition. \`recent\` came before it, oldest first. Which agent should answer \`turn\`? \`everyone\`: every agent answers. \`nobody\`: no agent answers. \`aside\`: no agent answers, and the agents keep out until one is called by name. When two agents answer, pick the first.

${RULES}

Examples (${EXAMPLE_CALL}):
${EXAMPLES.map((e) =>
  exampleLine(
    e,
    e.answer === "everyone" || e.answer === "aside"
      ? e.answer
      : e.answer.length
        ? e.answer.join(", then ")
        : NOBODY_KEY,
  ),
).join("\n")}`;

/** The judgment's kind on its usage rows (`usage_records.requested_model`) and in fakes. */
export const WHO_KIND = "call_who";

/**
 * How long core waits for either decider. The voice service waits 3.5 s, which also covers the call lookup before this
 * timer starts and the usage recorded after it. A live call's judge took 0.9 s at the median and up to 2.5 s end to
 * end, so a shorter wait left one turn in five unanswered.
 */
export const WHO_TIMEOUT_MS = 2800;

/** The answer is a dozen tokens; room for a stray sentence before the JSON. */
export const WHO_MAX_TOKENS = 150;

/** Which model decides (`VOICE_WHO_MODEL`): the calls' reply model, or the router's judge. */
export type WhoModel = "reply" | "router";

/**
 * Another agent named with about as much weight as the pick ("Lia and Max, did you see it?") answers after it.
 * ponytail: a fixed bar on the pick's probabilities; a question per agent if two-agent turns turn out common.
 */
export const WHO_SECOND_AGENT_P = 0.3;

export interface WhoInput {
  /** The person who spoke, by name. */
  speaker: string;
  turn: string;
  /** What was said before, oldest first. */
  recent: { from: string; text: string }[];
  /** The agents in the call, in the order they joined. */
  agents: { agentId: string; name: string; role: string }[];
  /** The people in the call, by name. */
  people: string[];
  /** The agent whose name the voice service heard in the turn, misheard or not ("hada" for Ada). */
  possiblySaid?: string;
}

/**
 * The one agent the speaker called in their own line right before, with nobody heard since: a pause splits one breath in
 * two ("Ada, forget it." "Just tell me the total."), and the second piece names nobody. Called means its name set off by
 * the punctuation the hearing writes ("Ada, stop.", "Thanks, Ada."): a line that only mentions an agent ("did Ada send
 * it?") counts for nothing, and even named with a caveat it pulls the model to that agent.
 */
function stillTalkingTo(input: WhoInput): string | undefined {
  const last = input.recent.at(-1);
  if (last?.from !== input.speaker) return undefined;
  const called = input.agents.filter(({ name }) => {
    const n = escapeRegExp(name.trim());
    return n && new RegExp(`(?:^|[.!?]\\s+)${n}\\s*[,.!?]|,\\s*${n}\\s*[.!?]*$`, "iu").test(last.text.trim());
  });
  return called.length === 1 ? called[0]?.name : undefined;
}

/**
 * The reply model's two message parts: the call (agents by a short id, and the people), cached, then the turn. The
 * short ids keep the answer a few tokens long; `keys` maps them back to the agents.
 */
export function whoPrompt(input: WhoInput) {
  const keys = new Map<string, string>();
  const rows = input.agents.map((a, i) => {
    keys.set(`a${i + 1}`, a.agentId);
    return `- id: a${i + 1} | name: ${a.name} | role: ${a.role || "none"}`;
  });
  const call = `Agents in the call:\n${rows.join("\n")}\nPeople in the call: ${input.people.join(", ") || "none"}`;
  const recent = input.recent.map((r) => `${r.from}: ${r.text}`).join("\n") || "(nothing yet: this is the first line)";
  const heard = input.possiblySaid ? `\nPossibly said: ${input.possiblySaid}` : "";
  const agent = stillTalkingTo(input);
  const still = agent
    ? `\n${input.speaker} is still talking: their line right before was to ${agent}, and nobody spoke since. If the new line asks or tells something and names nobody else, it is for ${agent} too, whatever its subject. A remark or a reaction gets nobody.`
    : "";
  const turn = `Recent lines, oldest first:\n${recent}\n\nNew line from ${input.speaker}: "${input.turn}"${heard}${still}\nWhich agents answer the new line?`;
  return { call, turn, keys };
}

/** The reply's first `{...}`, or its first list where it has none. */
function repliedOf(text: string): { answer?: unknown; aside?: unknown } {
  try {
    const value = JSON.parse((text.match(/\{[^{}]*\}/) ?? text.match(/\[[^[\]]*\]/))?.[0] ?? "{}");
    return Array.isArray(value) ? { answer: value, aside: value.includes(ASIDE_KEY) } : value;
  } catch {
    return {};
  }
}

/** The agents in the reply, in order, known ids only; anything unreadable is nobody. */
export function parseWho(text: string, keys: Map<string, string>): string[] {
  const { answer } = repliedOf(text);
  if (!Array.isArray(answer)) return [];
  const ids = answer.flatMap((key) => {
    const id = typeof key === "string" ? keys.get(key) : undefined;
    return id ? [id] : [];
  });
  return [...new Set(ids)];
}

/** Whether the reply says the agents keep out (`"aside": true`, or `["aside"]`). */
export const parseAside = (text: string) => repliedOf(text).aside === true;

/** Who answers a turn, in order (empty: nobody), and a short reason for logs. */
export interface WhoDecision {
  answer: string[];
  reason: string;
  /** Nobody, and the agents keep out until one is called by name (the voice service holds that). */
  aside?: boolean;
}

/** Where a line says a name as words of its own; -1: it doesn't. */
export const nameAt = (turn: string, name: string) =>
  turn.search(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name.trim())}(?![\\p{L}\\p{N}])`, "iu"));

/**
 * One agent with no model asked: the one the line names, else the one whose words came last, else the only one there.
 * It may still keep quiet: its answer's own prompt lets it.
 */
export function whoByRule({ turn, recent, agents, possiblySaid }: WhoInput): WhoDecision {
  const [named] = agents
    .map((a) => ({ ...a, at: nameAt(turn, a.name) }))
    .filter((a) => a.at >= 0)
    .sort((a, b) => a.at - b.at);
  const byName = (name: string | undefined) => agents.find((a) => a.name === name);
  const spoke = recent.filter((r) => byName(r.from)).at(-1)?.from;
  const pick = named ?? byName(possiblySaid) ?? byName(spoke) ?? (agents.length === 1 ? agents[0] : undefined);
  return { answer: pick ? [pick.agentId] : [], reason: "rule" };
}

/** The judge's state and question for a turn, and which agent each of the question's options stands for. */
export function whoQuestion(input: WhoInput) {
  const keys = new Map<string, string>();
  const criteria: Record<string, string> = {};
  for (const a of input.agents) {
    let key = a.name.trim() || "agent";
    for (let n = 2; key in criteria || [EVERYONE_KEY, NOBODY_KEY, ASIDE_KEY].includes(key); n++)
      key = `${a.name.trim()} (${n})`;
    keys.set(key, a.agentId);
    criteria[key] = a.role ? `${a.name}, ${a.role}` : a.name;
  }
  criteria[EVERYONE_KEY] = "Every agent, each answering for itself.";
  criteria[NOBODY_KEY] = "No agent answers.";
  criteria[ASIDE_KEY] = "No agent answers, and the agents keep out of the talk until one is called by name.";
  const state = {
    speaker: input.speaker,
    turn: input.turn,
    recent: input.recent.map((r) => `${r.from}: ${r.text}`),
    agents: input.agents.map((a) => ({ name: a.name, role: a.role || null })),
    people: input.people,
    ...(input.possiblySaid ? { possiblySaid: input.possiblySaid } : {}),
  };
  const question: JudgeQuestion = { type: "choice", instructions: WHO_INSTRUCTIONS, criteria };
  return { state, questions: { to: question }, keys };
}

/** The judge's pick as the agents that answer. */
export function whoAnswer(answer: JudgeAnswer | undefined, keys: Map<string, string>, agentIds: string[]): WhoDecision {
  const pick = answer?.choice;
  const p = answer?.probabilities ?? {};
  if (pick === EVERYONE_KEY) return { answer: agentIds, reason: `everyone ${round(p[EVERYONE_KEY])}` };
  if (pick === ASIDE_KEY) return { answer: [], aside: true, reason: `aside ${round(p[ASIDE_KEY])}` };
  const first = pick ? keys.get(pick) : undefined;
  if (!pick || !first) return { answer: [], reason: `nobody ${round(p[NOBODY_KEY])}` };
  const also = [...keys]
    .filter(([key, id]) => id !== first && (p[key] ?? 0) >= WHO_SECOND_AGENT_P)
    .sort(([a], [b]) => (p[b] ?? 0) - (p[a] ?? 0))
    .map(([, id]) => id);
  return { answer: [first, ...also], reason: `agent ${round(p[pick])}${also.length ? ` +${also.length}` : ""}` };
}

const round = (n: number | undefined) => (n ?? 0).toFixed(2);
