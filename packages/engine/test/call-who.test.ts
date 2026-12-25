import { expect, test } from "bun:test";
import {
  parseAside,
  parseWho,
  WHO_INSTRUCTIONS,
  WHO_LIST_SYSTEM,
  WHO_SYSTEM,
  WHO_TIMEOUT_MS,
  type WhoInput,
  whoAnswer,
  whoByRule,
  whoPrompt,
  whoQuestion,
} from "../src/calls/who";

/** Who answers a person's turn in a call: both deciders' questions and how their answers become the agents. */

const agents: WhoInput["agents"] = [
  { agentId: "id-ada", name: "Ada", role: "Ops" },
  { agentId: "id-bruno", name: "Bruno", role: "" },
];
const [ada, bruno] = agents as [WhoInput["agents"][0], WhoInput["agents"][0]];
const ids = agents.map((a) => a.agentId);
const input = {
  speaker: "Walter Demo",
  turn: "Ada onde você anotou?",
  recent: [{ from: "Ada", text: "Anotei os números." }],
  agents,
  people: ["Walter Demo", "Maya Demo"],
};

test("the reply model's prompt: the call's agents and people in the cached part, the turn alone after it", () => {
  const { call, turn, keys } = whoPrompt(input);
  expect(call).toBe(
    "Agents in the call:\n- id: a1 | name: Ada | role: Ops\n- id: a2 | name: Bruno | role: none\nPeople in the call: Walter Demo, Maya Demo",
  );
  // What changes from turn to turn (the turn, the recent lines, when an agent last spoke) stays out of the cached part.
  expect(call).not.toContain("Anotei");
  expect(call).not.toContain("4");
  expect(turn).toContain('Ada: Anotei os números.\n\nNew line from Walter Demo: "Ada onde você anotou?"');
  expect([...keys]).toEqual([
    ["a1", "id-ada"],
    ["a2", "id-bruno"],
  ]);
  expect(whoPrompt({ ...input, recent: [] }).turn).toContain("(nothing yet: this is the first line)");
  expect(turn).not.toContain("Possibly said");
});

test("a line right after the speaker's own line to one agent is said to go on with it", () => {
  const after = (from: string, text: string) =>
    whoPrompt({ ...input, turn: "Just tell me the total.", recent: [...input.recent, { from, text }] }).turn;
  expect(after("Walter Demo", "Ada, forget it.")).toContain("still talking: their line right before was to Ada");
  expect(after("Walter Demo", "It works now. Thanks, Ada!")).toContain("was to Ada");
  // Someone else spoke since, the line before called nobody or two of them, or only mentioned the agent.
  for (const [from, text] of [
    ["Maya Demo", "Ada, forget it."],
    ["Walter Demo", "Never mind."],
    ["Walter Demo", "Ada, stop. Bruno, stop."],
    ["Walter Demo", "Ada mentioned a refund this morning."],
    ["Walter Demo", "Maya, did Ada send it?"],
    ["Walter Demo", "Adaptamos tudo."],
  ] as const)
    expect(after(from, text)).not.toContain("still talking");
});

test("a name the service heard in the turn, misheard or not, is a hint in the turn and in the judge's state", () => {
  const misheard = { ...input, turn: "Hada onde você anotou?", possiblySaid: "Ada" };
  expect(whoPrompt(misheard).turn).toContain(
    'New line from Walter Demo: "Hada onde você anotou?"\nPossibly said: Ada\n',
  );
  expect(whoPrompt(misheard).call).not.toContain("Possibly");
  expect(whoQuestion(misheard).state).toMatchObject({ turn: "Hada onde você anotou?", possiblySaid: "Ada" });
  expect(whoQuestion(input).state).not.toHaveProperty("possiblySaid");
  for (const text of [WHO_SYSTEM, WHO_INSTRUCTIONS]) {
    expect(text).toContain("the name split in two");
    expect(text).toContain('"Possibly said" (possiblySaid) names the agent whose name was heard');
  }
  expect(WHO_SYSTEM).toContain('"hada quanto falta pra fechar o caixa do mês" → {"answer":["a1"]}');
  expect(WHO_SYSTEM).toContain('"a da did the refund go out" → {"answer":["a1"]}');
});

test("the reply is read from its first {...}: known agents only, in order, once each; anything else is nobody", () => {
  const { keys } = whoPrompt(input);
  expect(parseWho('{"answer": ["a2", "a1"]}', keys)).toEqual(["id-bruno", "id-ada"]);
  expect(parseWho('Sure. {"answer": ["a1", "a1", "a9", 3]} and {"answer": ["a2"]}', keys)).toEqual(["id-ada"]);
  expect(parseWho('For [Ada]: {"answer": ["a1"]}', keys)).toEqual(["id-ada"]);
  expect(parseWho('{"answer": []}', keys)).toEqual([]);
  for (const bad of ["", "Ada should answer", '{"answer": "a1"}', '{"answer": [a1]}', '{"who": ["a1"]}'])
    expect(parseWho(bad, keys)).toEqual([]);
});

test("a bare list reads the same: known agents only, in order; aside; a stray word around it; anything else is nobody", () => {
  const { keys } = whoPrompt(input);
  expect(parseWho('["a2", "a1", "a9"]', keys)).toEqual(["id-bruno", "id-ada"]);
  expect(parseWho('Sure: ["a1"] as it names her', keys)).toEqual(["id-ada"]);
  for (const none of ["[]", "a1", "[a1]", '["Ada"]', '["aside"]']) expect(parseWho(none, keys)).toEqual([]);
  expect(parseAside('["aside"]')).toBe(true);
  for (const no of ["[]", '["a1"]', "aside"]) expect(parseAside(no)).toBe(false);
});

test("an agent's own AI reads the same rules and examples, and answers with the list alone", () => {
  expect(WHO_LIST_SYSTEM).not.toContain('"answer"');
  expect(WHO_LIST_SYSTEM).toContain('"ada pergunta pro max quanto custou o servidor novo" → ["a1","a2"]');
  expect(WHO_LIST_SYSTEM).toContain('"agentes esta parte la resolvemos nosotros" → ["aside"]');
  expect(WHO_LIST_SYSTEM).toContain("Being called by role counts as being named");
  expect(WHO_LIST_SYSTEM.split("\n")).toHaveLength(WHO_SYSTEM.split("\n").length);
});

test("with no model to ask: who the line names, else who spoke last, else the only agent, else nobody", () => {
  const by = (turn: string, more: Partial<WhoInput> = {}) => whoByRule({ ...input, turn, recent: [], ...more }).answer;
  const spoke = [
    { from: "Bruno", text: "Subi." },
    { from: "Ada", text: "Anotei." },
    { from: "Maya Demo", text: "boa" },
  ];
  expect(by("e o bruno, a ada já viu?", { recent: spoke })).toEqual(["id-bruno"]);
  expect(by("hada cadê a nota", { possiblySaid: "Ada" })).toEqual(["id-ada"]);
  expect(by("adaptamos tudo")).toEqual([]);
  expect(by("e quanto deu", { recent: spoke })).toEqual(["id-ada"]);
  expect(by("e quanto deu", { agents: [bruno] })).toEqual(["id-bruno"]);
  expect(by("e quanto deu")).toEqual([]);
});

test("the rules every decider reads, with examples in three languages", () => {
  for (const text of [WHO_SYSTEM, WHO_INSTRUCTIONS]) {
    for (const rule of [
      "goes to the agent that just spoke when it doubts, corrects, decides, approves or answers",
      "A reaction or a conclusion said aloud",
      "Being called by role counts as being named",
      "A line that names a person (one of the people) is for that person",
      "Pronouns refer back to the names in the recent lines",
      "opening a standup",
      "A asks B aloud, then B answers aloud",
      "a nickname",
    ])
      expect(text).toContain(rule);
    for (const example of ["morning all", "ada pergunta pro max", "oye maks"]) expect(text).toContain(example);
  }
  // "A, ask B": both, A first; misheard names count; a standup's opening is nobody's.
  expect(WHO_SYSTEM).toContain('"ada pergunta pro max quanto custou o servidor novo" → {"answer":["a1","a2"]}');
  expect(WHO_SYSTEM).toContain('"oye maks se cayó la web otra vez" → {"answer":["a2"]}');
  expect(WHO_SYSTEM).toContain('"bora gente rapidinho cada um fala o que fez ontem" → {"answer":[]}');
  expect(WHO_SYSTEM.endsWith("Reply with the JSON only.")).toBe(true);
  expect(WHO_INSTRUCTIONS).toContain('"ada pergunta pro max quanto custou o servidor novo" → Ada, then Max');
  expect(WHO_INSTRUCTIONS).toContain('"morning all can everyone hear me" → everyone');
});

test("a line to any agent gets one; going on gives the floor back; a request between people and a question without its mark", () => {
  for (const text of [WHO_SYSTEM, WHO_INSTRUCTIONS]) {
    expect(text).toContain("gets exactly one agent, never nobody");
    expect(text).toContain("gives that agent the floor");
    expect(text).toContain("a request one makes of another");
    expect(text).toContain("A question often comes without its question mark");
    expect(text).toContain("naming it while describing what one did or sees");
  }
  expect(WHO_SYSTEM).toContain('"can any of the agents check if the site is up" → {"answer":["a2"]}');
  expect(WHO_SYSTEM).toContain('"algum agente sabe quando vence a fatura" → {"answer":["a1"]}');
  expect(WHO_SYSTEM).toContain('"e o boleto já foi junto" → {"answer":["a1"]}');
  expect(WHO_SYSTEM).toContain('"sorry go on" → {"answer":["a2"]}');
  expect(WHO_SYSTEM).toContain('"ok and send me that spreadsheet after the call" → {"answer":[]}');
  expect(WHO_INSTRUCTIONS).toContain('"moví el cuadro de max a la izquierda para ver el gráfico" → nobody');
});

test("core waits for the judge longer than a live call's slowest answer, and less than the voice service", () => {
  expect(WHO_TIMEOUT_MS).toBeGreaterThanOrEqual(2500);
  expect(WHO_TIMEOUT_MS).toBeLessThan(3000);
});

test("the router's judge: one choice over the agents, everyone and nobody; the turn and the call in the state", () => {
  const { state, questions, keys } = whoQuestion(input);
  expect(questions.to.type).toBe("choice");
  expect(Object.keys((questions.to as { criteria: Record<string, string> }).criteria)).toEqual([
    "Ada",
    "Bruno",
    "everyone",
    "nobody",
    "aside",
  ]);
  expect(keys.get("Bruno")).toBe("id-bruno");
  expect(state).toEqual({
    speaker: "Walter Demo",
    turn: "Ada onde você anotou?",
    recent: ["Ada: Anotei os números."],
    agents: [
      { name: "Ada", role: "Ops" },
      { name: "Bruno", role: null },
    ],
    people: ["Walter Demo", "Maya Demo"],
  });
});

test("two agents with one name, or named like an option, keep one option each", () => {
  const { keys } = whoQuestion({
    ...input,
    agents: [
      { ...ada, name: "Ada" },
      { ...bruno, name: "Ada" },
      { ...bruno, agentId: "id-x", name: "nobody" },
    ],
  });
  expect([...keys.keys()]).toEqual(["Ada", "Ada (2)", "nobody (2)"]);
});

test("the judge's pick becomes the agents that answer, in order", () => {
  const { keys } = whoQuestion(input);
  expect(whoAnswer({ choice: "Ada", probabilities: { Ada: 0.9 } }, keys, ids).answer).toEqual(["id-ada"]);
  expect(whoAnswer({ choice: "nobody" }, keys, ids).answer).toEqual([]);
  expect(whoAnswer(undefined, keys, ids).answer).toEqual([]);
  expect(whoAnswer({ choice: "everyone" }, keys, ids).answer).toEqual(ids);
  // Two agents asked together: the second one, nearly as likely, answers after the pick.
  expect(whoAnswer({ choice: "Bruno", probabilities: { Bruno: 0.5, Ada: 0.45 } }, keys, ids).answer).toEqual([
    "id-bruno",
    "id-ada",
  ]);
  expect(whoAnswer({ choice: "Bruno", probabilities: { Bruno: 0.8, Ada: 0.1 } }, keys, ids).answer).toEqual([
    "id-bruno",
  ]);
});

test("a turn keeping the agents out: nobody answers, and both deciders say so", () => {
  const { keys } = whoQuestion(input);
  expect(whoAnswer({ choice: "aside", probabilities: { aside: 0.8 } }, keys, ids)).toEqual({
    answer: [],
    aside: true,
    reason: "aside 0.80",
  });
  expect(parseAside('{"answer": [], "aside": true}')).toBe(true);
  for (const no of ['{"answer": ["a1"]}', '{"answer": [], "aside": "yes"}', "", "{aside: true}"])
    expect(parseAside(no)).toBe(false);
  for (const text of [WHO_SYSTEM, WHO_INSTRUCTIONS]) {
    expect(text).toContain("the agents keep out of the talk until someone calls one of them by name");
    // Someone called by a name no agent has (someone outside the call, another assistant) gets nobody.
    expect(text).toContain("calls by name someone who is not one of the agents");
    expect(text).toContain("oscar can you water the plants while I'm on this");
  }
  expect(WHO_SYSTEM).toContain('"agentes esta parte la resolvemos nosotros" → {"answer":[],"aside":true}');
  expect(WHO_INSTRUCTIONS).toContain('"agentes esta parte la resolvemos nosotros" → aside');
});

test("an agent named like the keep-out option keeps an option of its own", () => {
  const { keys } = whoQuestion({ ...input, agents: [{ ...ada, name: "aside" }, bruno] });
  expect([...keys.keys()]).toEqual(["aside (2)", "Bruno"]);
});

test("a named agent answers though the line sounds like an aside; a correction goes to who spoke; a name not in the call to nobody", () => {
  for (const text of [WHO_SYSTEM, WHO_INSTRUCTIONS]) {
    expect(text).toContain("names an agent and gives it something to do is for that agent instead");
    expect(text).toContain("when the line complains about the agents here");
  }
  for (const [line, answer] of [
    ["ada vai somando as notas enquanto a gente decide aqui", '["a1"]'],
    ["not that one the one from may", '["a1"]'],
    ["beatriz esses agentes nunca acertam de primeira", "[]"],
    ["jarvis that's wrong send it again", "[]"],
    ["can you find out for me", "[]"],
  ])
    expect(WHO_SYSTEM).toContain(`"${line}" → {"answer":${answer}}`);
});
