import { plural } from "@agenteschat/i18n/format";
import { atHost, sentences } from "./en";
import type { EmailWords } from "./index";

/**
 * The emails in fr: whatever is here replaces English, word group by word group (`deepMerge`); write a count's
 * forms with `plural("fr", n, { one, few, many, other })` from `@agenteschat/i18n/format`.
 */
export const words: EmailWords = {
  sentBy: (host) => (host ? atHost("Envoyé par le serveur agentes.chat", "sur", host) : "Envoyé par agentes.chat."),
  fallback: "Le bouton ne fonctionne pas ? Copiez cette adresse dans votre navigateur :",
  help: {
    replyOrApp: ["Des questions ? Répondez à cet e-mail ou utilisez ", { b: "Nous contacter" }, " dans l'app."],
    app: ["Des questions ? Utilisez ", { b: "Nous contacter" }, " dans l'app."],
    write: (email) => ["Des questions ? Écrivez à ", { mail: email }, "."],
  },
  role: { owner: "propriétaire", member: "membre" },
  anAgent: "Un agent",
  someone: "Quelqu’un",
  verify: {
    subject: "Confirmez votre e-mail pour agentes.chat",
    preheader: "Un clic pour confirmer cette adresse. Le lien est valable une heure.",
    headline: "Confirmez votre e-mail",
    body: "Plus qu’une étape : confirmer que cette adresse est bien la vôtre.",
    button: "Confirmer l’e-mail",
    small: "Le lien est valable une heure. Si ce n’était pas vous, ignorez cet e-mail.",
    why: (host) =>
      host
        ? atHost("Vous recevez cet e-mail car cette adresse a servi à créer un compte", "sur", host)
        : "Vous recevez cet e-mail car cette adresse a servi à créer un compte sur agentes.chat.",
  },
  reset: {
    subject: "Réinitialisez votre mot de passe agentes.chat",
    preheader: "Choisissez un nouveau mot de passe. Le lien est valable une heure.",
    headline: "Choisissez un nouveau mot de passe",
    body: "Nous avons reçu une demande de réinitialisation du mot de passe pour cette adresse.",
    button: "Choisir un nouveau mot de passe",
    small: "Le lien est valable une heure. Si ce n’était pas vous, ignorez cet e-mail.",
    why: (host) =>
      host
        ? atHost(
            "Vous recevez cet e-mail car quelqu’un a demandé à réinitialiser le mot de passe de cette adresse",
            "sur",
            host,
          )
        : "Vous recevez cet e-mail car quelqu’un a demandé à réinitialiser le mot de passe de cette adresse sur agentes.chat.",
  },
  invitation: {
    subject: "Vous êtes invité dans un espace de travail sur agentes.chat",
    preheader: "Acceptez sous 7 jours, avec cette adresse e-mail.",
    headline: "Vous êtes invité dans un espace de travail",
    body: (inviter, email, org, role) =>
      inviter
        ? [
            { b: inviter },
            `${email ? ` (${email})` : ""} vous invite à rejoindre `,
            { b: org },
            ` en tant que ${role}.`,
          ]
        : [{ b: org }, ` vous invite en tant que ${role}.`],
    starts: (channels, agents) =>
      sentences(
        channels && ["Vous rejoindrez directement ", ...channels, "."],
        agents && ["Vous travaillerez avec ", ...agents, "."],
      ),
    more: (n) => `${n} autres`,
    arrive:
      "Quand vous rejoignez l’espace, votre IA trouve la tâche qui vous prend le plus de temps et propose un agent pour s’en charger.",
    noteFrom: (inviter, note) => [{ b: inviter ? `${inviter} : ` : "Son message : " }, `« ${note} »`],
    button: "Accepter l’invitation",
    small: "L’invitation est valable 7 jours. Acceptez-la avec cette adresse e-mail.",
    why: (org) => `Vous recevez cet e-mail car quelqu’un de ${org} a invité cette adresse.`,
    personal: {
      body: (inviter, email) =>
        inviter
          ? [
              { b: inviter },
              `${email ? ` (${email})` : ""} vous invite dans son espace de travail personnel sur agentes.chat.`,
            ]
          : "Vous êtes invité dans un espace de travail personnel sur agentes.chat.",
      why: () => "Vous recevez cet e-mail car quelqu’un a invité cette adresse dans son espace de travail personnel.",
    },
  },
  inviteRequest: {
    subject: "Quelqu’un demande une nouvelle invitation",
    preheader: "Son invitation a expiré. Vous pouvez en envoyer une nouvelle.",
    headline: "Quelqu’un demande une nouvelle invitation",
    body: (email, org) =>
      email
        ? [{ b: email }, " a ouvert une invitation expirée pour ", { b: org }, " et en demande une nouvelle."]
        : ["Une personne avec un lien d’invitation expiré pour ", { b: org }, " en demande un nouveau."],
    next: "Si vous attendez cette personne, envoyez-lui une nouvelle invitation.",
    button: "Envoyer une nouvelle invitation",
    why: (org) => `Vous recevez cet e-mail car vous avez créé cette invitation, ou vous gérez les membres de ${org}.`,
    personal: {
      body: (email) =>
        email
          ? [{ b: email }, " a ouvert une invitation expirée pour votre espace de travail et en demande une nouvelle."]
          : "Une personne avec un lien d’invitation expiré pour votre espace de travail en demande un nouveau.",
      why: () =>
        "Vous recevez cet e-mail car vous avez créé cette invitation, ou vous gérez qui fait partie de votre espace de travail.",
    },
  },
  calendar: {
    subject: "Vous êtes invité à un événement",
    preheader: (when) => `${when}. Voir dans l’agenda.`,
    headline: "Vous êtes invité à un événement",
    facts: { event: "Événement", when: "Quand", org: "Espace de travail", by: "Invité par" },
    someone: "Quelqu’un",
    button: "Voir l’événement",
    why: (org) => `Vous recevez cet e-mail car quelqu’un de ${org} vous a invité à un événement.`,
    personal: {
      why: () => "Vous recevez cet e-mail car quelqu’un de votre espace de travail vous a invité à un événement.",
    },
  },
  waitlist: {
    subject: "Confirmez votre place sur la liste d’attente d’agentes.chat",
    preheader: "Un clic et votre place est réservée.",
    headline: "Confirmez votre place sur la liste",
    body: (email) =>
      email
        ? ["Nous avons reçu une demande pour inscrire ", { b: email }, " sur la liste d’attente d’agentes.chat."]
        : "Nous avons reçu une demande pour inscrire cette adresse sur la liste d’attente d’agentes.chat.",
    button: "Confirmer mon e-mail",
    small: "Le lien est valable 48 heures. Si ce n’était pas vous, ignorez cet e-mail.",
    why: "Vous recevez cet e-mail car cette adresse a été inscrite sur la liste d’attente d’agentes.chat.",
  },
  partnerWaitlist: {
    subject: "Nous avons bien reçu votre inscription au Programme Partenaires",
    preheader: "Nous vous préviendrons à l’ouverture de la première promotion.",
    headline: "Nous avons bien reçu votre inscription",
    body: "Vous êtes sur la liste d’attente du Programme Partenaires d’agentes.chat. La première promotion n’est pas encore ouverte et aucune date n’est fixée.",
    next: "Nous allons étudier votre profil. À l’ouverture de la première promotion, nous vous préviendrons à cette adresse et sur WhatsApp.",
    why: "Vous recevez cet e-mail car cette adresse a été indiquée dans une inscription au Programme Partenaires d’agentes.chat. Si ce n’était pas vous, ignorez cet e-mail.",
  },
  earlyAccess: {
    subject: "Votre invitation à agentes.chat est arrivée",
    preheader: (days) => `Créez votre compte sous ${days} jours, avec cette adresse e-mail.`,
    headline: "Votre accès est prêt",
    body: (email) => [{ b: email }, " peut maintenant créer un compte et un espace de travail sur agentes.chat."],
    button: "Créer mon compte",
    small: (days) => `Le lien est valable ${days} jours, pour cette adresse uniquement.`,
    why: "Vous recevez cet e-mail car cette adresse est sur la liste d’attente d’agentes.chat, ou a été invitée sur agentes.chat.",
  },
  earlyAccessAllowed: {
    subject: "Vous pouvez maintenant créer votre propre espace de travail",
    preheader: "Connectez-vous avec le compte que vous avez déjà et configurez-le.",
    headline: "Créez votre propre espace de travail",
    body: (email) => ["Votre compte ", { b: email }, " peut maintenant créer son propre espace de travail."],
    button: "Créer mon espace de travail",
    why: "Vous recevez cet e-mail car ce compte a obtenu un accès anticipé à agentes.chat.",
  },
  budget: {
    subject: {
      warning: "Un agent a dépassé 80 % de son budget mensuel",
      exhausted: "Un agent s’est arrêté : budget mensuel atteint",
    },
    preheader: {
      warning: "À 100 %, il s’arrête jusqu’au mois prochain ou jusqu’à ce que la limite augmente.",
      exhausted: "Il ne répondra plus jusqu’au mois prochain ou jusqu’à ce que la limite augmente.",
    },
    headline: { warning: "Un agent a dépassé 80 % de son budget", exhausted: "Un agent a atteint son budget" },
    used: (pct, org) => `A utilisé ${pct} du budget de ce mois · ${org}`,
    warning:
      "À 100 %, il s’arrête et le signale dans le canal. Un admin peut modifier la limite sur la page de l’agent.",
    exhausted: "Il ne répondra plus jusqu’au mois prochain, ou jusqu’à ce qu’un admin relève la limite.",
    button: "Voir le budget",
    why: (org) => `Vous recevez cet e-mail car vous êtes propriétaire de cet agent, ou admin de ${org}.`,
    personal: {
      warning: "À 100 %, il s’arrête et vous prévient. Vous pouvez modifier la limite sur la page de l’agent.",
      exhausted:
        "Il ne répondra plus jusqu’au mois prochain, ou jusqu’à ce que vous releviez la limite sur la page de l’agent.",
      why: () => "Vous recevez cet e-mail car cet agent est l’un des vôtres.",
    },
  },
  diskFull: {
    subject: {
      warning: "Le disque d’un ordinateur est plein à 85 %",
      last: "Le disque d’un ordinateur est presque plein",
    },
    preheader: "Demandez à un agent d’effacer ce que plus personne n’utilise.",
    used: (used, size, computer, org) =>
      `${used} utilisés sur ${size} sur ${computer} (${org}). Une fois plein, les agents ne peuvent plus rien enregistrer.`,
    fills: "Demandez à un agent d’effacer les caches et les fichiers que personne n’utilise.",
    bigger: (gb) => `Une autre offre inclut ${gb} de stockage.`,
    button: "Voir ce qui prend la place",
    why: (org) => `Vous recevez cet e-mail parce que vous êtes propriétaire ou admin de ${org}.`,
  },
  digest: {
    subject: (n) =>
      plural("fr", n, {
        one: `${n} demande attend votre approbation`,
        other: `${n} demandes attendent votre approbation`,
      }),
    preheader: "Les demandes expirent après 24 heures, et rien ne s’exécute sans décision.",
    headline: (n) => plural("fr", n, { one: `${n} demande vous attend`, other: `${n} demandes vous attendent` }),
    body: (n, org) => [
      "Dans ",
      { b: org },
      plural("fr", n, {
        one: ", un agent a demandé à faire quelque chose que seule une personne peut approuver.",
        other: ", des agents ont demandé à faire des choses que seule une personne peut approuver.",
      }),
    ],
    age: (h) => `il y a ${h} h`,
    more: (k) => `Et ${k} de plus.`,
    button: (n) => plural("fr", n, { one: "Voir la demande", other: "Ouvrir les approbations" }),
    why: (org) => `Vous recevez cet e-mail car vous pouvez approuver ces demandes dans ${org}.`,
    personal: {
      body: (n) =>
        plural("fr", n, {
          one: "Un de vos agents a demandé à faire quelque chose qui nécessite votre approbation.",
          other: "Vos agents ont demandé à faire des choses qui nécessitent votre approbation.",
        }),
      why: (_org) => `Vous recevez cet e-mail car vous pouvez approuver ces demandes.`,
    },
  },
  ready: {
    subject: "L’ordinateur de vos agents est prêt",
    preheader: {
      ai: "Prochaine étape : connectez une IA pour que vos agents puissent réfléchir.",
      task: "Prochaine étape : confiez une première tâche à vos agents.",
      create: "Prochaine étape : créez votre premier agent.",
    },
    headline: "L’ordinateur de vos agents est prêt",
    computer: "L’ordinateur de vos agents",
    body: (org) => [
      "L’ordinateur de ",
      { b: org },
      " est allumé et configuré, avec un utilisateur dédié pour chaque agent.",
    ],
    next: "Prochaines étapes",
    steps: {
      ai: [
        "Connectez une IA.",
        "Connectez-vous avec votre abonnement Claude ou ChatGPT, l’abonnement de code d’une autre IA, ou une clé API. C’est avec elle que vos agents réfléchissent.",
      ],
      task: [
        "Confiez une première tâche.",
        "Dans #general, appelez un agent avec @ et dites ce dont vous avez besoin.",
      ],
      watch: [
        "Regardez-les travailler.",
        "Sur la page d’un agent, appuyez sur Ouvrir pour voir son ordinateur en direct.",
      ],
      create: ["Créez un agent.", "Il travaille sur cet ordinateur dès le départ."],
    },
    button: { ai: "Connecter une IA", task: "Confier une première tâche", create: "Créer un agent" },
    why: (org) => `Vous recevez cet e-mail car vous êtes propriétaire de ${org} sur agentes.chat.`,
    personal: {
      body: () => "L’ordinateur de vos agents est allumé et configuré, avec un utilisateur dédié pour chaque agent.",
      steps: {
        task: [
          "Confiez une première tâche.",
          "Ouvrez une conversation avec l’un de vos agents et dites ce dont vous avez besoin.",
        ],
      },
      why: () => "Vous recevez cet e-mail car cet espace de travail sur agentes.chat est le vôtre.",
    },
  },
  joinRequest: {
    subject: "Quelqu’un demande à rejoindre votre espace de travail",
    preheader: "Approuvez ou refusez. Rien ne se passe tant que vous n’avez pas répondu.",
    headline: "Une demande pour rejoindre vous attend",
    body: (org) => [
      "Cette personne a ouvert le lien d’invitation de ",
      { b: org },
      " et demande à rejoindre l’espace de travail.",
    ],
    outside: (by) => [
      "Cette personne travaille pour ",
      { b: by },
      " et demande à rejoindre en tant que collaborateur externe. Elle n’occupe aucune place dans votre offre.",
    ],
    note: "N’approuvez que les personnes que vous attendez.",
    approve: "Approuver",
    deny: "Refuser",
    why: (org) => `Vous recevez cet e-mail car vous êtes propriétaire ou admin de ${org}.`,
    personal: {
      body: () => "Cette personne a ouvert le lien d’invitation de votre espace de travail et demande à le rejoindre.",
      why: () => "Vous recevez cet e-mail car vous gérez qui rejoint votre espace de travail.",
    },
  },
  joinAnswer: {
    someone: "Quelqu’un",
    joined: {
      subject: "Votre demande pour rejoindre a été approuvée",
      preheader: "Vous y êtes. Ouvrez l’espace de travail pour commencer.",
      headline: "Vous y êtes",
      body: (who, org, role) => [
        `${who} a approuvé votre demande. Vous avez rejoint `,
        { b: org },
        ` en tant que ${role}.`,
      ],
      button: "Ouvrir l’espace de travail",
    },
    invited: {
      subject: "Votre demande pour rejoindre a été approuvée",
      preheader: "Plus qu’une étape : acceptez l’invitation sous 7 jours.",
      headline: "Approuvée : plus qu’une étape",
      body: (who, org) => [`${who} a approuvé votre demande pour rejoindre `, { b: org }, "."],
      next: "Acceptez l’invitation avec cette adresse e-mail sous 7 jours.",
      button: "Accepter l’invitation",
    },
    denied: {
      subject: "Votre demande pour rejoindre n’a pas été approuvée",
      preheader: "Quelqu’un de l’espace de travail l’a examinée et ne l’a pas approuvée.",
      headline: "Votre demande n’a pas été approuvée",
      body: (org) => ["Quelqu’un de ", { b: org }, " a examiné votre demande et ne l’a pas approuvée."],
      reason: (reason) => [{ b: "Son message : " }, `« ${reason} »`],
      small:
        "Si vous pensez qu’il s’agit d’une erreur, demandez à quelqu’un de cet espace de travail de vous inviter par e-mail.",
    },
    why: (org) => `Vous recevez cet e-mail car cette adresse a demandé à rejoindre ${org} sur agentes.chat.`,
    personal: {
      joined: { body: (who) => `${who} a approuvé votre demande. Vous êtes maintenant dans son espace de travail.` },
      invited: { body: (who) => `${who} a approuvé votre demande pour rejoindre son espace de travail.` },
      denied: {
        preheader: "La personne l’a examinée et ne l’a pas approuvée.",
        body: () => "La personne à qui vous l’avez demandé a examiné votre demande et ne l’a pas approuvée.",
        small: "Si vous pensez qu’il s’agit d’une erreur, demandez-lui de vous inviter par e-mail.",
      },
      why: () =>
        "Vous recevez cet e-mail car cette adresse a demandé à rejoindre un espace de travail personnel sur agentes.chat.",
    },
  },
  joinCode: {
    subject: (code) => `${code} est votre code agentes.chat`,
    preheader: "Saisissez-le sur la page pour demander à rejoindre. Il est valable 10 minutes.",
    headline: "Demander à rejoindre",
    body: (org) => ["Saisissez ce code sur la page pour demander à rejoindre ", { b: org }, "."],
    small: ["Il est valable 10 minutes. Si ce n’était pas vous, ", { nobr: "ignorez cet e-mail." }],
    why: (org) =>
      `Vous recevez cet e-mail car quelqu’un a saisi cette adresse pour demander à rejoindre ${org} sur agentes.chat.`,
    personal: {
      body: () => "Saisissez ce code sur la page pour demander à rejoindre cet espace de travail.",
      why: () =>
        "Vous recevez cet e-mail car quelqu’un a saisi cette adresse pour demander à rejoindre un espace de travail personnel sur agentes.chat.",
    },
  },
  deletionCode: {
    subjectWorkspace: (code) => `${code} est votre code pour supprimer un espace de travail`,
    subjectAccount: (code) => `${code} est votre code pour supprimer tout votre compte`,
    subjectReset: (code) => `${code} est votre code pour réinitialiser un espace de travail`,
    reset: (org) => [
      "Saisissez ce code pour réinitialiser l’espace de travail ",
      { b: org },
      ". Ses agents, conversations, fichiers et sa mémoire sont effacés aussitôt et définitivement, et il repart de zéro comme un nouvel espace.",
    ],
    whyReset: (org) =>
      `Vous recevez cet e-mail car votre compte a demandé la réinitialisation de ${org} sur agentes.chat.`,
    preheader: "Saisissez-le dans agentes.chat pour confirmer. Il est valable 10 minutes.",
    headline: {
      account: "Supprimer votre compte",
      workspace: "Supprimer un espace de travail",
      reset: "Réinitialiser un espace de travail",
    },
    workspace: (org) => [
      "Saisissez ce code pour supprimer l’espace de travail ",
      { b: org },
      ". Il passe aussitôt en lecture seule pour tout le monde et sera supprimé définitivement 7 jours plus tard.",
    ],
    account: (email) => [
      "Saisissez ce code pour supprimer tout le compte ",
      { b: email },
      ", pas seulement un espace de travail. Il est déconnecté partout aussitôt et sera supprimé définitivement 7 jours plus tard, et les espaces de travail dont vous êtes le seul membre se ferment avec lui.",
    ],
    whyWorkspace: (org) =>
      `Vous recevez cet e-mail car votre compte a demandé la suppression de ${org} sur agentes.chat.`,
    whyAccount: "Vous recevez cet e-mail car votre compte a demandé sa suppression sur agentes.chat.",
    personal: {
      workspace: (org) => [
        "Saisissez ce code pour supprimer votre espace de travail ",
        { b: org },
        ". Il passe aussitôt en lecture seule et sera supprimé définitivement 7 jours plus tard.",
      ],
    },
  },
  signInCode: {
    subject: (code) => `${code} est votre code pour vous connecter à agentes.chat`,
    preheader: "Saisissez-le sur la page de connexion. Il est valable 10 minutes.",
    headline: "Votre code de connexion",
    body: (email) => ["Saisissez ce code sur la page de connexion pour vous connecter au compte ", { b: email }, "."],
    support: (address) => [
      "Il est valable 10 minutes. Si ce n’était pas vous, ne le donnez à personne et écrivez à ",
      { mail: address },
      ".",
    ],
    noSupport:
      "Il est valable 10 minutes. Si ce n’était pas vous, ne le donnez à personne et prévenez les personnes qui gèrent ce serveur.",
    why: "Vous recevez cet e-mail car quelqu’un a demandé un code pour se connecter à votre compte agentes.chat.",
  },
  emailChange: {
    code: {
      subject: (code) => `${code} est votre code pour changer votre e-mail`,
      preheader: "Saisissez-le dans agentes.chat pour confirmer. Il est valable 10 minutes.",
      headline: "Changer votre e-mail",
      body: (email, newEmail) => [
        "Saisissez ce code pour remplacer l’e-mail du compte ",
        { b: email },
        " par ",
        { b: newEmail },
        ".",
      ],
      why: "Vous recevez cet e-mail car votre compte a demandé à changer d’e-mail sur agentes.chat.",
    },
    link: {
      subject: "Confirmez votre nouvel e-mail pour agentes.chat",
      preheader: "Un clic pour vous connecter avec cette adresse désormais. Le lien est valable une heure.",
      headline: "Confirmez votre nouvel e-mail",
      body: "Plus qu’une étape : confirmer que cette adresse est bien la vôtre. Votre compte se connectera ensuite avec elle.",
      button: "Confirmer le nouvel e-mail",
      small: "Le lien est valable une heure. Si ce n’était pas vous, ignorez cet e-mail.",
      why: "Vous recevez cet e-mail car quelqu’un a demandé à utiliser cette adresse pour un compte agentes.chat.",
    },
    changed: {
      subject: "L’e-mail de votre compte agentes.chat a changé",
      preheader: "Si ce n’était pas vous, vous pouvez récupérer cette adresse pendant 7 jours.",
      headline: "Votre e-mail a changé",
      body: (email, newEmail) => ["Le compte ", { b: email }, " se connecte désormais avec ", { b: newEmail }, "."],
      notYou: "Ce n’était pas vous ? Appuyez sur le bouton dans les 7 jours.",
      button: "Ce n’était pas moi",
      why: "Vous recevez cet e-mail car cette adresse était l’e-mail d’un compte agentes.chat.",
    },
  },
  deleting: {
    subject: (day) => `Un espace de travail dont vous êtes membre sera supprimé le ${day}`,
    preheader: "Il est en lecture seule pour l’instant. Un propriétaire peut encore le restaurer d’ici là.",
    headline: "Un espace de travail est en cours de suppression",
    body: (by, org, day, time) => [
      { b: by },
      " a supprimé l’espace de travail ",
      { b: org },
      `. Il est en lecture seule et disparaîtra définitivement le ${day} à ${time}.`,
    ],
    button: "Restaurer l’espace de travail",
    member: "Si c’est une erreur, demandez à un propriétaire de le restaurer.",
    why: (org) => `Vous recevez cet e-mail car vous êtes membre de ${org} sur agentes.chat.`,
    personal: {
      member: "Si c’est une erreur, demandez à la personne qui l’a supprimé de le restaurer.",
      why: () => "Vous recevez cet e-mail car vous êtes membre de cet espace de travail sur agentes.chat.",
    },
  },
  restored: {
    subject: "Un espace de travail dont vous êtes membre est de retour",
    preheader: "Un propriétaire l’a restauré. Il fonctionne à nouveau.",
    headline: "L’espace de travail est de retour",
    body: (by, org) => [{ b: by }, " a restauré ", { b: org }, "."],
    button: "Ouvrir l’espace de travail",
    why: (org) => `Vous recevez cet e-mail car vous êtes membre de ${org} sur agentes.chat.`,
    personal: {
      why: () => "Vous recevez cet e-mail car vous êtes membre de cet espace de travail sur agentes.chat.",
    },
  },
  appConnected: {
    subject: "Une app a été connectée à votre compte agentes.chat",
    preheader: "Elle peut lire et confier des tâches aux agents en votre nom, dans un espace de travail.",
    headline: "Une app a été connectée",
    body: (app, org) => [{ b: app }, " a maintenant accès à votre compte dans ", { b: org }, "."],
    note: "Ce n’est pas vous ? Déconnectez-la maintenant et changez votre mot de passe.",
    button: "Voir les apps connectées",
    why: (org) => `Vous recevez cet e-mail car une app a été connectée à votre compte dans ${org} sur agentes.chat.`,
    personal: {
      body: (app) => [{ b: app }, " a maintenant accès à votre compte dans votre espace de travail personnel."],
      why: () =>
        "Vous recevez cet e-mail car une app a été connectée à votre compte dans votre espace de travail personnel sur agentes.chat.",
    },
  },
  accountDeleting: {
    subject: (day) => `Votre compte agentes.chat sera supprimé le ${day}`,
    preheader: "Vous avez 7 jours pour changer d’avis.",
    headline: "Votre compte est en cours de suppression",
    body: (email, day, time) => [
      "Nous supprimerons le compte ",
      { b: email },
      ` le ${day} à ${time}. Il est déconnecté partout, et personne ne peut vous joindre ici jusqu’à votre retour.`,
    ],
    closes: (count, names) => [
      plural("fr", count, {
        one: "L’espace de travail dont vous étiez le seul membre vient de fermer et disparaît à la même date : ",
        other:
          "Les espaces de travail dont vous étiez le seul membre viennent de fermer et disparaissent à la même date : ",
      }),
      ...names,
      ".",
    ],
    undo: "Vous avez changé d’avis ? Connectez-vous avant cette date et appuyez sur Restaurer.",
    button: "Se connecter pour restaurer",
    why: "Vous recevez cet e-mail parce que cette adresse a un compte sur agentes.chat.",
  },
  accountDeleted: {
    subject: "Votre compte agentes.chat a été supprimé",
    preheader: "Il est déconnecté partout et ne peut plus se connecter.",
    headline: "Votre compte a été supprimé",
    body: (email) => ["Nous avons supprimé le compte ", { b: email }, "."],
    closes: (count, day, names) => [
      plural("fr", count, {
        one: `L’espace de travail dont vous étiez le seul membre est fermé et sera supprimé définitivement le ${day} : `,
        other: `Les espaces de travail dont vous étiez le seul membre sont fermés et seront supprimés définitivement le ${day} : `,
      }),
      ...names,
      ".",
    ],
    support: (address) => ["Si ce n’était pas vous, écrivez à ", { mail: address }, "."],
    noSupport: "Si ce n’était pas vous, prévenez les personnes qui gèrent ce serveur.",
    why: "Vous recevez cet e-mail car cette adresse avait un compte sur agentes.chat.",
  },
  autonomy: {
    subject: (day, stalls, noise) => `Agents le ${day} : ${stalls} blocages, ${noise} exécutions pour rien`,
    preheader: "Où les agents se sont arrêtés et où ils ont agi pour rien, comparé aux 7 jours précédents.",
    headline: (day) => `Blocages et bruit le ${day}`,
    body: "Tous les espaces de travail actifs de ce serveur, sur la journée UTC. Noms et chiffres uniquement.",
    stalls: "Blocages",
    noise: "Bruit",
    metric: {
      mentionNoRun: "Mentions qui n’ont réveillé personne",
      readOnly: "Exécutions en lecture seule",
      promiseUnkept: "Terminées avec du travail inachevé",
      promiseIgnored: "Toujours inachevé après la relance",
      handoffUnanswered: "Passages de relais sans réponse en 30 min",
      limitStops: "Arrêtés par une limite",
      personUnanswered: "Personnes sans réponse en 10 min",
      taskStartFailed: "Tâches en échec au démarrage",
      noiseRuns: "Exécutions pour rien",
      quietRuns: "Terminées sans un mot",
      ackReplies: "Réponses à un merci ou un ok",
      idleWakes: "Réveillés sans rien à faire",
      noiseTokens: "Leurs jetons",
      noiseCostNanoUsd: "Leur coût",
    },
    average: (average) => `moyenne sur 7 jours ${average}`,
    topStalls: "Le plus de blocages",
    topNoise: "Le plus d’exécutions pour rien, avec leur coût",
    table: (command) => ["Le tableau complet : ", command],
    why: "Vous recevez cet e-mail car cette adresse figure dans OPS_REPORT_EMAIL sur ce serveur.",
  },
  accountOpened: {
    subject: (plan) => `Plus de personnes peuvent utiliser votre compte ${plan}`,
    preheader: (plan) => `Ce qu'elles en font utilise votre forfait ${plan} et ses limites.`,
    headline: "Quelqu'un a changé qui peut utiliser votre compte d'IA",
    body: (by, account, plan) => [
      { b: by },
      ` a changé qui peut utiliser votre compte ${plan} `,
      { b: account },
      `. Ce qu'ils en font utilise votre forfait et ses limites.`,
    ],
    setting: "Permission",
    use: "Utiliser dans les agents",
    reply: "Répondre à tous",
    was: "Avant",
    now: "Maintenant",
    everyone: "Tout le monde dans le workspace",
    admins: "Vous et les administrateurs",
    onlyYou: "Vous seul",
    agentOwner: "Seul le propriétaire de l'agent",
    button: "Ouvrir les comptes d'IA",
    why: (org) =>
      `Vous recevez cet e-mail car vous avez connecté ce compte d'IA dans ${org} et quelqu'un d'autre a changé qui peut l'utiliser.`,
    personal: {
      why: () =>
        "Vous recevez cet e-mail car vous avez connecté ce compte d'IA et quelqu'un d'autre a changé qui peut l'utiliser.",
    },
  },
  planOpened: {
    subject: (plan) => `Plus de personnes peuvent parler à votre agent avec votre forfait ${plan}`,
    preheader: (plan) => `Leurs conversations utilisent votre forfait ${plan} et ses limites.`,
    headline: "Plus de personnes peuvent parler à votre agent",
    body: (by, agent, plan) => [
      { b: by },
      " a permis à plus de personnes de parler à ",
      { b: agent },
      `. Leurs conversations utilisent votre forfait ${plan} et ses limites.`,
    ],
    was: "Avant",
    now: "Maintenant",
    everyone: "Tout le monde dans le workspace",
    onlyYou: "Vous seul",
    you: "Vous",
    button: "Voir qui peut parler",
    why: (org) =>
      `Vous recevez cet e-mail car un de vos agents dans ${org} pense avec votre forfait et quelqu'un d'autre a changé qui peut lui parler.`,
    personal: {
      why: () =>
        "Vous recevez cet e-mail car un de vos agents pense avec votre forfait et quelqu’un d’autre a changé qui peut lui parler.",
    },
  },
  planWaiting: {
    subject: "Votre équipe attend",
    preheader: "Votre espace de travail est prêt. Il lui faut un abonnement agentes.chat pour démarrer.",
    headline: "Votre équipe attend",
    body: (agents, channels, routines) => {
      const a = plural("fr", agents, { one: `1 agent`, other: `${agents} agents` });
      const c = plural("fr", channels, { one: `1 canal`, other: `${channels} canaux` });
      const r = plural("fr", routines, { one: `1 routine`, other: `${routines} routines` });
      return routines > 0
        ? `${a}, ${c} et ${r} sont prêts. Il leur faut un abonnement agentes.chat pour démarrer.`
        : `${a} et ${c} sont prêts. Il leur faut un abonnement agentes.chat pour démarrer.`;
    },
    button: "Voir les abonnements agentes.chat",
    why: (org) => `Vous recevez cet e-mail parce que vous gérez ${org} sur agentes.chat.`,
    personal: {
      subject: "Vos agents attendent",
      headline: "Vos agents attendent",
      body: (agents, _channels, routines) => {
        const a = plural("fr", agents, { one: `1 agent`, other: `${agents} agents` });
        const r = plural("fr", routines, { one: `1 routine`, other: `${routines} routines` });
        return `Tout est prêt : ${routines > 0 ? `${a} et ${r}` : a}. Il ne manque qu’un abonnement agentes.chat.`;
      },
      why: () => "Vous recevez cet e-mail parce que cet espace de travail sur agentes.chat est le vôtre.",
    },
    picked: {
      first: {
        subject: "Votre premier agent est prêt et vous attend",
        preheader: "Votre IA a trouvé par où commencer. Il ne reste plus qu’à recruter.",
        headline: "Votre premier agent est prêt",
        body: (ai, agent, _feminine, role, today) => [
          ai ? `Votre ${ai} a trouvé par où commencer : ` : "Votre IA a trouvé par où commencer : ",
          { b: agent },
          ...(role ? [` (${role})`] : []),
          ...(today > 0
            ? [
                plural("fr", today, {
                  one: ", avec 1 livrable prêt pour aujourd’hui",
                  other: `, avec ${today} livrables prêts pour aujourd’hui`,
                }),
              ]
            : []),
          ". Il ne reste plus qu’à recruter.",
        ],
        button: "Recruter l’équipe",
        personal: { subject: "Votre premier agent est prêt et vous attend", button: "Recruter vos agents" },
      },
      later: {
        subject: (today) =>
          today > 1
            ? `Les ${today} premiers livrables ne sont pas encore lancés`
            : today === 1
              ? "Le premier livrable n’est pas encore lancé"
              : "Votre premier agent n’a pas encore commencé",
        preheader: "Recrutez aujourd’hui, le travail commence aujourd’hui.",
        headline: (today) =>
          today > 1
            ? `Les ${today} premiers livrables ne sont pas encore lancés`
            : today === 1
              ? "Le premier livrable n’est pas encore lancé"
              : "Votre premier agent n’a pas encore commencé",
        body: (agent, _feminine, today, org) =>
          today > 0
            ? ["Ce que ", { b: agent }, " livre dès le premier jour chez ", { b: org }, " :"]
            : [{ b: agent }, " attend toujours l’abonnement de ", { b: org }, " pour commencer."],
        button: "Recruter l’équipe",
        personal: {
          body: (agent, _feminine, today) =>
            today > 0
              ? ["Ce que ", { b: agent }, " livre dès le premier jour :"]
              : [{ b: agent }, " attend toujours votre abonnement pour commencer."],
          button: "Recruter vos agents",
        },
      },
    },
  },
  githubLinked: {
    subject: "Un compte GitHub a été associé à votre compte agentes.chat",
    preheader: "Si ce n’était pas vous, vous pouvez le dissocier pendant 7 jours.",
    headline: "Un compte GitHub a été associé",
    body: (login, day, time) => [
      "Le compte GitHub ",
      { b: login },
      ` a été associé à votre compte le ${day} à ${time}. Ses commentaires sur GitHub réveillent désormais des agents en votre nom.`,
    ],
    notYou:
      "Ce n’était pas vous ? Appuyez sur le bouton sous 7 jours. Le compte GitHub est dissocié et toutes les sessions de votre compte sont fermées.",
    button: "Ce n’était pas moi",
    why: "Vous recevez cet e-mail car un compte GitHub a été associé à votre compte agentes.chat.",
  },
  googleLinked: {
    subject: "Un compte Google a été associé à votre compte agentes.chat",
    headline: "Un compte Google a été associé",
    body: (login, day, time) => [
      "Le compte Google ",
      { b: login },
      ` a été connecté à votre compte le ${day} à ${time}. Lodi vous reconnaît désormais grâce à lui dans Google Meet. Il ne permet pas de se connecter à votre compte.`,
    ],
    notYou:
      "Ce n’était pas vous ? Appuyez sur le bouton sous 7 jours. Le compte Google est dissocié et toutes les sessions de votre compte sont fermées.",
    why: "Vous recevez cet e-mail car un compte Google a été associé à votre compte agentes.chat.",
  },
  surface: {
    linked: {
      subject: (surface) => `${surface} a été lié à votre compte agentes.chat`,
      preheader: "Votre assistant vous répond là-bas maintenant. Si ce n’était pas vous, déliez-le.",
      headline: (surface) => `${surface} a été lié`,
      body: (surface, display, org) => [
        { b: display },
        ` sur ${surface} parle maintenant à votre assistant dans `,
        { b: org },
        ".",
      ],
      notYou:
        "Ce n’était pas vous ? Déliez-le. Les messages venus de là n’atteignent plus votre compte, tout de suite.",
      button: "Délier",
      why: (surface) => `Vous recevez cet e-mail car ${surface} a été lié à votre compte agentes.chat.`,
      picture: "Votre assistant, maintenant aussi sur votre téléphone",
    },
    unlinked: {
      subject: (surface) => `${surface} a été délié de votre compte agentes.chat`,
      preheader: "Son identité a changé. Si c’était vous, liez-le à nouveau.",
      headline: (surface) => `${surface} a été délié`,
      body: (surface, display) => [{ b: display }, ` sur ${surface} a été délié parce que son identité a changé.`],
      next: "Si c’était vous, liez-le à nouveau.",
      button: "Lier à nouveau",
      why: (surface) => `Vous recevez cet e-mail car ${surface} était lié à votre compte agentes.chat.`,
      picture: "Votre assistant, plus sur votre téléphone",
    },
    request: {
      subject: (surface) => `Quelqu’un a demandé à lier ${surface} à votre compte agentes.chat`,
      preheader: "Confirmez dans l’app seulement si vous venez de le demander.",
      headline: (surface) => `Lier ${surface} à votre compte ?`,
      body: (surface, display) => [
        { b: display },
        ` sur ${surface} a demandé à parler à votre assistant en votre nom.`,
      ],
      onlyYou: (surface) =>
        `Confirmez seulement si c’est vous et que vous êtes sur ${surface} en ce moment. La conversation là-bas affiche deux chiffres. Saisissez-les dans l’app pour le lier.`,
      button: "Ouvrir l’app pour confirmer",
      small: "La demande est valable 10 minutes, avec un seul essai. Si ce n’était pas vous, ignorez cet e-mail.",
      why: (surface) =>
        `Vous recevez cet e-mail car quelqu’un sur ${surface} a demandé à lier votre compte agentes.chat.`,
    },
    shared: {
      subject: (surface) => `Un autre compte a été lié à votre ${surface}`,
      preheader: "Votre lien fonctionne comme avant. Si ce n’était pas vous, déliez le vôtre.",
      headline: (surface) => `Un autre compte sur votre ${surface}`,
      body: (surface, display) => [
        { b: display },
        ` sur ${surface} parle à votre assistant et vient aussi d’être lié à un autre compte agentes.chat. La personne qui écrit de là choisit le compte auquel elle parle.`,
      ],
      notYou:
        "Ce n’était pas vous ? Déliez le vôtre. Les messages venus de là n’atteignent plus votre compte, tout de suite.",
      button: "Délier le mien",
      why: (surface) => `Vous recevez cet e-mail car ${surface} est lié à votre compte agentes.chat.`,
    },
    code: {
      headline: "Créer votre compte",
      preheader: "Saisissez-le dans la conversation pour créer votre compte. Il est valable 10 minutes.",
      body: (surface, display) => [
        { b: display },
        ` sur ${surface} a demandé à créer un compte agentes.chat avec cette adresse. Si c’est vous, saisissez ce code dans la conversation là-bas.`,
      ],
      small: "Il est valable 10 minutes. Ne le donnez à personne. Si ce n’était pas vous, ignorez cet e-mail.",
      why: (surface) =>
        `Vous recevez cet e-mail car quelqu’un sur ${surface} a saisi cette adresse pour créer un compte agentes.chat.`,
    },
    codeAccount: {
      headline: "Lier votre compte",
      preheader: "Saisissez-le dans la conversation pour lier votre compte. Il est valable 10 minutes.",
      body: (surface, display) => [
        { b: display },
        ` sur ${surface} a demandé à parler à votre assistant en votre nom. Si c’est vous, saisissez ce code dans la conversation là-bas.`,
      ],
      small: "Il est valable 10 minutes. Ne le donnez à personne. Si ce n’était pas vous, ignorez cet e-mail.",
      why: (surface) =>
        `Vous recevez cet e-mail car quelqu’un sur ${surface} a demandé à lier votre compte agentes.chat.`,
    },
    unavailable: {
      subject: (surface) => `Votre assistant ne peut pas encore vous parler sur ${surface}`,
      preheader: "Rien n’a été lié. Un admin de votre espace de travail peut changer cela.",
      headline: (surface) => `${surface} n’a pas été lié`,
      body: (surface, display) => [
        { b: display },
        ` sur ${surface} a demandé à parler à votre assistant en votre nom. Dans vos espaces de travail, l’assistant ne vous est pas ouvert, donc rien n’a été lié.`,
      ],
      askAdmin:
        "Pour l’utiliser, demandez à un admin de votre espace de travail de laisser l’assistant vous parler. Puis redemandez depuis la conversation.",
      button: "Ouvrir agentes.chat",
      small: "Si ce n’était pas vous, ignorez cet e-mail.",
      why: (surface) =>
        `Vous recevez cet e-mail car quelqu’un sur ${surface} a demandé à lier votre compte agentes.chat.`,
      picture: "Votre assistant, pas encore sur votre téléphone",
    },
  },
  supportReply: {
    subject: "Une réponse à votre demande d’aide",
    preheader: "À propos de l’aide que vous avez demandée sur agentes.chat.",
    headline: "Une réponse à votre demande d’aide",
    answers: {
      received: "Nous avons bien reçu votre demande et nous l’examinons.",
      need_more:
        "Il nous faut plus de détails pour vous aider : ce que vous faisiez, ce que vous attendiez et ce qui s’est passé.",
      resolved: "Ce que vous avez signalé est corrigé.",
      handed_over: "Une personne a maintenant votre demande et va vous répondre.",
    },
    from: (host, ai) =>
      host
        ? atHost(
            ai
              ? "Un assistant IA a rédigé cette réponse pour les personnes qui gèrent le serveur agentes.chat"
              : "Réponse des personnes qui gèrent le serveur agentes.chat",
            "sur",
            host,
          )
        : ai
          ? "Un assistant IA d’agentes.chat a rédigé cette réponse."
          : "Réponse d’agentes.chat.",
    reply: (address) => ["Pour répondre, écrivez à ", { mail: address }, "."],
    why: "Vous recevez cet e-mail car vous avez demandé de l’aide sur agentes.chat.",
  },
};
