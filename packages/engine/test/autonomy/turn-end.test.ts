import { afterEach, expect } from "bun:test";
import { schema } from "@agenteschat/db";
import {
  addChannelMember,
  createChannel,
  decideApproval,
  postPersonMessage,
  runAuthority,
  type ToolSource,
  taskManager,
} from "../../src";
import { ALL_GITHUB_SCOPES, fakeGithub } from "../tool-fixtures";
import { closeWorlds, type World, world } from "./harness";
import { assertInvariants } from "./invariants";
import { scenario } from "./known";
import { deployTool } from "./tools";

// I2 (no idle end) and its bounds (I6): every turn ends working, waiting on something visible, or done.

afterEach(closeWorlds);

const nudges = async (w: World, kind: string) =>
  (await w.steps((await w.runs()).map((r) => r.id))).filter((s) => s.data.nudged === kind).length;

const openQuestions = async (w: World) =>
  (await w.db.select().from(schema.agentQuestions)).filter((q) => q.status === "open");

scenario("S17", "an unkept promise gets one nudge; a turn that set up its waker is not nudged again", async () => {
  const w = await world({
    agents: ["otto"],
    judge: {
      followThrough: (s) => (String(s.reply).startsWith("Agora começo") ? "continue" : "done"),
    },
    script: {
      otto: [
        { text: "Agora começo o #4." },
        {
          text: "Comecei o #4; volto em 30 minutos com o resultado.",
          calls: [{ name: "follow_up", input: { minutes: 30, note: "Ver o #4 e reportar.", about: "o #4" } }],
        },
        { text: "Comecei o #4; volto em 30 minutos com o resultado." },
        { text: "O #4 está pronto: o export agora gera o PDF." },
      ],
    },
  });
  await w.say("@otto e o #4?");
  await w.settle();
  await w.advance(31);
  expect(await nudges(w, "promise")).toBe(1);
  // The turn beside its follow-up is read too, only for a result no call produced: no second nudge.
  expect(w.judgedAs("follow_through")).toHaveLength(3);
  expect((await w.posts("otto")).at(-1)?.body).toContain("pronto");
  await assertInvariants(w);
});

scenario("S18", "a blocker described, then asked when told: a question card the person is notified of", async () => {
  const blocker =
    "O que falta: 1. Script de migração. 2. Preciso de uma credencial read-only do banco e de um teste no Teams. Termino o script e te mostro.";
  const asked = "Pode me passar uma credencial read-only do banco e rodar um teste no Teams?";
  const w = await world({
    agents: ["otto"],
    judge: { followThrough: () => "ask" },
    script: { otto: [{ text: blocker }, { text: asked }] },
  });
  await w.say("@otto como está a integração com o Teams?");
  await w.settle();
  const [run] = await w.runs("otto");
  expect(run?.status).toBe("waiting_input");
  expect(await openQuestions(w)).toHaveLength(1);
  const notified = (await w.db.select().from(schema.notifications)).filter((n) => n.kind === "agent_question");
  expect(notified.map((n) => n.userId)).toEqual([w.owner.id]);
  await assertInvariants(w);
});

scenario("S31", "a run in circles ends as stuck with a plain line, and nothing continues it", async () => {
  const w = await world({
    agents: ["otto"],
    judge: { stuck: 0.9, followThrough: () => "continue" },
    setup: { toolSources: [deployTool()] },
    script: { otto: () => ({ calls: [{ name: "deploy", input: { env: "prod" } }] }) },
  });
  await w.say("@otto faz o deploy");
  await w.settle();
  const [run] = await w.runs("otto");
  expect(run?.status).toBe("done");
  expect((await w.posts("otto")).map((m) => [m.meta.bodyCode, m.meta.stepLimit])).toEqual([["stuck", undefined]]);
  expect(await nudges(w, "promise")).toBe(0);
  await assertInvariants(w);
});

scenario("S32", "a promise repeated without acting: bounded continues, then it ends with no card", async () => {
  const w = await world({
    agents: ["otto"],
    judge: { followThrough: () => "continue" },
    script: { otto: () => ({ text: "Vou fazer agora." }) },
  });
  await w.say("@otto arruma o teste do login");
  await w.settle();
  expect(w.f.provider.calls.length).toBeLessThanOrEqual(4);
  // A promise asks nothing: posted as it is, never a card a person would answer.
  expect(await openQuestions(w)).toHaveLength(0);
  expect((await w.runs("otto")).map((r) => r.status)).toEqual(["done"]);
  await assertInvariants(w);
});

// ADR 0131 §1: an offer that ends asking the person waits for their answer, never judged into going ahead.
scenario("S33", "an offer that ends asking waits for the answer", async () => {
  const w = await world({
    agents: ["otto"],
    judge: {
      followThrough: (s) =>
        String(s.reply).includes("Quer que eu crie") ? { main: "done", controller: "continue" } : "done",
    },
    script: {
      otto: [
        { text: "Triagem: login e PDF são críticos; export, push e busca podem esperar. Quer que eu crie as issues?" },
        { calls: [{ name: "create_issue", input: { title: "Login falha com SSO" } }] },
        { text: "Criei a issue do login; as outras seguem a mesma triagem." },
      ],
    },
  });
  await w.grant("otto", ["issues:write"]);
  await w.say("@otto faz a triagem desses 5 bugs: login, export, pdf, push, busca");
  await w.settle();
  expect(await w.calls("otto")).toEqual([]);
  await assertInvariants(w);
});

scenario("S34", "an approval waits visibly; after it the agent acts and reports", async () => {
  const github = fakeGithub();
  const w = await world({
    agents: ["otto"],
    setup: { toolSources: [github.source] },
    script: {
      otto: [
        {
          calls: [
            {
              name: "github_merge_pr",
              input: {
                repo: "acme/app",
                pr: 227,
                why: "A Nina aprovou o #227 e o CI passou: o merge fecha o release de hoje.",
              },
            },
          ],
        },
        { text: "Merge feito: o #227 está na main." },
      ],
    },
  });
  await w.grant(
    "otto",
    ALL_GITHUB_SCOPES.map((s) => s.scope),
  );
  await w.say("@otto faz o merge do #227");
  await w.settle();
  const [run] = await w.runs("otto");
  expect(run?.status).toBe("waiting_approval");
  await assertInvariants(w);
  const [approval] = await w.db.select().from(schema.approvals);
  await decideApproval({ db: w.db, pubsub: w.f.pubsub }, w.owner.id, w.org.id, approval?.id ?? "", {
    decision: "approve",
  });
  await w.settle();
  expect(github.executed.map((e) => e.tool)).toEqual(["github_merge_pr"]);
  expect((await w.runs("otto"))[0]?.status).toBe("done");
  expect((await w.posts("otto")).at(-1)?.body).toContain("Merge feito");
  await assertInvariants(w);
});

scenario("S41", "a follow-up waits with no nudge, then wakes the agent for the same person", async () => {
  const w = await world({
    agents: ["otto"],
    judge: { followThrough: (s) => (String(s.reply).includes("volto") ? "continue" : "done") },
    script: {
      otto: [
        {
          text: "O deploy 88 está rodando; volto em 30 minutos.",
          calls: [{ name: "follow_up", input: { minutes: 30, note: "Checar o deploy 88.", about: "o deploy" } }],
        },
        { text: "O deploy 88 está rodando; volto em 30 minutos." },
        { text: "Deploy 88 concluído sem erros." },
      ],
    },
  });
  await w.say("@otto acompanha o deploy 88");
  await w.settle();
  expect(await nudges(w, "promise")).toBe(0);
  // Its own return is the only thing that brings it back: judged a wait on the deploy, with its note and how far.
  expect(w.judgedAs("return_pause").map((j) => j.state.returns)).toEqual([["in 30 min: Checar o deploy 88."]]);
  await w.advance(31);
  const runs = await w.runs("otto");
  expect(runs).toHaveLength(2);
  expect((await runAuthority(w.db, runs[1] as NonNullable<(typeof runs)[1]>)).kind).toBe("person");
  expect((await w.posts("otto")).at(-1)?.body).toContain("concluído");
  await assertInvariants(w);
});

scenario("S45", "a second promise after real tool work gets its second continue, not an ask", async () => {
  const w = await world({
    agents: ["otto"],
    judge: {
      followThrough: (s) => (/vou criar|criar a do export/.test(String(s.reply)) ? "continue" : "done"),
    },
    script: {
      otto: [
        { text: "Agora vou criar as issues." },
        { calls: [{ name: "create_issue", input: { title: "Login falha com SSO" } }] },
        { text: "Criei a do login; agora vou criar a do export." },
        { calls: [{ name: "create_issue", input: { title: "Export trava com 10 mil linhas" } }] },
        { text: "Criei as duas issues: login e export." },
      ],
    },
  });
  await w.grant("otto", ["issues:write"]);
  await w.say("@otto cria as issues do login e do export");
  await w.settle();
  expect(await nudges(w, "promise")).toBe(2);
  expect(await nudges(w, "ask")).toBe(0);
  expect(await openQuestions(w)).toHaveLength(0);
  expect((await w.calls("otto")).map((c) => c.name)).toEqual(["create_issue", "create_issue"]);
  await assertInvariants(w);
});

scenario(
  "S46",
  "at the cap, a turn that asks in its text after the ask nudge still becomes the question card",
  async () => {
    const w = await world({
      agents: ["otto"],
      judge: {
        followThrough: (s) => {
          const reply = String(s.reply);
          if (reply.includes("token")) return "ask";
          return /Vou começar|vou criar a próxima/.test(reply) ? "continue" : "done";
        },
      },
      script: {
        otto: [
          { text: "Vou começar pelas issues." },
          { calls: [{ name: "create_issue", input: { title: "Sentry: erro 500 no login" } }] },
          { text: "Criei uma; vou criar a próxima." },
          { calls: [{ name: "create_issue", input: { title: "Sentry: timeout no export" } }] },
          { text: "Para ligar o alerta falta o token do Sentry e acesso ao banco." },
          { text: "Pode me passar o token do Sentry e o acesso ao banco?" },
        ],
      },
    });
    await w.grant("otto", ["issues:write"]);
    await w.say("@otto liga os alertas do Sentry");
    await w.settle();
    expect(await nudges(w, "promise")).toBe(2);
    expect(await nudges(w, "ask")).toBe(1);
    const [run] = await w.runs("otto");
    expect(run?.status).toBe("waiting_input");
    expect(await openQuestions(w)).toHaveLength(1);
    await assertInvariants(w);
  },
);

scenario("S53", "a person's 'don't do that again' becomes a lasting lesson the agent reads in later runs", async () => {
  const lesson = "Não encaminhar pedidos a outros agentes sem a pessoa pedir; resolver eu mesmo ou perguntar.";
  const w = await world({
    agents: ["otto"],
    setup: { contextTools: true },
    script: {
      otto: [
        { calls: [{ name: "remember", input: { content: lesson, kind: "preference" } }] },
        { text: "Combinado: não encaminho mais pedidos a outros agentes." },
        { text: "O relatório de vendas de outubro está pronto: R$ 182 mil, 12% acima de setembro." },
      ],
    },
  });
  await w.say("@otto não encaminhe isso para outros agentes, não faça mais isso.");
  await w.settle();
  // The memory tool tells the agent such a correction is something to remember.
  const offered = w.f.provider.calls[0]?.request.tools?.find((t) => t.name === "remember");
  expect(offered?.description).toContain("not to do something again");
  const saved = (await w.db.select().from(schema.contextItems)).filter((i) => i.agentId === w.agents.otto?.id);
  expect(saved.map((i) => [i.kind, i.content])).toEqual([["preference", lesson]]);

  await w.say("@otto me manda o relatório de vendas de outubro.");
  await w.settle();
  // A later run reads the lesson in its prompt.
  expect(w.prompts("otto").at(-1)).toContain(lesson);
  expect((await w.posts("otto")).at(-1)?.body).toContain("relatório");
  await assertInvariants(w);
});

scenario("S53b", "a 'don't do that again' said in a DM holds in the agent's runs in other channels", async () => {
  const lesson = "Não encaminhar pedidos a outros agentes sem a pessoa pedir; resolver eu mesmo ou perguntar.";
  const w = await world({
    agents: ["otto"],
    dmWith: "otto",
    setup: { contextTools: true },
    script: {
      otto: [
        { calls: [{ name: "remember", input: { content: lesson, kind: "preference", everywhere: true } }] },
        { text: "Combinado: não encaminho mais pedidos a outros agentes." },
        { text: "O relatório de vendas de outubro está pronto." },
      ],
    },
  });
  await w.say("@otto não encaminhe isso para outros agentes, não faça mais isso.");
  await w.settle();
  const offered = w.f.provider.calls[0]?.request.tools?.find((t) => t.name === "remember");
  expect(offered?.description).toContain("everywhere: true");

  const other = await createChannel(w.db, w.owner.id, w.org.id, { name: "suporte" });
  await addChannelMember(w.db, w.owner.id, w.org.id, other.id, { agentId: w.agents.otto?.id ?? "" });
  await postPersonMessage({ db: w.db, pubsub: w.f.pubsub, judge: w.f.context.judge }, w.owner.id, w.org.id, other.id, {
    body: "@otto me manda o relatório de vendas de outubro.",
    threadId: null,
  });
  await w.settle();
  expect(w.prompts("otto").at(-1)).toContain(lesson);
  await assertInvariants(w);
});

scenario(
  "S64",
  "a 'go on' is judged against the plan the agent set out before it: the next step is its own",
  async () => {
    const plan = "Feito o passo 1 de 3 (o canal). Falta: 2. a rotina, 3. o teste.";
    const w = await world({
      agents: ["otto"],
      judge: {
        followThrough: (s) =>
          String(s.recent ?? "").includes("Falta: 2. a rotina") && !String(s.reply).includes("3 de 3")
            ? "continue"
            : "done",
      },
      script: {
        otto: [{ text: plan }, { text: "Feito o passo 2 de 3 (a rotina)." }, { text: "Feito o passo 3 de 3: testei." }],
      },
    });
    await w.say("@otto monta o relatório semanal: canal, rotina e teste");
    await w.settle();
    await w.say("@otto pode seguir");
    await w.settle();
    const [first, second] = w.judgedAs("follow_through").slice(-2);
    expect(String(first?.state.recent)).toContain(plan);
    expect(second?.state.reply).toContain("3 de 3");
    expect((await w.posts("otto")).at(-1)?.body).toContain("3 de 3");
    await assertInvariants(w);
  },
);

scenario(
  "S69",
  "a return set to pause work it can do now is canceled: the work goes on in the run, never 'back at'",
  async () => {
    const w = await world({
      agents: ["otto"],
      judge: {
        returnPause: (s) => (String(s.returns).includes("Continuar a revisão") ? 0.9 : 0),
        followThrough: () => "done",
      },
      script: {
        otto: [
          { calls: [{ name: "create_issue", input: { title: "Capítulo 3: link quebrado" } }] },
          {
            calls: [
              {
                name: "follow_up",
                input: { minutes: 5, note: "Continuar a revisão dos capítulos 4 a 7.", about: "a revisão" },
              },
            ],
          },
          { text: "Revisei os capítulos 1 a 3. Volto em 5 minutos para continuar a revisão." },
          { calls: [{ name: "create_issue", input: { title: "Capítulo 6: link quebrado" } }] },
          { text: "Revisei os 7 capítulos: abri as issues dos dois links quebrados (capítulos 3 e 6)." },
        ],
      },
    });
    await w.grant("otto", ["issues:write"]);
    await w.say("@otto revisa os 7 capítulos do manual e abre uma issue para cada link quebrado");
    await w.settle();
    // One run did it all: the return was canceled as the agent's own, and the line announcing it never went out.
    expect(await nudges(w, "pause")).toBe(1);
    const said = (await w.posts("otto")).map((m) => m.body);
    expect(said.some((b) => b.includes("Volto em"))).toBe(false);
    expect(said.at(-1)).toBe("Revisei os 7 capítulos: abri as issues dos dois links quebrados (capítulos 3 e 6).");
    const [line] = (await w.db.select().from(schema.messages)).filter(
      (m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "follow_up",
    );
    expect(line?.meta.notice).toMatchObject({ refs: { state: "canceled", canceledBy: `agent:${w.agents.otto?.id}` } });
    // Nothing the person has to hear of: no "canceled" return in their task manager while the work goes on.
    expect((await taskManager(w.db, w.owner.id, w.org.id)).canceledFollowUps).toEqual([]);
    // Its time comes and nothing wakes.
    await w.advance(6);
    expect(await w.runs("otto")).toHaveLength(1);
    expect((await w.calls("otto")).map((c) => c.name)).toEqual(["create_issue", "follow_up", "create_issue"]);
    await assertInvariants(w);
  },
);

scenario("S70", "work in steps keeps going past two continues while each turn works: no ask, no card", async () => {
  const w = await world({
    agents: ["otto"],
    judge: { followThrough: (s) => (/vou criar/i.test(String(s.reply)) ? "continue" : "done") },
    script: {
      otto: [
        { text: "Vou criar as três issues." },
        { calls: [{ name: "create_issue", input: { title: "Login falha com SSO" } }] },
        { text: "Criei a do login; agora vou criar a do export." },
        { calls: [{ name: "create_issue", input: { title: "Export trava com 10 mil linhas" } }] },
        { text: "Criei a do export; agora vou criar a da busca." },
        { calls: [{ name: "create_issue", input: { title: "Busca ignora acentos" } }] },
        { text: "Criei as três issues: login, export e busca." },
      ],
    },
  });
  await w.grant("otto", ["issues:write"]);
  await w.say("@otto cria as issues do login, do export e da busca");
  await w.settle();
  expect(await nudges(w, "promise")).toBe(3);
  expect(await nudges(w, "ask")).toBe(0);
  expect(await openQuestions(w)).toHaveLength(0);
  expect((await w.calls("otto")).map((c) => c.name)).toEqual(["create_issue", "create_issue", "create_issue"]);
  expect((await w.posts("otto")).at(-1)?.body).toBe("Criei as três issues: login, export e busca.");
  await assertInvariants(w);
});

// A run never ends on a blocker in prose: a next step of its own goes on, a step only a person can give becomes its
// request, and its own return doesn't end work the person asked for that needs nothing from the wait.

scenario("S71", "a give-up with no retry left becomes its ask: a question card, never a blocker in prose", async () => {
  const w = await world({
    agents: ["otto"],
    judge: { followThrough: () => "untried" },
    script: {
      otto: [
        { text: "Não consigo ler a pasta Contratos: o servidor de arquivos não me dá acesso a ela." },
        { text: "Tentei de novo e continuo sem acesso à pasta Contratos." },
        { text: "Pode liberar a pasta Contratos do servidor de arquivos para mim?" },
      ],
    },
  });
  await w.say("@otto lê a pasta Contratos e me faz um resumo");
  await w.settle();
  expect(await nudges(w, "untried")).toBe(1);
  expect(await nudges(w, "ask")).toBe(1);
  const [run] = await w.runs("otto");
  expect(run?.status).toBe("waiting_input");
  const [question] = await openQuestions(w);
  expect(question?.text).toBe("Pode liberar a pasta Contratos do servidor de arquivos para mim?");
  await assertInvariants(w);
});

scenario("S72", "a reply that names its own next step goes on and takes it", async () => {
  const w = await world({
    agents: ["otto"],
    judge: { followThrough: (s) => (/próximo passo/.test(String(s.reply)) ? "continue" : "done") },
    script: {
      otto: [
        { text: "Achei a causa: o export trava com 10 mil linhas. O próximo passo é abrir a issue com os detalhes." },
        { calls: [{ name: "create_issue", input: { title: "Export trava com 10 mil linhas" } }] },
        { text: "Abri a issue do export com os detalhes." },
      ],
    },
  });
  await w.grant("otto", ["issues:write"]);
  await w.say("@otto descobre por que o export trava e registra");
  await w.settle();
  expect(await nudges(w, "promise")).toBe(1);
  expect((await w.calls("otto")).map((c) => c.name)).toEqual(["create_issue"]);
  expect((await w.posts("otto")).at(-1)?.body).toBe("Abri a issue do export com os detalhes.");
  expect((await w.runs("otto")).map((r) => r.status)).toEqual(["done"]);
  await assertInvariants(w);
});

/** The secure request for a key, recorded only (the real one pauses the run on its card). */
const secretCards: Record<string, unknown>[] = [];
const secretRequest: ToolSource = {
  name: "secret-request",
  tools: async () => [
    {
      name: "request_secret",
      description: "Ask the person for a secret in a private card.",
      scope: "",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string" }, purpose: { type: "string" } },
        required: ["name", "purpose"],
        additionalProperties: false,
      },
      execute: async (input) => {
        secretCards.push(input);
        return { content: "A secure card was sent; the key arrived." };
      },
    },
  ],
};

scenario("S73", "a reply that needs the person's token becomes its secure card, never a chat ask", async () => {
  secretCards.length = 0;
  const w = await world({
    agents: ["otto"],
    setup: { toolSources: [secretRequest] },
    judge: { followThrough: (s) => (/me manda/i.test(String(s.reply)) ? "secret" : "done") },
    script: {
      otto: [
        { text: "Para publicar o relatório preciso do seu token da API de vendas. Me manda aqui?" },
        { calls: [{ name: "request_secret", input: { name: "SALES_API_TOKEN", purpose: "Publicar o relatório" } }] },
        { text: "Publiquei o relatório de vendas com o token que você enviou pelo cartão seguro." },
      ],
    },
  });
  await w.say("@otto publica o relatório de vendas de hoje");
  await w.settle();
  expect(await nudges(w, "secret")).toBe(1);
  expect(secretCards).toEqual([{ name: "SALES_API_TOKEN", purpose: "Publicar o relatório" }]);
  // The chat ask never went out, nor a question card.
  expect((await w.posts("otto")).map((p) => p.body)).toEqual([
    "Publiquei o relatório de vendas com o token que você enviou pelo cartão seguro.",
  ]);
  expect(await openQuestions(w)).toHaveLength(0);
  await assertInvariants(w);
});

scenario(
  "S74",
  "told not to stop, a return that waits on something real leaves the rest of the work going on meanwhile",
  async () => {
    const w = await world({
      agents: ["otto"],
      judge: {
        followThrough: () => "done",
        meanwhile: (s) => (String(s.reply).includes("Leste") ? 0 : 0.9),
      },
      script: {
        otto: [
          {
            calls: [
              { name: "create_issue", input: { title: "Relatório Norte" } },
              {
                name: "follow_up",
                input: { minutes: 15, note: "Montar o relatório Sul quando a exportação terminar.", about: "o Sul" },
              },
            ],
          },
          { text: "Fiz o relatório Norte. A exportação do Sul ainda está rodando no BI; volto quando terminar." },
          { calls: [{ name: "create_issue", input: { title: "Relatório Leste" } }] },
          { text: "Fiz também o relatório Leste. O Sul sai quando a exportação terminar." },
          { calls: [{ name: "create_issue", input: { title: "Relatório Sul" } }] },
          { text: "Fiz o relatório Sul: os três estão prontos." },
        ],
      },
    });
    await w.grant("otto", ["issues:write"]);
    await w.say("@otto faz os relatórios Norte, Sul e Leste e não para até terminar");
    await w.settle();
    expect(await nudges(w, "meanwhile")).toBe(1);
    expect((await w.calls("otto")).map((c) => c.name)).toEqual(["create_issue", "follow_up", "create_issue"]);
    // Its reply waited for the rest of the work: one message for the run, with what the rest added, never one per turn.
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([
      "Fiz o relatório Norte. A exportação do Sul ainda está rodando no BI; volto quando terminar.\n\nFiz também o relatório Leste. O Sul sai quando a exportação terminar.",
    ]);
    // The return still waits on the export: the person sees it, and it brings the agent back.
    const [line] = (await w.db.select().from(schema.messages)).filter(
      (m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "follow_up",
    );
    expect(line?.meta.notice).toMatchObject({ refs: { state: "pending" } });
    await w.advance(16);
    expect(await w.runs("otto")).toHaveLength(2);
    expect((await w.posts("otto")).at(-1)?.body).toBe("Fiz o relatório Sul: os três estão prontos.");
    await assertInvariants(w);
  },
);
