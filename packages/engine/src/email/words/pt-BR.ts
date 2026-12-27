import { plural } from "@agenteschat/i18n/format";
import { atHost, sentences, type Words } from "./en";

export const ptBR: Words = {
  sentBy: (host) => (host ? atHost("Enviado pelo servidor do agentes.chat", "em", host) : "Enviado pelo agentes.chat."),
  fallback: "O botão não funcionou? Copie e cole este endereço no navegador:",
  help: {
    replyOrApp: ["Dúvidas? Responda a este e-mail ou use ", { b: "Fale conosco" }, " no app."],
    app: ["Dúvidas? Use ", { b: "Fale conosco" }, " no app."],
    write: (email) => ["Dúvidas? Escreva para ", { mail: email }, "."],
  },
  role: { owner: "dono", member: "membro" },
  anAgent: "Um agente",
  someone: "Alguém",
  verify: {
    subject: "Confirme seu e-mail no agentes.chat",
    preheader: "Um clique para confirmar este endereço. O link vale por uma hora.",
    headline: "Confirme seu e-mail",
    body: "Falta um passo: confirmar que este endereço é seu.",
    button: "Confirmar e-mail",
    small: "O link vale por uma hora. Se não foi você, ignore este e-mail.",
    why: (host) =>
      host
        ? atHost("Você recebeu este e-mail porque este endereço foi usado para criar uma conta", "em", host)
        : "Você recebeu este e-mail porque este endereço foi usado para criar uma conta no agentes.chat.",
  },
  reset: {
    subject: "Redefina sua senha do agentes.chat",
    preheader: "Escolha uma senha nova. O link vale por uma hora.",
    headline: "Escolha uma senha nova",
    body: "Recebemos um pedido para redefinir a senha deste endereço.",
    button: "Escolher senha nova",
    small: "O link vale por uma hora. Se não foi você, ignore este e-mail.",
    why: (host) =>
      host
        ? atHost("Você recebeu este e-mail porque alguém pediu para redefinir a senha deste endereço", "em", host)
        : "Você recebeu este e-mail porque alguém pediu para redefinir a senha deste endereço no agentes.chat.",
  },
  invitation: {
    subject: "Você recebeu um convite para um workspace no agentes.chat",
    preheader: "Aceite em até 7 dias, com este endereço de e-mail.",
    headline: "Você recebeu um convite",
    body: (inviter, email, org, role) =>
      inviter
        ? [{ b: inviter }, `${email ? ` (${email})` : ""} convidou você para entrar na `, { b: org }, ` como ${role}.`]
        : [{ b: org }, ` convidou você para entrar como ${role}.`],
    starts: (channels, agents) =>
      sentences(channels && ["Você já entra em ", ...channels, "."], agents && ["Vai trabalhar com ", ...agents, "."]),
    more: (n) => `mais ${n}`,
    arrive: "Ao entrar, a sua IA acha a tarefa que mais toma o seu tempo e propõe um agente para ela.",
    noteFrom: (inviter, note) => [{ b: inviter ? `${inviter}: ` : "Recado: " }, `“${note}”`],
    button: "Aceitar convite",
    small: "O convite vale por 7 dias. Aceite com este endereço de e-mail.",
    why: (org) => `Você recebeu este e-mail porque alguém da ${org} convidou este endereço.`,
    personal: {
      body: (inviter, email) =>
        inviter
          ? [{ b: inviter }, `${email ? ` (${email})` : ""} convidou você para um workspace pessoal no agentes.chat.`]
          : "Você recebeu um convite para um workspace pessoal no agentes.chat.",
      why: () => "Você recebeu este e-mail porque alguém convidou este endereço para um workspace pessoal.",
    },
  },
  inviteRequest: {
    subject: "Pediram um novo convite",
    preheader: "O convite expirou. Dá para mandar um novo.",
    headline: "Pediram um novo convite",
    body: (email, org) =>
      email
        ? [{ b: email }, " abriu um convite vencido da ", { b: org }, " e pediu um novo."]
        : ["Alguém com um link de convite vencido da ", { b: org }, " pediu um novo."],
    next: "Se você espera essa pessoa, mande um novo convite.",
    button: "Mandar um novo convite",
    why: (org) => `Você recebeu este e-mail porque criou este convite, ou cuida dos membros da ${org}.`,
    personal: {
      body: (email) =>
        email
          ? [{ b: email }, " abriu um convite vencido para o seu workspace e pediu um novo."]
          : "Alguém com um link de convite vencido para o seu workspace pediu um novo.",
      why: () => "Você recebeu este e-mail porque criou este convite, ou cuida de quem está no seu workspace.",
    },
  },
  calendar: {
    subject: "Você recebeu um convite para um evento",
    preheader: (when) => `${when}. Veja no calendário.`,
    headline: "Convite para um evento",
    facts: { event: "Evento", when: "Quando", org: "Workspace", by: "Convite de" },
    someone: "Alguém",
    button: "Ver o evento",
    why: (org) => `Você recebeu este e-mail porque alguém da ${org} convidou você para um evento.`,
    personal: {
      why: () => "Você recebeu este e-mail porque alguém do seu workspace convidou você para um evento.",
    },
  },
  waitlist: {
    subject: "Confirme seu lugar na lista do agentes.chat",
    preheader: "Um clique e seu lugar está guardado.",
    headline: "Confirme seu lugar na lista",
    body: (email) =>
      email
        ? ["Recebemos um pedido para colocar ", { b: email }, " na lista de espera do agentes.chat."]
        : "Recebemos um pedido para colocar este endereço na lista de espera do agentes.chat.",
    button: "Confirmar meu e-mail",
    small: "O link vale por 48 horas. Se não foi você, ignore este e-mail.",
    why: "Você recebeu este e-mail porque este endereço foi informado na lista de espera do agentes.chat.",
  },
  partnerWaitlist: {
    subject: "Recebemos sua inscrição no Programa de Parceiros",
    preheader: "Avisamos quando a primeira turma abrir.",
    headline: "Recebemos sua inscrição",
    body: "Você está na lista de espera do Programa de Parceiros do agentes.chat. A primeira turma ainda não abriu e não tem data.",
    next: "Vamos analisar seu perfil. Quando a primeira turma abrir, avisamos neste endereço e pelo WhatsApp.",
    why: "Você recebeu este e-mail porque este endereço foi informado em uma inscrição no Programa de Parceiros do agentes.chat. Se não foi você, ignore este e-mail.",
  },
  earlyAccess: {
    subject: "Seu convite para o agentes.chat chegou",
    preheader: (days) => `Crie sua conta em até ${days} dias, com este endereço de e-mail.`,
    headline: "Seu acesso está pronto",
    body: (email) => [{ b: email }, " já pode criar uma conta e um workspace no agentes.chat."],
    button: "Criar minha conta",
    small: (days) => `O link vale por ${days} dias, só para este endereço.`,
    why: "Você recebeu este e-mail porque este endereço está na lista de espera do agentes.chat, ou foi convidado para o agentes.chat.",
  },
  earlyAccessAllowed: {
    subject: "Agora você pode criar o seu workspace",
    preheader: "Entre com a conta que você já tem e monte o seu.",
    headline: "Crie o seu workspace",
    body: (email) => ["Sua conta ", { b: email }, " agora pode criar o próprio workspace."],
    button: "Criar meu workspace",
    why: "Você recebeu este e-mail porque esta conta ganhou acesso antecipado ao agentes.chat.",
  },
  budget: {
    subject: {
      warning: "Um agente passou de 80% do orçamento do mês",
      exhausted: "Um agente parou: orçamento do mês atingido",
    },
    preheader: {
      warning: "Em 100%, ele para até o mês virar ou o limite subir.",
      exhausted: "Ele não responde até o mês virar ou o limite subir.",
    },
    headline: { warning: "Um agente passou de 80% do orçamento", exhausted: "Um agente atingiu o orçamento" },
    used: (pct, org) => `Usou ${pct} do orçamento deste mês · ${org}`,
    warning: "Em 100%, ele para e avisa no canal. Um admin pode mudar o limite na página do agente.",
    exhausted: "Ele não responde até o mês virar, ou até um admin subir o limite.",
    button: "Ver o orçamento",
    why: (org) => `Você recebeu este e-mail porque é dono deste agente, ou admin da ${org}.`,
    personal: {
      warning: "Em 100%, ele para e avisa você. Você pode mudar o limite na página do agente.",
      exhausted: "Ele não responde até o mês virar, ou até você subir o limite na página do agente.",
      why: () => "Você recebeu este e-mail porque este agente é seu.",
    },
  },
  diskFull: {
    subject: { warning: "O disco de um computador está 85% cheio", last: "O disco de um computador está quase cheio" },
    preheader: "Peça a um agente para apagar o que ninguém usa mais.",
    used: (used, size, computer, org) =>
      `${used} de ${size} em uso em ${computer} (${org}). Quando enche, os agentes não conseguem salvar mais nada.`,
    fills: "Peça a um agente para apagar caches e arquivos que ninguém usa.",
    bigger: (gb) => `Outro plano vem com ${gb} de armazenamento.`,
    button: "Ver o que ocupa o espaço",
    why: (org) => `Você recebeu este e-mail porque é dono ou admin da ${org}.`,
  },
  digest: {
    subject: (n) =>
      plural("pt-BR", n, { one: "Um pedido espera sua aprovação", other: `${n} pedidos esperam sua aprovação` }),
    preheader: "Pedidos expiram em 24 horas, e nada roda sem uma decisão.",
    headline: (n) => plural("pt-BR", n, { one: "Um pedido espera por você", other: `${n} pedidos esperam por você` }),
    body: (n, org) => [
      "Na ",
      { b: org },
      plural("pt-BR", n, {
        one: ", um agente pediu para fazer algo que só uma pessoa pode aprovar.",
        other: ", agentes pediram para fazer coisas que só uma pessoa pode aprovar.",
      }),
    ],
    age: (h) => `há\u00a0${h}\u00a0h`,
    more: (k) => `E mais ${k}.`,
    button: (n) => plural("pt-BR", n, { one: "Ver o pedido", other: "Abrir aprovações" }),
    why: (org) => `Você recebeu este e-mail porque pode aprovar estes pedidos na ${org}.`,
    personal: {
      body: (n) =>
        plural("pt-BR", n, {
          one: "Um dos seus agentes pediu para fazer algo que precisa da sua aprovação.",
          other: "Seus agentes pediram para fazer coisas que precisam da sua aprovação.",
        }),
      why: (_org) => `Você recebeu este e-mail porque pode aprovar estes pedidos.`,
    },
  },
  ready: {
    subject: "O computador dos seus agentes está pronto",
    preheader: {
      ai: "Agora: conecte uma IA, para os agentes pensarem.",
      task: "Agora: passe a primeira tarefa aos agentes.",
      create: "Agora: crie o primeiro agente.",
    },
    headline: "O computador dos seus agentes está pronto",
    computer: "O computador dos seus agentes",
    body: (org) => ["O computador da ", { b: org }, " está ligado e configurado, com um usuário só para cada agente."],
    next: "Próximos passos",
    steps: {
      ai: [
        "Conecte uma IA.",
        "Entre com o seu plano do Claude ou do ChatGPT, com o plano de código de outra IA, ou com uma chave de API. É com ela que os agentes pensam.",
      ],
      task: ["Passe a primeira tarefa.", "No #general, chame um agente com @ e diga do que precisa."],
      watch: [
        "Veja os agentes trabalhando.",
        "Na página de um agente, clique em Abrir para ver o computador dele ao vivo.",
      ],
      create: ["Crie um agente.", "Ele trabalha neste computador desde o começo."],
    },
    button: { ai: "Conectar uma IA", task: "Passar a primeira tarefa", create: "Criar um agente" },
    why: (org) => `Você recebeu este e-mail porque é dono da ${org} no agentes.chat.`,
    personal: {
      body: () => "O computador dos seus agentes está ligado e configurado, com um usuário só para cada agente.",
      steps: {
        task: ["Passe a primeira tarefa.", "Abra uma conversa com um dos seus agentes e diga do que precisa."],
      },
      why: () => "Você recebeu este e-mail porque este workspace no agentes.chat é seu.",
    },
  },
  joinRequest: {
    subject: "Alguém pede para entrar no seu workspace",
    preheader: "Aprove ou recuse. Nada acontece até você responder.",
    headline: "Um pedido para entrar espera por você",
    body: (org) => ["Essa pessoa abriu o link de convite da ", { b: org }, " e pediu para entrar."],
    outside: (by) => [
      "Essa pessoa trabalha para ",
      { b: by },
      " e pede para entrar como colaborador externo. Não ocupa vaga no seu plano.",
    ],
    note: "Aprove só quem você espera.",
    approve: "Aprovar",
    deny: "Recusar",
    why: (org) => `Você recebeu este e-mail porque é dono ou admin da ${org}.`,
    personal: {
      body: () => "Essa pessoa abriu o link de convite do seu workspace e pediu para entrar.",
      why: () => "Você recebeu este e-mail porque cuida de quem entra no seu workspace.",
    },
  },
  joinAnswer: {
    someone: "Alguém",
    joined: {
      subject: "Seu pedido para entrar foi aprovado",
      preheader: "Você já está dentro. Abra o workspace para começar.",
      headline: "Você entrou",
      body: (who, org, role) => [`${who} aprovou seu pedido. Você entrou na `, { b: org }, ` como ${role}.`],
      button: "Abrir o workspace",
    },
    invited: {
      subject: "Seu pedido para entrar foi aprovado",
      preheader: "Falta um passo: aceite o convite em até 7 dias.",
      headline: "Aprovado: falta um passo",
      body: (who, org) => [`${who} aprovou seu pedido para entrar na `, { b: org }, "."],
      next: "Aceite o convite com este endereço de e-mail em até 7 dias.",
      button: "Aceitar convite",
    },
    denied: {
      subject: "Seu pedido para entrar não foi aprovado",
      preheader: "Alguém do workspace viu e não aprovou.",
      headline: "Seu pedido não foi aprovado",
      body: (org) => ["Alguém da ", { b: org }, " viu seu pedido e não aprovou."],
      reason: (reason) => [{ b: "Recado: " }, `“${reason}”`],
      small: "Se acha que foi engano, peça a alguém de lá para convidar você por e-mail.",
    },
    why: (org) => `Você recebeu este e-mail porque este endereço pediu para entrar na ${org} no agentes.chat.`,
    personal: {
      joined: { body: (who) => `${who} aprovou seu pedido. Agora você está no workspace.` },
      invited: { body: (who) => `${who} aprovou seu pedido para entrar no workspace.` },
      denied: {
        preheader: "A pessoa viu e não aprovou.",
        body: () => "A pessoa para quem você pediu viu seu pedido e não aprovou.",
        small: "Se acha que foi engano, peça para ela convidar você por e-mail.",
      },
      why: () =>
        "Você recebeu este e-mail porque este endereço pediu para entrar num workspace pessoal no agentes.chat.",
    },
  },
  joinCode: {
    subject: (code) => `${code} é seu código do agentes.chat`,
    preheader: "Digite na página para pedir para entrar. Vale por 10 minutos.",
    headline: "Pedir para entrar",
    body: (org) => ["Digite este código na página para pedir para entrar na ", { b: org }, "."],
    small: ["Vale por 10 minutos. Se não foi você, ", { nobr: "ignore este e-mail." }],
    why: (org) =>
      `Você recebeu este e-mail porque alguém digitou este endereço para pedir para entrar na ${org} no agentes.chat.`,
    personal: {
      body: () => "Digite este código na página para pedir para entrar neste workspace.",
      why: () =>
        "Você recebeu este e-mail porque alguém digitou este endereço para pedir para entrar num workspace pessoal no agentes.chat.",
    },
  },
  deletionCode: {
    subjectWorkspace: (code) => `${code} é seu código para apagar um workspace`,
    subjectAccount: (code) => `${code} é seu código para apagar sua conta inteira`,
    subjectReset: (code) => `${code} é seu código para recomeçar um workspace`,
    reset: (org) => [
      "Digite este código para recomeçar o workspace ",
      { b: org },
      ". Os agentes, as conversas, os arquivos e a memória dele são apagados na hora, sem volta, e ele começa de novo como um workspace novo.",
    ],
    whyReset: (org) => `Você recebeu este e-mail porque sua conta pediu para recomeçar ${org} no agentes.chat.`,
    preheader: "Digite no agentes.chat para confirmar. Vale por 10 minutos.",
    headline: { account: "Apagar sua conta", workspace: "Apagar um workspace", reset: "Recomeçar um workspace" },
    workspace: (org) => [
      "Digite este código para apagar o workspace ",
      { b: org },
      ". Ele fica só para leitura para todos na hora e é apagado de vez 7 dias depois.",
    ],
    account: (email) => [
      "Digite este código para apagar a conta inteira ",
      { b: email },
      ", não só um workspace. Ela sai de todos os aparelhos na hora e é apagada de vez 7 dias depois, e os workspaces em que só você está fecham com ela.",
    ],
    whyWorkspace: (org) =>
      `Você recebeu este e-mail porque sua conta pediu para apagar o workspace ${org} no agentes.chat.`,
    whyAccount: "Você recebeu este e-mail porque sua conta pediu para ser apagada no agentes.chat.",
    personal: {
      workspace: (org) => [
        "Digite este código para apagar o seu workspace ",
        { b: org },
        ". Ele fica só para leitura na hora e é apagado de vez 7 dias depois.",
      ],
    },
  },
  signInCode: {
    subject: (code) => `${code} é seu código para entrar no agentes.chat`,
    preheader: "Digite na página de entrada. Vale por 10 minutos.",
    headline: "Seu código para entrar",
    body: (email) => ["Digite este código na página de entrada para entrar na conta ", { b: email }, "."],
    support: (address) => [
      "Vale por 10 minutos. Se não foi você, não passe para ninguém e escreva para ",
      { mail: address },
      ".",
    ],
    noSupport: "Vale por 10 minutos. Se não foi você, não passe para ninguém e avise quem cuida deste servidor.",
    why: "Você recebeu este e-mail porque alguém pediu um código para entrar na sua conta do agentes.chat.",
  },
  emailChange: {
    code: {
      subject: (code) => `${code} é seu código para mudar seu e-mail`,
      preheader: "Digite no agentes.chat para confirmar. Vale por 10 minutos.",
      headline: "Trocar seu e-mail",
      body: (email, newEmail) => [
        "Digite este código para mudar o e-mail da conta ",
        { b: email },
        " para ",
        { b: newEmail },
        ".",
      ],
      why: "Você recebeu este e-mail porque sua conta pediu para mudar o e-mail no agentes.chat.",
    },
    link: {
      subject: "Confirme seu novo e-mail no agentes.chat",
      preheader: "Um clique para entrar com este endereço daqui em diante. O link vale por uma hora.",
      headline: "Confirme seu novo e-mail",
      body: "Falta um passo: confirmar que este endereço é seu. Daí em diante, sua conta entra com ele.",
      button: "Confirmar novo e-mail",
      small: "O link vale por uma hora. Se não foi você, ignore este e-mail.",
      why: "Você recebeu este e-mail porque alguém pediu para usar este endereço numa conta do agentes.chat.",
    },
    changed: {
      subject: "O e-mail da sua conta do agentes.chat mudou",
      preheader: "Se não foi você, dá para trazer este endereço de volta por 7 dias.",
      headline: "Seu e-mail mudou",
      body: (email, newEmail) => ["A conta ", { b: email }, " agora entra com ", { b: newEmail }, "."],
      notYou: "Não foi você? Aperte o botão em até 7 dias.",
      button: "Não fui eu",
      why: "Você recebeu este e-mail porque este endereço era o e-mail de uma conta do agentes.chat.",
    },
  },
  deleting: {
    subject: (day) => `Um workspace em que você está vai ser apagado em ${day}`,
    preheader: "Ele está só para leitura agora. Um dono ainda pode restaurar até lá.",
    headline: "Um workspace está sendo apagado",
    body: (by, org, day, time) => [
      { b: by },
      " apagou o workspace ",
      { b: org },
      `. Ele está só para leitura agora e some de vez em ${day} às ${time}.`,
    ],
    button: "Restaurar o workspace",
    member: "Se foi um engano, peça para um dono restaurar.",
    why: (org) => `Você recebeu este e-mail porque está na ${org} no agentes.chat.`,
    personal: {
      member: "Se foi um engano, peça para quem apagou restaurar.",
      why: () => "Você recebeu este e-mail porque está neste workspace no agentes.chat.",
    },
  },
  restored: {
    subject: "Um workspace em que você está voltou",
    preheader: "Um dono restaurou. Ele voltou a funcionar.",
    headline: "O workspace voltou",
    body: (by, org) => [{ b: by }, " restaurou ", { b: org }, "."],
    button: "Abrir o workspace",
    why: (org) => `Você recebeu este e-mail porque está na ${org} no agentes.chat.`,
    personal: {
      why: () => "Você recebeu este e-mail porque está neste workspace no agentes.chat.",
    },
  },
  appConnected: {
    subject: "Um app foi conectado à sua conta do agentes.chat",
    preheader: "Ele pode ler e mandar tarefas aos agentes em seu nome em um workspace.",
    headline: "Um app foi conectado",
    body: (app, org) => [{ b: app }, " agora tem acesso à sua conta na ", { b: org }, "."],
    note: "Não foi você? Desconecte agora e troque sua senha.",
    button: "Ver apps conectados",
    why: (org) => `Você recebeu este e-mail porque um app foi conectado à sua conta na ${org} no agentes.chat.`,
    personal: {
      body: (app) => [{ b: app }, " agora tem acesso à sua conta no seu workspace pessoal."],
      why: () =>
        "Você recebeu este e-mail porque um app foi conectado à sua conta no seu workspace pessoal no agentes.chat.",
    },
  },
  accountDeleting: {
    subject: (day) => `Sua conta do agentes.chat vai ser apagada em ${day}`,
    preheader: "Você tem 7 dias para mudar de ideia.",
    headline: "Sua conta está sendo apagada",
    body: (email, day, time) => [
      "Vamos apagar a conta ",
      { b: email },
      ` em ${day} às ${time}. Ela saiu de todos os aparelhos, e ninguém fala com você aqui até você voltar.`,
    ],
    closes: (count, names) => [
      plural("pt-BR", count, {
        one: "O workspace em que só você estava fechou agora e some na mesma data: ",
        other: "Os workspaces em que só você estava fecharam agora e somem na mesma data: ",
      }),
      ...names,
      ".",
    ],
    undo: "Mudou de ideia? Entre antes dessa data e aperte Restaurar.",
    button: "Entrar para restaurar",
    why: "Você recebeu este e-mail porque este endereço tem uma conta no agentes.chat.",
  },
  accountDeleted: {
    subject: "Sua conta do agentes.chat foi apagada",
    preheader: "Ela saiu de todos os aparelhos e não entra mais.",
    headline: "Sua conta foi apagada",
    body: (email) => ["Apagamos a conta ", { b: email }, "."],
    closes: (count, day, names) => [
      plural("pt-BR", count, {
        one: `O workspace em que só você estava está fechado e vai ser apagado de vez em ${day}: `,
        other: `Os workspaces em que só você estava estão fechados e vão ser apagados de vez em ${day}: `,
      }),
      ...names,
      ".",
    ],
    support: (address) => ["Se não foi você, escreva para ", { mail: address }, "."],
    noSupport: "Se não foi você, avise quem cuida deste servidor.",
    why: "Você recebeu este e-mail porque este endereço tinha uma conta no agentes.chat.",
  },
  autonomy: {
    subject: (day, stalls, noise) => `Agentes em ${day}: ${stalls} travas, ${noise} execuções à toa`,
    preheader: "Onde os agentes pararam e onde agiram à toa, contra os 7 dias anteriores.",
    headline: (day) => `Travas e ruído em ${day}`,
    body: "Todos os workspaces ativos deste servidor, no dia UTC. Só nomes e números.",
    stalls: "Travas",
    noise: "Ruído",
    metric: {
      mentionNoRun: "Menções que não acordaram ninguém",
      readOnly: "Execuções que só podiam ler",
      promiseUnkept: "Terminaram com trabalho por fazer",
      promiseIgnored: "Seguiram sem fazer após o aviso",
      handoffUnanswered: "Repasses sem resposta em 30 min",
      limitStops: "Parados por um limite",
      personUnanswered: "Pessoas sem resposta em 10 min",
      taskStartFailed: "Tarefas que falharam no início",
      noiseRuns: "Execuções à toa",
      quietRuns: "Terminaram sem dizer nada",
      ackReplies: "Responderam a um obrigado ou ok",
      idleWakes: "Acordados sem nada a fazer",
      noiseTokens: "Os tokens delas",
      noiseCostNanoUsd: "O custo delas",
    },
    average: (average) => `média de 7 dias ${average}`,
    topStalls: "Mais travas",
    topNoise: "Mais execuções à toa, com o custo",
    table: (command) => ["A tabela inteira: ", command],
    why: "Você recebeu este e-mail porque este endereço está em OPS_REPORT_EMAIL neste servidor.",
  },
  accountOpened: {
    subject: (plan) => `Mais pessoas podem usar a sua conta do ${plan}`,
    preheader: (plan) => `O que fizerem com ela usa o seu plano do ${plan} e os limites dele.`,
    headline: "Alguém mudou quem pode usar a sua conta de IA",
    body: (by, account, plan) => [
      { b: by },
      ` mudou quem pode usar a sua conta do ${plan} `,
      { b: account },
      `. O que fizerem com ela usa o seu plano e os limites dele.`,
    ],
    setting: "Permissão",
    use: "Usar em agentes",
    reply: "Atender todos",
    was: "Antes",
    now: "Agora",
    everyone: "Todo mundo no workspace",
    admins: "Você e administradores",
    onlyYou: "Só você",
    agentOwner: "Só o dono do agente",
    button: "Abrir Contas de IA",
    why: (org) =>
      `Você recebeu este e-mail porque conectou esta conta de IA na ${org} e outra pessoa mudou quem pode usá-la.`,
    personal: {
      why: () => "Você recebeu este e-mail porque conectou esta conta de IA e outra pessoa mudou quem pode usá-la.",
    },
  },
  planOpened: {
    subject: (plan) => `Mais pessoas podem falar com seu agente pelo seu plano do ${plan}`,
    preheader: (plan) => `As conversas delas usam o seu plano do ${plan} e os limites dele.`,
    headline: "Mais pessoas podem falar com seu agente",
    body: (by, agent, plan) => [
      { b: by },
      " deixou mais pessoas falarem com ",
      { b: agent },
      `. As conversas delas usam o seu plano do ${plan} e os limites dele.`,
    ],
    was: "Antes",
    now: "Agora",
    everyone: "Todo mundo no workspace",
    onlyYou: "Só você",
    you: "Você",
    button: "Ver quem pode falar",
    why: (org) =>
      `Você recebeu este e-mail porque um agente seu na ${org} pensa com o seu plano e outra pessoa mudou quem pode falar com ele.`,
    personal: {
      why: () =>
        "Você recebeu este e-mail porque um agente seu pensa com o seu plano e outra pessoa mudou quem pode falar com ele.",
    },
  },
  planWaiting: {
    subject: "Seu time está esperando",
    preheader: "Seu workspace está pronto. Falta um plano do agentes.chat para ele começar.",
    headline: "Seu time está esperando",
    body: (agents, channels, routines) => {
      const a = plural("pt-BR", agents, { one: `1 agente`, other: `${agents} agentes` });
      const c = plural("pt-BR", channels, { one: `1 canal`, other: `${channels} canais` });
      const r = plural("pt-BR", routines, { one: `1 rotina`, other: `${routines} rotinas` });
      return routines > 0
        ? `${a}, ${c} e ${r} estão prontos. Falta um plano do agentes.chat para eles começarem.`
        : `${a} e ${c} estão prontos. Falta um plano do agentes.chat para eles começarem.`;
    },
    button: "Ver planos do agentes.chat",
    why: (org) => `Você recebeu este e-mail porque administra ${org} no agentes.chat.`,
    personal: {
      subject: "Seus agentes estão esperando",
      headline: "Seus agentes estão esperando",
      body: (agents, _channels, routines) => {
        const a = plural("pt-BR", agents, { one: `1 agente`, other: `${agents} agentes` });
        const r = plural("pt-BR", routines, { one: `1 rotina`, other: `${routines} rotinas` });
        return `Tudo pronto: ${routines > 0 ? `${a} e ${r}` : a}. Só falta um plano do agentes.chat.`;
      },
      why: () => "Você recebeu este e-mail porque este workspace no agentes.chat é seu.",
    },
    picked: {
      first: {
        subject: "O seu primeiro agente está pronto, esperando vocês",
        preheader: "A sua IA achou por onde começar. Só falta contratar.",
        headline: "O seu primeiro agente está pronto",
        body: (ai, agent, feminine, role, today) => {
          const ready = plural("pt-BR", today, {
            one: ", com 1 entrega pronta para hoje",
            other: `, com ${today} entregas prontas para hoje`,
          });
          return [
            ai ? `O seu ${ai} achou por onde começar: ` : "A sua IA achou por onde começar: ",
            feminine ? "a " : "o ",
            { b: agent },
            ...(role ? [`, para ${role}`] : []),
            ...(today > 0 ? [ready] : []),
            ". Só falta contratar.",
          ];
        },
        button: "Contratar o time",
        personal: {
          subject: "O seu primeiro agente está pronto, esperando você",
          button: "Contratar os agentes",
        },
      },
      later: {
        subject: (today) =>
          today > 1
            ? `As ${today} primeiras entregas ainda não começaram`
            : today === 1
              ? "A primeira entrega ainda não começou"
              : "O seu primeiro agente ainda não começou",
        preheader: "Contratando hoje, o trabalho começa hoje.",
        headline: (today) =>
          today > 1
            ? `As ${today} primeiras entregas ainda não começaram`
            : today === 1
              ? "A primeira entrega ainda não começou"
              : "O seu primeiro agente ainda não começou",
        body: (agent, feminine, today, org) =>
          today > 0
            ? [`O que ${feminine ? "a" : "o"} `, { b: agent }, " entrega no primeiro dia na ", { b: org }, ":"]
            : [feminine ? "A " : "O ", { b: agent }, " ainda espera o plano da ", { b: org }, " para começar."],
        button: "Contratar o time",
        personal: {
          body: (agent, feminine, today) =>
            today > 0
              ? [`O que ${feminine ? "a" : "o"} `, { b: agent }, " entrega no primeiro dia:"]
              : [feminine ? "A " : "O ", { b: agent }, " ainda espera o seu plano para começar."],
          button: "Contratar os agentes",
        },
      },
    },
  },
  githubLinked: {
    subject: "Uma conta do GitHub foi vinculada à sua conta do agentes.chat",
    preheader: "Se não foi você, dá para desvincular por 7 dias.",
    headline: "Uma conta do GitHub foi vinculada",
    body: (login, day, time) => [
      "A conta do GitHub ",
      { b: login },
      ` foi vinculada à sua conta em ${day} às ${time}. Os comentários dela no GitHub agora acordam agentes como se fossem seus.`,
    ],
    notYou:
      "Não foi você? Aperte o botão em até 7 dias. A conta do GitHub é desvinculada e todas as sessões da sua conta são encerradas.",
    button: "Não fui eu",
    why: "Você recebeu este e-mail porque uma conta do GitHub foi vinculada à sua conta do agentes.chat.",
  },
  googleLinked: {
    subject: "Uma conta do Google foi vinculada à sua conta do agentes.chat",
    headline: "Uma conta do Google foi vinculada",
    body: (login, day, time) => [
      "A conta do Google ",
      { b: login },
      ` foi conectada à sua conta em ${day} às ${time}. Agora o Lodi reconhece você por ela no Google Meet. Não dá para entrar na sua conta com ela.`,
    ],
    notYou:
      "Não foi você? Aperte o botão em até 7 dias. A conta do Google é desvinculada e todas as sessões da sua conta são encerradas.",
    why: "Você recebeu este e-mail porque uma conta do Google foi vinculada à sua conta do agentes.chat.",
  },
  surface: {
    linked: {
      subject: (surface) => `${surface} foi vinculado à sua conta do agentes.chat`,
      preheader: "Seu assistente responde você por lá agora. Se não foi você, desvincule.",
      headline: (surface) => `${surface} foi vinculado`,
      body: (surface, display, org) => [
        { b: display },
        ` no ${surface} agora fala com seu assistente em `,
        { b: org },
        ".",
      ],
      notYou: "Não foi você? Desvincule. As mensagens de lá param de chegar à sua conta na hora.",
      button: "Desvincular",
      why: (surface) => `Você recebeu este e-mail porque ${surface} foi vinculado à sua conta do agentes.chat.`,
      picture: "Seu assistente, agora também no seu celular",
    },
    unlinked: {
      subject: (surface) => `${surface} foi desvinculado da sua conta do agentes.chat`,
      preheader: "A identidade mudou. Se foi você, vincule de novo.",
      headline: (surface) => `${surface} foi desvinculado`,
      body: (surface, display) => [{ b: display }, ` no ${surface} foi desvinculado porque a identidade mudou.`],
      next: "Se foi você, vincule de novo.",
      button: "Vincular de novo",
      why: (surface) => `Você recebeu este e-mail porque ${surface} estava vinculado à sua conta do agentes.chat.`,
      picture: "Seu assistente, não mais no seu celular",
    },
    request: {
      subject: (surface) => `Alguém pediu para vincular o ${surface} à sua conta do agentes.chat`,
      preheader: "Confirme no app só se foi você que pediu agora há pouco.",
      headline: (surface) => `Vincular o ${surface} à sua conta?`,
      body: (surface, display) => [{ b: display }, ` no ${surface} pediu para falar com seu assistente como você.`],
      onlyYou: (surface) =>
        `Confirme só se for você e se você estiver no ${surface} agora. A conversa de lá mostra dois dígitos. Digite os dois no app para vincular.`,
      button: "Abrir o app para confirmar",
      small: "O pedido vale por 10 minutos, com uma tentativa. Se não foi você, ignore este e-mail.",
      why: (surface) =>
        `Você recebeu este e-mail porque alguém no ${surface} pediu para vincular sua conta do agentes.chat.`,
    },
    shared: {
      subject: (surface) => `Outra conta foi vinculada ao seu ${surface}`,
      preheader: "Seu vínculo continua como antes. Se não foi você, desvincule o seu.",
      headline: (surface) => `Outra conta no seu ${surface}`,
      body: (surface, display) => [
        { b: display },
        ` no ${surface} fala com seu assistente e acaba de ser vinculado a outra conta do agentes.chat também. Quem escreve de lá escolhe com qual conta fala.`,
      ],
      notYou: "Não foi você? Desvincule o seu. As mensagens de lá param de chegar à sua conta na hora.",
      button: "Desvincular o meu",
      why: (surface) => `Você recebeu este e-mail porque ${surface} está vinculado à sua conta do agentes.chat.`,
    },
    code: {
      headline: "Criar sua conta",
      preheader: "Digite na conversa para criar sua conta. Vale por 10 minutos.",
      body: (surface, display) => [
        { b: display },
        ` no ${surface} pediu para criar uma conta do agentes.chat com este endereço. Se é você, digite este código na conversa de lá.`,
      ],
      small: "Vale por 10 minutos. Não passe para ninguém. Se não foi você, ignore este e-mail.",
      why: (surface) =>
        `Você recebeu este e-mail porque alguém no ${surface} digitou este endereço para criar uma conta do agentes.chat.`,
    },
    codeAccount: {
      headline: "Vincular sua conta",
      preheader: "Digite na conversa para vincular sua conta. Vale por 10 minutos.",
      body: (surface, display) => [
        { b: display },
        ` no ${surface} pediu para falar com seu assistente como você. Se é você, digite este código na conversa de lá.`,
      ],
      small: "Vale por 10 minutos. Não passe para ninguém. Se não foi você, ignore este e-mail.",
      why: (surface) =>
        `Você recebeu este e-mail porque alguém no ${surface} pediu para vincular sua conta do agentes.chat.`,
    },
    unavailable: {
      subject: (surface) => `Seu assistente ainda não pode falar com você no ${surface}`,
      preheader: "Nada foi vinculado. Um admin do seu workspace pode mudar isso.",
      headline: (surface) => `O ${surface} não foi vinculado`,
      body: (surface, display) => [
        { b: display },
        ` no ${surface} pediu para falar com seu assistente como você. Nos seus workspaces, o assistente não está liberado para você, então nada foi vinculado.`,
      ],
      askAdmin:
        "Para usar, peça a um admin do seu workspace para deixar o assistente falar com você. Depois peça de novo na conversa.",
      button: "Abrir o agentes.chat",
      small: "Se não foi você, ignore este e-mail.",
      why: (surface) =>
        `Você recebeu este e-mail porque alguém no ${surface} pediu para vincular sua conta do agentes.chat.`,
      picture: "Seu assistente, ainda não no seu celular",
    },
  },
  supportReply: {
    subject: "Uma resposta ao seu pedido de ajuda",
    preheader: "Sobre a ajuda que você pediu no agentes.chat.",
    headline: "Uma resposta ao seu pedido de ajuda",
    answers: {
      received: "Recebemos seu pedido e já estamos vendo.",
      need_more: "Precisamos saber mais para ajudar: o que você estava fazendo, o que esperava e o que aconteceu.",
      resolved: "O que você relatou foi corrigido.",
      handed_over: "Uma pessoa já está com o seu pedido e vai responder a você.",
    },
    from: (host, ai) =>
      host
        ? atHost(
            ai
              ? "Um assistente de IA escreveu esta resposta para quem cuida do servidor do agentes.chat"
              : "Respondido por quem cuida do servidor do agentes.chat",
            "em",
            host,
          )
        : ai
          ? "Um assistente de IA do agentes.chat escreveu esta resposta."
          : "Respondido pelo agentes.chat.",
    reply: (address) => ["Para responder, escreva para ", { mail: address }, "."],
    why: "Você recebeu este e-mail porque pediu ajuda no agentes.chat.",
  },
};
