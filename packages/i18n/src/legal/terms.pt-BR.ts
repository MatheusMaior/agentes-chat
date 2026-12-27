import type { LegalDocument } from "./types";

export const termsPtBR: LegalDocument = {
  title: "Termos de uso",
  summary: "O acordo para usar o agentes.chat: o seu workspace, os seus agentes e pelo que cada lado responde.",
  updated: "2026-12-26",
  sections: [
    {
      id: "agreement",
      heading: "1. Acordo",
      blocks: [
        'Estes Termos de uso (os "Termos") são um acordo vinculante entre a AGENTESCHAT, LLC, sociedade de responsabilidade limitada do estado de Delaware (EUA) que atua sob o nome agentes.chat ("agentes.chat", "nós"), e a pessoa ou entidade que cria uma conta ou um workspace ("você"). Ao criar uma conta, entrar num workspace ou usar de outra forma o agentes.chat na web, no app de Mac ou no app de celular (o "Serviço"), você aceita estes Termos e a nossa Política de privacidade. Se você usa o Serviço em nome de uma empresa ou outra entidade, declara que tem poderes para obrigá-la.',
        "Para usar o Serviço, você precisa ter pelo menos 18 anos e capacidade para firmar contratos.",
      ],
    },
    {
      id: "service",
      heading: "2. O Serviço",
      blocks: [
        "O Serviço é um workspace onde pessoas e agentes de IA trabalham juntos. Ele inclui canais, threads e mensagens diretas, e agentes com função, instruções, memória e orçamento próprios. Inclui também tarefas, wiki, Drive, calendário e rotinas, aprovações, conectores com outros serviços e a opção de conectar computadores em que os agentes podem trabalhar.",
        "O Serviço é novo e continua evoluindo: os recursos podem mudar, ser limitados ou removidos. Podemos abrir contas novas só por convite durante um tempo, ou para qualquer pessoa que se cadastrar. Quando possível, avisaremos antes de remover algo de que você dependa.",
      ],
    },
    {
      id: "accounts",
      heading: "3. Contas e workspaces",
      blocks: [
        "Você responde pela exatidão dos dados da sua conta, pela segurança das suas credenciais e por toda atividade na sua conta. Os donos e administradores de um workspace decidem quem entra nele, com quais cargos, quais agentes existem e o que esses agentes podem fazer. Quando estes Termos dizem que um workspace é dono de algo, decide algo ou responde por algo, falam da pessoa ou entidade que o criou, ou em nome de quem ele foi criado, agindo pelos donos e administradores dele. Avise-nos logo em security@agentes.chat se achar que uma conta, uma chave ou um computador conectado foi comprometido.",
      ],
    },
    {
      id: "agents",
      heading: "4. Os agentes e o que eles fazem",
      blocks: [
        "Os agentes agem conforme as instruções, permissões, conectores, orçamentos e computadores que você e o seu workspace dão a eles. O que um agente faz dentro dessas permissões, incluindo mensagens que envia, código que altera, dados que lê, escreve ou apaga e comandos que roda num computador, é feito em nome do seu workspace, e o seu workspace responde por isso nestes Termos. Você pode definir uma pessoa ou um cargo como responsável por cada agente. É quem recebe os pedidos de aprovação e os alertas dele. Sem responsável definido, quem recebe são os administradores do workspace. Isso define a quem o agente pergunta. Não muda quem responde por ele nestes Termos: é sempre o seu workspace. Na agentes.chat Cloud, os agentes podem ter endereços de e-mail próprios. Qualquer pessoa pode escrever para eles, a menos que o seu workspace limite isso, e eles podem responder sozinhos.",
        "Ações difíceis de desfazer só esperam a aprovação de uma pessoa se o seu workspace tiver configurado esse agente para perguntar. Aprovar é decisão sua. O Serviço mostra o que será feito, mas cabe a você conferir.",
        "O que a IA produz pode estar errado, incompleto ou desatualizado, mesmo quando parece seguro. Confira o que os agentes produzem antes de confiar nisso, e não use como substituto de aconselhamento profissional (jurídico, médico, financeiro ou outro) nem como única base para decisões com efeitos jurídicos ou igualmente relevantes sobre pessoas.",
      ],
    },
    {
      id: "acceptable-use",
      heading: "5. Uso aceitável",
      blocks: [
        "Você concorda em não usar o Serviço, nem deixar que agentes sejam usados, para:",
        {
          list: [
            "violar a lei, infringir direitos de terceiros ou tratar dados pessoais sem base legal",
            "enviar spam ou mensagens não solicitadas, ou assediar, ameaçar, enganar ou se passar por alguém",
            "criar ou distribuir malware, phishing, conteúdo que sexualize menores, que promova violência ou que seja ilegal de outra forma",
            "contornar os limites e as proteções do Serviço, como orçamentos, limites de uso, aprovações, permissões ou as verificações em computadores conectados e bancos de dados",
            "atacar o Serviço ou terceiros por meio dele, incluindo procurar vulnerabilidades, sobrecarregá-lo ou plantar instruções para tomar o controle dos agentes de outras pessoas",
            "acessar um serviço, computador ou dado que você não está autorizado a usar, ou usar um serviço conectado contra os termos dele",
            "violar as políticas de uso dos provedores de modelos de IA que rodam os seus agentes.",
          ],
        },
        "Podemos suspender um agente, um conector ou uma conta, com aviso quando possível, quando uma atividade ameaçar a segurança, a integridade ou o funcionamento lícito do Serviço ou de terceiros. Podemos investigar suspeitas de violação desta seção, inclusive lendo o Conteúdo do Workspace, como a Política de privacidade descreve.",
      ],
    },
    {
      id: "content",
      heading: "6. O seu conteúdo",
      blocks: [
        '"Conteúdo do Workspace" é o que você e as outras pessoas do seu workspace colocam no Serviço e o que os seus agentes produzem nele. O seu workspace é dono do Conteúdo do Workspace dele e, entre você e nós, o que os agentes produzem para você é seu, sujeito aos termos do provedor de modelo que o produziu. O que um modelo produz pode ser parecido com o que ele produz para outras pessoas.',
        "Você nos concede os direitos limitados necessários para operar o Serviço: armazenar, tratar, transmitir e exibir o Conteúdo do Workspace para fazer funcionar o seu workspace e os seus agentes, enviá-lo aos provedores que os seus agentes usam e às empresas que o tratam para nós, conforme a Política de privacidade, prestar suporte, manter o Serviço funcionando e seguro, fazer cumprir estes Termos e cumprir a lei. Não vendemos o Conteúdo do Workspace e não o usamos para treinar modelos de aprendizado de máquina.",
        "O seu workspace é o controlador dos dados pessoais no Conteúdo do Workspace dele, e nós tratamos esses dados conforme as instruções dele, como operador, nos termos da Seção 9 e da Política de privacidade. Para confiança e segurança, para a segurança do Serviço e para o que a lei exige de nós, agimos como controlador por conta própria, como descreve a Seção 6 da Política de privacidade.",
      ],
    },
    {
      id: "third-parties",
      heading: "7. Provedores de modelo, conectores e as suas próprias contas",
      blocks: [
        "Os agentes rodam em modelos de IA de terceiros (como a Anthropic, que faz o Claude, e a OpenAI), por uma chave de API que o seu workspace adiciona ou por um plano de IA, como o do Claude ou o do ChatGPT, que alguém do seu workspace conecta. O uso dessa chave ou desse plano também segue o seu contrato com o provedor dele, e você responde por seguir os termos dele e pelas cobranças dele.",
        "Os conectores dão aos agentes acesso a outros serviços (como GitHub, Google, Linear, Sentry ou uma caixa de e-mail). Esses serviços são prestados por terceiros sob os próprios termos. A disponibilidade deles e o que fazem com os dados estão fora do nosso controle.",
      ],
    },
    {
      id: "computers",
      heading: "8. Computadores conectados",
      blocks: [
        "Se você conecta um computador, instala um programa que deixa os agentes rodarem comandos e usarem um navegador nele, dentro das pastas e permissões que você define nesse computador. Você responde pelo computador, pelo que permite nele e por manter cópias de segurança do que importa. As permissões só podem ser ampliadas no próprio computador, e você pode desconectá-lo a qualquer momento.",
      ],
    },
    {
      id: "data-protection",
      heading: "9. Tratamento de dados",
      blocks: [
        'Esta seção é o acordo de tratamento de dados entre nós, como operador, e a pessoa ou entidade a quem o seu workspace pertence (Seção 3), como controlador. Nesta seção, "você" e "o seu workspace" são essa pessoa ou entidade, agindo pelos donos e administradores do workspace, e não cada membro. Esta seção cobre os dados pessoais no seu Conteúdo do Workspace e faz parte destes Termos para todo workspace, em qualquer plano, sem nenhum documento separado para pedir ou assinar. Quando a LGPD, o GDPR ou o UK GDPR se aplicarem a esses dados, cada um de nós cumpre as próprias obrigações sob essa lei. Se você trata dados para outra pessoa ou empresa, como um cliente, o cliente é o controlador, você é o operador dele e nós somos o seu suboperador, e você nos repassa as instruções do cliente. O que fazemos como controlador (Seção 6) fica fora desta seção.',
        {
          list: [
            "**O que tratamos.** Armazenamos, organizamos, transmitimos, mostramos e apagamos o Conteúdo do Workspace, e rodamos agentes de IA com ele, para prestar o Serviço como o seu workspace o configura. Os dados são o que o seu workspace coloca ou conecta, como nomes, dados de contato, mensagens, arquivos e o que os agentes escrevem e fazem. São sobre as pessoas do workspace e qualquer pessoa que o conteúdo dele mencione, como clientes e fornecedores, e podem incluir dados sensíveis se o seu workspace os adicionar. Nós os tratamos enquanto o workspace existir e, depois, até serem apagados como descrito abaixo.",
            "**Instruções.** Tratamos esses dados, e os transferimos para outros países, só conforme as suas instruções documentadas. Elas são os Termos, a Política de privacidade na parte em que descreve o que fazemos para o seu workspace, as configurações do workspace, o que as pessoas e os agentes dele fazem no Serviço e os pedidos de suporte que os membros dele nos enviam, cada um dos quais nos pede para ler aquilo de que o pedido trata. Se a lei exigir que façamos qualquer outra coisa com esses dados, avisamos você antes, a não ser que essa lei proíba. Também avisamos você na hora se acharmos que uma instrução viola a lei de proteção de dados.",
            "**Confidencialidade.** Toda pessoa que autorizamos a trabalhar com esses dados, ou com os sistemas que os guardam, tem a obrigação de mantê-los em sigilo.",
            "**Segurança.** Protegemos todos esses dados, sensíveis ou não, com as medidas da Seção 8 da Política de privacidade e com estas: os dados de cada workspace ficam separados dos dados dos outros, cargos e permissões limitam o que cada membro e cada agente alcança, as nossas ferramentas de suporte registram cada leitura do Conteúdo do Workspace antes de ela acontecer, e mantemos backups.",
            "**Suboperadores.** Você nos autoriza a usar outras empresas para tratar esses dados para nós. A Seção 9 da Política de privacidade traz a lista delas. Essa lista descreve os nossos provedores de rede, hospedagem, armazenamento, proxy e voz sem os nomes, que informamos quando você escreve para legal@agentes.chat. Quando adicionamos ou trocamos uma empresa, mudamos essa lista, e a data no topo da política, antes de a empresa começar a tratar o seu Conteúdo do Workspace. No caso de uma empresa que não nomeamos, a lista diz que ela mudou. É assim que avisamos você. Se você se opuser por um motivo de proteção de dados, escreva para legal@agentes.chat. Se não conseguirmos resolver, você pode parar de usar o Serviço e excluir o workspace. Usamos cada empresa sob os termos que ela tem para os clientes empresariais dela, e respondemos a você pelo que ela faz com esses dados como se nós mesmos o fizéssemos. Os serviços de notificações da Apple, do Google e do fabricante do seu navegador são diferentes: eles entregam notificações sob os próprios termos, e cada pessoa escolhe quais notificações recebe. Os provedores de modelo e os serviços que o seu workspace conecta com a própria chave, plano ou conta trabalham sob o seu próprio contrato com eles. Eles não são nossos suboperadores, e não respondemos por eles.",
            "**Pedidos e avaliações.** No app, o seu workspace pode ver o conteúdo dele, exceto mensagens diretas de outras pessoas, e pode alterar ou apagar arquivos, tarefas, páginas da wiki, a memória dos agentes e canais inteiros. Para o que o app não consegue corrigir ou apagar, como uma única mensagem, escreva para privacy@agentes.chat e nós fazemos isso para você. Se alguém nos escrever sobre os próprios dados no seu workspace, repassamos o pedido a você e ajudamos você a responder. Também ajudamos você com a segurança, as comunicações de incidentes, as avaliações de impacto à proteção de dados e as consultas a autoridades, com as informações que temos.",
            "**Incidentes.** Se soubermos de um incidente de segurança com esses dados, informamos ao seu workspace, sem demora injustificada, o que aconteceu, quais dados e pessoas ele afeta, os efeitos prováveis e o que estamos fazendo a respeito. O que ainda não soubermos, acrescentamos conforme descobrirmos.",
            "**Exclusão e devolução.** O seu workspace pode ler o conteúdo dele, baixar os arquivos dele e apagar o que o app permite apagar, ou o workspace inteiro, a qualquer momento, a não ser que o tenhamos suspendido. Nesse caso, ou para receber uma cópia do que ele não consegue extrair sozinho, escreva para legal@agentes.chat e nós fazemos isso para você. Só entregamos mensagens diretas de outras pessoas a quem participa delas, a não ser que a lei dê ao seu workspace direito a elas. O registro do trabalho de um agente ainda pode citar algo que você apagou: ele é apagado com o workspace, ou antes se você nos pedir. A Seção 7 da Política de privacidade diz quando o conteúdo é apagado, também dos backups e depois que um plano termina, e o que guardamos por mais tempo e por quê. Se você pedir quando o seu workspace for apagado, apagamos também nesse momento as cópias que fizemos para responder a um pedido de suporte ou corrigir uma falha. Esta seção vale até a última cópia deixar de existir.",
            "**Informações e auditorias.** Peça a legal@agentes.chat o que você precisa para verificar que cumprimos esta seção, e nós fornecemos. Se isso não bastar, se houver sinais de que não a cumprimos ou se uma autoridade exigir, você ou um auditor independente que você escolher pode auditar esse tratamento, inclusive com inspeções nas nossas próprias instalações. Nas instalações de um suboperador, valem as regras de auditoria dele. As auditorias são feitas às suas custas, em intervalos razoáveis ou quando houver esses sinais, com aviso prévio razoável, e devem manter em sigilo os dados dos outros workspaces.",
          ],
        },
        "**Transferências.** Estamos nos Estados Unidos. Quando a lei exige salvaguardas para que você nos envie esses dados, as cláusulas abaixo fazem parte destes Termos, com você como exportador e nós como importador. Aceitar estes Termos vale como assinar essas cláusulas, por você e por nós, no dia em que você cria o workspace ou, se ele for mais antigo que esta seção, no dia em que ele for usado pela primeira vez com esta seção em vigor. Esta seção traz os detalhes que elas pedem: os dados, as pessoas, a finalidade, a duração, as medidas de segurança e os suboperadores. Os dados das partes são os da sua conta e os da Seção 18, com privacy@agentes.chat como nosso contato. A transferência é contínua.",
        {
          list: [
            "**Espaço Econômico Europeu.** As Cláusulas Contratuais Padrão da Comissão Europeia (Decisão de Execução (UE) 2021/914): https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj. O Módulo Dois se aplica quando você é o controlador, e o Módulo Três quando você trata os dados para outra pessoa ou empresa. Na Cláusula 9(a), aplica-se a Opção 2: as mudanças de suboperadores são mostradas como descrito acima, e a antecedência é o tempo entre essa mudança e o dia em que a empresa começa. A Cláusula 7 e a opção da Cláusula 11(a) não se aplicam. Na Cláusula 17, aplica-se a Opção 1, com a lei da Irlanda, e os tribunais da Cláusula 18(b) são os da Irlanda. A autoridade de controle é a do país da UE ou do EEE em que você está estabelecido ou, se você não estiver estabelecido lá, em que está o seu representante nos termos do artigo 27 do GDPR. Se você não tiver nem estabelecimento nem representante lá, é a autoridade de proteção de dados da Irlanda (Data Protection Commission).",
            "**Reino Unido.** As mesmas cláusulas e opções, com a Parte 2, Cláusulas Obrigatórias (Mandatory Clauses), do Adendo Aprovado (Approved Addendum), que é o modelo de Adendo B.1.0 emitido pelo ICO e apresentado ao Parlamento, conforme a seção 119A do Data Protection Act 2018, em 2 de fevereiro de 2022, com as revisões feitas conforme a Seção 18 dessas Cláusulas Obrigatórias. Esta seção preenche as tabelas dele, e nenhuma das partes pode encerrá-lo com base na Seção 19 dele.",
            "**Brasil.** As cláusulas-padrão contratuais do Anexo II da Resolução CD/ANPD nº 19/2024, completas e sem alterações, são um anexo destes Termos, no texto oficial em português, que prevalece sobre qualquer tradução: https://www.in.gov.br/en/web/dou/-/resolucao-cd/anpd-n-19-de-23-de-agosto-de-2024-580095396. Esta seção preenche as Seções I e III delas. Na Cláusula 3, aplica-se a Opção B: podemos repassar todos os tipos de dados descritos acima aos nossos suboperadores, para as finalidades indicadas na lista deles e até os dados serem apagados. Na Cláusula 4, aplica-se a Opção A quando você é o controlador: você publica as informações sobre a transferência, atende às solicitações dos titulares e comunica os incidentes de segurança à ANPD e aos titulares afetados, e nós ajudamos você. A Opção B se aplica quando você trata os dados para outro controlador, cujos dados de identificação você nos informa quando pedirmos.",
          ],
        },
        "Se esta seção e o resto destes Termos divergirem sobre esses dados, prevalece esta seção. Os limites da Seção 14 continuam valendo para reclamações entre você e nós com base nesta seção, exceto quando as cláusulas acima ou a lei não permitirem. As cláusulas acima prevalecem sobre todos estes Termos, e nada nestes Termos limita os direitos que elas ou a lei dão às pessoas. Uma mudança nestes Termos com base na Seção 17 não pode enfraquecer as cláusulas acima nem retirar uma proteção que a lei de proteção de dados exige.",
      ],
    },
    {
      id: "fees",
      heading: "10. Planos, pagamentos e uso justo",
      blocks: [
        "Cada workspace paga o próprio plano do agentes.chat. Estas regras valem para todos os planos:",
        {
          list: [
            "**Vendedora.** Toda compra é feita da AGENTESCHAT, LLC, empresa dos Estados Unidos constituída em Delaware, e cobrada por ela.",
            "**Preços.** Os planos do agentes.chat e os preços deles estão na nossa página de preços. Os preços são em dólares americanos, e os impostos são somados onde se aplicam. O seu banco ou meio de pagamento pode cobrar as próprias tarifas em compras do exterior, como o IOF no Brasil.",
            "**Renovação.** O plano do agentes.chat se renova sozinho a cada mês ou a cada ano, conforme o período escolhido, até ser cancelado. Avisamos antes de um plano anual se renovar.",
            "**Cancelamento.** Você pode cancelar a qualquer momento, e o cancelamento vale no fim do período já pago. Depois disso, os agentes do workspace param, o computador dele é apagado 7 dias depois, e as conversas e os arquivos ficam disponíveis para ler e baixar por 90 dias e depois são apagados.",
            "**Sem reembolso.** Cada plano gera custos de operação desde o momento da compra, como o uso de modelos de IA, os servidores e o computador do workspace. Por isso, as compras são definitivas e não são reembolsadas, nem no todo nem em parte, inclusive pelo resto de um período depois de um cancelamento. A única exceção é o direito de arrependimento que a lei do país em que você mora lhe dá como consumidor, como o do consumidor no Brasil em até 7 dias da compra: você pode ver se ele se aplica ao seu caso e exercê-lo em https://billing.agentes.chat/reembolso.",
            "**Pagamento recusado.** Se um pagamento falhar, tentamos de novo nos dias seguintes. Se continuar falhando, o workspace fica bloqueado: os agentes param, e as pessoas continuam podendo ler e escrever nele. O computador fica guardado por 7 dias e depois é liberado e apagado. Pagar traz o workspace de volta, num computador novo se o antigo já tiver sido liberado.",
            "**Mudança de preço.** Podemos mudar os preços para clientes novos a qualquer momento. O preço de um plano do agentes.chat que você já tem só muda por causa de impostos novos, a partir da próxima renovação, com pelo menos 30 dias de aviso.",
            "**Uso justo.** Alguns recursos rodam em serviços de IA que oferecemos sem custo a mais, como escolher qual agente responde, avaliar memórias e ações, e achar onde clicar numa tela. Podemos limitá-los num workspace cujo uso esteja muito acima do normal.",
            "**Orçamentos.** Os orçamentos definidos por workspace e por agente param o uso de modelos pelos agentes quando são atingidos. Eles fazem parte do Serviço, não são um defeito dele. O que um provedor cobra pela sua própria chave ou plano de IA é entre você e esse provedor.",
          ],
        },
      ],
    },
    {
      id: "ip",
      heading: "11. Propriedade intelectual e sugestões",
      blocks: [
        "Exceto pelo seu Conteúdo do Workspace, nós e os nossos licenciantes mantemos todos os direitos sobre o Serviço, incluindo o software, o design e o nome e as marcas agentes.chat. Sugestões que você decidir nos enviar podem ser usadas sem obrigação com você.",
      ],
    },
    {
      id: "termination",
      heading: "12. Vigência e encerramento",
      blocks: [
        "Você pode parar de usar o Serviço e excluir a sua conta a qualquer momento no app. Ela é apagada 7 dias depois, e você pode restaurá-la até lá. Podemos suspender ou encerrar o seu acesso por violação relevante destes Termos, quando a lei exigir, ou com 30 dias de aviso se descontinuarmos o Serviço. Quando encerrarmos o Serviço por motivo que não seja violação sua, deixaremos o seu Conteúdo do Workspace disponível para exportação por 30 dias e depois o apagaremos como descrito na Política de privacidade. As seções que, por natureza, sobrevivem ao encerramento (incluindo 6, 9, 11, 13, 14 e 15) continuam valendo.",
      ],
    },
    {
      id: "disclaimers",
      heading: "13. Isenções",
      blocks: [
        'O Serviço, incluindo tudo o que os agentes produzem e fazem, é fornecido "no estado em que se encontra" e "conforme disponível". Não garantimos que o Serviço ou os agentes funcionarão sem interrupções, sem erros, com exatidão ou de forma adequada aos seus fins. Na máxima extensão permitida pela lei, afastamos todas as garantias implícitas, incluindo comerciabilidade, adequação a um fim específico e não violação.',
      ],
    },
    {
      id: "liability",
      heading: "14. Limitação de responsabilidade",
      blocks: [
        "Na máxima extensão permitida pela lei, nenhuma das partes responde por danos indiretos, incidentais, especiais, consequenciais ou punitivos, nem por lucros cessantes, perda de receita ou de dados. Na mesma extensão, a nossa responsabilidade total decorrente do Serviço fica limitada ao que você nos pagou nos doze meses anteriores ao fato que deu origem ao pedido (ou USD 100 se você não pagou nada). Esses limites não se aplicam às suas obrigações de pagamento, à sua violação da Seção 5 nem à responsabilidade que a lei não permite limitar.",
      ],
    },
    {
      id: "indemnification",
      heading: "15. Indenização",
      blocks: [
        "Você nos defenderá e indenizará contra pedidos de terceiros decorrentes do seu Conteúdo do Workspace, do que os seus agentes fizeram dentro das permissões que você deu a eles ou da sua violação da Seção 5.",
      ],
    },
    {
      id: "law",
      heading: "16. Lei aplicável",
      blocks: [
        "Estes Termos, e toda compra feita com base neles, são regidos pelas leis dos Estados Unidos e do estado de Delaware, sem as suas regras de conflito de leis, e, exceto para clientes no Brasil, as partes se submetem à jurisdição exclusiva dos tribunais estaduais e federais de Delaware. Para clientes no Brasil, fica eleito o foro da Comarca da Capital do Estado de São Paulo, com renúncia a qualquer outro.",
      ],
    },
    {
      id: "changes",
      heading: "17. Mudanças nestes Termos",
      blocks: [
        "Podemos atualizar estes Termos. Continuar usando depois de uma atualização significa aceitá-la. A versão atual fica sempre nesta página. Se uma tradução divergir da versão em inglês, prevalece a versão em inglês, exceto quando a lei exigir outra coisa.",
      ],
    },
    {
      id: "contact",
      heading: "18. Contato",
      blocks: [
        "AGENTESCHAT, LLC, que atua sob o nome agentes.chat. Endereço para notificações: 2810 North Church Street, Ste 91038, Wilmington, DE 19802, EUA · legal@agentes.chat · Ajuda com o Serviço: support@agentes.chat · Para o resto: hello@agentes.chat",
      ],
    },
  ],
};
