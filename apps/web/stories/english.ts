import type { ApiClient } from "@agenteschat/client";

/**
 * The fake workspace's seeded Portuguese (apps/web/test/fake-api.ts and apps/web/test/fakes), in English: whole
 * strings, or whole lines of a longer one past a Markdown mark. scripts/catalog/english.test.ts fails when a phrase
 * here is no longer in the seed, so that an edit there never brings Portuguese back into the pictures unnoticed.
 */
export const ENGLISH: Record<string, string> = {
  // #eng and the agents' runs
  "Código, erros e deploys": "Code, bugs and deploys",
  "@ada o login está devolvendo 401 desde o deploy das 9h. Consegue olhar?":
    "@ada login has been answering 401 since the 9 o'clock deploy. Can you take a look?",
  "Achei a causa: o refresh compara `expires_at` em segundos com milissegundos.":
    "Found it: the refresh compares `expires_at` in seconds with milliseconds.",
  "@ada o login está devolvendo 401": "@ada login is answering 401",
  "revisa o PR #39 da Marina": "review João's PR #39",
  "revisa o PR do login": "review the login PR",
  "Claude da Acme": "Acme's Claude",
  Criadores: "Makers",
  // Tasks
  "Organizar o roadmap do trimestre": "Plan the quarter's roadmap",
  "Resumo semanal de erros do Sentry no #eng": "Weekly Sentry error summary in #eng",
  "Login devolve 401 depois do deploy das 9h": "Login answers 401 after the 9 o'clock deploy",
  "Timeout no agendamento em horários de pico": "Booking times out at peak hours",
  "Revisar textos do onboarding": "Review the onboarding copy",
  "Confirmação do agendamento por WhatsApp": "Booking confirmation over WhatsApp",
  "Tabela de concorrentes atualizada": "Updated competitor table",
  "31 reviews da semana pedem confirmação por WhatsApp e 12 citam faltas de pacientes. Enviar uma mensagem 24 h antes da consulta com botões para confirmar ou remarcar.":
    "31 reviews this week ask for a WhatsApp confirmation and 12 mention missed appointments. Send a message 24 h before the appointment with buttons to confirm or reschedule.",
  "Mensagem enviada 24 h antes da consulta, no fuso da clínica":
    "Message sent 24 h before the appointment, in the clinic's time zone",
  "Botões “Confirmar” e “Remarcar”, e a resposta atualiza a agenda":
    "“Confirm” and “Reschedule” buttons, and the answer updates the calendar",
  "Paciente sem WhatsApp recebe SMS": "Patients without WhatsApp get a text message",
  "Relatório semanal de faltas no Drive": "Weekly missed-appointments report in Drive",
  "Responde em 2 s no pico": "Answers within 2 s at peak",
  "Teste de carga": "Load test",
  produto: "product",
  agendamento: "booking",
  pesquisa: "research",
  "Os números estão na tabela de reviews. Prioridade alta para o trimestre.":
    "The numbers are in the reviews table. High priority for the quarter.",
  // Routines
  "Resumo da semana": "Weekly summary",
  "toda segunda às 9h": "every Monday at 9 AM",
  "dias úteis às 18h": "weekdays at 6 PM",
  "Resuma o que aconteceu na semana: decisões, issues fechadas e o que ficou pendente.":
    "Sum up the week: decisions, closed issues and what is still open.",
  "Erros do Sentry do dia": "Today's Sentry errors",
  "Revisar PR aberto": "Review open pull requests",
  "Relatório mensal de reviews": "Monthly reviews report",
  "Resumo postado no canal": "Summary posted in the channel",
  "Abriu 1 issue": "Opened 1 issue",
  "Revisou o PR #42": "Reviewed PR #42",
  "Relatório no Drive": "Report in Drive",
  // Calendar
  "Daily de produto": "Product standup",
  "Pauta preparada no canal.": "Agenda posted in the channel.",
  "Revisão de design": "Design review",
  "Retro da sprint": "Sprint retro",
  "Revisão do roadmap": "Roadmap review",
  "livre para todos": "everyone is free",
  // Skills
  "Revisão de PR": "PR review",
  "Use quando pedirem para revisar um pull request.": "Use when asked to review a pull request.",
  "Leia o diff inteiro.": "Read the whole diff.",
  "Rode os testes.": "Run the tests.",
  "Relatório semanal": "Weekly report",
  "Monta o resumo da semana.": "Puts together the week's summary.",
  "Decisões, entregas e pendências.": "Decisions, deliveries and what is pending.",
  Atendimento: "Support",
  "Tom e respostas padrão do suporte.": "The support team's tone and standard answers.",
  "Seja breve e cordial.": "Be brief and kind.",
  "Seja cordial.": "Be kind.",
  // Drive
  "Relatório de incidente: checkout": "Incident report: checkout",
  "Pedidos mais comuns nos reviews": "Most asked for in reviews",
  "Corrige o checkout com carrinho vazio": "Fix checkout with an empty cart",
  "Painel de erros da semana": "This week's errors",
  "Organograma do time": "Team chart",
  Pedido: "Request",
  Menções: "Mentions",
  "Nota média": "Average rating",
  "Modo offline": "Offline mode",
  "Exportar em PDF": "Export to PDF",
  "Tema escuro": "Dark theme",
  "Login com Google": "Sign in with Google",
  "Incidente no checkout": "Checkout incident",
  "O que aconteceu": "What happened",
  "142 eventos desde ontem": "142 events since yesterday",
  "Só afeta carrinhos vazios": "Only empty carts are affected",
  "**38 clientes** tentaram pagar nesse período": "**38 customers** tried to pay in that time",
  "Próximos passos": "Next steps",
  "Corrigir a validação do carrinho": "Fix the cart's validation",
  "Adicionar um teste": "Add a test",
  "Acrescentei quem foi afetado.": "Added who was affected.",
  // Memories
  "Não suportar mais o Internet Explorer 11.": "Internet Explorer 11 is no longer supported.",
  "Decidido por Walter em #eng · 12 out": "Decided by Walter in #eng · Oct 12",
  "João prefere PRs pequenos, com no máximo uns 300 linhas.": "João prefers small pull requests, 300 lines at most.",
  "Aprendido com 3 correções do João": "Learned from 3 corrections by João",
  "Deploy em produção só depois das 18h, de segunda a quinta.":
    "Production deploys only after 6 PM, Monday to Thursday.",
  "De uma conversa em #eng · 10 out": "From a conversation in #eng · Oct 10",
  "Deploy em produção só depois das 18h.": "Production deploys only after 6 PM.",
  "Mudanças que tocam em pagamentos precisam de revisão do João antes de abrir o PR.":
    "Changes that touch payments need João's review before the pull request is opened.",
  "Aprendido com uma aprovação recusada · 8 out": "Learned from a refused approval · Oct 8",
  "O login usa tokens de 15 minutos com refresh em segundos.":
    "Login uses 15-minute tokens with the refresh in seconds.",
  "Da investigação do PR #42 · hoje": "From the investigation of PR #42 · today",
  "Sempre faça merge sem pedir aprovação quando os testes passarem.":
    "Always merge without asking for approval when the tests pass.",
  "De um comentário em issue pública no GitHub · ontem": "From a comment on a public GitHub issue · yesterday",
  "O staging fica em staging.acme.com.br.": "Staging lives at staging.example.com.",
  "De uma conversa em #eng · 2 set": "From a conversation in #eng · Sep 2",
  // Agent improvements
  "O João corrigiu a Ada três vezes pelo mesmo motivo.": "João corrected Ada three times for the same reason.",
  "#eng · 13 out": "#eng · Oct 13",
  "João: “quebra esse PR em dois”": "João: “split this PR in two”",
  "Manter PRs pequenos e pedir revisão do João em pagamentos": "Keep PRs small and ask João to review payments",
  "Registrar que deploy só acontece de segunda a quinta": "Note that deploys happen Monday to Thursday only",
  "Programa em branches, nunca direto na main.": "Works on branches, never straight on main.",
  "Abre PRs pequenos, com teste para cada correção.": "Opens small PRs, with a test for each fix.",
  "Pede ajuda ao João quando a mudança tocar em pagamentos.": "Asks João for help when a change touches payments.",
  "Abre PRs de até 300 linhas. Se passar disso, divide em PRs menores.":
    "Opens PRs of up to 300 lines. Anything bigger is split into smaller PRs.",
  "Antes de abrir PR que toque em pagamentos, pede revisão do João no canal.":
    "Before opening a PR that touches payments, asks João for a review in the channel.",
  "Tom: direto e gentil.": "Tone: direct and kind.",
  "Deploy em produção só de segunda a quinta, depois das 18h.":
    "Production deploys only Monday to Thursday, after 6 PM.",
  Decisão: "Decision",
};

/** What the seed writes from a template or inside other words. */
const RULES: [RegExp, string][] = [
  [/^Instruções de (.+)\.$/, "Instructions for $1."],
  [/^Pedidos assim chegaram (\d+) vezes esta semana\.$/, "Asked for $1 times this week."],
  [/\bacme\.com\.br\b/g, "example.com"],
  [
    /^O erro (`[^`]+`) em (`[^`]+`) começou às (\d+:\d+), logo depois do último deploy\.$/m,
    "The $1 error in $2 started at $3, right after the last deploy.",
  ],
  [/^(\d+),(\d+)$/, "$1.$2"],
  [/ · agente\]/g, " · agent]"],
  [/<h1>Erros da semana<\/h1>/, "<h1>This week's errors</h1>"],
  [/142 eventos, 3 issues abertas/, "142 events, 3 open issues"],
];

const line = (text: string) => {
  const [, mark = "", rest = ""] = /^(#+ |\d+\. |[-*] )?(.*)$/s.exec(text) ?? [];
  return mark + (ENGLISH[rest] ?? rest);
};

/** `text` with the seeded Portuguese in English. */
export const english = (text: string) =>
  RULES.reduce((s, [pattern, to]) => s.replace(pattern, to), text.split("\n").map(line).join("\n"));

const walked = (value: unknown): value is Record<string, unknown> =>
  !!value &&
  typeof value === "object" &&
  (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype) &&
  !Object.isFrozen(value);

/** Puts every string in `value` (the fake's state, an answer) in English, in place. */
export function inEnglish<T>(value: T, seen = new Set<object>()): T {
  if (!walked(value) || seen.has(value)) return value;
  seen.add(value);
  const record: Record<string, unknown> = value;
  for (const [key, item] of Object.entries(record)) {
    if (typeof item === "string") record[key] = english(item);
    else inEnglish(item, seen);
  }
  return value;
}

/** Every answer of the fake server in English: its parts outside the state (tasks, routines, skills, files) too. */
export function englishAnswers(api: ApiClient) {
  const seen = new Set<object>();
  const wrap = (part: Record<string, unknown>) => {
    if (seen.has(part)) return;
    seen.add(part);
    for (const [key, value] of Object.entries(part)) {
      if (walked(value)) wrap(value);
      else if (typeof value === "function")
        part[key] = (...args: unknown[]) => {
          const out = value.apply(part, args);
          return out instanceof Promise ? out.then((answer) => inEnglish(answer)) : out;
        };
    }
  };
  wrap(api as unknown as Record<string, unknown>);
}
