import { plural } from "@agenteschat/i18n/format";
import { atHost, sentences } from "./en";
import type { EmailWords } from "./index";

/**
 * The emails in it: whatever is here replaces English, word group by word group (`deepMerge`); write a count's
 * forms with `plural("it", n, { one, few, many, other })` from `@agenteschat/i18n/format`.
 */
export const words: EmailWords = {
  sentBy: (host) => (host ? atHost("Inviata dal server agentes.chat", "su", host) : "Inviata da agentes.chat."),
  fallback: "Il pulsante non funziona? Copia questo indirizzo nel browser:",
  help: {
    replyOrApp: ["Domande? Rispondi a questa email o usa ", { b: "Contattaci" }, " nell'app."],
    app: ["Domande? Usa ", { b: "Contattaci" }, " nell'app."],
    write: (email) => ["Domande? Scrivi a ", { mail: email }, "."],
  },
  role: { owner: "proprietario", member: "membro" },
  anAgent: "Un agente",
  someone: "Qualcuno",
  verify: {
    subject: "Conferma la tua email per agentes.chat",
    preheader: "Un clic per confermare questo indirizzo. Il link vale per un’ora.",
    headline: "Conferma la tua email",
    body: "Manca un solo passo: conferma che questo indirizzo è tuo.",
    button: "Conferma email",
    small: "Il link vale per un’ora. Se non sei stato tu, ignora questa email.",
    why: (host) =>
      host
        ? atHost("Ricevi questa email perché questo indirizzo è stato usato per registrarsi", "su", host)
        : "Ricevi questa email perché questo indirizzo è stato usato per registrarsi su agentes.chat.",
  },
  reset: {
    subject: "Reimposta la password di agentes.chat",
    preheader: "Scegli una nuova password. Il link vale per un’ora.",
    headline: "Scegli una nuova password",
    body: "Abbiamo ricevuto una richiesta per reimpostare la password di questo indirizzo.",
    button: "Scegli una nuova password",
    small: "Il link vale per un’ora. Se non sei stato tu, ignora questa email.",
    why: (host) =>
      host
        ? atHost(
            "Ricevi questa email perché qualcuno ha chiesto di reimpostare la password di questo indirizzo",
            "su",
            host,
          )
        : "Ricevi questa email perché qualcuno ha chiesto di reimpostare la password di questo indirizzo su agentes.chat.",
  },
  invitation: {
    subject: "Hai un invito per uno spazio di lavoro su agentes.chat",
    preheader: "Accetta entro 7 giorni, con questo indirizzo email.",
    headline: "Hai un invito per uno spazio di lavoro",
    body: (inviter, email, org, role) =>
      inviter
        ? [{ b: inviter }, `${email ? ` (${email})` : ""} ti ha invitato a entrare in `, { b: org }, ` come ${role}.`]
        : [{ b: org }, ` ti ha invitato a entrare come ${role}.`],
    starts: (channels, agents) =>
      sentences(channels && ["Entri subito in ", ...channels, "."], agents && ["Lavorerai con ", ...agents, "."]),
    more: (n) => `altri ${n}`,
    arrive: "Quando entri, la tua IA trova il compito che ti porta via più tempo e propone un agente che se ne occupi.",
    noteFrom: (inviter, note) => [{ b: inviter ? `${inviter}: ` : "Il suo messaggio: " }, `“${note}”`],
    button: "Accetta l’invito",
    small: "L’invito vale per 7 giorni. Accettalo con questo indirizzo email.",
    why: (org) => `Ricevi questa email perché qualcuno di ${org} ha invitato questo indirizzo.`,
    personal: {
      body: (inviter, email) =>
        inviter
          ? [
              { b: inviter },
              `${email ? ` (${email})` : ""} ti ha invitato nel suo spazio di lavoro personale su agentes.chat.`,
            ]
          : "Hai un invito per uno spazio di lavoro personale su agentes.chat.",
      why: () => "Ricevi questa email perché qualcuno ha invitato questo indirizzo nel suo spazio di lavoro personale.",
    },
  },
  inviteRequest: {
    subject: "Qualcuno ha chiesto un nuovo invito",
    preheader: "Il suo invito è scaduto. Puoi mandarne uno nuovo.",
    headline: "Qualcuno ha chiesto un nuovo invito",
    body: (email, org) =>
      email
        ? [{ b: email }, " ha aperto un invito scaduto per ", { b: org }, " e ne ha chiesto uno nuovo."]
        : ["Qualcuno con un link di invito scaduto per ", { b: org }, " ne ha chiesto uno nuovo."],
    next: "Se aspetti questa persona, mandale un nuovo invito.",
    button: "Manda un nuovo invito",
    why: (org) => `Ricevi questa email perché hai creato questo invito, o gestisci i membri di ${org}.`,
    personal: {
      body: (email) =>
        email
          ? [{ b: email }, " ha aperto un invito scaduto per il tuo spazio di lavoro e ne ha chiesto uno nuovo."]
          : "Qualcuno con un link di invito scaduto per il tuo spazio di lavoro ne ha chiesto uno nuovo.",
      why: () =>
        "Ricevi questa email perché hai creato questo invito, o ti occupi di chi fa parte del tuo spazio di lavoro.",
    },
  },
  calendar: {
    subject: "Sei invitato a un evento",
    preheader: (when) => `${when}. Vedilo nel calendario.`,
    headline: "Sei invitato a un evento",
    facts: { event: "Evento", when: "Quando", org: "Spazio di lavoro", by: "Invito da" },
    someone: "Qualcuno",
    button: "Vedi l’evento",
    why: (org) => `Ricevi questa email perché qualcuno di ${org} ti ha invitato a un evento.`,
    personal: {
      why: () => "Ricevi questa email perché qualcuno del tuo spazio di lavoro ti ha invitato a un evento.",
    },
  },
  waitlist: {
    subject: "Conferma il tuo posto nella lista d’attesa di agentes.chat",
    preheader: "Un clic e il tuo posto è salvato.",
    headline: "Conferma il tuo posto nella lista",
    body: (email) =>
      email
        ? ["Abbiamo ricevuto una richiesta per aggiungere ", { b: email }, " alla lista d’attesa di agentes.chat."]
        : "Abbiamo ricevuto una richiesta per aggiungere questo indirizzo alla lista d’attesa di agentes.chat.",
    button: "Conferma la mia email",
    small: "Il link vale per 48 ore. Se non sei stato tu, ignora questa email.",
    why: "Ricevi questa email perché questo indirizzo è stato inserito nella lista d’attesa di agentes.chat.",
  },
  partnerWaitlist: {
    subject: "Abbiamo ricevuto la tua iscrizione al Programma Partner",
    preheader: "Ti avviseremo quando si aprirà il primo gruppo.",
    headline: "Abbiamo ricevuto la tua iscrizione",
    body: "Sei nella lista d’attesa del Programma Partner di agentes.chat. Il primo gruppo non è ancora aperto e non ha una data.",
    next: "Valuteremo il tuo profilo. Quando si aprirà il primo gruppo, ti avviseremo a questo indirizzo e su WhatsApp.",
    why: "Ricevi questa email perché questo indirizzo è stato inserito in un’iscrizione al Programma Partner di agentes.chat. Se non sei stato tu, ignora questa email.",
  },
  earlyAccess: {
    subject: "Il tuo invito ad agentes.chat è arrivato",
    preheader: (days) => `Crea il tuo account entro ${days} giorni, con questo indirizzo email.`,
    headline: "Il tuo accesso è pronto",
    body: (email) => [{ b: email }, " ora può creare un account e uno spazio di lavoro su agentes.chat."],
    button: "Crea il mio account",
    small: (days) => `Il link vale per ${days} giorni, solo per questo indirizzo.`,
    why: "Ricevi questa email perché questo indirizzo è nella lista d’attesa di agentes.chat, o è stato invitato su agentes.chat.",
  },
  earlyAccessAllowed: {
    subject: "Ora puoi creare il tuo spazio di lavoro",
    preheader: "Accedi con l’account che hai già e configuralo.",
    headline: "Crea il tuo spazio di lavoro",
    body: (email) => ["Il tuo account ", { b: email }, " ora può creare il proprio spazio di lavoro."],
    button: "Crea il mio spazio di lavoro",
    why: "Ricevi questa email perché questo account ha ottenuto l’accesso anticipato ad agentes.chat.",
  },
  budget: {
    subject: {
      warning: "Un agente ha superato l’80% del budget mensile",
      exhausted: "Un agente si è fermato: budget mensile raggiunto",
    },
    preheader: {
      warning: "Al 100% si ferma fino al mese prossimo o finché il limite non sale.",
      exhausted: "Non risponderà fino al mese prossimo o finché il limite non sale.",
    },
    headline: { warning: "Un agente ha superato l’80% del budget", exhausted: "Un agente ha raggiunto il budget" },
    used: (pct, org) => `Usato il ${pct} del budget di questo mese · ${org}`,
    warning: "Al 100% si ferma e lo scrive nel canale. Un admin può cambiare il limite nella pagina dell’agente.",
    exhausted: "Non risponderà fino al mese prossimo, o finché un admin non alza il limite.",
    button: "Vedi il budget",
    why: (org) => `Ricevi questa email perché sei il proprietario di questo agente, o un admin di ${org}.`,
    personal: {
      warning: "Al 100% si ferma e te lo dice. Puoi cambiare il limite nella pagina dell’agente.",
      exhausted: "Non risponderà fino al mese prossimo, o finché non alzi il limite nella pagina dell’agente.",
      why: () => "Ricevi questa email perché questo agente è uno dei tuoi.",
    },
  },
  diskFull: {
    subject: { warning: "Il disco di un computer è pieno all’85%", last: "Il disco di un computer è quasi pieno" },
    preheader: "Chiedi a un agente di cancellare ciò che nessuno usa più.",
    used: (used, size, computer, org) =>
      `${used} su ${size} in uso su ${computer} (${org}). Quando è pieno, gli agenti non possono salvare più nulla.`,
    fills: "Chiedi a un agente di cancellare le cache e i file che nessuno usa.",
    bigger: (gb) => `Un altro piano include ${gb} di archiviazione.`,
    button: "Vedi cosa occupa spazio",
    why: (org) => `Ricevi questa email perché sei proprietario o admin di ${org}.`,
  },
  digest: {
    subject: (n) =>
      plural("it", n, {
        one: "Una richiesta aspetta la tua approvazione",
        other: `${n} richieste aspettano la tua approvazione`,
      }),
    preheader: "Le richieste scadono dopo 24 ore, e nulla parte senza una decisione.",
    headline: (n) => plural("it", n, { one: "Una richiesta ti aspetta", other: `${n} richieste ti aspettano` }),
    body: (n, org) => [
      "In ",
      { b: org },
      plural("it", n, {
        one: ", un agente ha chiesto di fare qualcosa che solo una persona può approvare.",
        other: ", alcuni agenti hanno chiesto di fare cose che solo una persona può approvare.",
      }),
    ],
    age: (h) => `${h} h fa`,
    more: (k) => `E altre ${k}.`,
    button: (n) => plural("it", n, { one: "Vedi la richiesta", other: "Apri le approvazioni" }),
    why: (org) => `Ricevi questa email perché puoi approvare queste richieste in ${org}.`,
    personal: {
      body: (n) =>
        plural("it", n, {
          one: "Uno dei tuoi agenti ha chiesto di fare qualcosa che richiede la tua approvazione.",
          other: "I tuoi agenti hanno chiesto di fare cose che richiedono la tua approvazione.",
        }),
      why: (_org) => `Ricevi questa email perché puoi approvare queste richieste.`,
    },
  },
  ready: {
    subject: "Il computer dei tuoi agenti è pronto",
    preheader: {
      ai: "Prossimo passo: collega un’IA, così i tuoi agenti possono ragionare.",
      task: "Prossimo passo: dai una prima attività ai tuoi agenti.",
      create: "Prossimo passo: crea il tuo primo agente.",
    },
    headline: "Il computer dei tuoi agenti è pronto",
    computer: "Il computer dei tuoi agenti",
    body: (org) => ["Il computer di ", { b: org }, " è acceso e configurato, con un utente tutto suo per ogni agente."],
    next: "Prossimi passi",
    steps: {
      ai: [
        "Collega un’IA.",
        "Accedi con il tuo piano Claude o ChatGPT, il piano per programmare di un’altra IA, o una chiave API. I tuoi agenti ragionano con quella.",
      ],
      task: ["Dai una prima attività.", "In #general, chiama un agente con @ e scrivi di cosa hai bisogno."],
      watch: ["Guardali lavorare.", "Nella pagina di un agente, premi Apri per vedere il suo computer dal vivo."],
      create: ["Crea un agente.", "Lavora su questo computer fin dall’inizio."],
    },
    button: { ai: "Collega un’IA", task: "Dai una prima attività", create: "Crea un agente" },
    why: (org) => `Ricevi questa email perché sei il proprietario di ${org} su agentes.chat.`,
    personal: {
      body: () => "Il computer dei tuoi agenti è acceso e configurato, con un utente tutto suo per ogni agente.",
      steps: {
        task: [
          "Dai una prima attività.",
          "Apri una conversazione con uno dei tuoi agenti e scrivi di cosa hai bisogno.",
        ],
      },
      why: () => "Ricevi questa email perché questo spazio di lavoro su agentes.chat è tuo.",
    },
  },
  joinRequest: {
    subject: "Qualcuno chiede di entrare nel tuo spazio di lavoro",
    preheader: "Approva o rifiuta. Non succede nulla finché non rispondi.",
    headline: "C’è una richiesta di accesso in attesa",
    body: (org) => ["Una persona ha aperto il link di invito di ", { b: org }, " e ha chiesto di entrare."],
    outside: (by) => [
      "Questa persona lavora per ",
      { b: by },
      " e chiede di entrare come collaboratore esterno. Non occupa un posto nel tuo piano.",
    ],
    note: "Approva solo le persone che aspetti.",
    approve: "Approva",
    deny: "Rifiuta",
    why: (org) => `Ricevi questa email perché sei proprietario o admin di ${org}.`,
    personal: {
      body: () => "Una persona ha aperto il link di invito del tuo spazio di lavoro e ha chiesto di entrare.",
      why: () => "Ricevi questa email perché ti occupi di chi entra nel tuo spazio di lavoro.",
    },
  },
  joinAnswer: {
    someone: "Qualcuno",
    joined: {
      subject: "La tua richiesta di accesso è stata approvata",
      preheader: "Sei dentro. Apri lo spazio di lavoro per iniziare.",
      headline: "Sei dentro",
      body: (who, org, role) => [`${who} ha approvato la tua richiesta. Sei entrato in `, { b: org }, ` come ${role}.`],
      button: "Apri lo spazio di lavoro",
    },
    invited: {
      subject: "La tua richiesta di accesso è stata approvata",
      preheader: "Manca un passo: accetta l’invito entro 7 giorni.",
      headline: "Approvata: manca un passo",
      body: (who, org) => [`${who} ha approvato la tua richiesta di entrare in `, { b: org }, "."],
      next: "Accetta l’invito con questo indirizzo email entro 7 giorni.",
      button: "Accetta l’invito",
    },
    denied: {
      subject: "La tua richiesta di accesso non è stata approvata",
      preheader: "Qualcuno dello spazio di lavoro l’ha vista e non l’ha approvata.",
      headline: "La tua richiesta non è stata approvata",
      body: (org) => ["Qualcuno di ", { b: org }, " ha visto la tua richiesta e non l’ha approvata."],
      reason: (reason) => [{ b: "Il suo messaggio: " }, `“${reason}”`],
      small: "Se pensi che sia un errore, chiedi a qualcuno lì di invitarti via email.",
    },
    why: (org) => `Ricevi questa email perché questo indirizzo ha chiesto di entrare in ${org} su agentes.chat.`,
    personal: {
      joined: { body: (who) => `${who} ha approvato la tua richiesta. Ora sei nel suo spazio di lavoro.` },
      invited: { body: (who) => `${who} ha approvato la tua richiesta di entrare nel suo spazio di lavoro.` },
      denied: {
        preheader: "Questa persona l’ha vista e non l’ha approvata.",
        body: () => "La persona a cui l’hai chiesto ha visto la tua richiesta e non l’ha approvata.",
        small: "Se pensi che sia un errore, chiedile di invitarti via email.",
      },
      why: () =>
        "Ricevi questa email perché questo indirizzo ha chiesto di entrare in uno spazio di lavoro personale su agentes.chat.",
    },
  },
  joinCode: {
    subject: (code) => `${code} è il tuo codice agentes.chat`,
    preheader: "Inseriscilo nella pagina per chiedere di entrare. Vale per 10 minuti.",
    headline: "Chiedi di entrare",
    body: (org) => ["Inserisci questo codice nella pagina per chiedere di entrare in ", { b: org }, "."],
    small: ["Vale per 10 minuti. Se non sei stato tu, ", { nobr: "ignora questa email." }],
    why: (org) =>
      `Ricevi questa email perché qualcuno ha inserito questo indirizzo per chiedere di entrare in ${org} su agentes.chat.`,
    personal: {
      body: () => "Inserisci questo codice nella pagina per chiedere di entrare in questo spazio di lavoro.",
      why: () =>
        "Ricevi questa email perché qualcuno ha inserito questo indirizzo per chiedere di entrare in uno spazio di lavoro personale su agentes.chat.",
    },
  },
  deletionCode: {
    subjectWorkspace: (code) => `${code} è il tuo codice per eliminare uno spazio di lavoro`,
    subjectAccount: (code) => `${code} è il tuo codice per eliminare tutto il tuo account`,
    subjectReset: (code) => `${code} è il tuo codice per reimpostare uno spazio di lavoro`,
    reset: (org) => [
      "Inserisci questo codice per reimpostare lo spazio di lavoro ",
      { b: org },
      ". I suoi agenti, conversazioni, file e memoria vengono cancellati subito e per sempre, e riparte da zero come uno nuovo.",
    ],
    whyReset: (org) => `Ricevi questa email perché il tuo account ha chiesto di reimpostare ${org} su agentes.chat.`,
    preheader: "Inseriscilo in agentes.chat per confermare. Vale per 10 minuti.",
    headline: {
      account: "Elimina il tuo account",
      workspace: "Elimina uno spazio di lavoro",
      reset: "Reimposta uno spazio di lavoro",
    },
    workspace: (org) => [
      "Inserisci questo codice per eliminare lo spazio di lavoro ",
      { b: org },
      ". Diventa subito di sola lettura per tutti e viene eliminato per sempre 7 giorni dopo.",
    ],
    account: (email) => [
      "Inserisci questo codice per eliminare tutto l’account ",
      { b: email },
      ", non solo uno spazio di lavoro. Viene disconnesso subito ovunque ed eliminato per sempre 7 giorni dopo, e gli spazi di lavoro in cui ci sei solo tu si chiudono insieme a lui.",
    ],
    whyWorkspace: (org) => `Ricevi questa email perché il tuo account ha chiesto di eliminare ${org} su agentes.chat.`,
    whyAccount: "Ricevi questa email perché il tuo account ha chiesto di essere eliminato su agentes.chat.",
    personal: {
      workspace: (org) => [
        "Inserisci questo codice per eliminare il tuo spazio di lavoro ",
        { b: org },
        ". Diventa subito di sola lettura e viene eliminato per sempre 7 giorni dopo.",
      ],
    },
  },
  signInCode: {
    subject: (code) => `${code} è il tuo codice per accedere ad agentes.chat`,
    preheader: "Inseriscilo nella pagina di accesso. Vale 10 minuti.",
    headline: "Il tuo codice di accesso",
    body: (email) => ["Inserisci questo codice nella pagina di accesso per entrare nell'account ", { b: email }, "."],
    support: (address) => [
      "Vale 10 minuti. Se non sei stato tu, non darlo a nessuno e scrivi a ",
      { mail: address },
      ".",
    ],
    noSupport: "Vale 10 minuti. Se non sei stato tu, non darlo a nessuno e avvisa chi gestisce questo server.",
    why: "Ricevi questa email perché qualcuno ha chiesto un codice per accedere al tuo account agentes.chat.",
  },
  emailChange: {
    code: {
      subject: (code) => `${code} è il tuo codice per cambiare la tua email`,
      preheader: "Inseriscilo in agentes.chat per confermare. Vale per 10 minuti.",
      headline: "Cambia la tua email",
      body: (email, newEmail) => [
        "Inserisci questo codice per cambiare l’email dell’account ",
        { b: email },
        " in ",
        { b: newEmail },
        ".",
      ],
      why: "Ricevi questa email perché il tuo account ha chiesto di cambiare email su agentes.chat.",
    },
    link: {
      subject: "Conferma la tua nuova email per agentes.chat",
      preheader: "Un clic e d’ora in poi accedi con questo indirizzo. Il link vale per un’ora.",
      headline: "Conferma la tua nuova email",
      body: "Manca un passo: conferma che questo indirizzo è tuo. Da lì in poi il tuo account accede con questo.",
      button: "Conferma la nuova email",
      small: "Il link vale per un’ora. Se non sei stato tu, ignora questa email.",
      why: "Ricevi questa email perché qualcuno ha chiesto di usare questo indirizzo per un account agentes.chat.",
    },
    changed: {
      subject: "L’email del tuo account agentes.chat è cambiata",
      preheader: "Se non sei stato tu, puoi riavere questo indirizzo per 7 giorni.",
      headline: "La tua email è cambiata",
      body: (email, newEmail) => ["L’account ", { b: email }, " ora accede con ", { b: newEmail }, "."],
      notYou: "Non sei stato tu? Premi il pulsante entro 7 giorni.",
      button: "Non ero io",
      why: "Ricevi questa email perché questo indirizzo era l’email di un account agentes.chat.",
    },
  },
  deleting: {
    subject: (day) => `Uno spazio di lavoro di cui fai parte verrà eliminato il ${day}`,
    preheader: "Ora è di sola lettura. Un proprietario può ancora ripristinarlo fino ad allora.",
    headline: "Uno spazio di lavoro sta per essere eliminato",
    body: (by, org, day, time) => [
      { b: by },
      " ha eliminato lo spazio di lavoro ",
      { b: org },
      `. Ora è di sola lettura e sparirà per sempre il ${day} alle ${time}.`,
    ],
    button: "Ripristina lo spazio di lavoro",
    member: "Se è un errore, chiedi a un proprietario di ripristinarlo.",
    why: (org) => `Ricevi questa email perché fai parte di ${org} su agentes.chat.`,
    personal: {
      member: "Se è un errore, chiedi a chi l’ha eliminato di ripristinarlo.",
      why: () => "Ricevi questa email perché fai parte di questo spazio di lavoro su agentes.chat.",
    },
  },
  restored: {
    subject: "Uno spazio di lavoro di cui fai parte è tornato",
    preheader: "Un proprietario l’ha ripristinato. Funziona di nuovo.",
    headline: "Lo spazio di lavoro è tornato",
    body: (by, org) => [{ b: by }, " ha ripristinato ", { b: org }, "."],
    button: "Apri lo spazio di lavoro",
    why: (org) => `Ricevi questa email perché fai parte di ${org} su agentes.chat.`,
    personal: {
      why: () => "Ricevi questa email perché fai parte di questo spazio di lavoro su agentes.chat.",
    },
  },
  appConnected: {
    subject: "Un’app è stata collegata al tuo account agentes.chat",
    preheader: "Può leggere e mandare attività agli agenti a nome tuo in uno spazio di lavoro.",
    headline: "Un’app è stata collegata",
    body: (app, org) => [{ b: app }, " ora ha accesso al tuo account in ", { b: org }, "."],
    note: "Non l’hai collegata tu? Scollegala subito e cambia la password.",
    button: "Vedi le app collegate",
    why: (org) => `Ricevi questa email perché un’app è stata collegata al tuo account in ${org} su agentes.chat.`,
    personal: {
      body: (app) => [{ b: app }, " ora ha accesso al tuo account nel tuo spazio di lavoro personale."],
      why: () =>
        "Ricevi questa email perché un’app è stata collegata al tuo account nel tuo spazio di lavoro personale su agentes.chat.",
    },
  },
  accountDeleting: {
    subject: (day) => `Il tuo account agentes.chat verrà eliminato il ${day}`,
    preheader: "Hai 7 giorni per cambiare idea.",
    headline: "Il tuo account è in fase di eliminazione",
    body: (email, day, time) => [
      "Elimineremo l’account ",
      { b: email },
      ` il ${day} alle ${time}. È disconnesso ovunque e nessuno può raggiungerti qui finché non torni.`,
    ],
    closes: (count, names) => [
      plural("it", count, {
        one: "Lo spazio di lavoro in cui c’eri solo tu si è chiuso ora e sparisce nella stessa data: ",
        other: "Gli spazi di lavoro in cui c’eri solo tu si sono chiusi ora e spariscono nella stessa data: ",
      }),
      ...names,
      ".",
    ],
    undo: "Hai cambiato idea? Accedi prima di quella data e premi Ripristina.",
    button: "Accedi per ripristinare",
    why: "Hai ricevuto questa email perché questo indirizzo ha un account su agentes.chat.",
  },
  accountDeleted: {
    subject: "Il tuo account agentes.chat è stato eliminato",
    preheader: "È disconnesso ovunque e non può più accedere.",
    headline: "Il tuo account è stato eliminato",
    body: (email) => ["Abbiamo eliminato l’account ", { b: email }, "."],
    closes: (count, day, names) => [
      plural("it", count, {
        one: `Lo spazio di lavoro in cui c’eri solo tu è chiuso e verrà eliminato per sempre il ${day}: `,
        other: `Gli spazi di lavoro in cui c’eri solo tu sono chiusi e verranno eliminati per sempre il ${day}: `,
      }),
      ...names,
      ".",
    ],
    support: (address) => ["Se non sei stato tu, scrivi a ", { mail: address }, "."],
    noSupport: "Se non sei stato tu, avvisa chi gestisce questo server.",
    why: "Ricevi questa email perché questo indirizzo aveva un account su agentes.chat.",
  },
  autonomy: {
    subject: (day, stalls, noise) => `Agenti il ${day}: ${stalls} blocchi, ${noise} esecuzioni a vuoto`,
    preheader: "Dove gli agenti si sono fermati e dove hanno agito per niente, rispetto ai 7 giorni prima.",
    headline: (day) => `Blocchi e rumore il ${day}`,
    body: "Ogni spazio di lavoro attivo su questo server, nella giornata UTC. Solo nomi e conteggi.",
    stalls: "Blocchi",
    noise: "Rumore",
    metric: {
      mentionNoRun: "Menzioni che non hanno svegliato nessuno",
      readOnly: "Esecuzioni che potevano solo leggere",
      promiseUnkept: "Finite con lavoro lasciato a metà",
      promiseIgnored: "Ancora a metà dopo il sollecito",
      handoffUnanswered: "Passaggi senza risposta in 30 min",
      limitStops: "Fermati da un limite",
      personUnanswered: "Persone senza risposta in 10 min",
      taskStartFailed: "Attività fallite all’avvio",
      noiseRuns: "Esecuzioni a vuoto",
      quietRuns: "Finite senza una parola",
      ackReplies: "Risposte a un grazie o a un ok",
      idleWakes: "Svegliati senza niente da fare",
      noiseTokens: "I loro token",
      noiseCostNanoUsd: "Il loro costo",
    },
    average: (average) => `media su 7 giorni ${average}`,
    topStalls: "Più blocchi",
    topNoise: "Più esecuzioni a vuoto, con il loro costo",
    table: (command) => ["La tabella completa: ", command],
    why: "Ricevi questa email perché questo indirizzo è in OPS_REPORT_EMAIL su questo server.",
  },
  accountOpened: {
    subject: (plan) => `Più persone possono usare il tuo account ${plan}`,
    preheader: (plan) => `Quello che ci fanno usa il tuo piano ${plan} e i suoi limiti.`,
    headline: "Qualcuno ha cambiato chi può usare il tuo account di IA",
    body: (by, account, plan) => [
      { b: by },
      ` ha cambiato chi può usare il tuo account ${plan} `,
      { b: account },
      `. Quello che ci fanno usa il tuo piano e i suoi limiti.`,
    ],
    setting: "Permesso",
    use: "Usare negli agenti",
    reply: "Rispondere a tutti",
    was: "Prima",
    now: "Ora",
    everyone: "Tutti nel workspace",
    admins: "Tu e gli amministratori",
    onlyYou: "Solo tu",
    agentOwner: "Solo il proprietario dell'agente",
    button: "Apri gli account di IA",
    why: (org) =>
      `Ricevi questa email perché hai collegato questo account di IA in ${org} e qualcun altro ha cambiato chi può usarlo.`,
    personal: {
      why: () =>
        "Ricevi questa email perché hai collegato questo account di IA e qualcun altro ha cambiato chi può usarlo.",
    },
  },
  planOpened: {
    subject: (plan) => `Più persone possono parlare con il tuo agente con il tuo piano ${plan}`,
    preheader: (plan) => `Le loro conversazioni usano il tuo piano ${plan} e i suoi limiti.`,
    headline: "Più persone possono parlare con il tuo agente",
    body: (by, agent, plan) => [
      { b: by },
      " ha fatto parlare più persone con ",
      { b: agent },
      `. Le loro conversazioni usano il tuo piano ${plan} e i suoi limiti.`,
    ],
    was: "Prima",
    now: "Ora",
    everyone: "Tutti nel workspace",
    onlyYou: "Solo tu",
    you: "Tu",
    button: "Vedi chi può parlare",
    why: (org) =>
      `Ricevi questa email perché un tuo agente in ${org} pensa con il tuo piano e qualcun altro ha cambiato chi può parlarci.`,
    personal: {
      why: () =>
        "Ricevi questa email perché un tuo agente pensa con il tuo piano e qualcun altro ha cambiato chi può parlarci.",
    },
  },
  planWaiting: {
    subject: "Il tuo team sta aspettando",
    preheader: "Il tuo spazio di lavoro è pronto. Serve un piano agentes.chat per iniziare.",
    headline: "Il tuo team sta aspettando",
    body: (agents, channels, routines) => {
      const a = plural("it", agents, { one: `1 agente`, other: `${agents} agenti` });
      const c = plural("it", channels, { one: `1 canale`, other: `${channels} canali` });
      const r = plural("it", routines, { one: `1 routine`, other: `${routines} routine` });
      return routines > 0
        ? `${a}, ${c} e ${r} sono pronti. Serve un piano agentes.chat per iniziare.`
        : `${a} e ${c} sono pronti. Serve un piano agentes.chat per iniziare.`;
    },
    button: "Vedi i piani agentes.chat",
    why: (org) => `Hai ricevuto questa email perché gestisci ${org} su agentes.chat.`,
    personal: {
      subject: "I tuoi agenti stanno aspettando",
      headline: "I tuoi agenti stanno aspettando",
      body: (agents, _channels, routines) => {
        const a = plural("it", agents, { one: `1 agente`, other: `${agents} agenti` });
        const r = plural("it", routines, { one: `1 routine`, other: `${routines} routine` });
        return `Tutto pronto: ${routines > 0 ? `${a} e ${r}` : a}. Manca solo un piano agentes.chat.`;
      },
      why: () => "Hai ricevuto questa email perché questo spazio di lavoro su agentes.chat è tuo.",
    },
    picked: {
      first: {
        subject: "Il tuo primo agente è pronto e ti aspetta",
        preheader: "La tua IA ha trovato da dove cominciare. Manca solo l’assunzione.",
        headline: "Il tuo primo agente è pronto",
        body: (ai, agent, _feminine, role, today) => [
          ai ? `Il tuo ${ai} ha trovato da dove cominciare: ` : "La tua IA ha trovato da dove cominciare: ",
          { b: agent },
          ...(role ? [` (${role})`] : []),
          ...(today > 0
            ? [
                plural("it", today, {
                  one: ", con 1 consegna pronta per oggi",
                  other: `, con ${today} consegne pronte per oggi`,
                }),
              ]
            : []),
          ". Manca solo l’assunzione.",
        ],
        button: "Assumi il team",
        personal: { subject: "Il tuo primo agente è pronto e ti aspetta", button: "Assumi i tuoi agenti" },
      },
      later: {
        subject: (today) =>
          today > 1
            ? `Le prime ${today} consegne non sono ancora partite`
            : today === 1
              ? "La prima consegna non è ancora partita"
              : "Il tuo primo agente non ha ancora iniziato",
        preheader: "Se assumi oggi, il lavoro parte oggi.",
        headline: (today) =>
          today > 1
            ? `Le prime ${today} consegne non sono ancora partite`
            : today === 1
              ? "La prima consegna non è ancora partita"
              : "Il tuo primo agente non ha ancora iniziato",
        body: (agent, _feminine, today, org) =>
          today > 0
            ? ["Cosa consegna ", { b: agent }, " il primo giorno in ", { b: org }, ":"]
            : [{ b: agent }, " aspetta ancora il piano di ", { b: org }, " per iniziare."],
        button: "Assumi il team",
        personal: {
          body: (agent, _feminine, today) =>
            today > 0
              ? ["Cosa consegna ", { b: agent }, " il primo giorno:"]
              : [{ b: agent }, " aspetta ancora il tuo piano per iniziare."],
          button: "Assumi i tuoi agenti",
        },
      },
    },
  },
  githubLinked: {
    subject: "Un account GitHub è stato collegato al tuo account agentes.chat",
    preheader: "Se non sei stato tu, puoi scollegarlo per 7 giorni.",
    headline: "Un account GitHub è stato collegato",
    body: (login, day, time) => [
      "L’account GitHub ",
      { b: login },
      ` è stato collegato al tuo account il ${day} alle ${time}. I suoi commenti su GitHub ora svegliano gli agenti a tuo nome.`,
    ],
    notYou:
      "Non sei stato tu? Premi il pulsante entro 7 giorni. L’account GitHub viene scollegato e ogni sessione del tuo account viene chiusa.",
    button: "Non ero io",
    why: "Ricevi questa email perché un account GitHub è stato collegato al tuo account agentes.chat.",
  },
  googleLinked: {
    subject: "Un account Google è stato collegato al tuo account agentes.chat",
    headline: "Un account Google è stato collegato",
    body: (login, day, time) => [
      "L’account Google ",
      { b: login },
      ` è stato collegato al tuo account il ${day} alle ${time}. Ora Lodi ti riconosce così in Google Meet. Non serve per accedere al tuo account.`,
    ],
    notYou:
      "Non sei stato tu? Premi il pulsante entro 7 giorni. L’account Google viene scollegato e ogni sessione del tuo account viene chiusa.",
    why: "Ricevi questa email perché un account Google è stato collegato al tuo account agentes.chat.",
  },
  surface: {
    linked: {
      subject: (surface) => `${surface} è stato collegato al tuo account agentes.chat`,
      preheader: "Il tuo assistente ora ti risponde lì. Se non sei stato tu, scollegalo.",
      headline: (surface) => `${surface} è stato collegato`,
      body: (surface, display, org) => [
        { b: display },
        ` su ${surface} ora parla con il tuo assistente in `,
        { b: org },
        ".",
      ],
      notYou: "Non sei stato tu? Scollegalo. I messaggi da lì smettono subito di arrivare al tuo account.",
      button: "Scollega",
      why: (surface) => `Ricevi questa email perché ${surface} è stato collegato al tuo account agentes.chat.`,
      picture: "Il tuo assistente, ora anche sul tuo telefono",
    },
    unlinked: {
      subject: (surface) => `${surface} è stato scollegato dal tuo account agentes.chat`,
      preheader: "La sua identità è cambiata. Se sei stato tu, collegalo di nuovo.",
      headline: (surface) => `${surface} è stato scollegato`,
      body: (surface, display) => [
        { b: display },
        ` su ${surface} è stato scollegato perché la sua identità è cambiata.`,
      ],
      next: "Se sei stato tu, collegalo di nuovo.",
      button: "Collega di nuovo",
      why: (surface) => `Ricevi questa email perché ${surface} era collegato al tuo account agentes.chat.`,
      picture: "Il tuo assistente, non più sul tuo telefono",
    },
    request: {
      subject: (surface) => `Qualcuno ha chiesto di collegare ${surface} al tuo account agentes.chat`,
      preheader: "Conferma nell'app solo se l'hai chiesto tu poco fa.",
      headline: (surface) => `Collegare ${surface} al tuo account?`,
      body: (surface, display) => [
        { b: display },
        ` su ${surface} ha chiesto di parlare con il tuo assistente a nome tuo.`,
      ],
      onlyYou: (surface) =>
        `Conferma solo se sei tu e sei su ${surface} in questo momento. La chat lì mostra due cifre. Scrivile nell'app per collegarlo.`,
      button: "Apri l'app per confermare",
      small: "La richiesta vale 10 minuti, con un solo tentativo. Se non sei stato tu, ignora questa email.",
      why: (surface) =>
        `Ricevi questa email perché qualcuno su ${surface} ha chiesto di collegare il tuo account agentes.chat.`,
    },
    shared: {
      subject: (surface) => `Un altro account è stato collegato al tuo ${surface}`,
      preheader: "Il tuo collegamento funziona come prima. Se non sei stato tu, scollega il tuo.",
      headline: (surface) => `Un altro account sul tuo ${surface}`,
      body: (surface, display) => [
        { b: display },
        ` su ${surface} parla con il tuo assistente ed è appena stato collegato anche a un altro account agentes.chat. Chi scrive da lì sceglie con quale account parlare.`,
      ],
      notYou: "Non sei stato tu? Scollega il tuo. I messaggi da lì smettono subito di arrivare al tuo account.",
      button: "Scollega il mio",
      why: (surface) => `Ricevi questa email perché ${surface} è collegato al tuo account agentes.chat.`,
    },
    code: {
      headline: "Crea il tuo account",
      preheader: "Scrivilo nella chat per creare il tuo account. Vale per 10 minuti.",
      body: (surface, display) => [
        { b: display },
        ` su ${surface} ha chiesto di creare un account agentes.chat con questo indirizzo. Se sei tu, scrivi questo codice nella chat lì.`,
      ],
      small: "Vale per 10 minuti. Non darlo a nessuno. Se non sei stato tu, ignora questa email.",
      why: (surface) =>
        `Ricevi questa email perché qualcuno su ${surface} ha scritto questo indirizzo per creare un account agentes.chat.`,
    },
    codeAccount: {
      headline: "Collega il tuo account",
      preheader: "Scrivilo nella chat per collegare il tuo account. Vale per 10 minuti.",
      body: (surface, display) => [
        { b: display },
        ` su ${surface} ha chiesto di parlare con il tuo assistente a nome tuo. Se sei tu, scrivi questo codice nella chat lì.`,
      ],
      small: "Vale per 10 minuti. Non darlo a nessuno. Se non sei stato tu, ignora questa email.",
      why: (surface) =>
        `Ricevi questa email perché qualcuno su ${surface} ha chiesto di collegare il tuo account agentes.chat.`,
    },
    unavailable: {
      subject: (surface) => `Il tuo assistente non può ancora parlarti su ${surface}`,
      preheader: "Non è stato collegato nulla. Un admin del tuo spazio di lavoro può cambiarlo.",
      headline: (surface) => `${surface} non è stato collegato`,
      body: (surface, display) => [
        { b: display },
        ` su ${surface} ha chiesto di parlare con il tuo assistente a nome tuo. Nei tuoi spazi di lavoro l'assistente non è aperto a te, quindi non è stato collegato nulla.`,
      ],
      askAdmin:
        "Per usarlo, chiedi a un admin del tuo spazio di lavoro di lasciare che l'assistente ti parli. Poi chiedi di nuovo dalla chat.",
      button: "Apri agentes.chat",
      small: "Se non sei stato tu, ignora questa email.",
      why: (surface) =>
        `Ricevi questa email perché qualcuno su ${surface} ha chiesto di collegare il tuo account agentes.chat.`,
      picture: "Il tuo assistente, non ancora sul tuo telefono",
    },
  },
  supportReply: {
    subject: "Una risposta alla tua richiesta di aiuto",
    preheader: "Sull’aiuto che hai chiesto su agentes.chat.",
    headline: "Una risposta alla tua richiesta di aiuto",
    answers: {
      received: "Abbiamo ricevuto la tua richiesta e la stiamo esaminando.",
      need_more: "Ci servono più dettagli per aiutarti: cosa stavi facendo, cosa ti aspettavi e cosa è successo.",
      resolved: "Quello che hai segnalato è stato risolto.",
      handed_over: "Ora una persona ha la tua richiesta e ti risponderà.",
    },
    from: (host, ai) =>
      host
        ? atHost(
            ai
              ? "Un assistente IA ha scritto questa risposta per chi gestisce il server agentes.chat"
              : "Risposta di chi gestisce il server agentes.chat",
            "su",
            host,
          )
        : ai
          ? "Un assistente IA di agentes.chat ha scritto questa risposta."
          : "Risposta di agentes.chat.",
    reply: (address) => ["Per rispondere, scrivi a ", { mail: address }, "."],
    why: "Ricevi questa email perché hai chiesto aiuto su agentes.chat.",
  },
};
