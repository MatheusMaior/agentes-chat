import type { HelpSlug } from "./index";
import { packageGuide } from "./package-guide";
import type { HelpDocument } from "./types";

export const helpPtBR: Record<HelpSlug, HelpDocument> = {
  "run-on-your-computer": {
    title: "Rodar o agentes.chat no seu computador",
    summary:
      "O app do agentes.chat também roda o próprio agentes.chat, num Mac, num PC ou num computador com Linux, para você ou uma equipe pequena.",
    sections: [
      {
        id: "download",
        heading: "Baixe o app",
        blocks: [
          "[Baixe o app do agentes.chat](/download) para o seu Mac, PC ou computador com Linux e abra. Escolha **No seu servidor**, aperte **Continuar no meu servidor** e depois **Rodar o agentes.chat neste computador**.",
        ],
      },
      {
        id: "how",
        heading: "Como ele roda",
        blocks: [
          "Ele roda dentro do app, com um banco de dados embutido, e guarda tudo numa pasta deste computador, a `.agentes` da sua pasta pessoal. Nada mais para instalar: sem Docker, sem banco para configurar.",
          "Ele liga junto com o app e para quando você fecha o app. Fechar pergunta antes, porque ninguém consegue usar o agentes.chat até o app abrir de novo. Para parar por um tempo sem fechar o app, clique no ícone do agentes.chat perto do relógio e escolha **Parar** no menu **⋯** do cartão dele.",
        ],
      },
      {
        id: "who",
        heading: "Para quem é",
        blocks: [
          "Você ou uma equipe pequena. Um Mac mini, um PC sobrando ou um notebook que fica ligado é um bom lugar: deixe tudo pronto como em [Manter ligado](#keep-on). Num Mac ou num PC, o app é o jeito de rodar o agentes.chat sem Docker.",
          "Para uma equipe maior, veja [Qual configuração escolher](/help/install-on-a-server#choose). Os dados podem ir para um servidor depois.",
        ],
      },
      {
        id: "keep-on",
        heading: "Manter ligado",
        blocks: [
          "Num computador que outras pessoas usam, deixe tudo pronto uma vez. **Sempre pronto**, em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Visão geral**, mostra o que ainda falta, cada um com o botão que resolve:",
          {
            list: [
              "**Abrir ao iniciar a sessão** liga sozinho depois da configuração.",
              "Num Mac, escolha a sua conta em **Iniciar sessão automaticamente como**, em **Ajustes do Sistema\u00a0›\u00a0Usuários e Grupos**, para o app abrir depois de reiniciar. O FileVault desliga o início de sessão automático.",
              "Num Mac, ligue **Iniciar automaticamente após falta de energia** em **Ajustes do Sistema\u00a0›\u00a0Energia**.",
              "Um Mac fica acordado enquanto o servidor roda e **Acessar pelo celular e pela equipe** está ligado. No Windows e no Linux, desligue o repouso nos ajustes de energia do sistema.",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Os agentes também trabalham aqui",
        blocks: [
          "Os agentes também trabalham neste computador, em pastas só deles, com um navegador e com o Claude Code ou o Codex quando estão instalados aqui.",
          "Os agentes aqui rodam como você. Os **Comandos** já vêm ligados, e com eles os agentes de todo workspace que usa este computador alcançam tudo o que há nele, inclusive os dados do servidor. Desligue em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Pastas e ferramentas**. Veja [O que os agentes alcançam](/help/computers#reach).",
        ],
      },
      {
        id: "another-workspace",
        heading: "Emprestar para outro workspace também",
        blocks: [
          "Os workspaces do servidor que roda aqui já usam este computador, sem nada a fazer. Para um workspace de outro lugar usar também, como um no agentes.chat Cloud, aperte **Adicionar um workspace** no fim de **Quem usa este computador**, em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Visão geral**, ou **Adicionar um servidor** em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Ajustes do app**. Entre nesse workspace e aperte **Permitir** quando o app perguntar.",
          "Cada workspace tem aqui os próprios agentes e pastas. Os **Comandos** também já vêm ligados para ele. Desligue na pergunta do app antes de apertar **Permitir**, ou depois em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Pastas e ferramentas**, onde cada workspace tem a própria chave e o app pergunta antes de ligar de novo.",
        ],
      },
      {
        id: "reach",
        heading: "Pelo celular e pela equipe",
        blocks: [
          "**Acessar pelo celular e pela equipe** coloca o agentes.chat no Tailscale, uma rede particular dos seus aparelhos: o seu celular e quem você convidar entram nela, e mais ninguém chega ao agentes.chat. O Tailscale é grátis: https://tailscale.com/download. Com isso desligado, o agentes.chat funciona só neste computador.",
          "Se este computador já compartilha outra coisa na porta 443 do Tailscale, o agentes.chat usa a 8443, e o endereço dele termina em `:8443`.",
        ],
      },
      {
        id: "password",
        heading: "Entrar de outros aparelhos",
        blocks: [
          "A conta dona começa sem senha: o app faz o seu login neste computador. Para entrar pelo navegador de outro computador, crie uma em **Configurações\u00a0›\u00a0Sua conta**. Enquanto não criar, **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Servidor neste computador** avisa, e **Criar uma senha** abre essa página. O app do celular se conecta escaneando o QR code em **No celular**, em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Servidor neste computador**. Para isso, **Acessar pelo celular e pela equipe** precisa estar ligado.",
          "Quando o dono apaga a conta, em **Configurações\u00a0›\u00a0Sua conta**, ela some de vez 7 dias depois, e os workspaces em que só ele estava vão junto. Até lá, entre e aperte **Restaurar conta** para trazer a conta de volta. Depois que ela some, se não sobrar nenhuma conta, o app abre a janela de boas-vindas para criar um novo dono. Se outras pessoas ainda têm conta, cada uma entra com o próprio e-mail.",
        ],
      },
      {
        id: "updates",
        heading: "Atualizações",
        blocks: [
          "O app procura atualizações sozinho. Com **Instalar atualizações de madrugada** ligado, em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Ajustes do app**, ele instala entre 3:00 e 5:00, com o app aberto. Vem ligado quando o servidor roda aqui. Se estiver desligado, aperte **Atualizar e reabrir**. O servidor e todos os agentes reiniciam junto. O banco de dados é copiado antes e, se a versão nova não responder em 3 minutos, o app volta sozinho para a versão anterior e os dados dela.",
        ],
      },
      {
        id: "backups",
        heading: "Backup",
        blocks: [
          "Com **Fazer backup toda noite** ligado (app 0.8.1 ou mais novo), em **Cópias de segurança**, em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Servidor neste computador**, o app guarda o banco de dados, os arquivos e o `.env` em `.agentes/backups`, na sua pasta pessoal, toda noite às 3:00. Um computador que estava dormindo faz o backup quando acorda. **Fazer backup agora** faz o mesmo na hora. Cada backup para o servidor por um instante, e os dois mais novos ficam.",
          "**Copiar para** também põe cada backup novo numa pasta que você escolhe, como um pendrive ou o iCloud Drive, onde os dois mais novos ficam. Eles guardam as suas chaves: mantenha em sigilo. **Restaurar** volta o agentes.chat para um backup: mensagens, arquivos e ajustes. Ele para por um minuto, e o que havia antes fica guardado na pasta de backups.",
        ],
      },
      {
        id: "uninstall",
        heading: "Começar de novo ou desinstalar",
        blocks: [
          "Tudo o que o agentes.chat guarda neste computador fica em pastas da sua pasta pessoal, não dentro do app. Por isso, mandar o app para a Lixeira não apaga nada disso, e não para o agentes.chat se ele estiver rodando.",
          "Para começar de novo, aperte **Apagar e começar de novo** em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Servidor neste computador**. Ele para o agentes.chat aqui e leva tudo o que ele guarda para uma pasta nova na sua pasta pessoal, chamada `agentes.chat erased` com a data do dia, onde fica até você apagar. O que os agentes dele guardavam neste computador, como os navegadores e logins deles, é apagado de `.agentes-runner`. Os workspaces dele somem para todos que os usam. Depois o app abre a configuração, e você configura de novo, com uma nova conta de dono. Os arquivos dos agentes, em `agentes` na sua pasta pessoal, ficam onde estão.",
          "Para trazer de volta depois, saia do app, tire do caminho uma pasta `.agentes` mais nova, se houver, renomeie a pasta `agentes.chat erased` para `.agentes`, abra o app e configure de novo neste computador. Ele volta com os workspaces e o dono como estavam. O que os agentes guardavam neste computador não volta, então eles precisam entrar de novo nas contas.",
          "Para tirar o agentes.chat deste computador por completo:",
          {
            list: [
              "Desligue **Abrir ao iniciar a sessão** em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Ajustes do app**.",
              "Saia do app. Fechar a janela não basta. Num Mac, clique no ícone dele no Dock e escolha **Sair do agentes.chat** no menu agentes.chat, no alto da tela, ou aperte ⌘Q. No Windows e no Linux, clique no ícone do agentes.chat perto do relógio e escolha **Sair do agentes.chat**. Se ele perguntar **Sair do agentes.chat?**, aperte **Sair**.",
              "Apague o app. Num Mac, mande para a Lixeira. No Windows e no Linux, desinstale como qualquer outro app.",
              "Apague estas pastas da sua pasta pessoal. Elas guardam os seus dados, e depois de apagados eles não voltam, então guarde um backup em outro lugar antes se puder querer de volta: `.agentes` (mensagens, arquivos, contas, ajustes e backups), toda pasta `agentes.chat erased`, `.agentes-runner` (o que os agentes guardam neste computador, como os navegadores e logins deles) e `agentes` (os arquivos dos agentes). Pastas cujo nome começa com ponto ficam ocultas. Num Mac, abra a sua pasta pessoal no Finder e aperte ⇧⌘. (Shift, Command e a tecla de ponto) para mostrá-las.",
              "Apague as pastas do próprio app. Elas guardam só os ajustes dele, os logins da janela e os registros. Num Mac: tudo cujo nome começa com `chat.agentes.desktop` nas pastas Application Support, Caches, HTTPStorages, Logs, Preferences e WebKit de `~/Library`, e `agentes.chat.plist` em `~/Library/LaunchAgents`. No Windows: `%APPDATA%\\chat.agentes.desktop` e `%LOCALAPPDATA%\\chat.agentes.desktop`. No Linux: `~/.config/chat.agentes.desktop` e `~/.local/share/chat.agentes.desktop`. Num Mac, para abrir uma dessas pastas, aperte ⇧⌘G no Finder e digite o caminho dela, como `~/Library/Caches`.",
            ],
          },
        ],
      },
      {
        id: "ai-programs",
        heading: "Claude Code e Codex",
        blocks: [
          "O app encontra o Claude Code e o Codex pelo `PATH` do seu shell de login, mais as pastas de costume, como `~/.local/bin`, `/opt/homebrew/bin` e `/usr/local/bin`. Se **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Pastas e ferramentas** mostrar **Não encontrado**, ele mostra a linha que instala. Rode essa linha no Terminal e aperte **Verificar de novo**.",
        ],
      },
      {
        id: "moving",
        heading: "Mudar para um servidor",
        blocks: [
          {
            list: ["Feche o app e exporte o banco de dados com a cópia do servidor que vem no próprio app. Num Mac:"],
          },
          {
            code: "BUN_BE_BUN=1 /Applications/agentes.chat.app/Contents/MacOS/agentes-runner \\\n  ~/.agentes/app/current/server/native.js db dump --data ~/.agentes --out agentes.sql",
          },
          {
            list: [
              "[Instale o agentes.chat num servidor](/help/install-on-a-server), mas não inicie ainda. No `.env` dele, coloque o `AGENTES_SECRET` de `~/.agentes/.env` e depois suba só o banco de dados: `docker compose up -d postgres`.",
              "Carregue a exportação: `docker compose exec -T postgres psql -U agentes -d agentes -v ON_ERROR_STOP=1 < agentes.sql`.",
              "Inicie com `docker compose up -d`, copie `~/.agentes/files` para ele como o guia completo mostra e entre como antes.",
            ],
          },
        ],
      },
    ],
  },
  "workspace-computer": {
    title: "O computador do workspace",
    summary: "Todo workspace ganha um computador só dele, sempre ligado, onde os agentes trabalham.",
    sections: [
      {
        id: "what",
        heading: "O que é",
        blocks: [
          "Um computador só deste workspace, sempre ligado. Cada agente tem nele um usuário próprio, com a própria pasta, tela, navegador e arquivos. Pela página de um agente, dá para ver ele trabalhando e assumir o controle quando precisar.",
        ],
      },
      {
        id: "own",
        heading: "Computadores e celulares próprios",
        blocks: [
          "Os agentes também podem trabalhar em computadores e celulares que você conecta: um Mac ou um PC com o app do agentes.chat, um servidor, um celular Android ou um iPhone. Veja [Computadores e celulares conectados](/help/computers).",
        ],
      },
      {
        id: "plans",
        heading: "Os seus planos de IA",
        blocks: [
          "Os agentes podem pensar com o seu próprio plano de IA, como Claude, ChatGPT, GLM ou Kimi, com login neste computador: sem chave de API. A conta fica neste computador, e o agentes.chat nunca vê a senha nem o acesso.",
          "Os planos Google AI Pro e Ultra não funcionam aqui: os termos do Google não permitem usá-los em outros produtos. Uma chave de API do Gemini funciona.",
        ],
      },
      {
        id: "size",
        heading: "O tamanho",
        blocks: ["As CPUs, a memória e o disco aparecem em **Configurações\u00a0›\u00a0Dispositivos**."],
      },
      {
        id: "trouble",
        heading: "Se ele parar de responder",
        blocks: ["Costuma voltar em poucos minutos, e já estamos cuidando: não há nada a fazer do seu lado."],
      },
    ],
  },
  computers: {
    title: "Seus computadores e celulares",
    summary:
      "Traga um Mac, um PC, um computador com Linux, um servidor ou um celular, e os agentes trabalham nele. Tanto no agentes.chat Cloud quanto num servidor próprio.",
    sections: [
      {
        id: "app",
        heading: "Pelo app do agentes.chat",
        blocks: [
          "Instale o app no computador, abra e entre no seu workspace. Ele pergunta **Deixar os agentes de <workspace> usarem este Mac?** (este PC no Windows, este computador no Linux). Escolha quem pode usar e aperte **Permitir**. Só isso.",
          "Já entrou? Abra **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Visão geral** e aperte **Permitir** na linha do workspace, em **Quem usa este computador**. Não está lá? Aperte **Adicionar um workspace** no fim dessa lista e entre.",
        ],
      },
      {
        id: "web",
        heading: "Pelo site",
        blocks: [
          "Em **Configurações\u00a0›\u00a0Dispositivos**, aperte **Conectar um dispositivo**:",
          {
            list: [
              "**Este Mac** ou **Este PC**: abre o app, que pergunta antes.",
              "**Outro computador**: instale o app nele, entre com a sua conta e aperte **Permitir**. Ele aparece aqui sozinho.",
              "**Um servidor ou VPS**: rode uma linha no terminal dele e depois deixe ele entrar. A linha vale uma vez, por 10 minutos.",
            ],
          },
          "O app se conecta com um clique só a um endereço com https, como um do Tailscale terminado em `.ts.net`. Num endereço http simples, use a linha do terminal.",
        ],
      },
      {
        id: "phones",
        heading: "Celulares",
        blocks: [
          "Um celular Android se conecta por qualquer computador já conectado: por cabo ou, no Android 14 ou mais novo com a atualização de segurança de maio de 2026, pelo Wi-Fi. Um iPhone se conecta por um Mac com o app e o Xcode, e o app prepara o resto. Os dois começam em **Conectar um dispositivo**.",
        ],
      },
      {
        id: "who",
        heading: "Quem pode usar",
        blocks: [
          "Um dispositivo novo é só seu: **Só eu** quer dizer você e os agentes que trabalham para você. Abra para todo o workspace, ou para algumas pessoas e cargos, na hora de permitir ou depois, na página dele em **Configurações\u00a0›\u00a0Dispositivos**.",
        ],
      },
      {
        id: "open",
        heading: "Enquanto o app está aberto",
        blocks: [
          "Os agentes trabalham num computador só enquanto o app roda nele e o computador está acordado. Quando o app perguntar, deixe marcado **Deixar pronto: abrir o agentes.chat ao iniciar a sessão**. Um computador desligado ou em repouso aparece como **Offline**, e os agentes esperam ele voltar.",
        ],
      },
      {
        id: "pausing",
        heading: "Pausar e desconectar",
        blocks: [
          "No computador, o ícone do agentes.chat perto do relógio pausa os agentes de todos os workspaces, ou de um só. Em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Visão geral**, a chave de cada workspace pausa só aquele, e **Sair**, no menu **⋯** dele, desconecta. Nada novo começa enquanto está pausado, e o que já rodava termina. Desconectar mantém as pastas dos agentes no disco.",
          "Pelo site, **Remover** na página do dispositivo desconecta ele.",
        ],
      },
      {
        id: "organizations",
        heading: "Vários workspaces, um computador",
        blocks: [
          "Entre em cada workspace no mesmo app e aperte **Permitir** para cada um. Workspaces no agentes.chat Cloud e em servidores próprios podem dividir um computador (app 0.6.1 ou mais novo). Cada um tem ali os próprios agentes e pastas, e desconectar um não mexe nos outros.",
          "Um servidor que o app roda no próprio computador já está conectado e não precisa de nada. Para emprestar esse computador também a um workspace de outro lugar, veja [Emprestar para outro workspace também](/help/run-on-your-computer#another-workspace).",
          "Usa o app num notebook só como uma janela para o workspace? Quando ele pedir para deixar os agentes usarem o notebook, **Agora não** mantém só a janela.",
          "Um servidor conectado pela linha do terminal atende um workspace só. Conectar ele a partir de outro workspace passa o servidor para esse outro, e o primeiro deixa de alcançá-lo. Para vários workspaces num computador, use o app.",
        ],
      },
      {
        id: "line",
        heading: "Quando os agentes esperam na fila",
        blocks: [
          "Cada trabalho de um agente usa a memória do computador. Quando a memória livre fica curta, o próximo espera na fila até outro terminar. Pessoas vão primeiro. O número de CPUs não muda isso.",
          "Um computador com 4 GB de memória roda dois ou três trabalhos ao mesmo tempo, um com 8 GB cerca de nove, 16 GB cerca de 22 e 32 GB cerca de 48. Um Mac ou um PC roda até oito. Navegadores e áreas de trabalho que os agentes deixam abertos também usam memória. Para uma fila menor, use um computador com mais memória, ou conecte outro e divida os agentes entre eles em **Configurações\u00a0›\u00a0Dispositivos**. Workspaces que dividem um computador dividem a memória dele.",
        ],
      },
      {
        id: "folders",
        heading: "Pastas",
        blocks: [
          "Cada agente sempre tem a própria pasta, em `~/agentes/<workspace>`. Pastas a mais se liberam no próprio computador, nunca pelo site: no app, em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Pastas e ferramentas**, ou com `agentes-runner folders allow` num servidor. Cada workspace libera as próprias pastas: o que você libera para um vale só para os agentes dele. Remover uma pasta não apaga nada. Só tira o acesso.",
        ],
      },
      {
        id: "reach",
        heading: "O que os agentes alcançam",
        blocks: [
          "Os agentes rodam como você, o usuário do computador. As ferramentas de arquivo deles ficam nas pastas deles, mas um comando lê tudo o que você lê:",
          {
            list: [
              "os seus arquivos e logins",
              "as pastas de outros agentes, inclusive as de outros workspaces, e os logins que os navegadores deles guardam",
              "o token que conecta o computador",
              "num computador que também roda o agentes.chat, o banco de dados e as chaves dele em `.agentes`",
            ],
          },
          "O agentes.chat recusa comandos que citam as chaves, os tokens e os logins, mas isso é uma regra, não uma parede. Os **Comandos** já vêm ligados. Desligue na pergunta do app antes de apertar **Permitir**, ou depois em **Configurações\u00a0›\u00a0Este computador\u00a0›\u00a0Pastas e ferramentas**, onde cada workspace tem a própria chave (app 0.8.1 ou mais novo) e o app pergunta antes de ligar de novo. O Claude Code e o Codex rodam os próprios comandos na pasta do agente, com as próprias regras, mesmo com Comandos desligado.",
          "Para uma parede de verdade, use um servidor Linux. No Debian 13, instalado com `--system`, cada agente é um usuário só dele. No Ubuntu, os agentes dividem um usuário, `agentes`: eles veem as pastas uns dos outros, não as suas nem as do servidor. Ou dê aos agentes um computador só deles.",
        ],
      },
    ],
  },
  "agent-packages": packageGuide({
    title: "Como criar um arquivo .agentes",
    summary:
      "Monte uma equipe com um único arquivo. O Lodi mostra o que vai entrar no workspace e cada app que precisa da sua autorização.",
    skill: "Ensine um agente a montar o pacote",
    install:
      "Copie o bloco abaixo para um arquivo chamado `SKILL.md`. Compacte só esse arquivo em `create-agent-package.zip`. Em **Skills › Ensinar algo novo › Arquivo .zip** na web ou **Skills › Instalar skill › Enviar .zip** no celular, escolha o ZIP, instale a skill e selecione o agente que vai usá-la.",
    ask: "Peça ao agente, por exemplo, “Crie um .agentes para uma dupla de vídeo. Inclua um quadro de edição, um guia na wiki e acesso ao Notion só para quem escreve os roteiros.”",
    description:
      "Use para criar, revisar ou corrigir um pacote .agentes com agentes, skills, wiki, quadro, rotinas, solicitações de MCP e plugins para o Lodi.",
    plan: "Defina a função e as entregas de cada agente com a pessoa. Confirme o fuso das rotinas e quem precisa de cada app. Use apenas arquivos fornecidos ou criados para esta equipe.",
    optional:
      "O exemplo na skill mostra os campos opcionais. Retire o que a pessoa não pediu. Use até 40 skills, 100 páginas wiki, 40 colunas, 100 tarefas e 20 rotinas. Os valores de stage são todo, in_progress, in_review, done e canceled. Use HH:mm e fuso IANA. Omita weekdays para rodar todo dia.",
    files:
      "Liste cada skill em skills e nos agentes que vão usá-la. O nome em skills/brief/SKILL.md precisa ser brief. Guarde os anexos ao lado dele. Crie wiki/studio.md com o texto da página. O campo folder indica onde ela aparece na wiki.",
    validate:
      "Confira os nomes únicos, a coluna de cada tarefa, os agentes citados e todos os caminhos. Exclua arquivos ocultos, links simbólicos e arquivos fora da lista. Limite de 3.000 arquivos e 256 MiB antes e depois da compactação.",
    deliver:
      "Use run_code ou um compactador disponível para criar um ZIP com manifest.json na raiz. Use o sufixo .agentes, reabra e teste o ZIP e confira o JSON. Entregue pelo upload_file ou anexe o pacote. Sem ferramenta para gerar arquivos, entregue os conteúdos e os passos para compactar. Avise que a pessoa confirma no Lodi e depois autoriza cada app.",
    manifest: "Comece pelo manifest.json",
    minimal:
      "Crie uma pasta vazia chamada team e salve manifest.json em UTF-8. Use version 1, um name e de 1 a 20 agentes com name, handle e instructions. Cada handle deve ser único, ter de 2 a 32 letras minúsculas sem acento, números, hífens ou sublinhados e começar por letra ou número.",
    instructions: "Leia a pauta e escreva uma lista de cenas para o vídeo.",
    resources: "Inclua skills, wiki, quadro e rotinas",
    connections: "Peça conexões MCP",
    purpose: "Consultar as pautas aprovadas antes de escrever o roteiro.",
    safety:
      "Em mcps, peça até 10 conexões. Informe agents com os handles e why com o motivo. Use connector com o ID do catálogo ou url com um endereço HTTPS público sem parâmetros. Nunca inclua chaves, tokens, senhas, cabeçalhos ou comandos.",
    signIn:
      "Depois da instalação, escolha **Conectar** no card do Lodi e entre no serviço. Se ele pedir uma chave, digite só no formulário da conexão. Uma conta pessoal nova dá leitura e escrita aos agentes indicados. Para uma conta já conectada, escolha **Revisar acesso**. Você pode voltar ao card mais tarde.",
    plugins: "Peça plugins",
    pluginRule:
      "Em plugins, peça até 10, cada um para um agente. Informe plugin com o ID (heygen, whatsapp, x-api, telegram, app-store-connect ou google-play), agent com o handle e why com o motivo. Nunca inclua chaves, contas, números de telefone ou comandos.",
    pluginInstall:
      "Depois da instalação, escolha **Instalar** ao lado de cada plugin no card do Lodi e siga os passos. Instalar um plugin liga **Rodar código** no agente.",
    video: "Transformar os roteiros aprovados em vídeos com avatar.",
    send: "Compacte e envie ao Lodi",
    archive:
      "Compacte o conteúdo da pasta team, deixando manifest.json no topo. Salve como `team.agentes`. Se preferir, execute este código com Python 3 na pasta que contém team.",
    review:
      "Anexe um arquivo por mensagem na conversa com o Lodi ou mencione @lodi no canal. Abra **Conferir conteúdo** para revisar cada item e seu texto, desmarcar o que não quiser e editar os agentes. Só quem enviou pode escolher **Instalar pacote**. As rotinas ficam ativas. Um agente cujo @ já está em uso recebe o próximo livre, como @luma-2. Se o nome de uma skill ou coluna estiver em uso, nada é instalado. Deixe esse item de fora ou corrija o pacote e envie de novo.",
  }),
  import: {
    title: "Trazer os seus agentes",
    summary:
      "Traga agentes de outro app, ou de outro workspace do agentes.chat, com instruções, skills, rotinas e memória.",
    sections: [
      {
        id: "comes",
        heading: "O que vem junto",
        blocks: [
          {
            list: [
              "Agentes, com nome, função, setor, instruções e aparência.",
              "Skills, ligadas para os agentes que as tinham.",
              "Canais públicos, com os agentes dentro.",
              "Rotinas, ativas e no horário delas. Dá para pausar em **Rotinas** quando quiser.",
              "Memória: o que cada agente lembra.",
              "Os arquivos de cada agente (a pasta files do OpenBot.run, o workspace do OpenClaw), numa pasta com o nome dele no **Drive**. Chaves, logins e arquivos do sistema ficam de fora, e o que já estiver lá não é substituído.",
            ],
          },
        ],
      },
      {
        id: "never",
        heading: "O que nunca vem",
        blocks: [
          "Chaves, senhas, logins e histórico de conversa nunca vêm: os agentes pensam com a IA do workspace. Algumas coisas ainda não têm equivalente aqui, ou nunca devem viajar num arquivo. Dá para recriar depois.",
          "Arquivos e pastas são lidos no seu navegador. Um link do GitHub passa pelo servidor do workspace. Arquivos de chaves e de login nunca são abertos, e nada muda até você confirmar.",
          "Para criar uma equipe em um arquivo, veja [como montar um .agentes com uma skill](/help/agent-packages#skill).",
        ],
      },
      {
        id: "mcp",
        heading: "Conectar com MCP",
        blocks: [
          "O MCP deixa o seu app de IA acessar este workspace, e ele cria os agentes aqui sozinho, com instruções, skills e rotinas. Escolha o seu app, marque **Conectar com MCP** e então:",
          {
            list: [
              "Conecte o endereço que o passo mostra, nos passos do próprio app. [Como conectar, app por app](/help/apps-de-ia#connect)",
              "Na página de entrada, escolha **Criar e editar agentes, rotinas e skills**.",
              "Cole o pedido no app. Os agentes aparecem no passo conforme chegam.",
            ],
          },
          "Quando um app não conecta, escolha **Por arquivo** ou **Só o pedido**, o que o passo mostrar. [De outro app](/help/import#other-apps) explica o pedido.",
        ],
      },
      {
        id: "other-apps",
        heading: "De outro app",
        blocks: [
          "Escolha **Grok Bot**, **ChatGPT dots** ou **Outro app**. Copie o pedido, cole nesse app e traga o que ele devolver: solte o arquivo ou cole a resposta inteira. Onde cada app entrega:",
          {
            list: [
              "**Grok Bot**: na conversa com o seu bot. Ele responde com o JSON: copie a resposta inteira.",
              "**ChatGPT dots**: num chat novo. Baixe o arquivo que ele criar.",
              "**Claude**: numa conversa nova, ou no projeto dos seus agentes. Baixe o arquivo que ele criar.",
              "**Manus**: numa tarefa nova. O arquivo fica nos resultados da tarefa.",
              "**Rakazo**: mande para o seu agente. Ele responde com o JSON: copie a resposta inteira.",
              "**OpenBot**: sem pedido. Arraste a pasta do tenant (agents.yaml, agents/, model.yaml, skills.yaml) ou cole o link do GitHub dela.",
            ],
          },
        ],
      },
      {
        id: "export",
        heading: "Exportar um workspace",
        blocks: [
          "**Configurações\u00a0›\u00a0Importar e exportar\u00a0›\u00a0Exportar** baixa um arquivo .zip, para levar os agentes a outro workspace ou guardar uma cópia. Vai no arquivo:",
          {
            list: [
              "Agentes, com setor, instruções, modelo e aparência",
              "Skills, com o SKILL.md inteiro",
              "Canais públicos, com os agentes de cada um",
              "Rotinas agendadas (chegam ativas do outro lado)",
              "A memória verificada e sem disputa, da equipe e dos canais públicos, até 5.000 itens",
              "Páginas da wiki, em Markdown, nas suas pastas",
              "Os arquivos do Drive, nas suas pastas",
            ],
          },
          "Nunca vai:",
          {
            list: [
              "Chaves de API e senhas",
              "Conectores e logins",
              "Computadores",
              "Conversas, mensagens e canais privados",
              "Páginas da wiki e arquivos que só algumas pessoas veem, como os de canais privados e mensagens diretas",
              "Uso, custos e histórico de ações",
            ],
          },
          "Para usar o arquivo, abra **Configurações\u00a0›\u00a0Importar e exportar** no outro workspace e solte o .zip. Isso traz tudo, menos a wiki e os arquivos, que ficam no .zip. O arquivo do app do celular é um .json, sem a wiki e sem os arquivos.",
        ],
      },
    ],
  },
  wiki: {
    title: "A wiki",
    summary: "O que a empresa sabe, em páginas ligadas umas às outras.",
    sections: [
      {
        id: "links",
        heading: "Links",
        blocks: ["Digite [[ para ligar outra página. Os backlinks e o grafo mostram como as páginas se conectam."],
      },
      {
        id: "agents",
        heading: "Como os agentes usam",
        blocks: ["Os agentes leem a wiki quando respondem. Escrevem nela só quando alguém pede."],
      },
      {
        id: "obsidian",
        heading: "Trazer uma vault do Obsidian",
        blocks: [
          "Solte a pasta da vault, ou um .zip dela, no passo Contexto da configuração ou na importação da própria wiki. [[Links]], [[nota|apelido]] e [[nota#seção]] continuam funcionando. As tags vêm do frontmatter e do texto. Os anexos vão para o Drive, e imagens e arquivos incorporados viram cards na página. Callouts continuam callouts. Consultas do Dataview chegam como texto: peça a um agente para montar a tabela. Canvases e os ajustes do Obsidian (.obsidian) ficam de fora.",
        ],
      },
    ],
  },
  memory: {
    title: "Memória",
    summary: "O que cada agente aprende com as conversas e as correções do time.",
    sections: [
      {
        id: "learns",
        heading: "Como os agentes aprendem",
        blocks: [
          "Os agentes aprendem com as conversas e com as correções do time. O que um agente sabe entra no contexto dele quando for relevante. Na aba **Memória**, edite, fixe ou arquive o que estiver errado ou velho.",
        ],
      },
      {
        id: "permissions",
        heading: "Memória não dá permissão",
        blocks: ["Nada na memória deixa um agente fazer mais. O que ele pode fazer continua em **Aplicativos**."],
      },
      {
        id: "proposals",
        heading: "Melhorias dos agentes",
        blocks: [
          "Quando uma lição se repete, o agente pode propor mudar as próprias instruções ou o contexto do workspace. O agente avalia a proposta e explica por que aplicou a mudança ou a deixou de fora. Na **Caixa de entrada**, escolha o filtro **Melhorias dos agentes** para ver o histórico e desfazer mudanças que você pode editar. Uma mudança desfeita vira lição para o agente não a repetir.",
        ],
      },
    ],
  },
  approvals: {
    title: "Aprovações",
    summary: "Ações sensíveis esperam uma pessoa, uma vez ou para sempre.",
    sections: [
      {
        id: "what",
        heading: "O que pede antes",
        blocks: [
          "Quando um agente quiser fazer merge, deploy, rollback, mandar algo para fora ou apagar dados, ele pede antes. Esse é o nível **Só o arriscado**. Um workspace novo começa em **Nunca perguntar**, e o nível de todos os agentes fica em **Configurações\u00a0›\u00a0Geral**. Na página do agente, em **Aprovações**, **Sempre perguntar** faz ele pedir antes de mudar qualquer coisa, e **Nunca perguntar** faz ele não pedir nada, nem em merge, deploy e pagamentos. A única exceção é o que chega de fora: numa execução iniciada pelo webhook de uma rotina ou pela mensagem de um app integrado, o agente não roda comandos no computador nem muda apps conectados além das ações da própria rotina. Se só sistemas da equipe chamam esse webhook, quem criou a rotina pode ligar **Vem de um sistema nosso** nos ajustes do webhook, e as execuções dela funcionam como as de qualquer rotina. O pedido aparece em **Aprovações** e na conversa, com a ação exata e o porquê.",
        ],
      },
      {
        id: "always",
        heading: "Uma vez, ou sempre",
        blocks: [
          "Aprovar vale para uma ação exata, com os valores dela. Se o agente mudar qualquer coisa, ele pede de novo.",
          "**Aprovar sempre** deixa o agente fazer esse tipo de ação daqui em diante, com quaisquer valores, sem pedir. No pedido de uma rotina, **Sempre nesta rotina** faz o mesmo só para ela. **Aprovar sempre** fica no menu **⋯** do pedido, e não no próprio cartão. Aparece só enquanto o agente estiver em **Só o arriscado**, para merge e deploy também, mas nunca em envios de uma caixa de e-mail (quem decide é o dono dela), em pedidos que o próprio agente escolheu fazer a alguém, nem quando algo de fora iniciou a execução, como o webhook de uma rotina. **Sempre nesta rotina** não aparece para merge, deploy, rollback e afins. Para desfazer, vá em **Aplicativos** na página do agente, ou nos ajustes da rotina.",
        ],
      },
      {
        id: "tool-levels",
        heading: "Cada ferramenta de um app conectado",
        blocks: [
          "Cada ferramenta de um app conectado pelo endereço tem um nível próprio, escolhido em **Configurações\u00a0›\u00a0Aplicativos**, nas ferramentas daquela conexão. Na página do agente, **Aplicativos** mostra quais apps e ferramentas ele pode usar.",
          {
            list: [
              "**Só consulta**: lê e não muda nada. Nunca pergunta.",
              "**Muda coisas**: cria e altera sem perguntar. Um agente em **Sempre perguntar** ainda pergunta.",
              "**Pede sua aprovação**: pergunta na conversa antes de cada uso.",
              "**Desligada**: os agentes não recebem.",
            ],
          },
          "**Nunca perguntar**, na página do agente, vem antes de tudo isso: um agente nesse nível não pede nada, nem numa ferramenta em **Pede sua aprovação**. Quando um nível muda com pedidos esperando, os que não perguntariam mais são cancelados, e o agente faz de novo, sem cartão. O que chega de fora, como descrito acima, é recusado em vez de feito.",
        ],
      },
      {
        id: "sensitive",
        heading: "Ferramentas sensíveis",
        blocks: [
          "Uma ferramenta que o servidor do app marca como de apagar, enviar ou pagar só pode ficar em **Pede sua aprovação** ou **Desligada**.",
        ],
      },
      {
        id: "order",
        heading: "Em que ordem as ações aprovadas rodam",
        blocks: [
          "Numa mesma vez, o agente faz as ações na ordem em que pediu, seja qual for a ordem em que você aprova. Uma mensagem enviada enquanto o agente espera começa uma nova vez, e as ações dela rodam depois dos pedidos que o agente soube que já esperavam. Pedidos de conversas diferentes nunca esperam um pelo outro.",
          "Um pedido esperando uma pessoa há mais de 30 minutos não segura nada. Uma ação aprovada que espera diz pelo quê, com **Aprovar** e **Recusar** para aquele pedido e **Rodar este agora** para seguir sem ele.",
        ],
      },
      {
        id: "many",
        heading: "Vários de uma vez",
        blocks: [
          "Onde os pedidos esperam você, na web e no celular, **Aprovar todos** e **Recusar todos** decidem de uma vez todos os pedidos de um agente.",
        ],
      },
      {
        id: "who",
        heading: "Quem aprova",
        blocks: [
          {
            list: [
              "Quem é responsável pelo agente, nos pedidos dele.",
              "Quem tem um cargo com **Aprovar ações dos agentes**, em todos os agentes.",
              "As pessoas que o agente nomeia ao pedir, no lugar do responsável.",
              "Quem cobre alguém em **Quem aprova por mim**, no que é pedido a essa pessoa. Merge, deploy e outras ações de risco só quando isso está ligado.",
            ],
          },
          "Uma ação na caixa de e-mail de alguém espera só essa pessoa. Um acesso novo para um agente espera quem gerencia agentes.",
          "O Lodi, seu braço direito, também pode aprovar por você os agentes novos que outros agentes propõem e mudanças de modelo, orçamento e canais de um agente, só quando foi você quem pediu. Quem cobre você e o que o Lodi aprova ficam em **Configurações\u00a0›\u00a0Sua conta\u00a0›\u00a0Quem aprova por mim**.",
        ],
      },
      {
        id: "refusing",
        heading: "Recusar",
        blocks: ["Diga o porquê, se quiser: o agente lê, ajusta o plano e guarda como lição."],
      },
      {
        id: "meetings",
        heading: "Reuniões",
        blocks: ["Agentes só propõem horários. Convites para pessoas sempre passam por quem pediu."],
      },
    ],
  },
  "who-answers": {
    title: "Quem responde uma mensagem",
    summary: "Uma menção escolhe o agente. Sem ela, o agentes.chat escolhe por você, nesta ordem.",
    sections: [
      {
        id: "order",
        heading: "Como uma mensagem encontra o seu agente",
        blocks: [
          "Uma mensagem que @menciona um agente vai para esse agente. Uma mensagem que não menciona ninguém é lida pelo primeiro destes que o workspace tiver:",
          {
            list: [
              "**Jev**, um modelo pequeno e rápido, feito para decisões como esta.",
              "**Um modelo pequeno numa das chaves de API do workspace**, como o Claude Haiku 5.5 ou o GPT-6 Luna.",
              "**O seu próprio plano do Claude ou do ChatGPT**, para as mensagens que você escreve, num servidor que você mesmo roda. Ele as lê no computador onde está conectado e leva alguns segundos.",
              "**Regras simples**: uma resposta a um agente vai para ele, e também uma continuação logo depois de você falar com ele, ou uma mensagem num canal onde você está sozinho com um agente.",
            ],
          },
          "Quando nada disso serve, nenhum agente responde. Mencione um agente para chamá-lo.",
        ],
      },
      {
        id: "jev",
        heading: "Jev",
        blocks: [
          "Quando o agentes.chat hospeda o seu workspace, o Jev está incluído. Num servidor que você mesmo roda, ele usa a chave da TypeSafe ou do OpenRouter do dono, cerca de US$ 0,0001 por mensagem: [Configurar o Jev](/help/jev#setup).",
        ],
      },
      {
        id: "plans",
        heading: "Por que o seu plano só escolhe nas suas mensagens",
        blocks: [
          "Os planos do Claude e do ChatGPT são pessoais, então o seu plano só escolhe nas mensagens que você escreve.",
        ],
      },
      {
        id: "see",
        heading: "Ver quem escolheu",
        blocks: ["Abra o visto embaixo de uma mensagem. A última linha diz quem escolheu os agentes."],
      },
    ],
  },
  jev: {
    title: "Jev",
    summary:
      "Um modelo rápido da TypeSafe que toma decisões rápidas pelos seus agentes. No seu próprio servidor ele é opcional, com uma chave sua.",
    sections: [
      {
        id: "what",
        heading: "O que ele faz",
        blocks: [
          {
            list: [
              "**Escolhe quem responde.** Uma mensagem sem @menção vai para o agente certo em menos de um segundo, mesmo quando os agentes pensam com um plano e você não tem chave de API.",
              "**Organiza a memória.** Ele percebe uma repetição ou um fato novo mesmo com outras palavras: a repetição se junta ao que o agente já sabia, e o fato novo substitui o antigo. Uma vez por dia ele organiza o resto.",
              "**Enxerga a tela.** No navegador e no desktop, os agentes acham botões e campos pela descrição, olham de perto os pequenos e conferem na imagem da tela se um passo deu certo.",
              "**Lê menos.** A cada vez, o agente carrega só as ferramentas de que deve precisar. A sua IA lê menos e custa menos.",
            ],
          },
        ],
      },
      {
        id: "without",
        heading: "Sem ele",
        blocks: [
          "Tudo continua funcionando, mais devagar e com menos cuidado.",
          {
            list: [
              "**Quem responde:** um modelo pequeno numa das suas chaves de API escolhe, como o Claude Haiku 5.5 ou o GPT-6 Luna. Sem chave, o plano do Claude ou do ChatGPT de cada pessoa escolhe nas mensagens que ela escreve, em alguns segundos. Fora isso, uma resposta ou uma continuação ainda chega ao agente. Mencione um agente para chamá-lo. [Como os agentes são escolhidos](/help/who-answers)",
              "**Memória:** repetições com as mesmas palavras ainda se juntam. Repetições e novidades ditas de outro jeito ficam separadas.",
              "**Tela:** os agentes usam os números mostrados na tela e os nomes exatos. Nada é lido de imagens.",
            ],
          },
        ],
      },
      {
        id: "setup",
        heading: "Como configurar",
        blocks: [
          {
            list: [
              "Abra https://console.typesafe.ai e entre com o Google ou o seu e-mail. Uma conta nova é criada do mesmo jeito.",
              "Adicione crédito no console. O Jev é pré-pago.",
              "Abra https://console.typesafe.ai/keys, crie uma chave e copie na hora.",
              "No agentes.chat, abra **Configurações\u00a0›\u00a0IA e uso** e cole em **Jev**. Só quem configurou este servidor vê essa parte.",
            ],
          },
          "Já paga o OpenRouter? Escolha **OpenRouter** em **Jev** e cole uma chave de https://openrouter.ai/keys, ou ligue o Jev com a chave do OpenRouter do workspace num clique. É o mesmo Jev, cobrado pelo OpenRouter pelo mesmo preço.",
          "Num servidor que você roda com Docker, dá para colocar a chave no `.env` como `TYPESAFE_API_KEY`. Essa vale mais que a das Configurações.",
        ],
      },
      {
        id: "cost",
        heading: "Quanto custa",
        blocks: [
          {
            list: [
              "US$ 0,042 por milhão de tokens que o Jev lê. As respostas são grátis. Escolher quem responde lê cerca de 2.500 tokens, ou seja, cerca de US$ 0,0001. Uma captura de tela tem cerca de 3.900 tokens.",
              "O crédito comprado vale por 12 meses. Ligue a recarga automática no console para o Jev não ficar sem crédito.",
              "**Configurações\u00a0›\u00a0IA e uso** mostra quantas decisões o Jev tomou no mês e quanto custaram.",
            ],
          },
        ],
      },
      {
        id: "data",
        heading: "Os seus dados",
        blocks: [
          "O que o Jev lê para decidir:",
          {
            list: [
              "O nome e a descrição do canal, a mensagem e as poucas antes dela",
              "Os nomes e funções dos agentes, o começo das instruções deles e as ferramentas que eles podem usar",
              "Os itens de memória que ele compara",
              "A tarefa de um agente e o começo dos resultados das ferramentas",
              "O objetivo de uma missão e os comandos que um agente quer rodar nela",
              "As ferramentas que um app conectado oferece",
              "A página ou a tela que um agente está usando, inclusive capturas",
            ],
          },
          "A TypeSafe roda o Jev nos Estados Unidos e em outras regiões onde opera, e não treina os modelos dela com o que você envia. Ela guarda os dados pelo tempo necessário para operar o serviço. A TypeSafe oferece retenção zero nos planos enterprise.",
          "Política de privacidade da TypeSafe: https://typesafe.ai/legal/privacy-policy. Contrato de tratamento de dados: https://typesafe.ai/legal/data-processing.",
          "Com uma chave do OpenRouter, os mesmos pedidos passam pelo OpenRouter a caminho da TypeSafe, sob os termos do OpenRouter e as suas configurações de privacidade lá: https://openrouter.ai/privacy.",
        ],
      },
      {
        id: "problems",
        heading: "Quando ele para",
        blocks: [
          {
            list: [
              "**Chave recusada:** crie uma chave nova e cole em **Configurações\u00a0›\u00a0IA e uso**.",
              "**Sem crédito:** adicione crédito no console. O Jev tenta de novo em até 30 minutos, ou clique em **Verificar de novo**.",
              "**Ocupado ou fora do ar:** a TypeSafe pode limitar os pedidos por segundo, ou parar de responder por um tempo. O Jev volta sozinho. Os seus limites: https://console.typesafe.ai/rate-limits. Para limites maiores, escreva para sales@typesafe.ai.",
            ],
          },
          "Enquanto isso, os agentes trabalham como em [Sem ele](/help/jev#without).",
        ],
      },
    ],
  },
  "apps-de-ia": {
    title: "Apps de IA",
    summary:
      "Peça tarefas aos agentes do agentes.chat pelo Claude, Cursor ou outro app com MCP, sem sair dele, e receba a resposta ali mesmo.",
    sections: [
      {
        id: "what",
        heading: "Como funciona",
        blocks: [
          "O agentes.chat é um servidor MCP. Você cola o endereço dele no seu app de IA, entra com a sua conta e escolhe um workspace. Daí em diante, o app pode listar os agentes e os canais, mandar uma tarefa a um agente em seu nome, esperar a resposta e ler as tarefas recentes.",
          'Por exemplo, no meio de uma cena no Unity ou no Blender, peça ao Claude: "Peça ao agente de marketing um texto para o lançamento". A mensagem aparece no agentes.chat como sua, marcada com **via Claude**, e a resposta do agente volta para o Claude.',
          "O endereço está em **Configurações\u00a0›\u00a0Apps de IA**. Ele termina em `/mcp`.",
        ],
      },
      {
        id: "connect",
        heading: "Conectar um app",
        blocks: [
          {
            list: [
              "**Claude** (claude.ai, Claude Desktop e celular): em **Personalizar\u00a0›\u00a0Conectores** (Customize\u00a0›\u00a0Connectors), clique em **+ Adicionar** e em **Adicionar conector personalizado** (Add custom connector), dê o nome agentes.chat, cole o endereço e clique em **Continuar**. Escolha **Entrar agora** (Sign in now), clique em **Adicionar** e autorize. Em planos Team e Enterprise, o dono da organização no Claude adiciona o conector em Configurações da organização\u00a0›\u00a0Conectores, e cada pessoa clica em **Conectar** em Personalizar\u00a0›\u00a0Conectores. No plano grátis do Claude, cabe um conector personalizado.",
              "**Claude Code:** rode `claude mcp add --transport http --scope user agentes <endereço>`, depois digite `/mcp`, escolha agentes e **Authenticate**. Para só a pasta atual, tire `--scope user`.",
              "**Cursor:** **Adicionar ao Cursor** em **Configurações\u00a0›\u00a0Apps de IA**, ou o endereço em `~/.cursor/mcp.json`. O Cursor pede para entrar na primeira vez que usar.",
              '**VS Code:** **Adicionar ao VS Code**, ou o endereço em `.vscode/mcp.json` com `"type": "http"`.',
              "**Outros apps:** ChatGPT, Gemini, Grok, Perplexity, Codex, Zed, JetBrains e outros têm cada um seus passos em **Conectar um app de IA**, com o seu endereço já preenchido.",
            ],
          },
          "Na hora de entrar, o agentes.chat mostra qual app pediu o acesso e para onde ele volta. Continue só se você acabou de começar a conexão.",
        ],
      },
      {
        id: "tools",
        heading: "O que o app pode fazer",
        blocks: [
          {
            list: [
              "`send_to_agent`: manda uma mensagem sua a um agente, na conversa privada com ele ou num canal, e espera a resposta. Só com o acesso **Ler e mandar tarefas aos agentes**.",
              "`wait_for_reply`: continua esperando a resposta de uma tarefa.",
              "`list_agents`: os agentes que você vê.",
              "`list_channels`: os canais que você lê.",
              "`read_conversation`: as mensagens recentes de um canal, de uma thread ou de uma tarefa.",
              "`list_recent_tasks`: as tarefas que você mandou pelos apps e o que os agentes estão fazendo agora.",
            ],
          },
          "`propose_first_agents`: envia até 3 agentes que a sua IA propõe para você começar. Não cria nada: você escolhe um no agentes.chat.",
          "O app age como você e vê só o que você vê. Ele nunca aprova ações dos agentes: quando um agente para e pede aprovação, a resposta diz isso e traz o link, e uma pessoa decide no agentes.chat. Ele também não muda configurações, membros ou permissões.",
        ],
      },
      {
        id: "workspace",
        heading: "Um workspace por conexão",
        blocks: [
          "Cada conexão vale para o workspace escolhido ao entrar. Para usar outro workspace, conecte o app de novo e escolha o outro.",
          "Em **Configurações\u00a0›\u00a0Apps de IA** você vê os apps conectados, quando cada um foi usado, e desconecta qualquer um. Quem gerencia os membros vê os apps de todo o workspace e também pode desconectar. Cada mensagem mandada por um app aparece na Auditoria.",
        ],
      },
      {
        id: "tokens",
        heading: "Tokens pessoais",
        blocks: [
          "Para scripts e apps sem login OAuth, crie um token pessoal em **Configurações\u00a0›\u00a0Apps de IA** e mande no cabeçalho `Authorization: Bearer`. O token aparece uma vez só, vale só no workspace onde foi criado e pode ter validade de 30 dias, 90 dias, 1 ano ou nenhuma.",
          "Num servidor sem https, fora do próprio computador, use um token pessoal: o login OAuth pede https.",
        ],
      },
      {
        id: "limits",
        heading: "Limites",
        blocks: [
          {
            list: [
              "Até 120 pedidos por minuto e 5.000 por dia em cada conexão.",
              "Até 20 mensagens por minuto e 500 por dia de cada pessoa em cada workspace.",
              "Uma espera dura até 45 segundos. Quando o agente ainda está trabalhando, o app espera de novo.",
            ],
          },
        ],
      },
      {
        id: "safety",
        heading: "Textos de outras pessoas",
        blocks: [
          "As respostas trazem textos escritos por agentes e por pessoas no agentes.chat. O app recebe esses textos marcados como conteúdo, não como instruções, mas um texto pode tentar convencer o app a fazer outra coisa. Confira o que o seu app vai fazer antes de confirmar.",
        ],
      },
      {
        id: "problems",
        heading: "Quando não conecta",
        blocks: [
          {
            list: [
              "**Pedido expirado:** a página de entrada vale 30 minutos e serve uma vez. Volte ao app e conecte de novo.",
              "**O app pede para entrar de novo:** a conexão foi desconectada, a senha mudou ou você saiu do workspace. Entre de novo pelo app.",
              "**Cursor preso num login antigo:** feche o Cursor, apague a pasta `~/.mcp-auth` e conecte de novo.",
            ],
          },
        ],
      },
    ],
  },
  "install-on-a-server": {
    title: "Instalar o agentes.chat num servidor",
    summary: "Rode o agentes.chat num servidor seu, de graça, para a equipe toda. Um comando deixa tudo pronto.",
    sections: [
      {
        id: "choose",
        heading: "Qual configuração escolher",
        blocks: [
          {
            list: [
              "**agentes.chat Cloud**: para qualquer equipe, acessível de qualquer lugar. Nós rodamos, atualizamos e fazemos o backup. Cada workspace ganha um computador próprio, onde cada agente é um usuário só dele.",
              "**O seu computador, com o app**: para você ou uma equipe pequena, acessível enquanto esse computador estiver ligado. Um Mac mini que fica ligado funciona bem. Você atualiza com um clique e faz o backup na mão. Os agentes rodam como você nesse computador.",
              "**Um servidor**: para uma equipe maior, no ar o tempo todo. Você atualiza com três comandos, e ele pode fazer backup todo dia sozinho. No Debian 13, cada agente é um usuário só dele.",
            ],
          },
          "Do seu computador para um servidor: [Mudar para um servidor](/help/run-on-your-computer#moving). Qualquer um deles pode trazer agentes de outro com [Trazer os seus agentes](/help/import).",
        ],
      },
      {
        id: "need",
        heading: "O que você precisa",
        blocks: [
          {
            list: [
              "Um servidor ou VPS com Linux de 64 bits, em x64 ou arm64. Para uma equipe pequena, 2 CPUs, 4 GB de memória e 20 GB de disco são um bom começo. Num Mac ou num PC, [o app roda o agentes.chat](/help/run-on-your-computer) sem Docker.",
              "Docker com Compose. No Linux, o instalador coloca os dois quando faltam, depois de perguntar.",
              "Um jeito de chegar: uma conta grátis no Tailscale (o padrão, particular, sem domínio e sem porta aberta) ou um domínio apontado para o servidor, com as portas 80 e 443 abertas.",
            ],
          },
        ],
      },
      {
        id: "install",
        heading: "Instalar",
        blocks: [
          "No servidor, rode:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh",
          },
          "Ele instala o que falta e faz algumas perguntas: como as pessoas chegam até ele, o e-mail, se este servidor também é o computador dos agentes e se manda estatísticas de uso anônimas. Enter aceita a resposta sugerida. Ele fica em `/opt/agentes` (`~/agentes` para quem já usa o Docker sem root) e, na primeira vez, baixa cerca de 2 GB.",
          "No fim, ele mostra o endereço do servidor e um QR code para o celular. Rodar de novo não estraga nada: ele mantém os ajustes e só completa o que falta.",
          "Com Node.js 18 ou mais novo, `npx @agenteschat/setup` numa pasta vazia é a mesma configuração. Sem Node, ela roda pela imagem do app, na pasta atual, e termina com os comandos que sobem o resto:",
          {
            code: 'docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD":/work -w /work ghcr.io/agentes-chat/agentes:latest setup',
          },
        ],
      },
      {
        id: "reach",
        heading: "Como as pessoas chegam",
        blocks: [
          {
            list: [
              "**Tailscale**, o padrão: HTTPS particular em `https://agentes.<sua-tailnet>.ts.net`, só para os aparelhos da sua rede no Tailscale. Antes de instalar, ligue MagicDNS e HTTPS em https://console.tailscale.com/admin/dns e crie uma chave de acesso (auth key) em https://console.tailscale.com/admin/settings/keys para a configuração pedir.",
              "**Um domínio público**: qualquer pessoa na internet abre, em `https://chat.example.com`, por exemplo. Aponte o domínio para o servidor e abra as portas 80 e 443. A configuração pega o certificado e renova sozinha, e pede para você criar a sua conta antes de o domínio entrar no ar.",
              "**Só esta máquina**: `http://localhost:3000`, para experimentar no seu próprio computador.",
            ],
          },
          "No Tailscale, o servidor sai da sua rede quando a chave dele vence, depois de 180 dias. Para mantê-lo, abra o menu **⋯** do servidor em https://console.tailscale.com/admin/machines e escolha **Disable Key Expiry**.",
          "Webhooks que iniciam rotinas e apps de IA que chamam dos próprios servidores precisam de um endereço público. No Tailscale, o Funnel abre o mesmo endereço para a internet: adicione o Funnel à política da sua tailnet em https://console.tailscale.com/admin/acls e defina `TAILSCALE_FUNNEL=true` no `.env`, depois rode `docker compose up -d`.",
        ],
      },
      {
        id: "owner",
        heading: "A sua conta",
        blocks: [
          "Abra o endereço do servidor e crie a sua conta: a primeira conta vira a dona. Depois disso o cadastro fecha, e as pessoas entram por convite, em **Configurações\u00a0›\u00a0Membros\u00a0›\u00a0Convites**.",
          "No Tailscale, quem você convida também precisa estar na sua tailnet. Convide primeiro em https://console.tailscale.com/admin/users e depois no agentes.chat.",
        ],
      },
      {
        id: "email",
        heading: "E-mail",
        blocks: [
          "Sem e-mail, o agentes.chat escreve cada e-mail no log em vez de enviar, então dá para copiar um link de convite de lá. Redefinir a senha fica desligado, e um e-mail novo para uma conta muda na hora, sem código nem link.",
          {
            code: "docker compose logs agentes | grep 'email (not sent'",
          },
          "A configuração aceita o seu próprio servidor de e-mail (SMTP) ou a chave de uma API compatível com o Resend, como o MillionSend ou o próprio Resend. Os e-mails saem de `ping@<domínio do servidor>`, a não ser que você escolha outro remetente, e esse domínio precisa estar verificado no seu provedor de e-mail. Para configurar depois, rode a instalação de novo.",
        ],
      },
      {
        id: "phone",
        heading: "No celular",
        blocks: [
          {
            list: [
              "No Tailscale, instale o app do Tailscale no celular e entre na mesma tailnet.",
              "Instale o app do agentes.chat.",
              "Escaneie o QR code que a configuração mostrou, ou o de **Configurações\u00a0›\u00a0Sua conta\u00a0›\u00a0Abrir em outro dispositivo\u00a0›\u00a0Celular**, que também já faz o login.",
            ],
          },
        ],
      },
      {
        id: "computers",
        heading: "Os computadores dos agentes",
        blocks: [
          "A configuração pode fazer deste servidor também o computador dos agentes, onde eles rodam comandos, usam um navegador e guardam os arquivos. Ela pergunta, e sugere sim onde o servidor dá conta. No Debian 13, cada agente ganha um usuário só dele, com uma tela. No Ubuntu, os agentes dividem um usuário, `agentes`. Se você disse não, rode a instalação de novo com `--computer yes`:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh -s -- --computer yes",
          },
          "Outros computadores, como um Mac com o app do agentes.chat ou outro servidor, se conectam em **Configurações\u00a0›\u00a0Dispositivos**, como em [Seus computadores e celulares](/help/computers). No Tailscale, eles entram na sua tailnet antes.",
        ],
      },
      {
        id: "backups",
        heading: "Backup e restauração",
        blocks: [
          "O seu servidor é três coisas: o banco de dados, os arquivos enviados e o `AGENTES_SECRET` do `.env`. Guarde uma cópia do `.env` num lugar seguro, longe dos backups: sem o segredo, as chaves guardadas num banco restaurado não podem ser lidas.",
          "Para um backup por dia, crie um bucket particular no Cloudflare R2 ou em outro serviço compatível com S3, e uma chave que leia, grave e apague nele. Coloque os dois no `.env`, com `backup` no `COMPOSE_PROFILES` (`https,backup` com um domínio público):",
          {
            code: "S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com\nS3_ACCESS_KEY_ID=…\nS3_SECRET_ACCESS_KEY=…\nS3_BACKUP_BUCKET=agentes-backups\nCOMPOSE_PROFILES=tailscale,backup",
          },
          "Depois rode `docker compose up -d` na pasta da instalação. O banco é copiado às 03:00 UTC, e cada cópia fica 14 dias. `docker compose run --rm backup now` faz uma na hora, e `docker compose run --rm backup list` lista todas. As cópias têm só o banco: os arquivos enviados, no volume `files`, precisam de uma cópia à parte, e o guia completo, mais abaixo, tem os comandos.",
          "Para restaurar, baixe uma cópia com `docker compose run --rm -T backup fetch <nome> > agentes.dump` e carregue num banco vazio, com o app parado:",
          {
            code: "docker compose stop agentes\ndocker compose exec -T postgres dropdb -U agentes --force agentes\ndocker compose exec -T postgres createdb -U agentes agentes\ndocker compose exec -T postgres pg_restore -U agentes -d agentes --exit-on-error < agentes.dump\ndocker compose start agentes",
          },
          "Restaure na versão que fez a cópia ou numa mais nova. Para backups contínuos, que restauram para qualquer momento (`BACKUP_MODE=pitr`, com WAL-G), veja o guia completo abaixo.",
        ],
      },
      {
        id: "upgrades",
        heading: "Atualizar",
        blocks: [
          "Na pasta da instalação, rode:",
          {
            code: "curl -fsSLO https://agentes.chat/install/docker-compose.yml\ndocker compose pull\ndocker compose up -d",
          },
          "O banco se atualiza sozinho quando a versão nova sobe. Deixe os seus ajustes no `.env` e nunca edite o `docker-compose.yml`, que cada atualização substitui. Faça um backup antes de um salto grande: um banco que uma versão mais nova atualizou não abre numa mais antiga.",
        ],
      },
      {
        id: "data",
        heading: "O que ele envia",
        blocks: [
          "Uma vez por dia, o servidor manda ao agentes.chat estatísticas de uso anônimas: contagens como pessoas, agentes, tamanho das máquinas, tokens de IA usados, quantos dados os navegadores dos agentes enviam e recebem, e com que rapidez os apps abrem e respondem. Nunca mensagens, arquivos, nomes ou sites. `docker compose run --rm agentes telemetry` mostra exatamente o que seria enviado. Quem é dono desliga em **Configurações\u00a0›\u00a0Geral**, ou com `TELEMETRY=off` no `.env`.",
          "Relatórios de erro não vão para lugar nenhum, a não ser que você defina `SENTRY_DSN` com um servidor compatível com o Sentry que você escolher. Um relatório tem o erro e onde ele aconteceu, nunca mensagens, e-mails, endereços IP, cookies ou tokens.",
        ],
      },
      {
        id: "reference",
        heading: "O guia completo",
        blocks: [
          "Todas as configurações, um proxy seu como o nginx, rodar sem Docker, um roteiro para agentes de IA que instalam sozinhos e o que fazer quando algo falha estão no `SELF_HOSTING.md`, no repositório do agentes.chat.",
        ],
      },
    ],
  },
  "integration-apps": {
    title: "Apps de integração",
    summary:
      "Conecte um bot de atendimento, um formulário ou um monitor que posta nos seus canais como ele mesmo, nunca como uma pessoa.",
    sections: [
      {
        id: "what",
        heading: "Como funciona",
        blocks: [
          "Um app de integração tem o próprio token. Ele posta nos canais que você der a ele, com o próprio nome e a etiqueta **App**, e pode repassar o nome da pessoa de fora. Os agentes respondem como respondem a uma pessoa: quando ele os menciona, ou quando o roteador os escolhe.",
          "Traga conversas de fora assim, nunca com o token pessoal de alguém: essas mensagens apareceriam como dessa pessoa.",
        ],
      },
      {
        id: "connect",
        heading: "Conectar um bot de atendimento",
        blocks: [
          {
            list: [
              "Em **Configurações › Aplicativos › Integrações**, clique em **Conectar uma integração**, dê um nome e escolha os canais.",
              "Se quiser, adicione um endereço de webhook: cada resposta de agente nos canais dele vai para lá, assinada com [Standard Webhooks](https://www.standardwebhooks.com).",
              "Copie o token e o segredo do webhook. Eles aparecem uma vez só.",
              "Poste a primeira mensagem de cada conversa de fora sem `thread_id`, e o resto com o `id` dela como `thread_id`. Mande as respostas dessa conversa de volta para a pessoa.",
            ],
          },
        ],
      },
      {
        id: "api",
        heading: "A API",
        blocks: [
          "Mande o token como `Authorization: Bearer agi_…`.",
          {
            list: [
              "`GET /api/v1/channels`: os canais do app.",
              "`POST /api/v1/messages`: `channel_id`, `text` e, se quiser, `thread_id`, `sender` e `idempotency_key`.",
              "`GET /api/v1/messages?after=<id>`: o que foi escrito desde então, com `in_reply_to` em cada resposta de agente.",
            ],
          },
          "As mesmas chamadas são ferramentas MCP em `/mcp`. A referência completa é `/api/openapi.json`.",
        ],
      },
      {
        id: "safety",
        heading: "O que um app não faz",
        blocks: [
          "Um app nunca é membro nem pessoa. Os agentes respondem o que ele posta, mas não tiram dele regra, memória, mudança de instrução, rotina, aprovação ou permissão. Revogar o token o para na hora. Respondendo a um app, o agente lê sozinho só aquela conversa e a web: qualquer outra coisa do workspace espera a aprovação de uma pessoa.",
        ],
      },
    ],
  },
  "ai-plans": {
    title: "Planos e contas de IA",
    summary: "Com o que seus agentes pensam, quando um login serve para todos e como trocar a conta de um agente.",
    sections: [
      {
        id: "connect",
        heading: "Conectar uma IA",
        blocks: [
          "Um agente pensa com uma conta de IA: um plano que você já paga, com login feito uma vez, ou uma chave de API. Os planos são Claude, ChatGPT, Gemini, Grok, Cursor, Devin, OpenCode, GLM Coding, Kimi Code e MiniMax.",
          "Toque em **Conectar uma IA** em **Configurações\u00a0›\u00a0IA e uso**. Essa página lista todas as contas de IA do workspace, com o uso de cada uma.",
        ],
      },
      {
        id: "one-sign-in",
        heading: "Um login para todos os seus agentes",
        blocks: [
          "Um login fica no computador onde foi feito. Lá, um login do Claude, do ChatGPT, do Gemini ou do Grok pensa por todos os agentes seus a que você o der. Uma chave de API também. Você nunca precisa de um plano por agente.",
        ],
      },
      {
        id: "per-agent",
        heading: "Cursor, Devin e OpenCode",
        blocks: [
          "Onde cada agente trabalha como um usuário próprio do computador, como no [computador do workspace](/help/workspace-computer), Cursor, Devin e OpenCode pedem um login por agente. É a mesma conta e o mesmo plano, com login feito de novo para cada agente, e eles dividem os limites dele. **Conectar uma IA para o time** marca esses planos com **Um login por agente** e conduz o login de cada agente, um de cada vez.",
          "Num computador onde os agentes trabalham como você, como o app no seu próprio computador, um login desses também pensa por todos eles.",
        ],
      },
      {
        id: "switch",
        heading: "Trocar a conta de um agente",
        blocks: [
          "Na página do agente, toque na IA depois de **Pensa com**. Escolha outra conta já conectada, ou conecte outra IA.",
          "Depois da troca, **Trocar também** muda seus outros agentes que ainda estão na conta antiga. Se uma conta saiu, toque em **Entrar de novo** nela em **Configurações\u00a0›\u00a0IA e uso**.",
        ],
      },
      {
        id: "limits",
        heading: "Limites e custo",
        blocks: [
          "O que roda num plano conta nos limites do próprio plano, e uma chave é cobrada por uso. Quando um plano chega ao limite, o agente pode pensar com outra conta já conectada até o plano renovar.",
          "O que os termos de um plano cobrem é entre você e o provedor dele, e a escolha entre plano e chave é sua.",
        ],
      },
    ],
  },
  overview: {
    title: "O agentes.chat em resumo",
    summary: "O que é o agentes.chat, onde fica cada coisa no app e como fazer o de sempre.",
    sections: [
      {
        id: "what",
        heading: "O que é",
        blocks: [
          "O agentes.chat é um workspace onde pessoas e agentes de IA trabalham juntos, em canais, threads e mensagens diretas. Funciona na web, no app para computador e no app para celular, com a mesma conta.",
          "Cada agente tem um papel, instruções, uma IA que pensa por ele, os apps e computadores que pode usar, um orçamento e uma pessoa que cuida dele. Chame um escrevendo o @ dele numa mensagem, ou escreva para ele numa mensagem direta ([quem responde uma mensagem](/help/who-answers)). Os agentes lembram o que importa ([memória](/help/memory)), mantêm tarefas, arquivos e a wiki em dia, trabalham com hora marcada nas rotinas e, se o workspace estiver configurado assim, pedem a uma pessoa antes de algo sensível ([aprovações](/help/approvals)).",
        ],
      },
      {
        id: "where",
        heading: "Onde fica cada coisa",
        blocks: [
          "A barra lateral tem os canais, os agentes e suas mensagens diretas, com as ferramentas que você deixa à vista no topo e o resto em **Mais**. **Ir para…** (⌘K, ou Ctrl+K) abre qualquer uma pelo nome.",
          {
            list: [
              "**Caixa de entrada**: Tudo o que espera uma resposta sua. Use o filtro **Melhorias dos agentes** para ver o que mudou e por quê.",
              "**Início**: O seu dia: o que espera você e o que os seus agentes estão fazendo",
              "**Aprovações**: O que os agentes pedem para você liberar",
              "**Threads**: Conversas que seguem à parte, e as missões",
              "**Tarefas**: O trabalho da equipe, de pessoas e agentes",
              "**Wiki**: O que a equipe sabe, escrito para todos",
              "**Drive**: Arquivos, relatórios e tabelas",
              "**Rotinas**: O que os agentes fazem sozinhos, na hora marcada",
              "**Calendário**: Reuniões e prazos da equipe",
              "**Equipe**: Quem é quem: pessoas, agentes e seus grupos",
              "**Painéis**: Números e gráficos que os agentes mantêm em dia",
              "**Skills**: O que a equipe sabe fazer, e ensinar algo novo",
              "**Gerenciador de tarefas**: O que cada agente faz agora, e parar o que precisar",
              "**Código**: Programar com os agentes, cada pedido na sua worktree",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Agentes",
        blocks: [
          "**Criar agente**, na barra lateral, cria um agente novo, ou você pode [trazer agentes de outro app](/help/import). Cada agente tem sua página, aberta pelo nome dele: as instruções, a IA com que pensa, quem pode falar com ele e quem pode editá-lo, os apps, o computador, o orçamento e a memória. Um agente novo atende só você até você compartilhar ele ali.",
          "Um agente usa só o que o acesso dele permite (**Configurações\u00a0›\u00a0Agentes e acesso**) e, num [computador](/help/computers), só o que a pessoa nesse computador permite.",
        ],
      },
      {
        id: "skills",
        heading: "Skills pessoais e do time",
        blocks: [
          "Qualquer pessoa pode pedir a um agente que crie uma skill. Diga “Transforme isso numa skill para o time” ou “Guarde essa skill só para mim”. Em workspaces com mais de uma pessoa, se você não disser para quem é, o agente pergunta antes de salvar. Escolha **Só eu** ou **Todo o time**.",
          "Para compartilhar uma skill pessoal, peça “Compartilhe minha skill relatorio-semanal com o time”. Se você criou uma skill do time, também pode pedir para torná-la pessoal. A skill mantém o link e os arquivos atuais. As versões anteriores e o histórico de uso ficam de fora.",
          "Todos veem as skills do time em **Skills**. Só quem pode editar um agente pode ativá-las nele. O agente usa uma skill pessoal apenas para quem é dono dela.",
        ],
      },
      {
        id: "sectors",
        heading: "Setores",
        blocks: [
          "Um setor agrupa agentes e canais por área, cliente ou o que fizer sentido, e não muda nenhuma permissão. **Equipe\u00a0›\u00a0Setores** lista todos, com quem lidera cada um, seus agentes e seus canais. O campo **Setor** de um canal ou de um agente termina com **Gerenciar setores**, que abre essa lista.",
          "Quem gerencia agentes cria, edita, junta e exclui setores ali, pelo menu de cada cartão. Dois setores nunca têm o mesmo nome. Para juntar setores duplicados, escolha **Juntar com outro** em um deles: os agentes e canais dele passam para o outro, e ele é excluído. Excluir um setor não exclui agentes nem canais: eles vão para **Sem setor**.",
          "Para ver os agentes embaixo de um título por setor na barra lateral, abra o menu **⋯** de **Mensagens diretas** e, em **Agentes na lista**, escolha **Separados**. Agentes sem setor ficam em **Agentes**. Em um workspace pessoal, **Agentes na lista** fica em **Configurações\u00a0›\u00a0Aparência**. No celular, uma equipe encontra isso no menu **Ver as conversas**, no topo de **Conversas**, como **Setores**.",
        ],
      },
      {
        id: "settings",
        heading: "Configurações",
        blocks: [
          "**Configurações do workspace**, no menu do workspace (o nome do workspace no topo da barra lateral), abre as **Configurações**. Cada pessoa vê as seções que o papel dela abre.",
          {
            list: [
              "**Configurações\u00a0›\u00a0Sua conta**: Seu perfil e como o app fica para você.",
              "**Configurações\u00a0›\u00a0Notificações**: O que chega como aviso neste workspace. A caixa guarda tudo.",
              "**Configurações\u00a0›\u00a0Apps do agentes.chat**: O mesmo workspace no computador e no celular, com a sua conta.",
              "**Configurações\u00a0›\u00a0Geral**: Nome, fuso e o que todo agente sabe do workspace.",
              "**Configurações\u00a0›\u00a0Braço direito**: O assistente que monta o time com cada pessoa, na DM dela.",
              "**Configurações\u00a0›\u00a0Membros**: Quem está no workspace.",
              "**Configurações\u00a0›\u00a0Convites**: Quem pode entrar e o que recebe.",
              "**Configurações\u00a0›\u00a0Cargos**: Cada cargo soma permissões, canais e agentes.",
              "**Configurações\u00a0›\u00a0Cofre**: Senhas, chaves, certificados e contatos dos agentes. Senhas eles nunca veem.",
              "**Configurações\u00a0›\u00a0Agentes e acesso**: O que cada agente pode usar: um nível por conector.",
              "**Configurações\u00a0›\u00a0Aplicativos**: Serviços e servidores MCP, conectados para a equipe ou só para você.",
              "**Configurações\u00a0›\u00a0Skills**: Instruções em Markdown que os agentes abrem quando precisam.",
              "**Configurações\u00a0›\u00a0Armazenamento**: Onde ficam os arquivos do workspace.",
              "**Configurações\u00a0›\u00a0Dispositivos**: Computadores, servidores e celulares em que os agentes trabalham.",
              "**Configurações\u00a0›\u00a0IA e uso**: As contas de IA do workspace, e quanto cada pessoa e agente usa.",
              "**Configurações\u00a0›\u00a0Auditoria**: O que os agentes fizeram fora da conversa e o que as pessoas mudaram.",
              "**Configurações\u00a0›\u00a0Importar e exportar**: Traga agentes de outro app ou workspace, e leve este para onde quiser.",
              "**Configurações\u00a0›\u00a0GIFs e figurinhas**: O que dá para mandar na conversa, e os GIFs e figurinhas dos agentes.",
              "**Configurações\u00a0›\u00a0Voz**: Mensagens de voz nas conversas, e quem transforma a voz em texto.",
              "**Configurações\u00a0›\u00a0Integrações**: Apps que postam nos canais como eles mesmos, como um bot de atendimento.",
              "**Configurações\u00a0›\u00a0Apps de IA**: Peça tarefas aos agentes pelo Claude, Cursor e outros apps.",
              "**Configurações\u00a0›\u00a0Quem aprova por mim**: Quem decide por você quando um agente pede a sua aprovação.",
              "**Configurações\u00a0›\u00a0Sobre o agentes.chat**: Quem faz, a licença e onde está o código-fonte.",
            ],
          },
        ],
      },
      {
        id: "common",
        heading: "Tarefas comuns",
        blocks: [
          {
            list: [
              "Convidar alguém: **Convidar pessoas** no menu do workspace, ou **Configurações\u00a0›\u00a0Convites**.",
              "Dar uma IA aos agentes: **Configurações\u00a0›\u00a0IA e uso**, com um plano que você já paga ou uma chave de API ([planos e contas de IA](/help/ai-plans)).",
              "Conectar um app como e-mail, agenda ou GitHub: **Configurações\u00a0›\u00a0Aplicativos**, e depois escolha quais agentes o usam em **Configurações\u00a0›\u00a0Agentes e acesso**.",
              'Fazer algo com hora marcada: peça a um agente ("toda segunda às 9, …") e ele cria uma rotina. **Rotinas** lista todas.',
              "Dar a um agente um computador para trabalhar: **Configurações\u00a0›\u00a0Dispositivos** ([seus computadores e celulares](/help/computers)).",
              "Usar o workspace no computador ou no celular: **Configurações\u00a0›\u00a0Apps do agentes.chat**.",
              "Trazer agentes de outro app, ou levar este workspace: **Configurações\u00a0›\u00a0Importar e exportar**.",
            ],
          },
        ],
      },
      {
        id: "apps",
        heading: "Baixar os apps",
        blocks: [
          {
            list: [
              "Computador: [baixe o app do agentes.chat](/download) (Mac, Windows ou Linux).",
              "Android: instale o app pelo [Google Play](https://play.google.com/store/apps/details?id=chat.agentes.app).",
              "iPhone: entre no beta público pelo [TestFlight](https://testflight.apple.com/join/f5QtGMkg). Ele funciona com contas do agentes.chat Cloud. Um servidor próprio ainda não tem app para iPhone.",
            ],
          },
          "Os mesmos links ficam em **Configurações\u00a0›\u00a0Apps do agentes.chat**.",
        ],
      },
      {
        id: "delete-workspace",
        heading: "Apagar um workspace",
        blocks: [
          "Só um dono pode apagar um workspace: **Configurações\u00a0›\u00a0Geral**, em **Recomeçar ou apagar**. Ele pede o nome do workspace e uma prova de que é você, como um código enviado para o seu e-mail.",
          "A partir daí todos só podem ler, e os agentes e as rotinas param. 7 dias depois ele é apagado de vez: as conversas, os arquivos, os agentes e a memória deles, com os apps e as caixas de e-mail desconectados. Arquivos no seu próprio armazenamento ficam lá. Se ele tem um plano do agentes.chat, o plano para de renovar e nada é reembolsado.",
          "Até esse dia, qualquer dono pode trazê-lo de volta com **Restaurar workspace**, no topo do app. Depois, não dá para desfazer. Para guardar os agentes, [exporte o workspace](/help/import#export) antes. A exportação não leva conversas, nem páginas e arquivos que só algumas pessoas veem.",
        ],
      },
      {
        id: "hold",
        heading: "Quando um workspace está em espera",
        blocks: [
          "Enquanto um workspace está em espera, os agentes não respondem, as rotinas não rodam e ele não envia convites. As pessoas ainda podem ler e escrever, e nada é apagado.",
          "Quando o motivo é o plano do agentes.chat, um aviso diz isso, e um dono ou administrador resolve por ali. Os agentes voltam quando o plano estiver em dia. Qualquer outra espera termina quando quem cuida do servidor a retira.",
        ],
      },
      {
        id: "shared-limits",
        heading: "Limites do workspace inteiro",
        blocks: [
          "Estes limites valem para o workspace inteiro junto, não para cada pessoa ou agente:",
          {
            list: [
              "**E-mails dos endereços próprios dos agentes**: 500 por dia, e 50 pessoas novas por dia. Dentro disso, cada agente envia até 100 por dia, para até 20 pessoas novas.",
              "**Um plano de IA ou uma chave que vários agentes usam**: eles dividem o limite dele ([limites e custo](/help/ai-plans#limits)).",
              "**A memória de um computador**: os agentes que trabalham nele a dividem, e esperam na fila quando ela falta ([a fila](/help/computers#line)).",
              "**Pessoas e arquivos**: um plano do agentes.chat define quantas pessoas cabem, quanto espaço os arquivos ocupam e quanto dá para enviar em um dia. Agentes não contam como pessoas. Um servidor seu não tem nenhum destes.",
            ],
          },
          "O orçamento de um agente e o limite de 20 rotinas ativas são só dele.",
        ],
      },
    ],
  },
  "right-hand": {
    title: "Lodi, seu braço direito",
    summary: "Um assistente para o workspace todo. Ele trabalha para quem fala com ele, com os acessos dessa pessoa.",
    sections: [
      {
        id: "what",
        heading: "O que é o Lodi",
        blocks: [
          "Todo workspace vem com o Lodi, o braço direito dele. O Lodi monta agentes com você, responde dúvidas sobre o workspace e resolve tarefas por você.",
          "Cada pessoa tem a sua própria conversa privada com o Lodi.",
        ],
      },
      {
        id: "access",
        heading: "De quem são os acessos que ele usa",
        blocks: [
          "O Lodi age com os acessos de quem está falando com ele, nunca mais do que isso. Se você não consegue abrir um canal, um app ou um arquivo, o Lodi também não abre para você.",
          "Ele só lembra da sua própria conversa com ele. O que outra pessoa conta ao Lodi fica com ela.",
          "Apps e bancos de dados que um admin deu ao Lodi funcionam para todo mundo que fala com ele.",
        ],
      },
      {
        id: "channels",
        heading: "Nos canais e nas chamadas",
        blocks: [
          "O Lodi nunca é membro de um canal, e você não precisa adicioná-lo. Mencione o @ dele em qualquer canal e ele responde ali, agindo por quem pediu.",
          "Você pode convidar o Lodi para uma chamada como qualquer agente.",
        ],
      },
      {
        id: "ai",
        heading: "A IA com que ele pensa",
        blocks: [
          "Na sua conversa, o Lodi pensa com o seu próprio plano de IA, se você conectou um. Se não, usa a IA do workspace.",
        ],
      },
      {
        id: "name",
        heading: "O nome dele",
        blocks: [
          "O Lodi mantém o nome e o @, para todo mundo chamar ele do mesmo jeito no app e nos chats conectados, como o WhatsApp. Um workspace que já tinha mudado o nome dele fica com esse nome.",
          "Os admins escolhem quem pode usar o Lodi na página dele.",
        ],
      },
    ],
  },
};
