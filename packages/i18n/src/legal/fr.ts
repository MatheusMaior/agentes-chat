import type { LegalDocument, LegalKind } from "./types";

/** Terms and Privacy in fr, each with its `courtesy` notice: a page not here shows in English. */
export const legalFr: Partial<Record<LegalKind, LegalDocument>> = {
  terms: {
    title: "Conditions d'utilisation",
    summary:
      "Le contrat d'utilisation d'agentes.chat : votre espace de travail, vos agents et les responsabilités de chaque partie.",
    courtesy:
      "Ceci est une traduction de courtoisie. En cas de divergence avec la version anglaise, la version anglaise prévaut.",
    updated: "2026-12-26",
    sections: [
      {
        id: "agreement",
        heading: "1. Contrat",
        blocks: [
          "Les présentes Conditions d'utilisation (les « Conditions ») constituent un contrat ayant force obligatoire entre AGENTESCHAT, LLC, société à responsabilité limitée (limited liability company) du Delaware exerçant sous le nom agentes.chat (« agentes.chat », « nous »), et la personne physique ou morale qui crée un compte ou un espace de travail (« vous »). En créant un compte, en rejoignant un espace de travail ou en utilisant de toute autre manière agentes.chat sur le web, l'application Mac ou l'application mobile (le « Service »), vous acceptez les présentes Conditions et notre Politique de confidentialité. Si vous utilisez le Service pour le compte d'une société ou d'une autre entité, vous déclarez être habilité à l'engager.",
          "Vous devez être âgé d'au moins 18 ans et avoir la capacité de contracter pour utiliser le Service.",
        ],
      },
      {
        id: "service",
        heading: "2. Le Service",
        blocks: [
          "Le Service est un espace de travail où des personnes et des agents d'IA travaillent ensemble. Il comprend des canaux, des fils de discussion et des messages directs, ainsi que des agents dotés de leurs propres rôles, instructions, mémoire et budgets. Il comprend aussi des tâches, un wiki, un Drive, un agenda et des routines, des approbations, des connecteurs vers d'autres services et la possibilité de connecter des ordinateurs sur lesquels les agents peuvent travailler.",
          "Le Service est nouveau et continue d'évoluer : des fonctionnalités peuvent être modifiées, limitées ou supprimées. Nous pouvons, pendant un certain temps, n'ouvrir de nouveaux comptes que sur invitation, ou les ouvrir à toute personne qui s'inscrit. Dans la mesure du possible, nous vous informerons à l'avance avant de supprimer un élément dont vous dépendez.",
        ],
      },
      {
        id: "accounts",
        heading: "3. Comptes et espaces de travail",
        blocks: [
          "Vous êtes responsable de l'exactitude des informations de votre compte, de la sécurité de vos identifiants et de toute activité réalisée sous votre compte. Les propriétaires et administrateurs d'un espace de travail décident qui le rejoint, quels rôles ces personnes ont, quels agents existent et ce que ces agents peuvent faire. Lorsque les présentes Conditions indiquent qu'un espace de travail possède quelque chose, en décide ou en répond, elles désignent la personne physique ou morale qui l'a créé, ou pour le compte de laquelle il a été créé, agissant par l'intermédiaire de ses propriétaires et administrateurs. Avertissez-nous sans délai à security@agentes.chat si vous pensez qu'un compte, une clé ou un ordinateur connecté a été compromis.",
        ],
      },
      {
        id: "agents",
        heading: "4. Les agents et leurs actions",
        blocks: [
          "Les agents agissent selon les instructions, autorisations, connecteurs, budgets et ordinateurs que vous et votre espace de travail leur fournissez. Ce qu'un agent fait dans le cadre de ces autorisations, y compris les messages qu'il envoie, le code qu'il modifie, les données qu'il lit, écrit ou supprime et les commandes qu'il exécute sur un ordinateur, est fait pour le compte de votre espace de travail, et votre espace de travail en est responsable au titre des présentes Conditions. Vous pouvez confier chaque agent à une personne ou à un rôle, qui reçoit ses demandes d'approbation et ses alertes. Si l'agent n'est confié à personne, les administrateurs de votre espace de travail les reçoivent. Cela détermine à qui l'agent demande. Cela ne change pas qui est responsable : votre espace de travail l'est, dans tous les cas. Sur agentes.chat Cloud, les agents peuvent avoir leurs propres adresses e-mail. Tout le monde peut leur y écrire, sauf si votre espace de travail le limite, et ils peuvent répondre seuls.",
          "Les actions difficiles à annuler n'attendent l'approbation d'une personne que si votre espace de travail a configuré cet agent pour la demander. L'approbation d'une telle action relève de votre décision. Le Service indique ce qui sera fait, mais il vous appartient de l'examiner.",
          "Les résultats produits par l'IA peuvent être erronés, incomplets ou obsolètes, même lorsqu'ils semblent assurés. Examinez ce que les agents produisent avant de vous y fier, et ne l'utilisez pas en remplacement d'un conseil professionnel (juridique, médical, financier ou autre) ni comme unique fondement de décisions produisant des effets juridiques ou des effets significatifs similaires sur des personnes.",
        ],
      },
      {
        id: "acceptable-use",
        heading: "5. Utilisation acceptable",
        blocks: [
          "Vous vous engagez à ne pas utiliser le Service, ni laisser des agents être utilisés, pour :",
          {
            list: [
              "enfreindre la loi, porter atteinte aux droits d'autrui ou traiter des données à caractère personnel sans base légale",
              "envoyer du spam ou des messages non sollicités, ou harceler, menacer, tromper qui que ce soit ou usurper son identité",
              "créer ou diffuser des logiciels malveillants, de l'hameçonnage ou des contenus qui sexualisent des mineurs, font l'apologie de la violence ou sont illicites de toute autre manière",
              "contourner les limites et garde-fous du Service, tels que les budgets, les limites de débit, les approbations, les autorisations ou les contrôles portant sur les ordinateurs et bases de données connectés",
              "attaquer le Service, ou des tiers par son intermédiaire, notamment en recherchant des vulnérabilités, en le surchargeant ou en y insérant des instructions destinées à prendre le contrôle des agents d'autres personnes",
              "accéder à un service, un ordinateur ou des données que vous n'êtes pas autorisé à utiliser, ou utiliser un service connecté en violation de ses propres conditions",
              "enfreindre les politiques d'utilisation des fournisseurs de modèles d'IA qui font fonctionner vos agents.",
            ],
          },
          "Nous pouvons suspendre un agent, un connecteur ou un compte, avec préavis dans la mesure du possible, lorsqu'une activité menace la sécurité, l'intégrité ou le fonctionnement licite du Service ou de tiers. Nous pouvons enquêter sur des soupçons de violation de la présente section, y compris en lisant le Contenu de l'Espace de travail comme le décrit la Politique de confidentialité.",
        ],
      },
      {
        id: "content",
        heading: "6. Votre contenu",
        blocks: [
          "Le « Contenu de l'Espace de travail » désigne ce que vous et les autres personnes de votre espace de travail introduisez dans le Service et ce que vos agents y produisent. Votre espace de travail est propriétaire de son Contenu de l'Espace de travail et, dans les rapports entre vous et nous, les résultats que les agents produisent pour vous vous appartiennent, sous réserve des conditions du fournisseur du modèle qui les a produits. Ces résultats peuvent être similaires à ceux que les mêmes modèles produisent pour d'autres.",
          "Vous nous concédez les droits limités nécessaires à l'exploitation du Service : stocker, traiter, transmettre et afficher le Contenu de l'Espace de travail afin de faire fonctionner votre espace de travail et vos agents, le transmettre aux fournisseurs utilisés par vos agents et aux entreprises qui le traitent pour nous, comme décrit dans la Politique de confidentialité, fournir une assistance, assurer le fonctionnement et la sécurité du Service, faire respecter les présentes Conditions et nous conformer à la loi. Nous ne vendons pas le Contenu de l'Espace de travail et ne l'utilisons pas pour entraîner des modèles d'apprentissage automatique.",
          "Votre espace de travail est le responsable du traitement des données à caractère personnel contenues dans son Contenu de l'Espace de travail, et nous traitons ces données sur ses instructions en qualité de sous-traitant, comme décrit à la section 9 et dans la Politique de confidentialité. Pour des raisons de confiance et de sécurité, pour la sécurité du Service et pour ce que la loi exige de nous, nous agissons en qualité de responsable du traitement à part entière, comme le décrit la section 6 de la Politique de confidentialité.",
        ],
      },
      {
        id: "third-parties",
        heading: "7. Fournisseurs de modèles, connecteurs et vos propres comptes",
        blocks: [
          "Les agents fonctionnent grâce à des modèles d'IA de tiers (tels qu'Anthropic, qui développe Claude, et OpenAI), au moyen d'une clé d'API ajoutée par votre espace de travail ou d'un abonnement d'IA, tel que Claude ou ChatGPT, connecté par une personne de votre espace de travail. L'utilisation de cette clé ou de cet abonnement est également régie par votre contrat avec le fournisseur concerné, et il vous incombe de respecter ses conditions et de payer ses frais.",
          "Les connecteurs donnent aux agents accès à d'autres services (tels que GitHub, Google, Linear, Sentry ou une boîte de réception e-mail). Ces services sont fournis par des tiers selon leurs propres conditions. Leur disponibilité et l'usage qu'ils font des données échappent à notre contrôle.",
        ],
      },
      {
        id: "computers",
        heading: "8. Ordinateurs connectés",
        blocks: [
          "Si vous connectez un ordinateur, vous installez un logiciel qui permet aux agents d'y exécuter des commandes et d'y utiliser un navigateur, dans les limites des dossiers et autorisations que vous définissez sur cet ordinateur. Vous êtes responsable de l'ordinateur, de ce que vous y autorisez et de la sauvegarde de ce qui importe. Les autorisations ne peuvent être étendues que sur l'ordinateur lui-même, et vous pouvez le déconnecter à tout moment.",
        ],
      },
      {
        id: "data-protection",
        heading: "9. Traitement des données",
        blocks: [
          "La présente section constitue l'accord de traitement des données entre nous, en qualité de sous-traitant, et la personne physique ou morale à laquelle appartient votre espace de travail (section 3), en qualité de responsable du traitement. Dans cette section, « vous » et « votre espace de travail » désignent cette personne, agissant par l'intermédiaire des propriétaires et administrateurs de l'espace de travail, et non chaque membre. Cette section couvre les données à caractère personnel contenues dans votre Contenu de l'Espace de travail et fait partie des présentes Conditions pour tous les espaces de travail, quel que soit l'abonnement, sans document distinct à demander ou à signer. Lorsque le RGPD, le RGPD du Royaume-Uni ou la LGPD s'applique à ces données, chacun de nous respecte les obligations qui lui incombent en vertu de cette loi. Si vous traitez des données pour autrui, par exemple pour un client, le client est le responsable du traitement, vous êtes son sous-traitant et nous sommes votre sous-traitant ultérieur, et vous nous transmettez les instructions du client. Ce que nous faisons en qualité de responsable du traitement (section 6) ne relève pas de la présente section.",
          {
            list: [
              "**Ce que nous traitons.** Nous stockons, organisons, transmettons, affichons et supprimons le Contenu de l'Espace de travail, et nous faisons travailler des agents d'IA sur celui-ci, pour fournir le Service tel que votre espace de travail le configure. Les données sont celles que votre espace de travail introduit ou connecte, telles que des noms, des coordonnées, des messages, des fichiers et ce que les agents écrivent et font. Elles concernent les personnes de l'espace de travail et toute personne que son contenu mentionne, comme des clients et des fournisseurs, et elles peuvent comprendre des données sensibles si votre espace de travail en ajoute. Nous les traitons aussi longtemps que l'espace de travail existe, puis jusqu'à leur suppression comme décrit ci-dessous.",
              "**Instructions.** Nous ne traitons ces données, et ne les transférons vers d'autres pays, que sur vos instructions documentées. Celles-ci sont les Conditions, la Politique de confidentialité lorsqu'elle décrit ce que nous faisons pour votre espace de travail, les paramètres de l'espace de travail, ce que ses membres et ses agents font dans le Service, et les demandes d'assistance que ses membres nous envoient, chacune nous demandant de lire ce sur quoi porte la demande. Si la loi nous impose de faire autre chose de ces données, nous vous en informons au préalable, sauf si cette loi l'interdit. Nous vous informons aussi immédiatement si nous estimons qu'une instruction enfreint le droit de la protection des données.",
              "**Confidentialité.** Toute personne que nous autorisons à travailler avec ces données, ou avec les systèmes qui les stockent, est tenue d'en préserver la confidentialité.",
              "**Sécurité.** Nous protégeons toutes ces données, sensibles ou non, par les mesures décrites à la section 8 de la Politique de confidentialité et par les suivantes : les données de chaque espace de travail sont tenues séparées de celles des autres, les rôles et autorisations limitent ce à quoi chaque membre et chaque agent peut accéder, nos outils d'assistance enregistrent chaque lecture du Contenu de l'Espace de travail avant qu'elle n'ait lieu, et nous conservons des sauvegardes.",
              "**Sous-traitants ultérieurs.** Vous nous autorisez à faire appel à d'autres entreprises pour traiter ces données pour nous. La section 9 de la Politique de confidentialité les énumère. Elle décrit nos fournisseurs de réseau, d'hébergement, de stockage, de proxy et de services vocaux sans leurs noms, que nous vous communiquons si vous écrivez à legal@agentes.chat. Lorsque nous ajoutons ou remplaçons une entreprise, nous modifions cette liste, ainsi que la date en haut de la politique, avant que l'entreprise ne commence à traiter votre Contenu de l'Espace de travail. Pour une entreprise que nous ne nommons pas, la liste indique qu'elle a changé. C'est ainsi que nous vous en informons. Si vous vous y opposez pour un motif de protection des données, écrivez à legal@agentes.chat. Si nous ne parvenons pas à résoudre la question, vous pouvez cesser d'utiliser le Service et supprimer l'espace de travail. Nous faisons appel à chaque entreprise selon les conditions qu'elle prévoit pour ses clients professionnels, et nous répondons envers vous de ce qu'elle fait de ces données comme si nous le faisions nous-mêmes. Les services de notification d'Apple, de Google et de l'éditeur de votre navigateur sont différents : ils remettent les notifications selon leurs propres conditions, et chaque personne choisit les notifications qu'elle reçoit. Les fournisseurs de modèles et les services que votre espace de travail connecte avec sa propre clé, son propre abonnement ou son propre compte fonctionnent dans le cadre de votre propre contrat avec eux. Ce ne sont pas nos sous-traitants ultérieurs, et nous ne répondons pas d'eux.",
              "**Demandes et analyses d'impact.** Dans l'application, votre espace de travail peut voir son contenu, à l'exception des messages directs d'autres personnes, et peut modifier ou supprimer des fichiers, des tâches, des pages du wiki, la mémoire des agents et des canaux entiers. Pour ce que l'application ne permet pas de corriger ou de supprimer, comme un message isolé, écrivez à privacy@agentes.chat et nous le faisons pour vous. Si une personne nous écrit au sujet de ses données présentes dans votre espace de travail, nous vous transmettons la demande et vous aidons à y répondre. Nous vous aidons aussi pour la sécurité, les notifications de violations, les analyses d'impact et les consultations des autorités, avec les informations dont nous disposons.",
              "**Violations de données.** Si nous avons connaissance d'une violation de ces données, nous indiquons à votre espace de travail, dans les meilleurs délais, ce qui s'est passé, les données et les personnes touchées, les conséquences probables et ce que nous faisons pour y remédier. Ce que nous ne savons pas encore, nous l'ajoutons à mesure que nous l'apprenons.",
              "**Suppression et restitution.** Votre espace de travail peut lire son contenu, télécharger ses fichiers et supprimer ce que l'application lui permet de supprimer, ou l'espace de travail entier, à tout moment, sauf si nous l'avons suspendu. Dans ce cas, ou pour obtenir une copie de ce qu'il ne peut pas extraire lui-même, écrivez à legal@agentes.chat et nous le faisons pour vous. Nous ne remettons les messages directs d'autres personnes qu'à celles qui y participent, sauf si la loi y donne droit à votre espace de travail. L'enregistrement du travail d'un agent peut encore citer un élément que vous avez supprimé : il est supprimé avec l'espace de travail, ou plus tôt si vous nous le demandez. La section 7 de la Politique de confidentialité indique quand le contenu est supprimé, y compris des sauvegardes et après la fin d'un abonnement, et ce que nous conservons plus longtemps et pourquoi. Si vous le demandez lorsque votre espace de travail est supprimé, nous supprimons aussi à ce moment-là les copies que nous avons faites pour répondre à une demande d'assistance ou réparer une panne. La présente section s'applique jusqu'à la disparition de la dernière copie.",
              "**Informations et audits.** Demandez à legal@agentes.chat ce dont vous avez besoin pour vérifier que nous respectons la présente section, et nous vous le fournissons. Si cela ne suffit pas, si des indices laissent penser que nous ne la respectons pas ou si une autorité l'exige, vous ou un auditeur indépendant de votre choix pouvez auditer ce traitement, y compris par des inspections dans nos propres locaux. Dans les locaux d'un sous-traitant ultérieur, ses propres règles d'audit s'appliquent. Les audits sont à vos frais, ont lieu à des intervalles raisonnables ou en présence de tels indices, moyennant un préavis raisonnable, et doivent préserver la confidentialité des données des autres espaces de travail.",
            ],
          },
          "**Transferts.** Nous sommes aux États-Unis. Lorsque la loi exige des garanties pour nous envoyer ces données, les clauses ci-dessous font partie des présentes Conditions, vous étant l'exportateur et nous l'importateur. L'acceptation des présentes Conditions vaut signature de ces clauses, par vous et par nous, le jour où vous créez l'espace de travail ou, s'il est antérieur à la présente section, le jour où il est utilisé pour la première fois alors que cette section est en vigueur. La présente section fournit les précisions que ces clauses demandent : les données, les personnes, la finalité, la durée, les mesures de sécurité et les sous-traitants ultérieurs. Les coordonnées des parties sont celles de votre compte et celles de la section 18, avec privacy@agentes.chat comme notre point de contact. Le transfert est continu.",
          {
            list: [
              "**Espace économique européen.** Les clauses contractuelles types de la Commission européenne (décision d'exécution (UE) 2021/914) : https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj. Le module 2 s'applique lorsque vous êtes responsable du traitement, et le module 3 lorsque vous traitez les données pour autrui. Dans la clause 9, paragraphe a), l'option 2 s'applique : les changements de sous-traitants ultérieurs sont indiqués comme décrit ci-dessus, et le délai d'information préalable est le temps qui s'écoule entre ce changement et le jour où l'entreprise commence. La clause 7 et l'option de la clause 11, paragraphe a), ne s'appliquent pas. Dans la clause 17, l'option 1 s'applique, avec le droit irlandais, et les juridictions visées à la clause 18, paragraphe b), sont celles d'Irlande. L'autorité de contrôle est celle du pays de l'UE ou de l'EEE où vous êtes établi ou, si vous n'y êtes pas établi, où se trouve votre représentant au titre de l'article 27 du RGPD. Si vous n'y avez ni établissement ni représentant, c'est l'autorité irlandaise de protection des données (Data Protection Commission).",
              "**Royaume-Uni.** Les mêmes clauses et les mêmes choix, avec la partie 2, Clauses obligatoires (Mandatory Clauses), de l'Addendum approuvé (Approved Addendum), à savoir le modèle d'Addendum B.1.0 émis par l'ICO et déposé devant le Parlement conformément à l'article 119A de la loi britannique de 2018 sur la protection des données (Data Protection Act 2018) le 2 février 2022, avec les révisions effectuées en vertu de la section 18 de ces Clauses obligatoires. La présente section en complète les tableaux, et aucune des parties ne peut y mettre fin en vertu de sa section 19.",
              "**Brésil.** Les clauses contractuelles types de l'annexe II de la résolution CD/ANPD 19/2024, dans leur intégralité et sans modification, constituent une annexe des présentes Conditions, dans leur texte officiel en portugais, qui prévaut sur toute traduction : https://www.in.gov.br/en/web/dou/-/resolucao-cd/anpd-n-19-de-23-de-agosto-de-2024-580095396. La présente section en complète les sections I et III. Dans la clause 3, l'option B s'applique : nous pouvons transmettre tous les types de données décrits ci-dessus à nos sous-traitants ultérieurs, pour les finalités indiquées dans leur liste et jusqu'à la suppression des données. Dans la clause 4, l'option A s'applique lorsque vous êtes responsable du traitement : vous publiez les informations sur le transfert, répondez aux demandes des personnes et signalez les incidents de sécurité à l'ANPD et aux personnes touchées, et nous vous aidons. L'option B s'applique lorsque vous traitez les données pour un autre responsable du traitement, dont vous nous communiquez les coordonnées lorsque nous vous les demandons.",
            ],
          },
          "En cas de divergence entre la présente section et le reste des présentes Conditions au sujet de ces données, la présente section prévaut. Les limites de la section 14 continuent de s'appliquer aux réclamations entre vous et nous au titre de la présente section, sauf lorsque les clauses ci-dessus ou la loi ne le permettent pas. Les clauses ci-dessus prévalent sur l'ensemble des présentes Conditions, et rien dans les présentes Conditions ne limite les droits que ces clauses ou la loi confèrent aux personnes. Une modification des présentes Conditions au titre de la section 17 ne peut ni affaiblir les clauses ci-dessus ni supprimer une protection exigée par le droit de la protection des données.",
        ],
      },
      {
        id: "fees",
        heading: "10. Abonnements, paiements et usage raisonnable",
        blocks: [
          "Chaque espace de travail paie son propre abonnement agentes.chat. Les règles suivantes s'appliquent à tous les abonnements :",
          {
            list: [
              "**Vendeur.** Tout achat est effectué auprès d'AGENTESCHAT, LLC, société des États-Unis constituée dans le Delaware, qui le facture.",
              "**Prix.** Les abonnements et leurs prix figurent sur notre page de tarifs. Les prix sont exprimés en dollars américains, et les taxes s'y ajoutent lorsqu'elles sont applicables. Votre banque ou votre prestataire de paiement peut prélever ses propres frais sur les achats effectués à l'étranger, comme l'IOF au Brésil.",
              "**Renouvellement.** Un abonnement se renouvelle automatiquement chaque mois ou chaque année, selon la période choisie, jusqu'à sa résiliation. Nous envoyons un rappel avant le renouvellement d'un abonnement annuel.",
              "**Résiliation.** Vous pouvez résilier à tout moment, et la résiliation prend effet à la fin de la période déjà payée. Les agents de l'espace de travail s'arrêtent alors, son ordinateur est effacé 7 jours plus tard, et ses conversations et fichiers restent accessibles en lecture et en téléchargement pendant 90 jours, après quoi ils sont supprimés.",
              "**Absence de remboursement.** Chaque abonnement engendre des coûts d'exploitation dès son achat, comme l'utilisation de modèles d'IA, les serveurs et l'ordinateur de l'espace de travail. C'est pourquoi les achats sont définitifs et non remboursables, en tout ou en partie, y compris pour le reste d'une période après une résiliation. La seule exception est un droit de rétractation que la loi du pays où vous vivez vous accorde en tant que consommateur, comme celui d'un consommateur au Brésil dans les 7 jours suivant l'achat : vous pouvez vérifier s'il s'applique à vous et l'exercer sur https://billing.agentes.chat/refund.",
              "**Échecs de paiement.** Si un paiement échoue, nous réessayons au cours des jours suivants. S'il échoue toujours, l'espace de travail est mis en suspens : ses agents s'arrêtent, et les personnes peuvent toujours y lire et y écrire. Son ordinateur est conservé pendant 7 jours, puis libéré et effacé. Le paiement rétablit l'espace de travail, sur un nouvel ordinateur si l'ancien a été libéré.",
              "**Modifications de prix.** Nous pouvons modifier les prix pour les nouveaux clients à tout moment. Le prix d'un abonnement que vous avez déjà ne change qu'en raison de nouvelles taxes, à compter de son prochain renouvellement, avec un préavis d'au moins 30 jours.",
              "**Usage raisonnable.** Certaines fonctionnalités reposent sur des services d'IA que nous fournissons sans frais supplémentaires, comme le choix de l'agent qui répond, l'évaluation des souvenirs et des actions, et la recherche de l'élément sur lequel cliquer à l'écran. Nous pouvons les limiter pour un espace de travail dont l'utilisation dépasse largement la normale.",
              "**Budgets.** Les budgets définis par espace de travail et par agent arrêtent l'utilisation des modèles par les agents lorsqu'ils sont atteints. Ils font partie du Service et n'en constituent pas un défaut. Les frais facturés par un fournisseur pour votre propre clé ou votre propre abonnement d'IA relèvent de la relation entre vous et ce fournisseur.",
            ],
          },
        ],
      },
      {
        id: "ip",
        heading: "11. Propriété intellectuelle et retours",
        blocks: [
          "À l'exception de votre Contenu de l'Espace de travail, nous et nos concédants conservons l'ensemble des droits, titres et intérêts sur le Service, y compris son logiciel, sa conception ainsi que le nom et les marques agentes.chat. Les retours que vous choisissez de nous envoyer peuvent être utilisés sans aucune obligation envers vous.",
        ],
      },
      {
        id: "termination",
        heading: "12. Durée et résiliation",
        blocks: [
          "Vous pouvez cesser d'utiliser le Service et supprimer votre compte à tout moment dans l'application. Il est supprimé 7 jours plus tard, et vous pouvez le restaurer d'ici là. Nous pouvons suspendre ou mettre fin à votre accès en cas de manquement substantiel aux présentes Conditions, lorsque la loi l'exige, ou moyennant un préavis de 30 jours si nous cessons d'exploiter le Service. Lorsque nous mettons fin au Service pour des raisons autres que votre manquement, nous mettrons votre Contenu de l'Espace de travail à votre disposition pour exportation pendant 30 jours, puis le supprimerons comme décrit dans la Politique de confidentialité. Les sections qui, par leur nature, survivent à la résiliation (notamment les sections 6, 9, 11, 13, 14 et 15) demeurent en vigueur.",
        ],
      },
      {
        id: "disclaimers",
        heading: "13. Exclusions de garantie",
        blocks: [
          "Le Service, y compris tout ce que les agents produisent et font, est fourni « en l'état » et « selon disponibilité ». Nous ne garantissons pas que le Service ou les agents fonctionneront sans interruption ni erreur, seront exacts ou adaptés à vos besoins. Dans toute la mesure permise par la loi, nous excluons toute garantie implicite, y compris de qualité marchande, d'adéquation à un usage particulier et d'absence de contrefaçon.",
        ],
      },
      {
        id: "liability",
        heading: "14. Limitation de responsabilité",
        blocks: [
          "Dans toute la mesure permise par la loi, aucune des parties n'est responsable des dommages indirects, accessoires, spéciaux, consécutifs ou punitifs, ni des pertes de bénéfices, de chiffre d'affaires ou de données. Dans la même mesure, notre responsabilité globale découlant du Service est limitée aux montants que vous nous avez payés au cours des douze mois précédant le fait générateur de la réclamation (ou à 100 USD si vous n'avez rien payé). Ces limites ne s'appliquent pas à vos obligations de paiement, à votre manquement à la section 5, ni à la responsabilité qui ne peut être limitée par la loi.",
        ],
      },
      {
        id: "indemnification",
        heading: "15. Indemnisation",
        blocks: [
          "Vous assurerez notre défense et nous indemniserez contre les réclamations de tiers découlant de votre Contenu de l'Espace de travail, de ce que vos agents ont fait dans le cadre des autorisations que vous leur avez données, ou de votre manquement à la section 5.",
        ],
      },
      {
        id: "law",
        heading: "16. Droit applicable",
        blocks: [
          "Les présentes Conditions, ainsi que tout achat effectué en vertu de celles-ci, sont régies par le droit des États-Unis et de l'État du Delaware, à l'exclusion des règles de conflit de lois, et, sauf pour les clients au Brésil, les parties se soumettent à la compétence exclusive des juridictions étatiques et fédérales situées dans le Delaware. Para clientes no Brasil, fica eleito o foro da Comarca da Capital do Estado de São Paulo, com renúncia a qualquer outro.",
        ],
      },
      {
        id: "changes",
        heading: "17. Modifications des présentes Conditions",
        blocks: [
          "Nous pouvons mettre à jour les présentes Conditions. La poursuite de l'utilisation après une mise à jour vaut acceptation. La version en vigueur figure toujours sur cette page. En cas de divergence entre une traduction et la version anglaise, la version anglaise prévaut, sauf disposition légale contraire.",
        ],
      },
      {
        id: "contact",
        heading: "18. Contact",
        blocks: [
          "AGENTESCHAT, LLC, exerçant sous le nom agentes.chat. Notifications : 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · legal@agentes.chat · Aide concernant le Service : support@agentes.chat · Pour tout le reste : hello@agentes.chat",
        ],
      },
    ],
  },
  privacy: {
    title: "Politique de confidentialité",
    summary:
      "Ce que nous collectons, ce que les agents envoient et à qui, qui peut voir votre espace de travail, et les droits dont vous disposez.",
    courtesy:
      "Ceci est une traduction de courtoisie. En cas de divergence avec la version anglaise, la version anglaise prévaut.",
    updated: "2026-12-26",
    sections: [
      {
        id: "overview",
        heading: "1. Présentation",
        blocks: [
          "AGENTESCHAT, LLC, société à responsabilité limitée (limited liability company) du Delaware exerçant sous le nom agentes.chat (« agentes.chat », « nous »), exploite agentes.chat : un espace de travail où des personnes et des agents d'IA travaillent ensemble, disponible sur le web, en application Mac et en application mobile (le « Service »). La présente politique distingue trois rôles :",
          {
            list: [
              "Pour les **données de compte**, c'est-à-dire les informations que les personnes nous fournissent pour créer et utiliser un compte, nous sommes le responsable du traitement.",
              "Pour le **Contenu de l'Espace de travail**, c'est-à-dire tout ce que les personnes et les agents d'un espace de travail y introduisent ou y produisent, nous sommes un sous-traitant agissant sur les instructions de l'espace de travail. L'espace de travail est le responsable du traitement, à savoir la personne physique ou morale qui l'a créé ou pour le compte de laquelle il a été créé.",
              "Pour les quelques cas de la section 6 où nous agissons pour notre propre compte (la confiance et la sécurité, la sécurité du Service et ce que la loi exige de nous), nous sommes le responsable du traitement des données à caractère personnel contenues dans le Contenu de l'Espace de travail que nous lisons à cette fin.",
            ],
          },
        ],
      },
      {
        id: "data-we-collect",
        heading: "2. Données que nous collectons en tant que responsable du traitement",
        blocks: [
          {
            list: [
              "**Données de compte :** nom, adresse e-mail, empreinte (hash) du mot de passe, photo de profil, langue et fuseau horaire. Si vous vous connectez avec Google, Apple ou GitHub, nous recevons de ce fournisseur votre nom, votre adresse e-mail et l'identifiant du compte, jamais son mot de passe.",
              "**Données de l'espace de travail :** le nom de l'espace de travail, ses membres, rôles et invitations.",
              "**Demandes d'assistance :** ce que vous nous envoyez lorsque vous demandez de l'aide : vos mots, ce que vous avez signalé et ce que cela dit, l'écran sur lequel vous vous trouviez, et toute image ou vidéo que vous joignez.",
              "**Données de facturation :** pour un espace de travail disposant d'un abonnement agentes.chat, le nom, l'adresse e-mail, l'adresse de facturation et le numéro d'identification fiscale de la personne qui paie, l'abonnement, ainsi que ses factures et paiements. Les paiements sont traités par Stripe, qui gère les données de carte : elles ne nous parviennent jamais.",
              "**Données d'utilisation et journaux :** adresses IP, navigateur et appareil, sessions de connexion, événements de sécurité, requêtes d'API, et l'enregistrement de chaque appel de modèle (modèle, jetons et coût, avec l'espace de travail et l'agent auxquels il se rattache), que nous conservons pour appliquer les budgets et afficher l'utilisation. Lorsqu'une panne survient, nous enregistrons l'erreur, sans le contenu des messages, afin de la corriger. Nous conservons également un enregistrement de chaque fois que notre équipe ou un assistant d'IA qui travaille pour notre équipe a lu du Contenu de l'Espace de travail avec les outils ou la console que décrit la section 6 : qui ou quoi a lu, quel élément, quand et pourquoi, jamais le contenu lui-même.",
              "**Appareils :** pour l'application mobile, le jeton de notification push de chaque appareil sur lequel vous vous connectez. Pour les ordinateurs connectés et l'application Mac, le nom de l'ordinateur, son système d'exploitation et la version de l'application.",
              "**Liste d'attente :** l'adresse e-mail et la langue que vous nous indiquez sur agentes.chat, et le fait que vous l'ayez confirmée ou non.",
              "**Statistiques du site :** sur le site public agentes.chat, les pages consultées et leur durée, le nombre de clics et jusqu'où vous faites défiler la page, le site ou la campagne d'où vous venez, le navigateur, l'appareil, son système et la taille de son écran, et une localisation approximative déduite de l'adresse IP, collectés au moyen de Himetrica.",
              "**Statistiques de l'application :** dans les applications web, Mac et mobile, les écrans consultés et leur durée, le nombre de clics, le site ou la campagne d'où vous venez, le navigateur, l'appareil, son système et la taille de son écran, la version de l'application, une localisation approximative déduite de l'adresse IP, et des étapes telles que créer un agent, connecter un service (et lequel), inviter quelqu'un ou souscrire un forfait. Une fois que vous êtes connecté, ces données sont enregistrées avec l'identifiant, l'adresse e-mail et la langue de votre compte et l'identifiant de l'espace de travail, et collectées au moyen de Himetrica. Ce qui est transmis à Himetrica ne comprend jamais de messages, de fichiers ni quoi que ce soit d'autre qu'écrivent les personnes ou les agents. Un serveur auto-hébergé n'envoie pas de statistiques de l'application, sauf si son opérateur le configure.",
              "**Enregistrements de session :** dans les applications web et Mac, tant que les statistiques de l'application sont activées, Microsoft Clarity enregistre la façon dont vous utilisez l'application : les pages que vous ouvrez, vos clics et vos défilements, votre navigateur et votre appareil, ainsi que certains des noms, titres et liens affichés à l'écran. Le reste du texte et ce que vous saisissez sont masqués.",
              "**WhatsApp :** lorsque vous écrivez à notre numéro WhatsApp, où répond l'assistant intégré à chaque espace de travail, nous recevons de WhatsApp votre numéro de téléphone, votre nom de profil WhatsApp, l'identifiant que Meta vous attribue pour notre numéro, un code qui change lorsque votre WhatsApp est réinstallé ou passe sur un autre téléphone, et vos messages. Lier votre compte agentes.chat est votre choix. Vous le liez dans l'app, ou en saisissant votre adresse e-mail dans WhatsApp : un compte existant confirme alors le lien dans l'app, et un nouveau compte est créé avec un code que nous vous envoyons par e-mail. Tant que vous n'avez pas lié votre compte, rien de ce que vous écrivez n'atteint un espace de travail. Une fois le compte lié, ce que vous écrivez est publié en votre nom dans vos messages directs avec l'assistant, dans l'espace de travail pour lequel il répond, et ses réponses vous reviennent sur WhatsApp. Délier y met fin : dans les **Paramètres** de l'app, ou en envoyant délier. Un nouveau code de WhatsApp met aussi fin au lien, pour protéger votre compte. Si vous envoyez stop, l'assistant ne vous écrit plus en premier.",
            ],
          },
        ],
      },
      {
        id: "how-we-use",
        heading: "3. Utilisation des données de compte",
        blocks: [
          "Pour fournir et sécuriser le Service (y compris détecter et faire cesser les abus), facturer les abonnements, appliquer les budgets et les limites, répondre aux demandes d'assistance, respecter nos obligations légales et envoyer des messages de service tels que les confirmations d'adresse e-mail, les invitations, les réinitialisations de mot de passe, les demandes d'approbation et les notifications que vous avez activées. Nous n'écrivons aux personnes inscrites sur la liste d'attente que pour confirmer leur adresse et pour les inviter.",
          "Pour répondre aux demandes d'assistance et pour examiner les pannes et les soupçons d'abus, nous utilisons des assistants d'IA qui travaillent pour notre équipe. Ils utilisent les modèles Claude et Gemini, dont les éditeurs traitent ce que les assistants leur envoient selon leurs propres conditions. Ils lisent des enregistrements de compte et d'utilisation : des identifiants, des états et des heures, le texte des erreurs que nos systèmes ont enregistrées (les identifiants de connexion et les adresses étant masqués), et un nom lorsqu'un cas en nécessite un. Ils peuvent rechercher une telle erreur sur le web. Une personne de notre équipe peut aussi examiner un cas avec un outil d'IA qu'elle utilise elle-même, qui fonctionne avec des modèles Claude : cet outil reçoit ce que la personne lit, et cela peut inclure l'adresse e-mail d'une personne.",
          "Lorsqu'un espace de travail est créé, nous vérifions son inscription à la recherche d'abus : le domaine de l'e-mail va au registre du domaine, le réseau de la première connexion (jamais l'adresse) à Team Cymru, et le nom de l'espace de travail à TypeSafe. Sur les pages d'inscription et de connexion, un contrôle anti-robots exécuté par notre fournisseur de réseau lit des signaux de votre navigateur.",
          "**Parrainage :** si vous créez un espace de travail avec le lien ou le code d'affilié d'une autre personne, cette personne ne le voit que sous la forme d'un code et d'une date. Si l'espace de travail souscrit un abonnement, elle voit aussi l'abonnement, son statut, ce que lui rapporte chacun de ses paiements et, pendant les 12 mois où elle touche une commission sur ses paiements, l'adresse e-mail de la personne qui paie, en partie masquée (par exemple r•••••@g•••.com). Elle ne voit jamais un nom, le nom de l'espace de travail ni une adresse e-mail complète. Les affiliés voient aussi les totaux des visites passées par leur lien : combien, et depuis quels sites et pays. Pour afficher l'icône de chaque site, nous envoyons au service de favicons de Google le nom du site, jamais qui l'a visité.",
          "**Statistiques :** nous utilisons les statistiques du site et de l'application pour voir comment les gens trouvent et utilisent agentes.chat et pour l'améliorer. Tant que les statistiques de l'application sont activées, vous connecter rattache à votre compte vos visites du site dans le même navigateur, antérieures et ultérieures. Himetrica traite ces données, y compris votre adresse IP, pour nous et ne peut pas les utiliser à ses propres fins. Microsoft Clarity fonctionne selon les conditions propres à Microsoft, et Microsoft peut aussi utiliser ce qu'elle reçoit à ses propres fins, y compris publicitaires : https://privacy.microsoft.com/privacystatement. Nous nous appuyons sur notre intérêt légitime à améliorer le Service (article 6, paragraphe 1, point f), du RGPD et article 7, IX, de la LGPD). Là où le site public vous demande d'abord votre accord (section 14), ses statistiques reposent plutôt sur votre consentement (article 6, paragraphe 1, point a), du RGPD). Dans l'Espace économique européen, au Royaume-Uni et en Suisse, les statistiques de l'application reposent sur votre consentement (article 6, paragraphe 1, point a), du RGPD). Dans ces pays, et lorsque nous ne pouvons pas savoir dans quel pays vous êtes, les statistiques de l'application restent désactivées jusqu'à ce que vous les autorisiez. Ailleurs, elles sont activées par défaut. Vous pouvez les activer ou les désactiver à tout moment, lors de la configuration initiale ou dans **Paramètres** › **Votre compte** (sur le téléphone, **Vous** › **Modifier**), et votre choix s'applique à votre compte sur tous vos appareils.",
          "**Demandes de remboursement :** lorsque vous utilisez la page de remboursement (https://billing.agentes.chat/refund), nous utilisons votre adresse e-mail, un code que nous y envoyons et les données de vos achats que détient Stripe (dates, montants, le pays de la facture et un éventuel numéro fiscal) pour décider si la loi vous donne droit à un remboursement et pour l'effectuer. Nous conservons le code et sa session un jour, et le remboursement comme pièce comptable.",
          "Nous ne vendons pas de données à caractère personnel et n'utilisons pas le Contenu de l'Espace de travail pour entraîner des modèles d'apprentissage automatique.",
        ],
      },
      {
        id: "workspace-content",
        heading: "4. Contenu de l'Espace de travail, traité pour le compte des espaces de travail",
        blocks: [
          "Le Contenu de l'Espace de travail comprend les messages des canaux, fils de discussion et messages directs, les fichiers du Drive et les pages du wiki. Il comprend aussi les tâches, routines, événements d'agenda et approbations, les instructions, paramètres et la mémoire des agents, ce que les agents écrivent et font, et les données que les agents lisent par l'intermédiaire des connecteurs, bases de données et ordinateurs que l'espace de travail connecte. Nous le traitons uniquement pour faire fonctionner l'espace de travail et ses agents tels que l'espace de travail les configure, pour le présenter aux membres de l'espace de travail, pour envoyer les notifications qu'ils demandent, pour fournir une assistance, pour assurer le fonctionnement et la sécurité du Service, et dans les cas de la section 6 où nous agissons pour notre propre compte.",
          "Le Contenu de l'Espace de travail appartient à l'espace de travail : les membres voient ce que ses canaux et autorisations permettent, et ses propriétaires et administrateurs le gèrent. Les propriétaires et les administrateurs de l'espace de travail peuvent voir tous les canaux, toutes les tâches et toutes les pages du wiki, y compris ceux qui sont privés. Ils ne peuvent pas lire les messages directs d'autres personnes. Les messages que vous avez publiés restent dans l'espace de travail après que vous l'avez quitté ou que vous avez supprimé votre compte, sauf si l'espace de travail les supprime.",
        ],
      },
      {
        id: "agents",
        heading: "5. Comment les agents traitent le Contenu de l'Espace de travail",
        blocks: [
          "Les agents sont des modèles d'IA qui lisent et agissent au sein de l'espace de travail. Le Contenu de l'Espace de travail quitte nos serveurs dans les cas suivants. Les entreprises qui le traitent pour nous sont énumérées à la section 9.",
          {
            list: [
              "**Entre les appareils et nos serveurs.** Tout ce qui transite entre nos serveurs et les navigateurs, applications et ordinateurs qui s'y connectent, Contenu de l'Espace de travail compris, passe par notre fournisseur de réseau, qui protège le Service contre les attaques. Pour ce faire, le fournisseur de réseau déchiffre ce trafic dans son centre de données le plus proche de chaque appareil et le traite pour notre compte.",
              "**Réponses.** Lorsqu'un agent travaille, il envoie le contexte dont il a besoin (le contexte de l'espace de travail, les instructions de l'agent, la conversation, la mémoire pertinente et les résultats de ses outils) au fournisseur de modèle choisi pour cet agent. Avec une clé d'API ajoutée par l'espace de travail, l'appel est effectué sous le compte propre de l'espace de travail et dans le cadre de son contrat avec ce fournisseur. Certains fournisseurs transmettent l'appel à l'entreprise qui conçoit ou héberge le modèle, laquelle le traite alors elle aussi selon les conditions de ce fournisseur. Avec un abonnement d'IA, tel que Claude ou ChatGPT, connecté à un agent, l'agent travaille sous le compte de la personne qui a connecté l'abonnement et selon les conditions du fournisseur.",
              "**Choix de l'agent qui répond.** Un modèle de routage lit un nouveau message, les noms et rôles des agents de l'espace de travail et la conversation récente afin de décider quel agent, le cas échéant, doit répondre. Il fonctionne chez TypeSafe ou, à titre subsidiaire, chez le fournisseur de modèle de l'espace de travail. Le routage n'accorde jamais aucune autorisation à un agent.",
              "**Mémoire.** Les agents conservent une mémoire des conversations (résumés, faits et enseignements) afin de s'améliorer au fil du temps. Certaines appréciations relatives à la mémoire (savoir si un élément mérite d'être conservé ou s'il contredit ce qu'un agent sait déjà) sont effectuées par TypeSafe. La mémoire peut être consultée et supprimée sur la page de l'agent, et elle est supprimée avec l'espace de travail.",
              "**Recherche.** Pour trouver des messages et documents connexes, du texte peut être converti en vecteurs (embeddings) par DeepInfra, Inc.",
              "**Connecteurs.** Lorsque l'espace de travail connecte un service (tel que GitHub, Google, Linear, Sentry, une boîte de réception e-mail ou tout serveur MCP), nous stockons ses jetons d'accès sous forme chiffrée et ne lisons ou n'écrivons dans ce service que dans les limites des périmètres que l'espace de travail a accordés à chaque agent. Le service connecté traite ces données selon ses propres conditions. Les connexions aux boîtes de réception Gmail et Outlook, ainsi qu'à Google Drive, Google Calendar, Google Sheets, Google Docs, Slack, Microsoft Teams, OneDrive, HubSpot, Salesforce, Zendesk, Asana, Figma, Intercom, Dropbox, Square, Instagram, Facebook, LinkedIn, YouTube, Pinterest, Reddit et WhatsApp, passent par Composio, qui traite ce que les agents y lisent et y écrivent.",
              "**L'e-mail propre aux agents.** Sur agentes.chat Cloud, un agent peut avoir sa propre adresse e-mail, active dès le départ. Tout le monde peut y écrire, sauf si l'espace de travail la désactive ou limite qui peut le faire. Les e-mails d'autres personnes peuvent tout de même arriver et être conservés, mais l'agent n'y répond pas. L'espace de travail peut aussi utiliser son propre domaine. Les e-mails qu'un agent reçoit et envoie font partie du Contenu de l'Espace de travail. MillionSend les reçoit, les conserve et les envoie pour nous, et les analyse, en partie avec des modèles d'IA, pour détecter le spam, les virus, le phishing et les tentatives de tromper l'agent.",
              "**Bases de données.** Les connexions aux bases de données sont en lecture seule. Les identifiants sont stockés sous forme chiffrée et chaque requête est vérifiée avant son exécution.",
              "**Ordinateurs connectés.** Lorsqu'une personne connecte un ordinateur, les agents peuvent y exécuter des commandes et y utiliser un navigateur, dans les limites des dossiers et autorisations définis sur cet ordinateur. L'affichage en direct du navigateur d'un agent passe par notre fournisseur de réseau et par la mémoire de nos serveurs, et n'est pas enregistré. Un résumé des étapes suivies par l'agent (telles que les adresses consultées et les actions effectuées) est conservé avec son travail afin que l'équipe puisse voir ce qu'il a fait.",
              "**L'ordinateur de l'espace de travail.** Sur agentes.chat Cloud, les agents d'un espace de travail travaillent sur un ordinateur que nous exploitons pour cet espace de travail, sur nos serveurs ou sur ceux d'un fournisseur d'hébergement, dans l'Union européenne ou aux États-Unis. Nous mesurons, par jour, la quantité de données que le navigateur, les outils d'IA et les autres programmes de chaque agent y envoient et y reçoivent. Le trafic des navigateurs et des programmes des agents sur cet ordinateur sort par des adresses que nous louons à un fournisseur de proxy, qui le transporte. L'ordinateur est effacé après la fin de l'abonnement agentes.chat de l'espace de travail, comme le décrivent les Conditions d'utilisation.",
              "**Assistance, pannes et sécurité.** Lorsque nous examinons une demande d'assistance, une panne ou un soupçon d'abus (section 6), un assistant d'IA qui travaille pour notre équipe peut lire l'élément en question. Cet élément est alors envoyé au fournisseur de modèle de l'assistant, Google ou le développeur de Claude, qui le traite aux États-Unis, et dans d'autres pays lorsqu'il y achemine une requête, selon ses propres conditions. Lorsqu'une personne de notre équipe lit l'élément avec un outil d'IA qu'elle utilise elle-même, l'élément est transmis au développeur de Claude par l'intermédiaire de cet outil.",
              "**Stockage, e-mail et notifications.** Les fichiers téléversés et les sauvegardes sont conservés chez nos fournisseurs de stockage. Les e-mails et les notifications sur téléphone qui citent un message passent par notre fournisseur d'e-mail et par Apple et Google. Une demande d'assistance que vous nous envoyez, avec ce que vous y joignez, parvient à notre équipe par e-mail.",
              "**Contrôles anti-abus.** Un évaluateur automatisé qui fonctionne chez TypeSafe lit un échantillon de ce que les agents ont fait. Nous ne conservons que son verdict.",
              "**Autres services d'IA que nous fournissons.** TypeSafe évalue aussi si une action d'un agent doit attendre une personne, choisit un modèle ou des outils pour une tâche, et lit le texte ou l'image d'un écran pour trouver sur quoi cliquer lorsqu'un agent utilise un ordinateur.",
              "**Messages vocaux et appels.** Un message vocal est converti en texte sur nos propres serveurs ou, lorsqu'ils ne peuvent pas le faire, par DeepInfra, Inc. Lors d'un appel avec un agent, notre fournisseur de services vocaux, ou notre propre logiciel sur les serveurs de notre fournisseur de réseau, convertit en texte ce que disent les personnes et en voix les réponses de l'agent. Le fournisseur de réseau achemine aussi le son et la vidéo d'un appel, et en réalise l'enregistrement lorsqu'une personne l'enregistre. Le texte d'un appel et son enregistrement font partie du Contenu de l'Espace de travail.",
              "**Recherche sur le web.** Lorsqu'un agent effectue une recherche sur le web, les mots qu'il recherche vont à un moteur de recherche : DuckDuckGo depuis nos serveurs, ou celui que l'agent ouvre dans son propre navigateur. Lorsqu'il ouvre une page, le site voit l'adresse qu'il a demandée, comme celle de tout visiteur.",
              "**Icônes des sites web.** Pour afficher l'icône d'un site web, nos serveurs la demandent à ce site par son seul domaine principal (example.com pour docs.example.com), environ une fois par jour au plus. Lorsque l'icône propre d'un site web très connu ne peut pas être obtenue, ils la demandent à la place au service d'icônes de DuckDuckGo, avec ce seul domaine, et n'envoient jamais à ce service le nom d'aucun autre site web. Aucune de ces deux demandes ne contient quoi que ce soit qui vous identifie, vous ou votre espace de travail.",
              "**GIF.** Lorsqu'un agent ou une personne recherche un GIF, les mots de la recherche vont au fournisseur de GIF, GIPHY.",
              "**WhatsApp.** Les messages entre une personne et l'assistant sur WhatsApp, avec ses réponses, ses fichiers et les approbations qu'il vous demande, passent par la plateforme WhatsApp Business de Meta, exploitée par Meta Platforms, Inc. ou Meta Platforms Ireland Limited, qui les achemine pour nous. Votre utilisation de WhatsApp lui-même relève des conditions et de la politique de confidentialité propres à WhatsApp.",
              "**Autres services.** Certaines fonctionnalités utilisent des services externes, qui ne reçoivent que ce dont ils ont besoin et fonctionnent selon leurs propres conditions : X, lorsque vous y mentionnez l'assistant, Google Meet ou Microsoft Teams, lorsque quelqu'un envoie l'assistant à une réunion, et des services qui résolvent des CAPTCHA pour les navigateurs des agents, qui reçoivent l'adresse de la page et les détails du CAPTCHA.",
            ],
          },
          "**Si vous êtes extérieur à l'espace de travail et échangez des e-mails avec l'un de ses agents :** l'adresse et la signature de l'agent vous indiquent à quel espace de travail il appartient. Pour le compte de cet espace de travail, nous traitons votre nom, votre adresse, ce que vous écrivez et les fichiers que vous envoyez. Cet espace de travail est responsable de ce que ses agents en font. Pour consulter, corriger ou supprimer ces données, adressez-vous à l'espace de travail ou écrivez à privacy@agentes.chat, et nous transmettrons votre demande.",
          "Les actions difficiles à annuler (telles que fusionner du code, déployer ou envoyer un message au nom d'une personne) n'attendent l'approbation d'une personne que si l'espace de travail a configuré cet agent pour la demander. Lorsqu'une personne extérieure écrit à l'adresse d'un agent, l'agent peut répondre seul, et sa réponse peut utiliser ses instructions et la description de l'espace de travail. S'il a consulté quelque chose dans l'espace de travail pour cette réponse, une personne de l'espace de travail lit la réponse en entier avant son envoi. Le texte provenant de l'extérieur de l'espace de travail (pages web, e-mails, fichiers) est signalé comme non fiable avant qu'un agent ne le lise.",
        ],
      },
      {
        id: "staff-access",
        heading: "6. Quand le personnel d'agentes.chat peut voir le Contenu de l'Espace de travail",
        blocks: [
          "Nous ne parcourons pas les espaces de travail. En dehors du fonctionnement de votre espace de travail que décrivent les sections 4 et 5, notre équipe et les assistants d'IA qui travaillent pour notre équipe ne lisent le Contenu de l'Espace de travail que :",
          {
            list: [
              "**À votre demande,** pour traiter une demande d'assistance qu'un membre de votre espace de travail nous a envoyée : depuis l'application, depuis l'adresse e-mail de son compte, ou par un autre moyen une fois que nous avons confirmé qu'elle est la sienne. Nous lisons ce sur quoi porte la demande, et pas plus que ce que peut voir le membre qui a fait la demande. Lorsque notre assistant d'IA répond, il ne répond qu'à l'adresse du compte de ce membre. À cette fin, un message direct n'est lu que lorsqu'une personne de cette conversation a fait la demande.",
              "**Pour réparer une panne,** lorsque quelque chose dans le Service a échoué ou s'est bloqué, par exemple le travail d'un agent qui s'est terminé par une erreur ou a cessé d'avancer. Nous lisons ce sur quoi porte cette défaillance, et jamais un message direct.",
              "**Pour des raisons de confiance et de sécurité,** afin de détecter des soupçons d'abus, de fraude, de contenu illicite ou de menace pour la sécurité du Service ou d'autres personnes et d'enquêter sur ceux-ci, ou afin de faire respecter nos Conditions d'utilisation. Nous pouvons le faire sans le dire à l'espace de travail sur le moment. Si nous restreignons un espace de travail ou un compte, nous disons pourquoi et comment le contester, sauf si l'ordre d'une autorité nous interdit de le dire. À cette fin, dans une conversation directe, nous ne lisons que ce qui a été dit à un agent ou par un agent, jamais les messages entre personnes, sauf si une personne de cette conversation les a signalés ou si la loi l'exige.",
              "**Lorsque la loi l'exige.**",
            ],
          },
          "À votre demande et pour réparer une panne, nous agissons sur les instructions de l'espace de travail. Pour des raisons de confiance et de sécurité, nous nous appuyons sur notre intérêt légitime à préserver la sécurité du Service et d'autres personnes (article 6, paragraphe 1, point f), du RGPD et article 7, IX, de la LGPD) et, lorsque la loi l'exige, sur cette obligation légale. Vous pouvez vous y opposer comme le décrivent les sections 11 et 12.",
          "Notre équipe et les assistants d'IA qui travaillent pour elle lisent avec des outils qui donnent un élément à la fois. Chaque lecture effectuée avec ces outils l'est pour l'une de ces raisons et est enregistrée avant d'avoir lieu : qui ou quoi a lu, quel élément, quand et pourquoi. Les personnes qui dirigent agentes.chat reçoivent ces enregistrements chaque matin. Une lecture de ce que votre espace de travail a écrit, effectuée avec ces outils à votre demande ou pour réparer une panne, apparaît aussi dans le journal d'audit de votre espace de travail : l'élément, de laquelle de ces raisons il s'agissait et, pour une demande, de qui (pour un message direct, seulement qu'une lecture a eu lieu et à la demande de qui). Une lecture effectuée avec eux pour des raisons de confiance et de sécurité y est notée lorsque l'enquête prend fin, et au plus tard sept jours après la lecture, sauf si la loi nous interdit de le dire. Lorsque ces outils donnent un nom ou le texte d'une erreur issus des enregistrements de compte et d'utilisation que décrit la section 3, cette lecture n'est enregistrée que de notre côté. Une personne de notre équipe peut aussi ouvrir, dans notre console d'opérateur et pour une raison enregistrée, ce que nos contrôles anti-abus ont évalué dans un espace de travail. Cette lecture est enregistrée de notre côté.",
          "Les personnes qui exploitent notre infrastructure, et les outils avec lesquels elles l'exploitent, peuvent accéder aux serveurs et bases de données qui stockent le Contenu de l'Espace de travail. Ils n'utilisent cet accès que pour assurer le fonctionnement du Service, par exemple pour restaurer des sauvegardes, ou pour respecter une obligation légale. Aucune de ces voies d'accès n'est utilisée pour constituer des profils, de la publicité ou des données d'entraînement.",
        ],
      },
      {
        id: "retention",
        heading: "7. Conservation",
        blocks: [
          {
            list: [
              "**Données de compte :** pendant toute la durée de vie du compte. Lorsque vous supprimez votre compte dans l'application, il est déconnecté partout immédiatement et supprimé 7 jours plus tard, sauf si vous le restaurez avant, et disparaît de nos sauvegardes dans un délai de 30 jours après cela, à l'exception des enregistrements que la loi nous impose de conserver. Tout espace de travail dont vous étiez l'unique membre est fermé au même moment, et son contenu est supprimé 7 jours plus tard comme décrit ci-après. Les espaces de travail dont vous faisiez partie conservent votre nom et votre adresse e-mail dans leurs journaux d'audit aussi longtemps que chacun d'eux existe.",
              "**Contenu de l'Espace de travail :** pendant toute la durée de vie de l'espace de travail, sauf les e-mails des agents (ci-dessous), et moins longtemps lorsque l'espace de travail supprime un contenu déterminé. Lorsque l'abonnement agentes.chat d'un espace de travail prend fin, son contenu reste disponible pendant 90 jours, puis est supprimé. Lorsqu'un propriétaire supprime un espace de travail, celui-ci est fermé pour tous immédiatement et son contenu est supprimé 7 jours plus tard, sauf si un propriétaire le restaure avant cette date, puis disparaît de nos sauvegardes dans les 30 jours qui suivent, à l'exception du contenu que nous devons conserver en vertu de la loi ou à titre de preuve d'abus (voir ci-dessous), et à l'exception des extraits que nous lisons pour l'assistance ou une enquête, qui suivent leur propre ligne ci-dessous.",
              "**E-mails des agents :** chaque conversation est supprimée 180 jours après son dernier message, ou avec son agent ou son espace de travail si cela arrive avant. Les copies présentes dans nos sauvegardes et chez MillionSend peuvent mettre jusqu'à 30 jours de plus à disparaître. L'enregistrement du travail de l'agent sur cette conversation, ce que des personnes ou des agents en ont repris ailleurs dans l'espace de travail et l'adresse d'un expéditeur que quelqu'un a marqué comme spam sont conservés avec les autres éléments du Contenu de l'Espace de travail.",
              "**Journaux :** journaux de requêtes et de sécurité pendant 90 jours au maximum. Les enregistrements d'utilisation des modèles (jetons et coût) pendant toute la durée de vie de l'espace de travail, car les budgets et les rapports d'utilisation en dépendent.",
              "**Statistiques :** aussi longtemps que nous en avons besoin pour comprendre et améliorer le Service. Lorsque votre compte est définitivement supprimé, nous faisons retirer par Himetrica votre adresse e-mail et l'identifiant du compte de vos statistiques de l'application. Les visites et les événements restent sans eux. Vous pouvez aussi écrire à privacy@agentes.chat à tout moment et nous les supprimerons ou les anonymiserons.",
              "**Demandes d'assistance :** ce que vous nous avez envoyé en demandant de l'aide, pendant 90 jours. L'e-mail dans lequel cela est arrivé reste dans la boîte aux lettres de notre équipe pendant 90 jours. Les images et les vidéos pendant 30 jours (sans compter la copie contenue dans cet e-mail).",
              "**Assistance et enquêtes :** ce que nous lisons pour répondre à une demande d'assistance ou pour examiner une panne ou un soupçon d'abus, ainsi que toute copie de cela dans notre fil de travail, pendant 90 jours au maximum après l'avoir lu, même si l'espace de travail le supprime plus tôt, sauf s'il s'agit d'une preuve d'abus (voir ci-dessous). Notre conclusion sur un cas, qui ne contient rien du contenu, reste avec l'enregistrement du cas. Notre enregistrement de chaque lecture effectuée avec les outils que décrit la section 6 (qui, quand, quel élément et pourquoi, jamais le contenu) pendant un an.",
              "**Données de facturation :** tant que vous payez pour un espace de travail, puis aussi longtemps que l'exige la législation fiscale et comptable.",
              "**Liste d'attente :** jusqu'à ce que vous soyez invité et pendant 12 mois après, ou jusqu'à ce que vous nous demandiez de vous en retirer.",
              "**WhatsApp :** notre service WhatsApp supprime le texte de chaque message que vous envoyez dès qu'il est traité, et le reste de son enregistrement de ce message au bout de 8 jours. Votre dernière réaction à chaque message de l'assistant est conservée seule jusqu'à 400 jours, pour qu'une nouvelle puisse la remplacer. Un message qu'un coéquipier a demandé à l'assistant de vous transmettre y attend jusqu'à 7 jours lorsque WhatsApp a d'abord besoin que vous touchiez un bouton. Ce que vous avez envoyé après avoir lié votre compte reste dans l'espace de travail en tant que Contenu de l'Espace de travail. Pour chaque message que nous vous envoyons, nous conservons pour la facturation quand il est parti, s'il est arrivé et ce qu'il a coûté, jamais son texte. L'enregistrement de votre numéro (le numéro et son pays, votre nom de profil, l'identifiant de Meta, votre langue et si vous avez envoyé stop) est conservé, que vous liiez votre compte ou non, y compris après que vous avez délié ou supprimé votre compte, jusqu'à ce que vous nous demandiez de le supprimer à privacy@agentes.chat.",
              "**Comptes que nous suspendons ou fermons pour abus :** nous pouvons conserver les enregistrements relatifs au compte et à l'abus au-delà de ces durées, y compris après une demande de suppression, aussi longtemps que nécessaire pour la constatation, l'exercice ou la défense de droits en justice, pour respecter nos obligations légales et pour empêcher les mêmes personnes d'abuser à nouveau du Service, en vertu de l'article 17, paragraphe 3, points b) et e), et de l'article 6, paragraphe 1, point f), du RGPD, ainsi que de l'article 7, VI et IX, et de l'article 16, I, de la LGPD.",
            ],
          },
        ],
      },
      {
        id: "security",
        heading: "8. Sécurité",
        blocks: [
          "Les données sont chiffrées en transit (TLS). Les clés des fournisseurs de modèles, les jetons des connecteurs et les identifiants des bases de données sont chiffrés par chiffrement d'enveloppe propre à chaque espace de travail et ne sont jamais renvoyés au navigateur ni aux applications. Les ordinateurs des espaces de travail situés sur des serveurs que nous exploitons nous-mêmes, ainsi que les sauvegardes de leurs fichiers, sont chiffrés au repos. L'accès aux systèmes de production est restreint et journalisé. Si nous avons connaissance d'une violation de données à caractère personnel, nous en informerons les espaces de travail concernés dans les meilleurs délais et dans les délais exigés par le RGPD et la LGPD.",
        ],
      },
      {
        id: "transfers",
        heading: "9. Transferts internationaux",
        blocks: [
          "Notre application et sa base de données fonctionnent aux États-Unis, et les fournisseurs nommés dans la présente politique traitent les données aux États-Unis, à l'exception des fournisseurs de modèle et des services connectés qu'un espace de travail choisit, et des entreprises auxquelles ils transmettent les appels, qui peuvent traiter des données dans d'autres pays selon leurs propres conditions, et à l'exception de DuckDuckGo, GIPHY, DeepInfra, Inc., Meta, Team Cymru, du registre du domaine d'un e-mail, de notre fournisseur de proxy, de notre fournisseur de services vocaux, du service push de l'éditeur de votre navigateur et de nos fournisseurs de stockage, dont nous n'indiquons pas la localisation. Le fournisseur de modèle de nos assistants d'IA (section 5) traite les données aux États-Unis, et dans d'autres pays lorsqu'il y achemine une requête. Les ordinateurs des espaces de travail fonctionnent aux États-Unis et dans l'Union européenne. Notre fournisseur de réseau traite le trafic dans son centre de données le plus proche de chaque appareil, aux États-Unis ou ailleurs. Himetrica est un service brésilien qui traite les données principalement aux États-Unis. TypeSafe traite les données aux États-Unis et dans d'autres régions où il opère. Lorsqu'un fournisseur traite des données en dehors des États-Unis, les garanties décrites ci-dessous s'appliquent.",
          "**Sous-traitants ultérieurs.** Ces entreprises traitent le Contenu de l'Espace de travail pour nous :",
          {
            list: [
              "**Notre fournisseur de réseau :** réseau, protection contre les attaques, et son, vidéo et enregistrements des appels. Localisation : les États-Unis et son centre de données le plus proche de chaque appareil.",
              "**Nos fournisseurs d'hébergement :** hébergement de l'application et de sa base de données, et des ordinateurs des espaces de travail. Localisation : États-Unis pour l'application et sa base de données, les États-Unis et l'Union européenne pour les ordinateurs des espaces de travail.",
              "**Notre fournisseur de proxy :** achemine le trafic internet des navigateurs et des programmes des agents sur les ordinateurs des espaces de travail.",
              "**Nos fournisseurs de stockage de fichiers et de stockage de sauvegardes :** stockage des fichiers téléversés et des sauvegardes de la base de données, et sauvegardes chiffrées des ordinateurs des espaces de travail.",
              "**MillionSend, un service de CODARI GLOBAL, LLC :** remise et réception des e-mails, les e-mails propres aux agents et les boîtes aux lettres de notre équipe, où arrivent les demandes d'assistance. Localisation : États-Unis.",
              "**TypeSafe :** services d'IA que nous fournissons : choix de l'agent qui répond, évaluation des souvenirs et des actions, lecture d'un écran, contrôles anti-abus. Localisation : États-Unis et autres régions où il opère.",
              "**DeepInfra, Inc. :** recherche (embeddings de texte).",
              "**DeepInfra, Inc. et notre fournisseur de services vocaux :** voix. DeepInfra convertit les messages vocaux en texte lorsque nos propres serveurs ne peuvent pas le faire. Le fournisseur de services vocaux convertit en texte ce que disent les personnes lors des appels avec des agents et en voix les réponses des agents.",
              "**Composio :** connexions aux services énumérés à la section 5. Localisation : États-Unis.",
              "**Apple Inc., Google LLC et le service push de l'éditeur de votre navigateur :** remise des notifications. Localisation : États-Unis pour Apple et Google.",
              "**Modèles d'IA (Claude et Gemini) :** fournis par Anthropic, qui développe Claude, et par Google LLC, pour les assistants d'IA pour l'assistance, les pannes et la sécurité, pour les outils d'IA que notre équipe utilise et pour les appels avec des agents. Localisation : États-Unis, et d'autres pays lorsqu'elles y acheminent une requête.",
              "**Meta Platforms, Inc. et Meta Platforms Ireland Limited :** la plateforme WhatsApp Business, qui achemine les messages entre les personnes et l'assistant sur WhatsApp.",
            ],
          },
          "Les fournisseurs de modèle et les services que votre espace de travail connecte avec sa propre clé, son propre abonnement ou son propre compte fonctionnent dans le cadre de votre propre contrat avec eux et ne figurent pas sur cette liste. Les autres services mentionnés dans la présente politique qui fonctionnent selon leurs propres conditions, tels que DuckDuckGo, GIPHY, X et Microsoft Clarity, n'y figurent pas non plus. Lorsque nous ajoutons ou remplaçons une entreprise, nous modifions cette liste, ainsi que la date en haut de la présente politique, avant que l'entreprise ne commence à traiter le Contenu de l'Espace de travail. La section 9 des Conditions d'utilisation indique comment vous y opposer. La liste complète des entreprises, qui nomme aussi notre fournisseur de réseau et nos fournisseurs d'hébergement, de stockage, de proxy et de services vocaux, est disponible sur demande à legal@agentes.chat. Lorsque nous remplaçons l'un de ces fournisseurs, cette liste indique qu'il a changé.",
          "**Transferts internationaux.** Les données sont transférées de manière continue, aussi longtemps que l'espace de travail ou le compte existe, pour fournir le Service. Pour les données de compte et pour ce que nous lisons pour notre propre compte (section 6), le responsable du traitement est AGENTESCHAT, LLC (privacy@agentes.chat). Pour le reste du Contenu de l'Espace de travail, c'est l'espace de travail, et nous sommes son sous-traitant. Nous partageons des données avec les sous-traitants ultérieurs énumérés ci-dessus et avec les fournisseurs nommés dans la présente politique, chacun pour la finalité qui y est indiquée. Lorsque des données à caractère personnel soumises au RGPD ou au RGPD du Royaume-Uni sont transférées vers un pays tiers, nous nous appuyons sur les clauses contractuelles types de la Commission européenne et sur l'Addendum du Royaume-Uni (UK Addendum). Pour le Contenu de l'Espace de travail soumis à la LGPD, les clauses contractuelles types approuvées par l'autorité brésilienne de protection des données (résolution 19/2024 de l'ANPD) font partie des Conditions d'utilisation, dont la section 9 couvre aussi les mesures de sécurité, et elles s'appliquent à tous les espaces de travail. Vos droits et la manière de les exercer figurent aux sections 11 et 12, y compris le droit de saisir l'ANPD.",
        ],
      },
      {
        id: "apps",
        heading: "10. Applications mobile et Mac",
        blocks: [
          "L'application mobile envoie des notifications par l'intermédiaire d'Apple et de Google. Une notification peut afficher le nom de l'auteur et le début du message, et vous choisissez les notifications que vous recevez. L'application Mac et les ordinateurs connectés conservent leur connexion sur l'appareil. La suppression de votre compte (également disponible dans les applications) déconnecte tous les appareils.",
        ],
      },
      {
        id: "gdpr",
        heading: "11. Vos droits au titre du RGPD",
        blocks: [
          "Si vous vous trouvez dans l'EEE ou au Royaume-Uni, vous pouvez demander l'accès, la rectification, l'effacement, la limitation et la portabilité, et vous opposer au traitement, et vous pouvez introduire une réclamation auprès de votre autorité de contrôle. Pour les données de compte, contactez-nous directement. Vous pouvez également corriger votre profil et supprimer votre compte vous-même dans l'application. Pour les données à caractère personnel contenues dans le Contenu de l'Espace de travail, contactez les propriétaires ou administrateurs de l'espace de travail, qui en est le responsable du traitement. Nous transmettrons à cet espace de travail les demandes que nous recevons et l'assisterons en qualité de sous-traitant. Pour ce que nous traitons en tant que responsable du traitement au titre de la section 6, écrivez-nous directement.",
        ],
      },
      {
        id: "lgpd",
        heading: "12. Vos droits au titre de la LGPD",
        blocks: [
          "Si vous vous trouvez au Brésil, la Lei Geral de Proteção de Dados vous confère les droits correspondants : confirmation de l'existence d'un traitement, accès, correction, anonymisation, blocage ou suppression, portabilité, information sur le partage et retrait du consentement. Les demandes passent par les mêmes canaux qu'à la section 11, et vous pouvez saisir l'ANPD. Notre équipe chargée de la confidentialité, joignable à privacy@agentes.chat, fait office de point de contact (encarregado).",
        ],
      },
      {
        id: "dpa",
        heading: "13. Conditions de traitement des données",
        blocks: [
          "Les conditions dans lesquelles nous traitons le Contenu de l'Espace de travail pour votre espace de travail figurent à la section 9 des Conditions d'utilisation : https://agentes.chat/fr/terms#data-protection. Elles comprennent les clauses contractuelles types, l'Addendum du Royaume-Uni (UK Addendum) et les clauses contractuelles types du Brésil, et s'appliquent à tous les espaces de travail, sans rien à demander ni à signer.",
        ],
      },
      {
        id: "cookies",
        heading: "14. Cookies et stockage local",
        blocks: [
          "L'espace de travail utilise des cookies et le stockage local pour maintenir votre connexion, protéger les formulaires et mémoriser des préférences telles que le thème et la langue. Le site public agentes.chat mémorise la langue que vous avez choisie. Tous deux utilisent également les cookies statistiques décrits ci-dessous. Nous ne déposons pas nous-mêmes de cookies publicitaires, mais dans les applications web et Mac, tant que les statistiques de l'application sont activées, Microsoft Clarity dépose ses propres cookies et ceux de Microsoft, que Microsoft peut utiliser d'un site à l'autre et à des fins publicitaires.",
          "**Cookies statistiques :** le site public et l'application partagent des cookies Himetrica, déposés sur notre propre domaine (hm_vid, hm_sid, hm_sts, hm_ref et hm_utm). Ils conservent un identifiant de visiteur aléatoire pendant 12 mois au maximum, votre visite jusqu'à 30 minutes après votre dernière activité, et le site et la campagne d'où vous venez jusqu'à la fermeture du navigateur. L'application mobile conserve les identifiants du visiteur et de la visite, ainsi que les statistiques pas encore envoyées, dans son propre stockage. Lorsque les statistiques de l'application attendent votre autorisation (section 3), l'application n'enregistre rien de tout cela avant de l'avoir reçue. Si vous désactivez les statistiques de l'application, l'application supprime ces cookies et identifiants et cesse de les utiliser tant que vous êtes connecté. Vos visites ultérieures du site public en reçoivent de nouveaux, qui ne sont pas rattachés à votre compte. Si votre navigateur envoie un signal Do Not Track ou Global Privacy Control, ni le site public ni l'application n'y utilisent ces cookies. Dans l'Espace économique européen, au Royaume-Uni et en Suisse, et lorsque nous ne pouvons pas déterminer votre pays, le site public ne les utilise qu'après votre accord. Si vous êtes arrivé par un lien de parrainage, une seule question vaut pour ces cookies et pour le cookie de parrainage. Le site conserve votre réponse sur votre appareil pendant 6 mois. Pour revenir sur votre oui et oublier tout parrainage, ouvrez https://agentes.chat/fr/privacy?forget-referral#cookies. Vous pouvez aussi supprimer ou bloquer ces cookies dans votre navigateur.",
          "**Cookie de parrainage :** lorsque vous ouvrez un lien de parrainage vers agentes.chat, notre service de facturation conserve le parrainage dans un cookie de votre navigateur pendant 60 jours, afin que la personne à qui appartient le lien soit créditée si vous vous abonnez. Dans l'Espace économique européen, au Royaume-Uni et en Suisse, nous ne le déposons qu'après votre accord sur agentes.chat. Tant que ce cookie est actif, le site conserve aussi sur votre appareil la remise du lien, pour vous afficher les prix après remise. Oublier le parrainage supprime les deux. Pour oublier le parrainage sur cet appareil, ouvrez https://agentes.chat/fr/privacy?forget-referral#cookies.",
        ],
      },
      {
        id: "children",
        heading: "15. Enfants",
        blocks: [
          "Le Service est un outil de travail destiné aux adultes. Il ne s'adresse pas aux personnes de moins de 18 ans, et nous ne collectons pas sciemment leurs données à caractère personnel. Si vous pensez qu'un mineur nous a fourni des données à caractère personnel, écrivez à privacy@agentes.chat et nous les supprimerons.",
        ],
      },
      {
        id: "changes",
        heading: "16. Modifications de la présente politique",
        blocks: [
          "Nous pouvons mettre à jour la présente politique. La version en vigueur figure toujours sur cette page. En cas de divergence entre une traduction et la version anglaise, la version anglaise prévaut, sauf disposition légale contraire.",
        ],
      },
      {
        id: "contact",
        heading: "17. Contact",
        blocks: [
          "AGENTESCHAT, LLC, exerçant sous le nom agentes.chat. Notifications : 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · privacy@agentes.chat. Les demandes relatives à la protection des données provenant de l'UE, du Royaume-Uni et du Brésil parviennent à notre équipe chargée de la confidentialité à la même adresse. Pour obtenir de l'aide concernant le Service, écrivez à support@agentes.chat. Pour toute autre question, écrivez à hello@agentes.chat.",
        ],
      },
    ],
  },
};
