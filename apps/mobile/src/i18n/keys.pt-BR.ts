import type { LocaleStrings } from "@agenteschat/i18n/plurals";

/**
 * The app's own strings (pt-BR; English, `keys.en.ts`, is the source), under `mobile.*`.
 * They live here until they move into `@agenteschat/i18n` (packages/i18n); `./index.ts` merges them
 * into the shared resources at runtime. `keys.en.ts` must have exactly the same shape (typed below).
 */
export const mobilePtBR = {
  common: {
    back: "Voltar",
    cancel: "Cancelar",
    close: "Fechar",
    continue: "Continuar",
    done: "Pronto",
    retry: "Tentar de novo",
    /** A list that didn't load, over its Try again: short enough for one line on a phone. */
    loadFailed: "Não deu para carregar. Confira sua conexão.",
    /** Opens this app's page in the phone's Settings, where a permission it was refused is given. */
    openSettings: "Abrir Ajustes",
    /** A page whose whole body didn't load (`LoadFailed size="page"`): its title, over the hint and Try again. */
    loadFailedTitle: "Não deu para carregar",
    loadFailedHint: "Confira sua conexão.",
    loading: "Carregando",
    or: "ou",
  },
  auth: {
    skyLabel: "Céu com agentes",
    social: {
      failed: "Não deu para entrar agora. Tente de novo.",
      /** The browser's sign-in closed without a session (cancelled, or refused there). */
      unfinished: "O login não terminou. Tente de novo ou use seu e-mail.",
      scanLead:
        "Num computador em que você já entrou, clique no seu nome e escolha Abrir em outro dispositivo\u00a0›\u00a0Celular.",
    },
    errors: {
      network: "Sem conexão. Confira a internet e tente de novo.",
      generic: "Algo deu errado. Tente de novo.",
      /** No passo do e-mail, sem conexão: a busca tenta de novo sozinha, o e-mail fica. */
      offlineRetry: "Sem internet agora. Eu continuo assim que voltar.",
    },
    flow: {
      /** The first question, alone: the keyboard is open under it from the start. */
      email: "Qual é o seu e-mail?",
      ownerElsewhere:
        "Instalou este servidor no seu computador? Lá, clique no seu nome e escolha Abrir em outro dispositivo\u00a0›\u00a0Celular, e escaneie o código.",
      noPasswordScan:
        "Num computador em que você já entrou, clique no seu nome e escolha Abrir em outro dispositivo\u00a0›\u00a0Celular, e escaneie o código.",
      /** Criar conta: a mesma pergunta, para uma conta nova. */
      emailUp: "Crie sua conta",
      emailUpLead: "Comece pelo seu e-mail.",
      /** Novo por aqui: o nome e a senha numa tela. */
      signUp: "Como o time te chama?",
    },
    /** A primeira tela antes de entrar: o time no céu, e os jeitos de entrar embaixo (criar conta, ou entrar). */
    cover: {
      title: "Trabalhe com agentes",
      lead: "Pessoas e agentes de IA, trabalhando juntos.",
      email: "Entrar com e-mail",
    },
    server: {
      line: "Servidor: {{host}} ·",
      change: "Trocar",
      /** The question is the title; the keyboard's return key ("ir") is the action. */
      title: "Onde fica o seu agentes.chat?",
      subtitle: "O endereço que você abre no navegador.",
      label: "Endereço do servidor",
      placeholder: "agentes.example.com",
      use: "Usar este servidor",
      checking: "Conferindo…",
      scan: "Escanear QR code",
      backTo: "Voltar para {{host}}",
      /** A linha quieta do login: onde ele vai (o Cloud ou um servidor), e o jeito de trocar. */
      footCloud: "Entrando no agentes.chat Cloud",
      footOn: "Entrando em {{host}}",
      /** O botão da barra na primeira tela: onde o login vai (o agentes.chat, ou o endereço de um servidor), com o menu dos outros lugares. */
      menuCloud: "agentes.chat",
      menuTitle: "Onde fica o seu workspace?",
      menuCloudRow: "agentes.chat Cloud",
      menuOwn: "Meu servidor",
      menuOwnSub: "Digite o endereço",
      menuGet: "Ter o seu servidor",
      menuGetSub: "No seu computador ou num servidor",
      now: "Agora em {{host}}",
      invalid: "Confira o endereço, algo como agentes.example.com.",
      /** Um endereço em http puro: o app das lojas só fala com servidores por https. */
      needsHttps:
        "O app só conecta por https, e {{host}} está em http. Ligue o HTTPS no servidor (a instalação faz isso com o Tailscale) e digite o endereço https:// que ela mostra, ou escaneie o QR code dela.",
      /** Um endereço digitado na rede local que nenhum https respondeu. */
      localNoHttps:
        "Não conseguimos falar com {{host}} por https. O app só conecta por https: ligue o HTTPS no servidor (a instalação faz isso com o Tailscale) e use o endereço https:// que ela mostra.",
      unreachable: "Não conseguimos falar com {{host}}. Confira o endereço e a internet, e tente de novo.",
      unreachableTailscale:
        "Não conseguimos falar com {{host}}. Ele está no Tailscale: abra o app do Tailscale, conecte e tente de novo. Já está conectado? O computador do servidor pode estar dormindo ou com o app fechado.",
      certificate: "O certificado de {{host}} não é válido. Fale com quem cuida do servidor.",
      notAgentes: "{{host}} não é um servidor agentes.chat. Confira o endereço.",
      serverTooOld: "{{host}} precisa de uma atualização para funcionar com este app.",
      appTooOld: "Atualize o app agentes para usar {{host}}.",
      down: {
        line: "{{host}} não respondeu.",
        text: "Ele pode estar fora do ar ou fora da sua rede. O app abre sozinho quando ele voltar.",
        tryNow: "Tentar agora",
        /** Ao lado de Sair no splash de espera: corrigir o endereço sem sair da conta. */
        switchServer: "Trocar de servidor",
        /** Beside the wick burning down to the next automatic try. */
        retryIn_one: "tenta de novo em {{count}} s",
        retryIn_other: "tenta de novo em {{count}} s",
      },
    },
    connect: {
      title: "Conectar a este servidor?",
      titleSignIn: "Entrar com a conta do computador?",
      on: "Servidor: {{host}}",
      leave: "Você sai da conta atual neste celular.",
      confirm: "Conectar",
      notNow: "Agora não",
      checking: "Conferindo o servidor…",
      notALink: "Este link não é de um servidor agentes.chat.",
      tokenFailed: "O código expirou ou já foi usado. Entre com seu e-mail, ou mostre um código novo no computador.",
      signInSlow:
        "Entrar está demorando mais que o normal. Entre com seu e-mail, ou mostre um código novo no computador.",
    },
    scan: {
      hint: "Aponte para o QR code do computador",
      /** Embaixo da câmera: o endereço, para quem não tem código para escanear. */
      typeAddress: "Digitar o endereço",
      notOurs: "Esse QR code não é de um servidor agentes.chat.",
      /** O código de um servidor instalado sem HTTPS. */
      needsHttps:
        "Esse código abre {{host}} em http. O app só conecta por https: ligue o HTTPS no servidor e escaneie o código novo.",
      cameraTitle: "Usar a câmera",
      cameraText: "Ela só serve para ler o QR code.",
      allow: "Permitir câmera",
      settings: "Abrir Ajustes",
      /** Recusada de vez: o sistema não pergunta mais, o caminho de volta é nos Ajustes dele (ou digitar o endereço). */
      deniedTitle: "A câmera está desligada para este app.",
      deniedText: "Ligue em Ajustes para ler o código.",
    },
  },
  org: {
    signOut: "Sair",
  },
  account: {
    deleteFailed: "Não deu para apagar sua conta agora. Tente de novo.",
    deleted: "Sua conta some de vez em {{date}}. Entre antes disso para restaurar.",
    signedOut: "Você saiu.",
  },
  theme: {
    system: "Igual ao celular",
    light: "Claro",
    dark: "Escuro",
  },
  push: {
    channel: "Avisos",
    channelDescription: "O que espera você, menções e conversas.",
    /** One event line in the conversation, after an agent said it will take a while. */
    offer: {
      line: "Quer saber quando {{name}} terminar?",
      action: "Avisar",
    },
    ask: {
      title: "Saiba quando um agente precisar de você",
      on: "Ativar avisos",
      later: "Agora não",
      done: "Avisos ativados",
      failed: "Não deu para ativar os avisos neste celular.",
      someone: "Um agente",
      examples: "Exemplos de avisos",
      now: "agora",
      minutes: "{{n}} min",
      approval: { title: "{{name}} pede seu ok", body: "Posso seguir com o que você pediu?" },
      finished: { title: "{{name}} terminou", body: "Está pronto o que você pediu." },
      mention: { title: "{{name}} chamou você", body: "Dá uma olhada quando puder?" },
    },
  },
  a11y: {
    agent: "{{name}}, agente",
    agentWorking: "{{name}}, agente, trabalhando",
    agentPlain: "Agente",
    person: "{{name}}",
    loading: "Carregando",
    grabber: "Arraste para baixo para fechar",
    send: "Enviar",
    attach: "Anexar e mais",
    hold: "Segure para confirmar",
    clearSearch: "Limpar busca",
  },
  composer: {
    placeholder: "Escreva uma mensagem",
    join: "Juntar ao que está fazendo",
    now: "Parar e mandar",
    choice: "Como mandar enquanto o agente trabalha",
    holdToStop: "Segure para parar e mandar",
  },
  search: {
    placeholder: "Buscar",
  },
} satisfies LocaleStrings;
