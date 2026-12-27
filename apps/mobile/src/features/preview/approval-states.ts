import type {
  Agent,
  Approval,
  ConnectorCatalog,
  ConnectorDef,
  Me,
  Member,
  Message,
  OrgRoles,
} from "@agenteschat/client";

/**
 * Measuring builds only (`app/preview/kit/approval`): an approval card in each state it has, as stand-in requests of
 * stand-in agents in one channel, drawn by the conversation's own rows. Stand-in names and words only.
 */

export const PREVIEW_CHANNEL = "preview-channel";
export const PREVIEW_AGENT = "preview-agent";
/**
 * An agent with a longer name whose request waits on several other people. No buttons under it.
 */
export const PREVIEW_AGENT_LONG = "preview-agent-long";
export const PREVIEW_ME = "preview-me";
/** Another person of the workspace, who decides the longer-named agent's request. */
const PREVIEW_OTHER = "preview-other";

/** Today at this hour on the phone's clock, so a card reads the times a conversation shows ("09:30", "10:30"). */
function today(hour: number, minute: number): string {
  const at = new Date();
  at.setHours(hour, minute, 0, 0);
  return at.toISOString();
}

/** A request still open for the whole walk (a day, as the server gives it). */
const OPEN_UNTIL = () => new Date(Date.now() + 20 * 3600_000).toISOString();

function request(n: number, over: Partial<Approval> & Pick<Approval, "tool" | "scope" | "title" | "params">): Approval {
  return {
    id: `preview-approval-${n}`,
    runId: `preview-run-${n}`,
    agentId: PREVIEW_AGENT,
    channelId: PREVIEW_CHANNEL,
    threadId: null,
    messageId: `preview-message-${n}`,
    detail: "",
    status: "pending",
    expiresAt: OPEN_UNTIL(),
    createdAt: today(9, 30),
    decidedByUserId: null,
    decidedAt: null,
    reason: null,
    canDecide: true,
    ownerUserId: PREVIEW_ME,
    connector: null,
    email: null,
    why: null,
    ...over,
  };
}

/** How a request the person decided reads: by them, at 10:30. */
const DECIDED = { canDecide: false, decidedAt: today(10, 30), createdAt: today(9, 30) };

/** `request_approval` (ADR 0126): the agent's own summary is its title on the server, its details what it will do. */
function asked(summary: string, details: string) {
  return {
    tool: "request_approval",
    scope: "",
    title: summary,
    detail: details,
    params: { summary, details },
    approvers: { label: "Ana", requestedByUserId: null, requesterDecides: false },
  };
}

const READ_FIRST_BODY =
  "Olá, Rui,\n\nEntregamos 40 cadeiras no Porto em 6 dias úteis. Acima de 30 unidades, o preço do catálogo cai 8%.\n\nAda";

export interface ApprovalState {
  /** The step of the walk that shows it, and its picture's name. */
  name: string;
  approval: Approval;
  /** Requests the agent asked later in the same conversation, which join its card (one card of several). */
  also?: readonly Approval[];
}

/** The states, top to bottom, as `?s=` numbers them from 1. */
export const APPROVAL_STATES: readonly ApprovalState[] = [
  {
    name: "1-waiting-own-tool",
    approval: request(1, {
      tool: "run_code",
      scope: "sandbox:run",
      title: "Run python code",
      detail: "import pandas as pd",
      params: { language: "python", code: "import pandas as pd\nvendas = pd.read_csv('vendas-novembro.csv')" },
      why: "Vou somar as vendas de novembro por região, na planilha que o time subiu no Drive, para montar o relatório.",
      createdAt: today(9, 2),
    }),
  },
  {
    name: "2-waiting-connector",
    approval: request(2, {
      tool: "github_update_pull_request",
      scope: "github:pulls.write",
      connector: "github",
      title: "GitHub: update_pull_request",
      params: {
        owner: "acme",
        repo: "loja",
        pull_number: 128,
        body: "## O que muda\n\n- O total do relatório soma as devoluções\n- Os testes cobrem o fechamento de novembro",
      },
      why: "A descrição do PR #128 ainda fala da versão antiga: troquei pelo que mudou depois da revisão.",
      createdAt: today(9, 10),
    }),
  },
  {
    name: "3-waiting-bare-title",
    approval: request(3, {
      ...asked(
        "Dar 15% de desconto na renovação anual da Loja Exemplo",
        "Aplicar um cupom de 15% na fatura da renovação anual da Loja Exemplo: de R$ 4.800 para R$ 4.080.",
      ),
      why: "A Loja Exemplo pediu desconto para renovar o plano anual, e as regras do time pedem aprovação acima de 10%.",
      createdAt: today(9, 18),
    }),
  },
  {
    name: "4-approved",
    approval: request(4, {
      tool: "github_merge_pull_request",
      scope: "github:pulls.merge",
      connector: "github",
      title: "Merge PR #42 into main",
      params: { owner: "acme", repo: "loja", pullNumber: 42, merge_method: "squash" },
      why: "Os testes passaram e a revisão aprovou o PR #42.",
      ...DECIDED,
      status: "approved",
      decidedByUserId: PREVIEW_ME,
      executedAt: today(10, 30),
      result: { ok: true, text: "Merged" },
    }),
  },
  {
    name: "5-refused",
    approval: request(5, {
      tool: "post_message",
      scope: "",
      title: "Post in #geral",
      detail: "Pessoal, o relatório de vendas de novembro está no Drive.",
      params: { channel: "geral", text: "Pessoal, o relatório de vendas de novembro está no Drive." },
      why: "O relatório ficou pronto: vou avisar o time no #geral.",
      ...DECIDED,
      status: "refused",
      decidedByUserId: PREVIEW_ME,
      reason: "Espera a revisão do financeiro antes de avisar todo mundo.",
    }),
  },
  {
    name: "6-cancelled",
    approval: request(6, {
      ...asked("Publicar a página de preços nova", "Trocar a página de preços do site pela versão revisada ontem."),
      why: "A página revisada está pronta e a campanha começa amanhã.",
      ...DECIDED,
      status: "canceled",
    }),
  },
  {
    name: "7-long",
    approval: request(7, {
      tool: "github_create_pull_request",
      scope: "github:pulls.write",
      connector: "github",
      title: "GitHub: create_pull_request",
      params: {
        owner: "acme",
        repo: "painel-de-vendas-por-regiao",
        title: "Corrige o total do relatório de vendas por região quando o mês tem devoluções parciais",
        head: "correcao/total-por-regiao-com-devolucoes-parciais",
        base: "main",
        body: "## O que muda\n\n- Devoluções parciais saem do total da região\n- O fechamento de novembro bate com o financeiro",
      },
      why:
        "O total por região de novembro não batia com o financeiro: as devoluções parciais entravam duas vezes. " +
        "Corrigi o cálculo, rodei o fechamento de novembro de novo e os números agora batem linha a linha com a " +
        "planilha do financeiro. Abro o PR para a revisão do time antes do fechamento de amanhã.",
      createdAt: today(9, 41),
    }),
  },
  {
    // Several approvers, a long agent name and a long title must each have room on a narrow phone.
    name: "8-waiting-someone-else",
    approval: request(8, {
      ...asked(
        "Reembolsar R$ 320 ao cliente do pedido 4471",
        "Devolver R$ 320 no cartão do cliente do pedido 4471: o frete e o brinde da entrega atrasada.",
      ),
      agentId: PREVIEW_AGENT_LONG,
      why: "O pedido 4471 chegou com uma semana de atraso, e o cliente pediu de volta o frete e o brinde.",
      canDecide: false,
      ownerUserId: PREVIEW_OTHER,
      approvers: { label: "Rui, João e Marina", requestedByUserId: null, requesterDecides: false },
      createdAt: today(9, 50),
    }),
  },
  {
    // A card of several requests: the agent asked again in the conversation, and those joined its card. One of the
    // app's own tools and a connector's change wait, each a block with its buttons under its words (the change's line
    // of where it acts in words: "acme/loja"); a post was refused, folded to its title and how it ended.
    name: "9-several",
    approval: request(9, {
      tool: "run_code",
      scope: "sandbox:run",
      title: "Run python code",
      detail: "import pandas as pd",
      params: { language: "python", code: "import pandas as pd\ndevolucoes = pd.read_csv('devolucoes-novembro.csv')" },
      why: "Vou cruzar as devoluções de novembro com os pedidos, para conferir o total por região.",
      createdAt: today(9, 55),
    }),
    also: [
      request(10, {
        messageId: "preview-message-9",
        tool: "github_update_pull_request",
        scope: "github:pulls.write",
        connector: "github",
        title: "GitHub: update_pull_request",
        params: { owner: "acme", repo: "loja", pull_number: 131, title: "Corrige o total por região" },
        why: "O título do PR #131 ainda fala da versão antiga.",
        createdAt: today(9, 56),
      }),
      request(11, {
        messageId: "preview-message-9",
        tool: "post_message",
        scope: "",
        title: "Post in #financeiro",
        detail: "O total por região de novembro já está corrigido.",
        params: { channel: "financeiro", text: "O total por região de novembro já está corrigido." },
        why: "Aviso o financeiro de que o total mudou.",
        createdAt: today(9, 58),
        status: "refused",
        canDecide: false,
        decidedByUserId: PREVIEW_ME,
        decidedAt: today(10, 5),
        reason: "Espera o PR entrar.",
      }),
    ],
  },
  {
    name: "10-connector-access",
    approval: request(12, {
      tool: "request_permission",
      scope: "",
      title: "Turn on: GitHub",
      params: { permission: "connector:conn-gh" },
      why: "Vou consultar os PRs abertos em acme/loja e listar os que esperam sua revisão. Nenhum PR será alterado.",
      createdAt: today(10, 12),
    }),
  },
  {
    name: "11-read-first",
    approval: request(13, {
      tool: "mail_own_reply",
      scope: "",
      title: "Reply by email",
      params: { email_id: "preview-email-1", text: READ_FIRST_BODY },
      why: "Um e-mail de Rui Prado <rui@example.net>, sobre “Prazo de 40 cadeiras”. O prazo veio da página Condições de venda, na wiki.",
      createdAt: today(10, 20),
      readFirst: true,
      learns: false,
      email: {
        verb: "reply",
        mailbox: "ada@acme.agents.example.com",
        provider: "",
        from: "ada@acme.agents.example.com",
        to: ["rui@example.net"],
        cc: [],
        bcc: [],
        subject: "Re: Prazo de 40 cadeiras",
        body: READ_FIRST_BODY,
        original: null,
      },
    }),
  },
];

/** Every request the states hold, the ones joining a card too: the screen's cache lists them all. */
export const PREVIEW_APPROVALS: readonly Approval[] = APPROVAL_STATES.flatMap((s) => [s.approval, ...(s.also ?? [])]);

/** The message each request is: the agent's, with no words, carrying the request (`meta.approvalId`). */
export function messageOf(a: Approval): Message {
  return {
    id: a.messageId ?? `preview-message-${a.id}`,
    channelId: a.channelId,
    threadId: null,
    author: { type: "agent", id: a.agentId },
    body: "",
    mentionedAgentIds: [],
    agentRunId: a.runId,
    meta: { approvalId: a.id },
    createdAt: a.createdAt,
  };
}

/**
 * The states `?s=` asks for ("1-3", "4-7", "5"), numbered from 1: all of them when it asks for none, or for none that
 * there are.
 */
export function statesIn(range: string | undefined): readonly ApprovalState[] {
  const all = APPROVAL_STATES;
  const found = range?.match(/^(\d+)(?:-(\d+))?$/);
  if (!found) return all;
  const from = Math.max(1, Number(found[1]));
  const to = Math.min(all.length, Number(found[2] ?? found[1]));
  return from <= to ? all.slice(from - 1, to) : all;
}

/**
 * The agent asking: its owner is the person reading, who may decide and change when it asks (on the request's screen).
 */
export const PREVIEW_AGENT_ROW: Agent = {
  id: PREVIEW_AGENT,
  name: "Ada",
  handle: "ada",
  role: "Analista de vendas",
  instructions: "",
  model: "m",
  ownerUserId: PREVIEW_ME,
  hasCredential: true,
  createdAt: today(8, 0),
  owns: true,
  canManage: true,
  canEdit: true,
  appearance: { color: "violet", eyes: "round" },
};

/** The agent with a longer name, owned by someone else: its request waits on that person. */
export const PREVIEW_AGENT_LONG_ROW: Agent = {
  ...PREVIEW_AGENT_ROW,
  id: PREVIEW_AGENT_LONG,
  name: "Assistente Financeiro",
  handle: "financeiro",
  role: "Contas a pagar",
  ownerUserId: PREVIEW_OTHER,
  owns: false,
  canManage: false,
  canEdit: false,
  appearance: { color: "teal", eyes: "round" },
};

/** The person reading, the workspace's owner. */
export const PREVIEW_MEMBER: Member = {
  userId: PREVIEW_ME,
  name: "Ana",
  email: "ana@example.com",
  image: null,
  role: "owner",
  joinedAt: today(8, 0),
  handle: "ana",
  timezone: "America/Sao_Paulo",
};

/** Who decides the longer-named agent's request. */
export const PREVIEW_OTHER_MEMBER: Member = {
  ...PREVIEW_MEMBER,
  userId: PREVIEW_OTHER,
  name: "Rui",
  email: "rui@example.com",
  role: "member",
  handle: "rui",
};

export const PREVIEW_ME_ROW: Me = {
  user: { id: PREVIEW_ME, name: "Ana", email: "ana@example.com", image: null },
  organizations: [],
};

/** The one service a request goes through here, as the catalog lists it (its mark is the server's). */
const GITHUB: ConnectorDef = {
  id: "github",
  label: "GitHub",
  description: "",
  kind: "catalog",
  category: "dev",
  auth: ["oauth"],
  oauthConfigured: true,
  available: true,
  serverUrl: "",
  iconUrl: "/connectors/github.svg",
  brandColor: null,
  scopes: [],
  tools: [],
};

export const PREVIEW_CATALOG: ConnectorCatalog = { connectors: [GITHUB], builtinScopes: [] };

export const PREVIEW_ROLES: OrgRoles = { roles: [], areas: [], colors: [], icons: [] };
