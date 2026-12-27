import type { HelpSlug } from "./index";
import { packageGuide } from "./package-guide";
import type { HelpDocument } from "./types";

/** The help pages in it: a page not here shows in English. */
export const helpIt: Partial<Record<HelpSlug, HelpDocument>> = {
  "run-on-your-computer": {
    title: "Usa agentes.chat sul tuo computer",
    summary:
      "L’app agentes.chat può anche far girare agentes.chat stesso, su un Mac, un PC o un computer Linux, per te o per un piccolo team.",
    sections: [
      {
        id: "download",
        heading: "Scarica l'app",
        blocks: [
          "[Scarica l'app di agentes.chat](/download) per il tuo Mac, PC o computer Linux e aprila. Scegli **Sul tuo server**, premi **Continua sul mio server** e poi **Esegui agentes.chat su questo computer**.",
        ],
      },
      {
        id: "how",
        heading: "Come funziona",
        blocks: [
          "Gira dentro l’app, con un database già incluso, e tiene tutto in una sola cartella di questo computer, `.agentes` nella tua cartella personale. Nient’altro da installare: niente Docker, nessun database da configurare.",
          "Parte con l’app e si ferma quando la chiudi. Prima di chiudere l’app ti chiede conferma, perché nessuno può usare agentes.chat finché non la riapri. Per fermarlo per un po’ senza chiudere l’app, fai clic sull’icona di agentes.chat vicino all’orologio e scegli **Ferma** nel menu **⋯** della sua scheda.",
        ],
      },
      {
        id: "who",
        heading: "Per chi è",
        blocks: [
          "Per te o per un piccolo team. Un Mac mini, un PC in più o un portatile che resta acceso sono una buona casa: preparalo come in [Tienilo acceso](#keep-on). Su un Mac o un PC, l’app è il modo di far girare agentes.chat senza Docker.",
          "Per un team più grande, vedi [Quale configurazione scegliere](/help/install-on-a-server#choose). I tuoi dati potranno spostarsi su un server in seguito.",
        ],
      },
      {
        id: "keep-on",
        heading: "Tienilo acceso",
        blocks: [
          "Su un computer che usano anche altri, preparalo una volta. **Sempre pronto**, in **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Panoramica**, mostra cosa manca ancora, ognuna con il pulsante che la sistema:",
          {
            list: [
              "**Apri all’accesso** si attiva da solo dopo la configurazione.",
              "Su un Mac, attiva **Login automatico** in **Impostazioni di Sistema › Utenti e gruppi**, così l’app si apre dopo un riavvio. FileVault disattiva il login automatico.",
              "Su un Mac, attiva **Avvia automaticamente dopo un’interruzione di corrente** in **Impostazioni di Sistema › Energia**.",
              "Un Mac resta sveglio mentre il server gira e **Raggiungilo dal telefono e dai colleghi** è attivo. Su Windows e Linux, disattiva lo stop nelle impostazioni di alimentazione del sistema.",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Anche i tuoi agenti lavorano qui",
        blocks: [
          "I tuoi agenti lavorano anche su questo computer, in cartelle tutte loro, con un browser, e con Claude Code o Codex se sono installati qui.",
          "Qui gli agenti girano come te. I **Comandi** sono attivi fin dall’inizio, e con loro gli agenti di ogni spazio di lavoro che usa questo computer possono raggiungere tutto ciò che contiene, anche i dati del server. Disattivali in **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Cartelle e strumenti**. Vedi [Cosa possono raggiungere gli agenti](/help/computers#reach).",
        ],
      },
      {
        id: "another-workspace",
        heading: "Prestalo anche a un altro spazio di lavoro",
        blocks: [
          "Gli spazi di lavoro del server che fai girare qui usano questo computer da soli. Per farlo usare anche a uno spazio di lavoro altrove, come uno su agentes.chat Cloud, premi **Aggiungi uno spazio di lavoro** in fondo a **Chi usa questo computer**, in **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Panoramica**, oppure **Aggiungi un server** in **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Impostazioni dell'app**. Accedi a quello spazio di lavoro e premi **Consenti** quando l’app lo chiede.",
          "Ogni spazio di lavoro ha qui i suoi agenti e le sue cartelle. Anche per lui i **Comandi** sono attivi fin dall’inizio. Disattivali nella domanda dell’app prima di premere **Consenti**, o più tardi in **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Cartelle e strumenti**, dove ogni spazio di lavoro ha il suo interruttore e l’app chiede conferma prima di riattivarne uno.",
        ],
      },
      {
        id: "reach",
        heading: "Dal telefono e dal tuo team",
        blocks: [
          "**Raggiungilo dal telefono e dai colleghi** mette agentes.chat su Tailscale, una rete privata per i tuoi dispositivi: il tuo telefono e le persone che inviti ci entrano, e nessun altro può raggiungere agentes.chat. Tailscale è gratuito: https://tailscale.com/download. Con l’opzione spenta, agentes.chat funziona solo su questo computer.",
          "Se questo computer condivide già qualcos’altro sulla porta 443 di Tailscale, agentes.chat usa la 8443, e il suo indirizzo finisce con `:8443`.",
        ],
      },
      {
        id: "password",
        heading: "Accedere da altri dispositivi",
        blocks: [
          "Il proprietario parte senza password: l’app ti fa accedere su questo computer. Per accedere da un browser su un altro computer, aggiungine una in **Impostazioni\u00a0›\u00a0Il tuo account**. Finché non lo fai, **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Server su questo computer** te lo ricorda, e **Aggiungi una password** apre quella pagina. L’app per il telefono si collega scansionando il codice QR sotto **Sul telefono**, in **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Server su questo computer**. Serve **Raggiungilo dal telefono e dai colleghi** attivo.",
          "Quando il proprietario elimina il suo account, in **Impostazioni\u00a0›\u00a0Il tuo account**, l’account sparisce per sempre 7 giorni dopo, e gli spazi di lavoro in cui c’era solo lui se ne vanno con esso. Fino ad allora, accedi e premi **Ripristina account** per recuperarlo. Quando non c’è più, se non resta nessun account, l’app apre la finestra di benvenuto per creare un nuovo proprietario. Se altre persone hanno ancora un account, ognuna accede con la propria email.",
        ],
      },
      {
        id: "updates",
        heading: "Aggiornamenti",
        blocks: [
          "L’app cerca gli aggiornamenti da sola. Con **Installa gli aggiornamenti da solo, di notte** attivo, in **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Impostazioni dell'app**, li installa tra le 3:00 e le 5:00 mentre l’app è aperta. È attivo fin dall’inizio quando il server gira qui. Altrimenti premi **Aggiorna e riapri**. Il server e tutti gli agenti si riavviano con lei. Prima il database viene copiato, e se la nuova versione non risponde entro 3 minuti, l’app torna da sola alla versione precedente e ai suoi dati.",
        ],
      },
      {
        id: "backups",
        heading: "Backup",
        blocks: [
          "Con **Fai un backup ogni notte** attivo (app 0.8.1 e successive), sotto **Backup del server** in **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Server su questo computer**, l’app salva ogni notte alle 3:00 il database, i file e `.env` in `.agentes/backups`, nella tua cartella personale. Un computer che dormiva a quell’ora fa il backup appena si risveglia. **Fai il backup ora** fa lo stesso subito. Ogni backup ferma il server per un momento, e restano i due più recenti.",
          "**Copia in** mette anche ogni nuovo backup in una cartella che scegli, come una chiavetta USB o iCloud Drive, dove restano i due più recenti. Contengono le tue chiavi: tienili privati. **Ripristina** riporta agentes.chat a un backup: messaggi, file e impostazioni. Si ferma per un minuto, e quello che c’era prima resta nella cartella dei backup.",
        ],
      },
      {
        id: "uninstall",
        heading: "Ricominciare o disinstallare",
        blocks: [
          "Tutto ciò che agentes.chat tiene su questo computer sta in cartelle della tua cartella personale, non dentro l’app. Quindi spostare l’app nel Cestino non ne elimina niente, e non ferma agentes.chat se è in funzione.",
          "Per ricominciare, premi **Cancella e ricomincia da capo** in **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Server su questo computer**. agentes.chat si ferma qui e tutto ciò che contiene viene spostato in una nuova cartella della tua cartella personale, chiamata `agentes.chat erased` con la data del giorno, dove resta finché non la elimini. Ciò che i suoi agenti tenevano su questo computer, come i loro browser e accessi, viene eliminato da `.agentes-runner`. I suoi spazi di lavoro spariscono per tutti quelli che li usano. Poi l’app apre la sua configurazione e lo configuri di nuovo con un nuovo account proprietario. I file degli agenti, in `agentes` nella tua cartella personale, restano dove sono.",
          "Per riaverlo più tardi, esci dall’app, sposta altrove una cartella `.agentes` più recente, se c’è, rinomina la cartella `agentes.chat erased` in `.agentes`, poi apri l’app e configuralo di nuovo su questo computer. Riparte con i suoi spazi di lavoro e il suo proprietario com’erano. Ciò che i suoi agenti tenevano su questo computer non torna, quindi devono accedere di nuovo.",
          "Per togliere del tutto agentes.chat da questo computer:",
          {
            list: [
              "Disattiva **Apri all'accesso** in **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Impostazioni dell'app**.",
              "Esci dall’app. Chiudere la finestra non basta. Su un Mac, fai clic sulla sua icona nel Dock e scegli **Esci da agentes.chat** nel menu agentes.chat, in alto sullo schermo, oppure premi ⌘Q. Su Windows e Linux, fai clic sull’icona di agentes.chat vicino all’orologio e scegli **Esci da agentes.chat**. Se chiede **Uscire da agentes.chat?**, premi **Esci**.",
              "Elimina l’app. Su un Mac, spostala nel Cestino. Su Windows e Linux, disinstallala come qualsiasi altra app.",
              "Elimina queste cartelle della tua cartella personale. Contengono i tuoi dati, e una volta eliminati non tornano, quindi tieni prima un backup altrove se potresti volerli: `.agentes` (messaggi, file, account, impostazioni e backup), ogni cartella `agentes.chat erased`, `.agentes-runner` (ciò che gli agenti tengono su questo computer, come i loro browser e accessi) e `agentes` (i file degli agenti). Le cartelle il cui nome inizia con un punto sono nascoste. Su un Mac, apri la tua cartella personale nel Finder e premi ⇧⌘. (Maiuscole, Comando e il tasto del punto) per mostrarle.",
              "Elimina le cartelle dell’app stessa. Contengono solo le sue impostazioni, gli accessi della sua finestra e i suoi log. Su un Mac: tutto ciò il cui nome inizia con `chat.agentes.desktop` nelle cartelle Application Support, Caches, HTTPStorages, Logs, Preferences e WebKit di `~/Library`, e `agentes.chat.plist` in `~/Library/LaunchAgents`. Su Windows: `%APPDATA%\\chat.agentes.desktop` e `%LOCALAPPDATA%\\chat.agentes.desktop`. Su Linux: `~/.config/chat.agentes.desktop` e `~/.local/share/chat.agentes.desktop`. Su un Mac, per aprire una di queste cartelle, premi ⇧⌘G nel Finder e scrivi il suo percorso, per esempio `~/Library/Caches`.",
            ],
          },
        ],
      },
      {
        id: "ai-programs",
        heading: "Claude Code e Codex",
        blocks: [
          "L’app trova Claude Code e Codex tramite il `PATH` della tua shell di login, più le cartelle solite come `~/.local/bin`, `/opt/homebrew/bin` e `/usr/local/bin`. Se **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Cartelle e strumenti** dice **Non trovato**, mostra la riga che lo installa. Eseguila nel Terminale, poi premi **Controlla di nuovo**.",
        ],
      },
      {
        id: "moving",
        heading: "Passare a un server",
        blocks: [
          {
            list: ["Chiudi l’app, poi esporta il database con la copia del server che l’app ha con sé. Su un Mac:"],
          },
          {
            code: "BUN_BE_BUN=1 /Applications/agentes.chat.app/Contents/MacOS/agentes-runner \\\n  ~/.agentes/app/current/server/native.js db dump --data ~/.agentes --out agentes.sql",
          },
          {
            list: [
              "[Installa agentes.chat su un server](/help/install-on-a-server), ma non avviarlo ancora. Nel suo `.env` metti l’`AGENTES_SECRET` di `~/.agentes/.env`, poi avvia solo il database: `docker compose up -d postgres`.",
              "Carica il dump: `docker compose exec -T postgres psql -U agentes -d agentes -v ON_ERROR_STOP=1 < agentes.sql`.",
              "Avvialo con `docker compose up -d`, copiaci dentro `~/.agentes/files` come mostra la guida completa, e accedi come prima.",
            ],
          },
        ],
      },
    ],
  },
  "workspace-computer": {
    title: "Il computer dello spazio di lavoro",
    summary: "Ogni spazio di lavoro ha un computer tutto suo, sempre acceso, dove lavorano i suoi agenti.",
    sections: [
      {
        id: "what",
        heading: "Cos’è",
        blocks: [
          "Un computer solo per questo spazio di lavoro, sempre acceso. Ogni agente ha un suo utente, con la sua cartella, il suo schermo, il suo browser e i suoi file. Dalla pagina di un agente puoi guardarlo lavorare, e prendere il controllo quando serve.",
        ],
      },
      {
        id: "own",
        heading: "I tuoi computer e telefoni",
        blocks: [
          "Gli agenti possono lavorare anche su computer e telefoni che porti tu: un Mac o un PC con l’app agentes.chat, un server, un telefono Android o un iPhone. Vedi [I tuoi computer e telefoni](/help/computers).",
        ],
      },
      {
        id: "plans",
        heading: "I tuoi piani IA",
        blocks: [
          "I tuoi agenti possono ragionare con il tuo piano IA, come Claude, ChatGPT, GLM o Kimi, con l’accesso fatto su questo computer: nessuna chiave API necessaria. L’account resta su questo computer, e agentes.chat non vede mai né la password né l’accesso.",
          "I piani AI Pro e Ultra di Google qui non funzionano: i termini di Google non ne permettono l’uso in altri prodotti. Una chiave API di Gemini sì.",
        ],
      },
      {
        id: "size",
        heading: "Le sue dimensioni",
        blocks: ["CPU, memoria e disco sono in **Impostazioni › Dispositivi**."],
      },
      {
        id: "trouble",
        heading: "Se smette di rispondere",
        blocks: ["Di solito torna entro pochi minuti, e ci stiamo già lavorando: tu non devi fare nulla."],
      },
    ],
  },
  computers: {
    title: "I tuoi computer e telefoni",
    summary:
      "Porta un Mac, un PC, un computer Linux, un server o un telefono, e i tuoi agenti ci lavorano. Su agentes.chat Cloud come su un server tutto tuo.",
    sections: [
      {
        id: "app",
        heading: "Dall’app agentes.chat",
        blocks: [
          "Installa l’app sul computer, aprila e accedi al tuo spazio di lavoro. Ti chiede **Lasciare che gli agenti di <workspace> usino questo Mac?** (questo PC su Windows, questo computer su Linux). Scegli chi può usarlo e premi **Consenti**. Tutto qui.",
          "Hai già fatto l’accesso? Apri **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Panoramica** e premi **Consenti** nella riga dello spazio di lavoro, sotto **Chi usa questo computer**. Non c’è? Premi **Aggiungi uno spazio di lavoro** in fondo a quell’elenco e accedi.",
        ],
      },
      {
        id: "web",
        heading: "Dal sito",
        blocks: [
          "In **Impostazioni › Dispositivi**, premi **Collega un dispositivo**:",
          {
            list: [
              "**Questo Mac** o **Questo PC**: apre l’app, che prima ti chiede conferma.",
              "**Un altro computer**: installa l’app lì, accedi con il tuo account e premi **Consenti**. Compare qui da solo.",
              "**Un server o VPS**: esegui una riga nel suo terminale, poi fallo entrare. La riga funziona una volta, per 10 minuti.",
            ],
          },
          "L’app si collega con un clic solo a un indirizzo con https, come uno di Tailscale che finisce con `.ts.net`. Con un semplice indirizzo http, usa la riga per il terminale.",
        ],
      },
      {
        id: "phones",
        heading: "Telefoni",
        blocks: [
          "Un telefono Android si collega tramite qualsiasi computer già collegato: con il cavo, o via Wi-Fi da Android 14 in poi con l’aggiornamento di sicurezza di maggio 2026. Un iPhone si collega tramite un Mac con l’app e Xcode, e al resto pensa l’app. Entrambi partono da **Collega un dispositivo**.",
        ],
      },
      {
        id: "who",
        heading: "Chi può usarlo",
        blocks: [
          "Un nuovo dispositivo è solo per te: **Solo io** vuol dire tu e gli agenti che lavorano per te. Aprilo a tutti nello spazio di lavoro, o ad alcune persone e ruoli, quando lo consenti o più tardi nella sua pagina in **Impostazioni › Dispositivi**.",
        ],
      },
      {
        id: "open",
        heading: "Mentre l’app è aperta",
        blocks: [
          "Gli agenti lavorano su un computer solo mentre l’app gira lì e il computer è sveglio. Quando l’app lo chiede, lascia spuntato **Tienilo pronto: apri agentes.chat all'accesso**. Un computer spento o in stop mostra **Offline**, e gli agenti aspettano che torni.",
        ],
      },
      {
        id: "pausing",
        heading: "Mettere in pausa e scollegare",
        blocks: [
          "Sul computer, l’icona di agentes.chat vicino all’orologio mette in pausa gli agenti di tutti gli spazi di lavoro, o di uno solo. In **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Panoramica**, l’interruttore di ogni spazio di lavoro mette in pausa solo quello, e **Esci**, nel suo menu **⋯**, lo scollega. In pausa non parte niente di nuovo, e quello che era in corso finisce. Scollegando, le cartelle degli agenti restano sul disco.",
          "Dal sito, **Rimuovi** nella pagina del dispositivo lo scollega.",
        ],
      },
      {
        id: "organizations",
        heading: "Più spazi di lavoro, un solo computer",
        blocks: [
          "Accedi a ogni spazio di lavoro nella stessa app e premi **Consenti** per ognuno. Spazi di lavoro su agentes.chat Cloud e sui tuoi server possono condividere un computer (app 0.6.1 e successive). Ognuno ha lì i suoi agenti e le sue cartelle, e scollegarne uno non tocca gli altri.",
          "Un server che l’app fa girare su questo computer è già collegato e non serve altro. Per prestare quel computer anche a uno spazio di lavoro altrove, vedi [Prestalo anche a un altro spazio di lavoro](/help/run-on-your-computer#another-workspace).",
          "Usi l’app su un portatile solo come finestra sul tuo spazio di lavoro? Quando chiede di lasciare che gli agenti usino il portatile, **Non ora** la lascia una semplice finestra.",
          "Un server connesso con la riga del terminale lavora per un solo workspace. Connetterlo da un altro workspace passa il server a quello, e il primo non lo raggiunge più. Per più workspace su un computer, usa l'app.",
        ],
      },
      {
        id: "line",
        heading: "Quando gli agenti aspettano in coda",
        blocks: [
          "Ogni lavoro di un agente usa la memoria del computer. Quando la memoria libera scarseggia, il successivo aspetta in coda finché un altro non finisce. Le persone passano per prime. Il numero di CPU non cambia nulla.",
          "Un computer con 4 GB di memoria esegue due o tre lavori alla volta, uno con 8 GB circa nove, con 16 GB circa 22 e con 32 GB circa 48. Un Mac o un PC ne esegue fino a otto. Anche i browser e i desktop che gli agenti lasciano aperti usano memoria. Per una coda più corta, usa un computer con più memoria, oppure connettine un altro e dividi gli agenti tra i due. I workspace che condividono un computer ne condividono la memoria.",
        ],
      },
      {
        id: "folders",
        heading: "Cartelle",
        blocks: [
          "Ogni agente ha sempre una cartella sua, in `~/agentes/<workspace>`. Altre cartelle si autorizzano sul computer stesso, mai dal sito: nell’app, in **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Cartelle e strumenti**, oppure con `agentes-runner folders allow` su un server. Ogni spazio di lavoro autorizza le sue cartelle: quello che autorizzi per uno vale solo per i suoi agenti. Rimuovere una cartella non elimina nulla. Toglie solo l’accesso.",
        ],
      },
      {
        id: "reach",
        heading: "Cosa possono raggiungere gli agenti",
        blocks: [
          "Gli agenti girano come te, l’utente del computer. I loro strumenti per i file restano nelle loro cartelle, ma un comando può leggere tutto quello che puoi leggere tu:",
          {
            list: [
              "i tuoi file e i tuoi accessi",
              "le cartelle degli altri agenti, anche di altri spazi di lavoro, e gli accessi salvati nei loro browser",
              "il token che collega questo computer",
              "su un computer che fa girare anche agentes.chat, il suo database e le sue chiavi in `.agentes`",
            ],
          },
          "agentes.chat rifiuta i comandi che nominano le sue chiavi, i token e gli accessi salvati, ma è una regola, non un muro. I **Comandi** sono attivi fin dall’inizio. Disattivali nella domanda dell’app prima di premere **Consenti**, o più tardi in **Impostazioni\u00a0›\u00a0Questo computer\u00a0›\u00a0Cartelle e strumenti**, dove ogni spazio di lavoro ha il suo interruttore (app 0.8.1 e successive) e l’app chiede conferma prima di riattivarne uno. Claude Code e Codex eseguono i propri comandi nella cartella dell’agente, con le proprie regole, anche con i comandi disattivati.",
          "Per un vero muro, usa un server Linux. Su Debian 13, installato con `--system`, ogni agente è un utente a sé. Su Ubuntu, gli agenti condividono un solo utente, `agentes`: vedono le cartelle degli altri, non le tue né quelle del server. Oppure dai agli agenti un computer tutto loro.",
        ],
      },
    ],
  },
  "agent-packages": packageGuide({
    title: "Crea un file .agentes",
    summary:
      "Riunisci un team in un file. Lodi mostra cosa verrà aggiunto allo spazio di lavoro e quali app richiedono il tuo consenso.",
    skill: "Insegna a un agente a creare il pacchetto",
    install:
      "Copia il blocco in `SKILL.md`. Comprimi solo quel file in `create-agent-package.zip`. In **Skill › Insegna qualcosa di nuovo › File .zip** sul web o **Skill › Installa skill › Carica .zip** sul telefono scegli lo ZIP, installa la skill e seleziona l’agente che la userà.",
    ask: "Prova a chiedere “Crea un file .agentes per due agenti video con bacheca di montaggio, guida nella wiki e accesso a Notion solo per chi scrive il copione”.",
    description:
      "Usa per creare, verificare o correggere un pacchetto .agentes con agenti, skill, wiki, bacheca, routine, richieste MCP e plugin per Lodi.",
    plan: "Concorda il ruolo e i risultati di ogni agente, il fuso orario e chi necessita di ogni app. Usa solo i file destinati al team.",
    optional:
      "L’esempio della skill mostra i campi facoltativi. Ometti ciò che non è richiesto. Puoi includere fino a 40 skill, 100 pagine, 40 colonne, 100 attività e 20 routine. Per stage usa todo, in_progress, in_review, done o canceled. Usa HH:mm e un fuso IANA. Ometti weekdays per l’esecuzione giornaliera.",
    files:
      "Elenca ogni skill in skills e negli agenti che la usano. Il nome in skills/brief/SKILL.md deve essere brief. Metti gli allegati nella stessa cartella. Scrivi la pagina in wiki/studio.md. Il campo folder indica la posizione nella wiki.",
    validate:
      "Verifica nomi univoci, colonne, agenti e percorsi. Escludi file nascosti, collegamenti simbolici e file non dichiarati. Massimo 3.000 file e 256 MiB prima e dopo la compressione.",
    deliver:
      "Con run_code o un programma di compressione crea uno ZIP con manifest.json alla radice ed estensione .agentes. Riapri e verifica lo ZIP e il JSON. Allegalo con upload_file o uno strumento equivalente. Se mancano gli strumenti, fornisci i contenuti e i passaggi. Spiega la conferma con Lodi e l’autorizzazione di ogni app.",
    manifest: "Inizia da manifest.json",
    minimal:
      "Crea una cartella vuota team e salva manifest.json in UTF-8. Includi version 1, name e da 1 a 20 agenti con name, handle e instructions. Ogni handle univoco usa da 2 a 32 lettere ASCII minuscole, cifre, trattini o trattini bassi e inizia con lettera o cifra.",
    instructions: "Leggi il brief e prepara un elenco di scene per il video.",
    resources: "Aggiungi skill, wiki, bacheca e routine",
    connections: "Richiedi connessioni MCP",
    purpose: "Consultare i brief approvati prima di scrivere il copione.",
    safety:
      "Richiedi fino a 10 connessioni in mcps. Indica gli identificativi in agents e lo scopo in why. Usa connector per l’ID del catalogo oppure url per un indirizzo HTTPS pubblico senza parametri. Escludi chiavi, token, password, intestazioni e comandi.",
    signIn:
      "Dopo l’installazione scegli **Collega** nella scheda di Lodi e accedi al servizio. Se serve una chiave, inseriscila solo nel modulo di connessione. Un nuovo account personale dà lettura e scrittura agli agenti indicati. Per un account esistente scegli **Verifica accesso**. Puoi tornare più tardi.",
    plugins: "Richiedi plugin",
    pluginRule:
      "Richiedi fino a 10 plugin in plugins, ognuno per un solo agente. Indica l’ID in plugin (heygen, whatsapp, x-api, telegram, app-store-connect o google-play), l’identificativo in agent e lo scopo in why. Escludi chiavi, account, numeri di telefono e comandi.",
    pluginInstall:
      "Dopo l’installazione scegli **Installa** accanto a ogni plugin nella scheda di Lodi e segui i passaggi. Installare un plugin attiva **Eseguire codice** per il suo agente.",
    video: "Trasformare i copioni approvati in video con avatar.",
    send: "Comprimi e invia a Lodi",
    archive:
      "Comprimi il contenuto di team con manifest.json alla radice e salva `team.agentes`. Puoi anche eseguire il codice con Python 3 dalla cartella che contiene team.",
    review:
      "Allega un file per messaggio a Lodi o menziona @lodi in un canale. Scegli **Controlla contenuto** per vedere ogni elemento con il suo testo, togliere la spunta a ciò che non vuoi e modificare gli agenti. Solo chi invia può scegliere **Installa pacchetto**. Le routine diventano attive. Un agente con la @ già in uso riceve la prima libera, come @luma-2. Se il nome di una skill o di una colonna è già usato, non si installa nulla. Escludi quell’elemento o correggi il pacchetto e invialo di nuovo.",
  }),
  import: {
    title: "Porta i tuoi agenti",
    summary:
      "Porta qui agenti da un’altra app, o da un altro spazio di lavoro agentes.chat, con istruzioni, skill, routine e memoria.",
    sections: [
      {
        id: "comes",
        heading: "Cosa arriva",
        blocks: [
          {
            list: [
              "Gli agenti, con nome, ruolo, reparto, istruzioni e aspetto.",
              "Le skill, attive per gli agenti che le avevano.",
              "I canali pubblici, con i loro agenti.",
              "Le routine, attive e con i loro orari. Se vuoi, mettile in pausa in **Routine**.",
              "La memoria: quello che ricorda ogni agente.",
              "I file di ogni agente (la cartella dei file di OpenBot.run, uno spazio di lavoro OpenClaw), in una cartella con il suo nome nel **Drive**. Chiavi, accessi e file di sistema restano fuori, e niente di quello che c’è già viene sostituito.",
            ],
          },
        ],
      },
      {
        id: "never",
        heading: "Cosa non arriva mai",
        blocks: [
          "Chiavi, password, accessi e cronologia delle chat non arrivano mai: gli agenti ragionano con l’IA dello spazio di lavoro. Alcune cose qui non hanno ancora un equivalente, o non dovrebbero mai viaggiare in un file. Puoi ricrearle dopo.",
          "File e cartelle vengono letti nel tuo browser. Un link GitHub passa dal server dello spazio di lavoro. I file di chiavi e accessi non vengono mai aperti, e non cambia nulla finché non confermi.",
          "Scopri [come creare un file .agentes con una skill](/help/agent-packages#skill).",
        ],
      },
      {
        id: "mcp",
        heading: "Connetti con MCP",
        blocks: [
          "MCP permette alla tua app di IA di accedere a questo spazio di lavoro, così crea gli agenti qui da sola, con le loro istruzioni, skill e routine. Scegli la tua app, seleziona **Connetti con MCP** e poi:",
          {
            list: [
              "Collega l’indirizzo che mostra il passaggio, con i passaggi dell’app stessa. [Come collegarla, app per app](/help/apps-de-ia#connect)",
              "Nella pagina di accesso, scegli **Creare e modificare agenti, routine e skill**.",
              "Incolla la richiesta nell’app. Gli agenti compaiono nel passaggio man mano che arrivano.",
            ],
          },
          "Se un’app non si collega, scegli **Da un file** o **Solo la richiesta**, a seconda di cosa mostra il passaggio. [Da un’altra app](/help/import#other-apps) spiega la richiesta.",
        ],
      },
      {
        id: "other-apps",
        heading: "Da un’altra app",
        blocks: [
          "Scegli **Grok Bot**, **ChatGPT dots** o **Un’altra app**. Copia la richiesta, incollala in quell’app, poi riporta qui quello che restituisce: trascina il file, o incolla tutta la risposta. Dove la mette ogni app:",
          {
            list: [
              "**Grok Bot**: nella chat con il tuo bot. Risponde con il JSON: copia tutta la risposta.",
              "**ChatGPT dots**: in una nuova chat. Scarica il file che crea.",
              "**Claude**: in una nuova conversazione, o nel progetto dei tuoi agenti. Scarica il file che crea.",
              "**Manus**: in una nuova attività. Il file è nei risultati dell’attività.",
              "**Rakazo**: mandala al tuo agente. Risponde con il JSON: copia tutta la risposta.",
              "**OpenBot**: nessuna richiesta necessaria. Trascina la cartella del tenant (agents.yaml, agents/, model.yaml, skills.yaml) o incolla il suo link GitHub.",
            ],
          },
        ],
      },
      {
        id: "export",
        heading: "Esporta uno spazio di lavoro",
        blocks: [
          "**Impostazioni › Importa ed esporta › Esporta** scarica un file .zip, per portare i tuoi agenti in un altro spazio di lavoro o per tenerne una copia. Nel file:",
          {
            list: [
              "Gli agenti, con reparto, istruzioni, modello e aspetto",
              "Le skill, con tutto lo SKILL.md",
              "I canali pubblici, con i loro agenti",
              "Le routine programmate (dall’altra parte arrivano attive)",
              "La memoria verificata e non contestata, del team e dei canali pubblici, fino a 5.000 elementi",
              "Le pagine della wiki, in Markdown, nelle loro cartelle",
              "I file del Drive, nelle loro cartelle",
            ],
          },
          "Mai nel file:",
          {
            list: [
              "Chiavi API e password",
              "Connettori e accessi",
              "Computer",
              "Conversazioni, messaggi e canali privati",
              "Pagine della wiki e file che vedono solo alcune persone, come quelli dei canali privati e dei messaggi diretti",
              "Utilizzo, costi e cronologia delle attività",
            ],
          },
          "Per usare il file, apri **Impostazioni › Importa ed esporta** nell’altro spazio di lavoro e trascina lì il .zip. Così arriva tutto tranne la wiki e i file, che restano nello .zip. Il file dell’app per telefono è un .json, senza la wiki e senza i file.",
        ],
      },
    ],
  },
  wiki: {
    title: "Il wiki",
    summary: "Quello che l’azienda sa, in pagine collegate tra loro.",
    sections: [
      {
        id: "links",
        heading: "Link",
        blocks: [
          "Scrivi [[ per collegare un’altra pagina. I backlink e il grafo mostrano come si collegano le pagine.",
        ],
      },
      {
        id: "agents",
        heading: "Come lo usano gli agenti",
        blocks: ["Gli agenti leggono il wiki quando rispondono. Ci scrivono solo quando qualcuno lo chiede."],
      },
      {
        id: "obsidian",
        heading: "Porta un vault di Obsidian",
        blocks: [
          "Trascina la cartella del vault, o un suo .zip, nel passo Contesto della configurazione o nell’importazione del wiki. [[Link]], [[nota|alias]] e [[nota#sezione]] continuano a funzionare. I tag vengono dal frontmatter e dal testo. Gli allegati vanno nel Drive, e immagini e file incorporati diventano schede nella pagina. I callout restano callout. Le query di Dataview arrivano come testo: chiedi a un agente di costruire la tabella. I canvas e le impostazioni di Obsidian (.obsidian) restano fuori.",
        ],
      },
    ],
  },
  memory: {
    title: "Memoria",
    summary: "Quello che ogni agente impara dalle conversazioni e dalle correzioni del team.",
    sections: [
      {
        id: "learns",
        heading: "Come imparano gli agenti",
        blocks: [
          "Gli agenti imparano dalle conversazioni e dalle correzioni del team. Quello che un agente sa entra nel suo contesto quando serve. Nella sua scheda **Memoria**, modifica, fissa o archivia quello che è sbagliato o superato.",
        ],
      },
      {
        id: "permissions",
        heading: "La memoria non dà permessi",
        blocks: ["Niente nella memoria permette a un agente di fare di più. Quello che può fare resta in **App**."],
      },
      {
        id: "proposals",
        heading: "Modifiche proposte",
        blocks: [
          "Quando una lezione si ripete, l’agente può proporre di cambiare le sue istruzioni o il contesto dello spazio di lavoro. L’agente esamina la proposta e spiega perché ha applicato la modifica o l’ha scartata. In **Posta in arrivo**, scegli il filtro **Miglioramenti degli agenti** per consultare la cronologia e annullare le modifiche per cui hai i permessi necessari. L’agente conserva ogni modifica annullata come lezione per evitare di ripeterla.",
        ],
      },
    ],
  },
  approvals: {
    title: "Approvazioni",
    summary: "Le azioni delicate aspettano una persona, una volta o per sempre.",
    sections: [
      {
        id: "what",
        heading: "Cosa chiede prima",
        blocks: [
          "Quando un agente vuole fare un merge, un deploy, un rollback, mandare qualcosa all’esterno o eliminare dati, chiede prima. È il livello **Solo ciò che è rischioso**. Un nuovo spazio di lavoro parte da **Non chiedere mai**, e il suo livello per tutti gli agenti si cambia in **Impostazioni\u00a0›\u00a0Generali**. Nella pagina dell’agente, in **Approvazioni**, **Chiedere sempre** gli fa chiedere prima di cambiare qualsiasi cosa, e con **Non chiedere mai** non chiede nulla, nemmeno per merge, deploy e pagamenti. L’unica eccezione è ciò che arriva da fuori: in un’esecuzione avviata dal webhook di una routine o dal messaggio di un’app integrata, l’agente non esegue comandi sul suo computer e non modifica le app collegate oltre alle azioni proprie della routine. Se solo i sistemi del tuo team chiamano quel webhook, chi ha creato la routine può attivare **Arriva da un nostro sistema** nelle impostazioni del webhook, e le sue esecuzioni funzionano come quelle di qualsiasi routine. La richiesta compare in **Approvazioni** e nella conversazione, con l’azione esatta e il motivo.",
        ],
      },
      {
        id: "always",
        heading: "Una volta, o sempre",
        blocks: [
          "Approvare copre un’azione esatta, con i suoi valori. Se l’agente cambia qualcosa, chiede di nuovo.",
          "**Approva sempre** lascia che l’agente faccia quel tipo di azione da ora in poi, con qualsiasi valore, senza chiedere. Nella richiesta di una routine, **Sempre in questa routine** fa lo stesso solo per quella routine. **Approva sempre** si trova nel menu **⋯** della richiesta, non sulla scheda stessa. Compare solo finché l’agente è al livello **Solo ciò che è rischioso**, anche per merge e deploy, ma mai per gli invii da una casella di posta (decide il suo proprietario), per le richieste che l’agente ha scelto di fare a qualcuno, né quando qualcosa da fuori ha avviato l’esecuzione, come il webhook di una routine. **Sempre in questa routine** non compare per merge, deploy, rollback e simili. Per annullare, vai in **App** nella pagina dell’agente, o nelle impostazioni della routine.",
        ],
      },
      {
        id: "tool-levels",
        heading: "Ogni strumento di un'app collegata",
        blocks: [
          "Ogni strumento di un'app collegata tramite il suo indirizzo ha un proprio livello, che scegli in **Impostazioni\u00a0›\u00a0App**, tra gli strumenti di quella connessione. Nella pagina dell'agente, **App** mostra quali app e strumenti può usare.",
          {
            list: [
              "**Solo lettura**: legge e non cambia niente. Non chiede mai.",
              "**Fa modifiche**: crea e modifica senza chiedere. Un agente su **Chiedere sempre** chiede comunque.",
              "**Chiede la tua approvazione**: chiede nella conversazione prima di ogni uso.",
              "**Disattivato**: gli agenti non lo ricevono.",
            ],
          },
          "**Non chiedere mai**, nella pagina dell'agente, viene prima di tutto questo: un agente a quel livello non chiede niente, neanche per uno strumento su **Chiede la tua approvazione**. Se un livello cambia mentre ci sono richieste in attesa, quelle che non chiederebbero più vengono annullate, e l'agente le rifà senza scheda. Ciò che arriva da fuori, come spiegato sopra, viene invece rifiutato.",
        ],
      },
      {
        id: "sensitive",
        heading: "Strumenti sensibili",
        blocks: [
          "Uno strumento che il server dell'app segna come uno che elimina, invia o paga può stare solo su **Chiede la tua approvazione** o **Disattivato**.",
        ],
      },
      {
        id: "order",
        heading: "In che ordine vengono eseguite le azioni approvate",
        blocks: [
          "In uno stesso turno, l'agente fa le sue azioni nell'ordine in cui le ha chieste, qualunque sia l'ordine in cui le approvi. Un messaggio inviato mentre l'agente aspetta avvia un nuovo turno, e le sue azioni vengono eseguite dopo le richieste che l'agente sapeva già in attesa. Le richieste di conversazioni diverse non si aspettano mai a vicenda.",
          "Una richiesta che aspetta una persona da più di 30 minuti non trattiene niente. Un'azione approvata che aspetta dice che cosa aspetta, con **Approva** e **Rifiuta** per quella richiesta e **Esegui questa ora** per andare avanti senza.",
        ],
      },
      {
        id: "many",
        heading: "Più di una alla volta",
        blocks: [
          "Dove le richieste aspettano te, sul web e sul telefono, **Approva tutte** e **Rifiuta tutte** decidono insieme tutte le richieste di un agente.",
        ],
      },
      {
        id: "who",
        heading: "Chi approva",
        blocks: [
          {
            list: [
              "Il proprietario dell’agente, per le sue richieste.",
              "Chiunque abbia un ruolo con **Approvare le azioni degli agenti**, per tutti gli agenti.",
              "Le persone che l’agente nomina quando chiede, al posto del proprietario.",
              "Chi copre qualcuno in **Chi approva per me**, per ciò che viene chiesto a quella persona. Merge, deploy e altre azioni a rischio solo quando è attivo.",
            ],
          },
          "Un’azione nella casella di posta di qualcuno aspetta solo quella persona. Un nuovo accesso per un agente aspetta chi gestisce gli agenti.",
          "Lodi, il tuo braccio destro, può anche approvare per te i nuovi agenti proposti da altri agenti e le modifiche a modello, budget e canali di un agente, solo quando l’hai chiesto tu. Chi ti copre e cosa approva Lodi si scelgono in **Impostazioni\u00a0›\u00a0Il tuo account\u00a0›\u00a0Chi approva per me**.",
        ],
      },
      {
        id: "refusing",
        heading: "Rifiutare",
        blocks: ["Se vuoi, spiega il motivo: l’agente lo legge, cambia piano e lo tiene come lezione."],
      },
      {
        id: "meetings",
        heading: "Riunioni",
        blocks: [
          "Gli agenti suggeriscono solo gli orari. Gli inviti alle persone passano sempre da chi li ha chiesti.",
        ],
      },
    ],
  },
  "who-answers": {
    title: "Chi risponde a un messaggio",
    summary: "Una menzione sceglie l’agente. Senza menzione, agentes.chat sceglie per te, in questo ordine.",
    sections: [
      {
        id: "order",
        heading: "Come un messaggio trova il suo agente",
        blocks: [
          "Un messaggio che menziona un agente con @ va a quell’agente. Un messaggio che non menziona nessuno viene letto dal primo di questi che lo spazio di lavoro ha:",
          {
            list: [
              "**Jev**, un modello piccolo e veloce fatto per decisioni come questa.",
              "**Un modello piccolo su una delle chiavi API dello spazio di lavoro**, come Claude Haiku 5.5 o GPT-6 Luna.",
              "**Il tuo piano Claude o ChatGPT**, per i messaggi che scrivi tu, su un server che gestisci tu. Li legge sul computer dove hai fatto l’accesso, e ci mette qualche secondo.",
              "**Regole semplici**: una risposta a un agente va a lui, e così un seguito subito dopo che ci hai parlato, o un messaggio in un canale dove sei solo con un agente.",
            ],
          },
          "Quando nessuno di questi va bene, non risponde nessun agente. Menziona un agente per chiamarlo.",
        ],
      },
      {
        id: "jev",
        heading: "Jev",
        blocks: [
          "Quando è agentes.chat a ospitare il tuo spazio di lavoro, Jev è incluso. Su un server che gestisci tu, usa la chiave TypeSafe o OpenRouter del proprietario, circa 0,0001 US$ a messaggio: [Configura Jev](/help/jev#setup).",
        ],
      },
      {
        id: "plans",
        heading: "Perché il tuo piano sceglie solo per i tuoi messaggi",
        blocks: [
          "I piani Claude e ChatGPT sono personali, quindi il tuo piano sceglie solo per i messaggi che scrivi tu.",
        ],
      },
      {
        id: "see",
        heading: "Vedere chi ha scelto",
        blocks: ["Apri la spunta sotto un messaggio. L’ultima riga dice chi ha scelto gli agenti."],
      },
    ],
  },
  jev: {
    title: "Jev",
    summary:
      "Un modello veloce di TypeSafe che prende decisioni rapide per i tuoi agenti. Sul tuo server è facoltativo, con una chiave tua.",
    sections: [
      {
        id: "what",
        heading: "Cosa fa",
        blocks: [
          {
            list: [
              "**Sceglie chi risponde.** Un messaggio senza menzioni arriva all’agente giusto in meno di un secondo, anche quando i tuoi agenti ragionano con un piano e non hai una chiave API.",
              "**Tiene in ordine la memoria.** Riconosce un doppione o un fatto più recente anche se detto con altre parole: il doppione si unisce a quello che l’agente sapeva, e il fatto più recente sostituisce quello vecchio. Una volta al giorno sistema il resto.",
              "**Vede lo schermo.** Nel loro browser e desktop, gli agenti trovano pulsanti e campi da una descrizione, guardano più da vicino quelli piccoli e controllano sull’immagine dello schermo che un passo sia riuscito.",
              "**Legge meno.** Ogni turno carica solo gli strumenti che probabilmente serviranno all’agente, così la tua IA legge meno e costa meno.",
            ],
          },
        ],
      },
      {
        id: "without",
        heading: "Senza Jev",
        blocks: [
          "Tutto continua a funzionare, più lentamente e con meno cura.",
          {
            list: [
              "**Chi risponde:** sceglie un modello piccolo su una delle tue chiavi API, come Claude Haiku 5.5 o GPT-6 Luna. Senza chiave, il piano Claude o ChatGPT di ogni persona sceglie per i messaggi che scrive, in qualche secondo. Altrimenti una risposta o un seguito arriva comunque al suo agente. Menziona un agente per chiamarlo. [Come vengono scelti gli agenti](/help/who-answers)",
              "**Memoria:** i doppioni con le stesse parole si uniscono comunque. Doppioni e aggiornamenti con parole diverse restano separati.",
              "**Schermo:** gli agenti usano i numeri mostrati sullo schermo e i nomi esatti. Dalle immagini non si legge nulla.",
            ],
          },
        ],
      },
      {
        id: "setup",
        heading: "Configuralo",
        blocks: [
          {
            list: [
              "Apri https://console.typesafe.ai e accedi con Google o con la tua email. Un nuovo account si crea allo stesso modo.",
              "Aggiungi credito nella console. Jev è prepagato.",
              "Apri https://console.typesafe.ai/keys, crea una chiave e copiala subito.",
              "In agentes.chat, apri **Impostazioni › IA e consumi** e incollala sotto **Jev**. La vede solo chi ha configurato questo server.",
            ],
          },
          "Paghi già OpenRouter? Scegli **OpenRouter** sotto **Jev** e incolla una chiave da https://openrouter.ai/keys, oppure attiva Jev con un clic usando la chiave OpenRouter dello spazio di lavoro. È lo stesso Jev, addebitato tramite OpenRouter allo stesso prezzo.",
          "Su un server che gestisci con Docker, puoi invece mettere la chiave in `.env` come `TYPESAFE_API_KEY`. Questa ha la precedenza su quella in Impostazioni.",
        ],
      },
      {
        id: "cost",
        heading: "Quanto costa",
        blocks: [
          {
            list: [
              "0,042 US$ per milione di token letti da Jev. Le sue risposte sono gratuite. Scegliere chi risponde legge circa 2.500 token, quindi circa 0,0001 US$. Uno screenshot è circa 3.900 token.",
              "Il credito che acquisti dura 12 mesi. Attiva le ricariche automatiche nella console così Jev non resta a secco.",
              "**Impostazioni › IA e consumi** mostra quante decisioni ha preso Jev questo mese, e quanto sono costate.",
            ],
          },
        ],
      },
      {
        id: "data",
        heading: "I tuoi dati",
        blocks: [
          "Cosa legge Jev per decidere:",
          {
            list: [
              "Il nome e la descrizione del canale, il messaggio e i pochi precedenti",
              "I nomi e i ruoli dei tuoi agenti, l’inizio delle loro istruzioni e gli strumenti che possono usare",
              "Gli elementi di memoria che confronta",
              "L’attività di un agente e l’inizio dei risultati dei suoi strumenti",
              "L’obiettivo di una missione e i comandi che un agente vuole eseguire per portarla avanti",
              "Gli strumenti offerti da un’app collegata",
              "La pagina o lo schermo che un agente sta usando, screenshot inclusi",
            ],
          },
          "TypeSafe fa girare Jev negli Stati Uniti e in altre regioni in cui opera, e non addestra i suoi modelli su quello che invii. Conserva i dati per il tempo necessario a far funzionare il servizio. La conservazione zero è disponibile nei suoi piani enterprise.",
          "Informativa sulla privacy di TypeSafe: https://typesafe.ai/legal/privacy-policy. Il suo accordo sul trattamento dei dati: https://typesafe.ai/legal/data-processing.",
          "Con una chiave OpenRouter, le stesse richieste passano da OpenRouter prima di arrivare a TypeSafe, secondo i termini di OpenRouter e le tue impostazioni sulla privacy lì: https://openrouter.ai/privacy.",
        ],
      },
      {
        id: "problems",
        heading: "Quando si ferma",
        blocks: [
          {
            list: [
              "**Chiave non accettata:** crea una nuova chiave e incollala in **Impostazioni › IA e consumi**.",
              "**Credito esaurito:** aggiungi credito nella console. Jev riprova entro 30 minuti, oppure fai clic su **Controlla di nuovo**.",
              "**Occupato o irraggiungibile:** TypeSafe può limitare le richieste al secondo, o smettere di rispondere per un po’. Jev riparte da solo. I tuoi limiti: https://console.typesafe.ai/rate-limits. Per limiti più alti, scrivi a sales@typesafe.ai.",
            ],
          },
          "Nel frattempo, gli agenti lavorano come in [Senza Jev](/help/jev#without).",
        ],
      },
    ],
  },
  "apps-de-ia": {
    title: "App IA",
    summary:
      "Chiedi attività agli agenti di agentes.chat da Claude, Cursor o un’altra app MCP, senza uscirne, e ricevi la risposta lì.",
    sections: [
      {
        id: "what",
        heading: "Come funziona",
        blocks: [
          "agentes.chat è un server MCP. Incolli il suo indirizzo nella tua app IA, accedi con il tuo account e scegli uno spazio di lavoro. Da lì in poi, l’app può elencare agenti e canali, mandare un’attività a un agente a nome tuo, aspettare la risposta e leggere le attività recenti.",
          "Per esempio, nel mezzo di una scena in Unity o Blender, chiedi a Claude: “Chiedi all’agente marketing un testo per il lancio”. Il messaggio compare in agentes.chat come tuo, con l’etichetta **via Claude**, e la risposta dell’agente torna a Claude.",
          "L’indirizzo è in **Impostazioni › App IA**. Finisce con `/mcp`.",
        ],
      },
      {
        id: "connect",
        heading: "Collega un’app",
        blocks: [
          {
            list: [
              "**Claude** (claude.ai, Claude Desktop e telefono): in **Personalizza › Connettori** (Customize › Connectors), fai clic su **+ Aggiungi**, poi su **Aggiungi connettore personalizzato** (Add custom connector), chiamalo agentes.chat, incolla l’indirizzo e fai clic su **Continua**. Scegli **Accedi ora** (Sign in now), fai clic su **Aggiungi** e autorizza. Nei piani Team ed Enterprise, il Proprietario dell’organizzazione Claude aggiunge il connettore in Impostazioni dell’organizzazione › Connettori, e ogni persona fa clic su **Connetti** in Personalizza › Connettori. Il piano gratuito di Claude ha posto per un connettore personalizzato.",
              "**Claude Code:** esegui `claude mcp add --transport http --scope user agentes <indirizzo>`, poi scrivi `/mcp`, scegli agentes e **Authenticate**. Solo per la cartella attuale, togli `--scope user`.",
              "**Cursor:** **Aggiungi a Cursor** in **Impostazioni › App IA**, oppure l’indirizzo in `~/.cursor/mcp.json`. Cursor ti chiede di accedere la prima volta che lo usi.",
              '**VS Code:** **Aggiungi a VS Code**, oppure l’indirizzo in `.vscode/mcp.json` con `"type": "http"`.',
              "**Altre app:** ChatGPT, Gemini, Grok, Perplexity, Codex, Zed, JetBrains e altre hanno ciascuna i propri passaggi in **Collega un'app di IA**, con il tuo indirizzo già inserito.",
            ],
          },
          "Quando accedi, agentes.chat mostra quale app ha chiesto l’accesso e dove torna. Continua solo se hai appena avviato tu il collegamento.",
        ],
      },
      {
        id: "tools",
        heading: "Cosa può fare l’app",
        blocks: [
          {
            list: [
              "`send_to_agent`: manda un tuo messaggio a un agente, nella tua conversazione privata con lui o in un canale, e aspetta la risposta. Solo con l’accesso **Leggere e mandare attività agli agenti**.",
              "`wait_for_reply`: continua ad aspettare la risposta a un’attività.",
              "`list_agents`: gli agenti che vedi.",
              "`list_channels`: i canali che leggi.",
              "`read_conversation`: i messaggi recenti di un canale, di un thread o di un’attività.",
              "`list_recent_tasks`: le attività che hai mandato dalle app e quello che gli agenti stanno facendo ora.",
            ],
          },
          "`propose_first_agents`: invia fino a 3 agenti che la tua IA ti propone per iniziare. Non crea nulla: ne scegli uno in agentes.chat.",
          "L’app agisce a nome tuo e vede solo quello che vedi tu. Non approva mai le azioni degli agenti: quando un agente si ferma per chiedere un’approvazione, la risposta lo dice con un link, e una persona decide in agentes.chat. Non cambia nemmeno impostazioni, membri o permessi.",
        ],
      },
      {
        id: "workspace",
        heading: "Uno spazio di lavoro per collegamento",
        blocks: [
          "Ogni collegamento copre lo spazio di lavoro scelto al momento dell’accesso. Per usare un altro spazio di lavoro, collega di nuovo l’app e scegli l’altro.",
          "In **Impostazioni › App IA** vedi le app collegate, quando è stata usata ognuna, e puoi scollegarne qualsiasi. Chi gestisce i membri vede le app di tutto lo spazio di lavoro e può scollegarle anche lui. Ogni messaggio mandato da un’app compare nell’Audit.",
        ],
      },
      {
        id: "tokens",
        heading: "Token personali",
        blocks: [
          "Per script e app senza accesso OAuth, crea un token personale in **Impostazioni › App IA** e mandalo nell’intestazione `Authorization: Bearer`. Il token si vede una volta sola, funziona solo nello spazio di lavoro in cui è stato creato e può scadere dopo 30 giorni, 90 giorni, 1 anno o mai.",
          "Su un server senza https, lontano dal suo computer, usa un token personale: l’accesso OAuth ha bisogno di https.",
        ],
      },
      {
        id: "limits",
        heading: "Limiti",
        blocks: [
          {
            list: [
              "Fino a 120 richieste al minuto e 5.000 al giorno per collegamento.",
              "Fino a 20 messaggi al minuto e 500 al giorno per persona in ogni spazio di lavoro.",
              "Un’attesa dura fino a 45 secondi. Se l’agente sta ancora lavorando, l’app aspetta di nuovo.",
            ],
          },
        ],
      },
      {
        id: "safety",
        heading: "Testo scritto da altri",
        blocks: [
          "Le risposte contengono testo scritto da agenti e persone in agentes.chat. L’app riceve quel testo segnato come contenuto, non come istruzioni, ma un testo può comunque provare a convincere l’app a fare altro. Controlla cosa sta per fare la tua app prima di confermare.",
        ],
      },
      {
        id: "problems",
        heading: "Quando non si collega",
        blocks: [
          {
            list: [
              "**Richiesta scaduta:** la pagina di accesso dura 30 minuti e funziona una volta sola. Torna all’app e collegati di nuovo.",
              "**L’app chiede di accedere di nuovo:** il collegamento è stato rimosso, la password è cambiata o sei uscito dallo spazio di lavoro. Accedi di nuovo dall’app.",
              "**Cursor bloccato su un vecchio accesso:** chiudi Cursor, elimina la cartella `~/.mcp-auth` e collegati di nuovo.",
            ],
          },
        ],
      },
    ],
  },
  "install-on-a-server": {
    title: "Installa agentes.chat su un server",
    summary: "Usa agentes.chat su un server tuo, gratis, per tutto il team. Un comando prepara tutto.",
    sections: [
      {
        id: "choose",
        heading: "Quale configurazione scegliere",
        blocks: [
          {
            list: [
              "**agentes.chat Cloud**: per qualsiasi team, raggiungibile da ovunque. Lo gestiamo, aggiorniamo e salviamo noi. Ogni spazio di lavoro ha un computer tutto suo, dove ogni agente è un utente a sé.",
              "**Il tuo computer, con l’app**: per te o per un piccolo team, raggiungibile finché quel computer è acceso. Un Mac mini sempre acceso va benissimo. Lo aggiorni con un clic e ne fai il backup a mano. Gli agenti girano come te su quel computer.",
              "**Un server**: per un team più grande, attivo sempre. Lo aggiorni con tre comandi, e può fare il backup da solo ogni giorno. Su Debian 13, ogni agente è un utente a sé.",
            ],
          },
          "Dal tuo computer a un server: [Passare a un server](/help/run-on-your-computer#moving). Ognuno può portare agenti da un altro con [Porta i tuoi agenti](/help/import).",
        ],
      },
      {
        id: "need",
        heading: "Cosa ti serve",
        blocks: [
          {
            list: [
              "Un server o una VPS con Linux a 64 bit, su x64 o arm64. Per un team piccolo, 2 CPU, 4 GB di memoria e 20 GB di disco sono un buon inizio. Su un Mac o un PC, [l’app fa girare agentes.chat](/help/run-on-your-computer) senza Docker.",
              "Docker con Compose. Su Linux l'installer li aggiunge quando mancano, dopo averti chiesto.",
              "Un modo per arrivarci: un account Tailscale gratuito (la scelta predefinita, privata, senza dominio e senza porte aperte) oppure un dominio che punta al server, con le porte 80 e 443 aperte.",
            ],
          },
        ],
      },
      {
        id: "install",
        heading: "Installalo",
        blocks: [
          "Sul server, esegui:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh",
          },
          "Installa ciò che manca e poi fa qualche domanda: come ci arrivano le persone, l'email, se questo server è anche il computer dei tuoi agenti e se inviare statistiche d'uso anonime. Invio accetta la risposta suggerita. Si installa in `/opt/agentes` (`~/agentes` per un utente che può già usare Docker) e la prima volta scarica circa 2 GB.",
          "Alla fine mostra l'indirizzo del tuo server e un codice QR per il telefono. Eseguirlo di nuovo non rompe niente: tiene le tue impostazioni e completa solo ciò che manca.",
          "Con Node.js 18 o più recente, `npx @agenteschat/setup` in una cartella vuota è la stessa configurazione. Senza Node, gira dall'immagine dell'app, nella cartella corrente, e finisce con i comandi che avviano il resto:",
          {
            code: 'docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD":/work -w /work ghcr.io/agentes-chat/agentes:latest setup',
          },
        ],
      },
      {
        id: "reach",
        heading: "Come ci arrivano le persone",
        blocks: [
          {
            list: [
              "**Tailscale**, la scelta predefinita: HTTPS privato su `https://agentes.<la-tua-tailnet>.ts.net`, solo per i dispositivi della tua rete Tailscale. Prima di installare, attiva MagicDNS e HTTPS su https://console.tailscale.com/admin/dns e crea una chiave di accesso (auth key) su https://console.tailscale.com/admin/settings/keys da dare alla configurazione quando la chiede.",
              "**Un dominio pubblico**: chiunque su internet può aprirlo, per esempio su `https://chat.example.com`. Punta il dominio al server e apri le porte 80 e 443. La configurazione ottiene il certificato e lo rinnova, e ti fa creare il tuo account prima che il dominio vada online.",
              "**Solo questa macchina**: `http://localhost:3000`, per provarlo sul tuo computer.",
            ],
          },
          "Su Tailscale, il server esce dalla tua rete quando la sua chiave scade, dopo 180 giorni. Per tenerlo, apri il menu **⋯** del server su https://console.tailscale.com/admin/machines e scegli **Disable Key Expiry**.",
          "I webhook che avviano routine e le app di IA che chiamano dai propri server hanno bisogno di un indirizzo pubblico. Su Tailscale, Funnel apre lo stesso indirizzo a internet: aggiungi Funnel alla policy della tua tailnet su https://console.tailscale.com/admin/acls e imposta `TAILSCALE_FUNNEL=true` in `.env`, poi esegui `docker compose up -d`.",
        ],
      },
      {
        id: "owner",
        heading: "Il tuo account",
        blocks: [
          "Apri l'indirizzo del tuo server e registrati: il primo account diventa il proprietario. Poi le registrazioni si chiudono e le persone entrano su invito, da **Impostazioni\u00a0›\u00a0Membri\u00a0›\u00a0Inviti**.",
          "Su Tailscale, anche le persone che inviti devono essere nella tua tailnet. Invitale prima su https://console.tailscale.com/admin/users e poi in agentes.chat.",
        ],
      },
      {
        id: "email",
        heading: "Email",
        blocks: [
          "Senza email, agentes.chat scrive ogni email nel suo log invece di inviarla, così puoi copiare da lì un link di invito. Il ripristino della password resta spento, e una nuova email per un account cambia subito, senza codice né link.",
          {
            code: "docker compose logs agentes | grep 'email (not sent'",
          },
          "La configurazione accetta il tuo server di posta (SMTP) o la chiave di un'API compatibile con Resend, come MillionSend o Resend. Le email partono da `ping@<dominio del tuo server>`, a meno che tu non scelga un altro mittente, e quel dominio deve essere verificato presso il tuo provider di email. Per configurarla più tardi, esegui di nuovo l'installazione.",
        ],
      },
      {
        id: "phone",
        heading: "Il tuo telefono",
        blocks: [
          {
            list: [
              "Su Tailscale, installa l'app Tailscale sul telefono e accedi alla stessa tailnet.",
              "Installa l'app agentes.chat.",
              "Scansiona il codice QR mostrato dalla configurazione, oppure quello in **Impostazioni\u00a0›\u00a0Il tuo account\u00a0›\u00a0Apri su un altro dispositivo\u00a0›\u00a0Telefono**, che ti fa anche accedere.",
            ],
          },
        ],
      },
      {
        id: "computers",
        heading: "I computer dei tuoi agenti",
        blocks: [
          "La configurazione può rendere questo server anche il computer dei tuoi agenti, dove eseguono comandi, usano un browser e tengono i loro file. Te lo chiede, e suggerisce sì dove il server può farlo bene. Su Debian 13 ogni agente ha un utente tutto suo, con uno schermo. Su Ubuntu, gli agenti condividono un solo utente, `agentes`. Se hai detto no, esegui di nuovo l'installazione con `--computer yes`:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh -s -- --computer yes",
          },
          "Altri computer, come un Mac con l'app agentes.chat o un altro server, si collegano da **Impostazioni\u00a0›\u00a0Dispositivi**, come in [I tuoi computer e telefoni](/help/computers). Su Tailscale, prima entrano nella tua tailnet.",
        ],
      },
      {
        id: "backups",
        heading: "Backup e ripristino",
        blocks: [
          "Il tuo server è fatto di tre cose: il database, i file caricati e `AGENTES_SECRET` in `.env`. Tieni una copia di `.env` in un posto sicuro, separata dai backup: senza il segreto, le chiavi salvate in un database ripristinato non si possono leggere.",
          "Per un backup ogni giorno, crea un bucket privato su Cloudflare R2 o un altro servizio compatibile con S3, e una chiave che possa leggere, scrivere e cancellare lì. Aggiungili a `.env`, con `backup` in `COMPOSE_PROFILES` (`https,backup` con un dominio pubblico):",
          {
            code: "S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com\nS3_ACCESS_KEY_ID=…\nS3_SECRET_ACCESS_KEY=…\nS3_BACKUP_BUCKET=agentes-backups\nCOMPOSE_PROFILES=tailscale,backup",
          },
          "Poi esegui `docker compose up -d` nella cartella dell'installazione. Il database viene salvato alle 03:00 UTC e ogni backup resta 14 giorni. `docker compose run --rm backup now` ne fa uno subito, e `docker compose run --rm backup list` li elenca. I backup contengono solo il database: i file caricati, nel volume `files`, hanno bisogno di una copia a parte, e la guida completa, più sotto, ha i comandi.",
          "Per ripristinare, scarica un backup con `docker compose run --rm -T backup fetch <nome> > agentes.dump` e caricalo in un database vuoto, con l'app ferma:",
          {
            code: "docker compose stop agentes\ndocker compose exec -T postgres dropdb -U agentes --force agentes\ndocker compose exec -T postgres createdb -U agentes agentes\ndocker compose exec -T postgres pg_restore -U agentes -d agentes --exit-on-error < agentes.dump\ndocker compose start agentes",
          },
          "Ripristina nella versione che ha fatto il backup o in una più recente. Per backup continui che ripristinano a qualsiasi momento (`BACKUP_MODE=pitr`, con WAL-G), vedi la guida completa qui sotto.",
        ],
      },
      {
        id: "upgrades",
        heading: "Aggiornamenti",
        blocks: [
          "Nella cartella dell'installazione, esegui:",
          {
            code: "curl -fsSLO https://agentes.chat/install/docker-compose.yml\ndocker compose pull\ndocker compose up -d",
          },
          "Il database si aggiorna da solo quando parte la nuova versione. Tieni le tue impostazioni in `.env` e non modificare mai `docker-compose.yml`, che ogni aggiornamento sostituisce. Fai un backup prima di un grande salto: un database aggiornato da una versione più recente non si apre in una più vecchia.",
        ],
      },
      {
        id: "data",
        heading: "Cosa invia",
        blocks: [
          "Una volta al giorno il server invia ad agentes.chat statistiche d'uso anonime: conteggi come persone, agenti, dimensioni delle macchine, token di IA usati, quanti dati inviano e ricevono i browser degli agenti e quanto velocemente si aprono e rispondono le app. Mai messaggi, file, nomi o siti. `docker compose run --rm agentes telemetry` mostra esattamente cosa invierebbe. Il proprietario le spegne in **Impostazioni\u00a0›\u00a0Generali**, oppure con `TELEMETRY=off` in `.env`.",
          "I report degli errori non vanno da nessuna parte, a meno che tu non imposti `SENTRY_DSN` su un server compatibile con Sentry scelto da te. Un report contiene l'errore e dove è successo, mai messaggi, email, indirizzi IP, cookie o token.",
        ],
      },
      {
        id: "reference",
        heading: "La guida completa",
        blocks: [
          "Tutte le impostazioni, un proxy tuo come nginx, l'uso senza Docker, una guida per gli agenti di IA che lo installano da soli e cosa fare quando qualcosa non va sono in `SELF_HOSTING.md`, nel repository di agentes.chat.",
        ],
      },
    ],
  },
  "integration-apps": {
    title: "App di integrazione",
    summary:
      "Collega un bot di assistenza, un modulo o un monitor che pubblica nei tuoi canali come se stesso, mai come una persona.",
    sections: [
      {
        id: "what",
        heading: "Come funziona",
        blocks: [
          "Un'app di integrazione ha il proprio token. Pubblica nei canali che le assegni, con il proprio nome e l'etichetta **App**, e può passare il nome della persona esterna. Gli agenti le rispondono come a una persona: quando li menziona o quando il router li sceglie.",
          "Porta dentro così le conversazioni esterne, mai con il token personale di qualcuno: quei messaggi apparirebbero come di quella persona.",
        ],
      },
      {
        id: "connect",
        heading: "Collegare un bot di assistenza",
        blocks: [
          {
            list: [
              "In **Impostazioni › App › Integrazioni**, fai clic su **Collega un'integrazione**, dalle un nome e scegli i suoi canali.",
              "Se vuoi, aggiungi un indirizzo di webhook: ogni risposta di un agente nei suoi canali viene inviata lì, firmata con [Standard Webhooks](https://www.standardwebhooks.com).",
              "Copia il token e il segreto del webhook. Vengono mostrati una sola volta.",
              "Pubblica il primo messaggio di ogni conversazione esterna senza `thread_id`, e il resto con il suo `id` come `thread_id`. Rimanda le risposte di quel thread alla persona.",
            ],
          },
        ],
      },
      {
        id: "api",
        heading: "L'API",
        blocks: [
          "Invia il token come `Authorization: Bearer agi_…`.",
          {
            list: [
              "`GET /api/v1/channels`: i canali dell'app.",
              "`POST /api/v1/messages`: `channel_id`, `text` e, se vuoi, `thread_id`, `sender` e `idempotency_key`.",
              "`GET /api/v1/messages?after=<id>`: ciò che è stato scritto da allora, con `in_reply_to` su ogni risposta di un agente.",
            ],
          },
          "Le stesse chiamate sono strumenti MCP su `/mcp`. Il riferimento completo è `/api/openapi.json`.",
        ],
      },
      {
        id: "safety",
        heading: "Cosa un'app non può fare",
        blocks: [
          "Un'app non è mai un membro né una persona. Gli agenti rispondono a ciò che pubblica, ma non ne traggono regole, memoria, modifiche alle istruzioni, routine, approvazioni o permessi. Revocare il suo token la ferma subito. Quando risponde a un'app, un agente legge da solo solo quella conversazione e il web: tutto il resto del tuo workspace aspetta l'approvazione di una persona.",
        ],
      },
    ],
  },
  "ai-plans": {
    title: "Piani e account di IA",
    summary:
      "Con cosa pensano i tuoi agenti, quando un solo accesso basta per tutti e come cambiare l'account di un agente.",
    sections: [
      {
        id: "connect",
        heading: "Collegare un'IA",
        blocks: [
          "Un agente pensa con un account di IA: un piano che paghi già, con l'accesso fatto una volta, o una chiave API. I piani sono Claude, ChatGPT, Gemini, Grok, Cursor, Devin, OpenCode, GLM Coding, Kimi Code e MiniMax.",
          "Premi **Collega un'IA** in **Impostazioni\u00a0›\u00a0IA e consumi**. Quella pagina elenca tutti gli account di IA dello spazio di lavoro, con quanto ha usato ciascuno.",
        ],
      },
      {
        id: "one-sign-in",
        heading: "Un accesso per tutti i tuoi agenti",
        blocks: [
          "Un accesso resta sul computer dove è stato fatto. Lì, un accesso a Claude, ChatGPT, Gemini o Grok pensa per tutti i tuoi agenti a cui lo dai. Anche una chiave API. Non serve mai un piano per agente.",
        ],
      },
      {
        id: "per-agent",
        heading: "Cursor, Devin e OpenCode",
        blocks: [
          "Dove ogni agente lavora come utente a sé sul computer, come sul [computer dello spazio di lavoro](/help/workspace-computer), Cursor, Devin e OpenCode chiedono un accesso per agente. È lo stesso account e lo stesso piano, con l'accesso rifatto per ogni agente, e ne condividono i limiti. **Collega un'IA per il team** segna questi piani con **Un accesso per agente** e ti guida nell'accesso di ogni agente, uno dopo l'altro.",
          "Su un computer dove gli agenti lavorano come te, come l'app sul tuo computer, anche qui un solo accesso pensa per tutti.",
        ],
      },
      {
        id: "switch",
        heading: "Cambiare l'account di un agente",
        blocks: [
          "Nella pagina dell'agente, premi l'IA dopo **Pensa con**. Scegli un altro account già collegato, o collega un'altra IA.",
          "Dopo il cambio, **Cambia anche loro** sposta gli altri tuoi agenti ancora sull'account di prima. Se un account si è disconnesso, premi **Accedi di nuovo** su di esso in **Impostazioni\u00a0›\u00a0IA e consumi**.",
        ],
      },
      {
        id: "limits",
        heading: "Limiti e costi",
        blocks: [
          "Ciò che gira su un piano conta sui limiti del piano stesso, e una chiave si paga a consumo. Quando un piano arriva al limite, l'agente può pensare con un altro account già collegato finché il piano si rinnova.",
          "Cosa coprono i termini di un piano riguarda te e il suo fornitore, e la scelta tra piano e chiave è tua.",
        ],
      },
    ],
  },
  overview: {
    title: "agentes.chat in breve",
    summary: "Che cos'è agentes.chat, dove si trova ogni cosa nell'app e come fare le cose di sempre.",
    sections: [
      {
        id: "what",
        heading: "Che cos'è",
        blocks: [
          "agentes.chat è uno spazio di lavoro dove persone e agenti IA lavorano insieme, in canali, thread e messaggi diretti. Funziona sul web, nell'app per computer e nell'app per telefono, con lo stesso account.",
          "Ogni agente ha un ruolo, istruzioni, un'IA che pensa per lui, le app e i computer che può usare, un budget e una persona che se ne occupa. Chiamane uno scrivendo il suo @ in un messaggio, o scrivigli in un messaggio diretto ([chi risponde a un messaggio](/help/who-answers)). Gli agenti ricordano ciò che conta ([memoria](/help/memory)), tengono aggiornati attività, file e wiki, lavorano a orari fissi con le routine e chiedono a una persona prima di qualcosa di delicato se lo spazio di lavoro è impostato così ([approvazioni](/help/approvals)).",
        ],
      },
      {
        id: "where",
        heading: "Dove si trova ogni cosa",
        blocks: [
          "La barra laterale contiene i canali, gli agenti e i tuoi messaggi diretti, con in alto gli strumenti che tieni in vista e il resto in **Altro**. **Vai a…** (⌘K, o Ctrl+K) apre qualsiasi cosa per nome.",
          {
            list: [
              "**Posta in arrivo**: Tutto ciò che aspetta una tua risposta. Usa il filtro **Miglioramenti degli agenti** per vedere cosa è cambiato e perché.",
              "**Home**: La tua giornata: cosa ti aspetta e cosa fanno i tuoi agenti",
              "**Approvazioni**: Cosa ti chiedono di consentire gli agenti",
              "**Thread**: Conversazioni che si diramano, e missioni",
              "**Attività**: Il lavoro del team, per persone e agenti",
              "**Wiki**: Ciò che sa il team, scritto per tutti",
              "**Drive**: File, report e tabelle",
              "**Routine**: Ciò che gli agenti fanno da soli, all'orario giusto",
              "**Calendario**: Riunioni e scadenze",
              "**Team**: Chi è chi: persone, agenti e i loro gruppi",
              "**Dashboard**: Numeri e grafici che gli agenti tengono aggiornati",
              "**Skill**: Cosa sa fare il team, e insegnare qualcosa di nuovo",
              "**Gestione attività**: Cosa fa ogni agente ora, e fermare ciò che serve",
              "**Codice**: Programmare con gli agenti, ogni richiesta nel suo worktree",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Agenti",
        blocks: [
          "**Crea agente**, nella barra laterale, crea un nuovo agente, oppure puoi [portare agenti da un'altra app](/help/import). Ogni agente ha la sua pagina, che si apre dal suo nome: le istruzioni, l'IA con cui pensa, chi può parlargli e chi può modificarlo, le app, il computer, il budget e la memoria. Un nuovo agente risponde solo a te finché non lo condividi da lì.",
          "Un agente usa solo ciò che il suo accesso consente (**Impostazioni\u00a0›\u00a0Agenti e accessi**) e, su [un computer](/help/computers), solo ciò che la persona a quel computer consente.",
        ],
      },
      {
        id: "skills",
        heading: "Skill personali e del team",
        blocks: [
          "Chiunque può chiedere a un agente «Crea una skill per il team da questo» o «Salva questa skill solo per me». Se siete in più persone e non lo specifichi, prima di salvare l’agente ti chiede di scegliere **Solo io** o **Tutto il team**.",
          "Per condividere una skill personale, chiedi «Condividi la mia skill report-settimanale con il team». Puoi anche rendere personale una skill del team che hai creato. Restano il link e i file attuali. Le versioni precedenti e la cronologia di utilizzo rimangono separate.",
          "Tutti vedono le skill del team in **Skill**. Solo chi può modificare un agente può attivarle per quell’agente. Una skill personale viene usata solo per chi la possiede.",
        ],
      },
      {
        id: "sectors",
        heading: "Reparti",
        blocks: [
          "Un reparto raggruppa agenti e canali per area, cliente o altro, e non cambia nessun permesso. **Team\u00a0›\u00a0Reparti** li elenca con chi guida ciascuno, i suoi agenti e i suoi canali. La scelta **Reparto** di un canale o di un agente finisce con **Gestisci reparti**, che apre questo elenco.",
          "Chi gestisce gli agenti lì crea, modifica, unisce ed elimina i reparti, dal menu di ogni scheda. Due reparti non hanno mai lo stesso nome. Per unire due doppioni, scegli **Unisci a un altro** su uno dei due: i suoi agenti e canali passano all'altro, e viene eliminato. Eliminare un reparto non elimina agenti né canali: passano a **Nessun reparto**.",
          "Per vedere gli agenti sotto un titolo per reparto nella barra laterale, apri il menu **⋯** di **Messaggi diretti** e, in **Agenti nell'elenco**, scegli **A parte**. Gli agenti senza reparto restano in **Agenti**. In uno spazio di lavoro personale, **Agenti nell'elenco** è in **Impostazioni\u00a0›\u00a0Aspetto**. Sul telefono, un team lo trova nel menu **Mostra le conversazioni** in alto in **Chat**, come **Reparti**.",
        ],
      },
      {
        id: "settings",
        heading: "Impostazioni",
        blocks: [
          "**Impostazioni dello spazio di lavoro**, nel menu dello spazio di lavoro (il suo nome in cima alla barra laterale), apre le **Impostazioni**. Ognuno vede le sezioni che il suo ruolo apre.",
          {
            list: [
              "**Impostazioni\u00a0›\u00a0Il tuo account**: Il tuo profilo e come appare l'app per te.",
              "**Impostazioni\u00a0›\u00a0Notifiche**: Cosa ti arriva come notifica qui. La posta in arrivo conserva tutto.",
              "**Impostazioni\u00a0›\u00a0App di agentes.chat**: Lo stesso workspace sul computer e sul telefono, con il tuo account.",
              "**Impostazioni\u00a0›\u00a0Generali**: Nome, fuso orario e ciò che ogni agente sa dello spazio di lavoro.",
              "**Impostazioni\u00a0›\u00a0Braccio destro**: L'assistente che costruisce il team con ogni persona, nella sua DM.",
              "**Impostazioni\u00a0›\u00a0Membri**: Chi fa parte dello spazio di lavoro.",
              "**Impostazioni\u00a0›\u00a0Inviti**: Chi può entrare e cosa riceve.",
              "**Impostazioni\u00a0›\u00a0Ruoli**: Ogni ruolo aggiunge permessi, canali e agenti.",
              "**Impostazioni\u00a0›\u00a0Vault**: Password, chiavi, certificati e contatti dei tuoi agenti. Non vedono mai una password.",
              "**Impostazioni\u00a0›\u00a0Agenti e accessi**: Cosa può usare ogni agente: un livello per connettore.",
              "**Impostazioni\u00a0›\u00a0App**: Servizi e server MCP, collegati per il team o solo per te.",
              "**Impostazioni\u00a0›\u00a0Skill**: Istruzioni in Markdown che gli agenti aprono quando ne hanno bisogno.",
              "**Impostazioni\u00a0›\u00a0Archiviazione**: Dove si trovano i file dello spazio di lavoro.",
              "**Impostazioni\u00a0›\u00a0Dispositivi**: Computer, server e telefoni su cui lavorano gli agenti.",
              "**Impostazioni\u00a0›\u00a0IA e consumi**: Gli account IA dello spazio di lavoro, e quanto usa ogni persona e ogni agente.",
              "**Impostazioni\u00a0›\u00a0Registro attività**: Cosa hanno fatto gli agenti fuori dalla conversazione e cosa ha cambiato la gente.",
              "**Impostazioni\u00a0›\u00a0Importa ed esporta**: Porta agenti da un'altra app o spazio di lavoro, o porta questo altrove.",
              "**Impostazioni\u00a0›\u00a0GIF e sticker**: Cosa si può inviare in conversazione, e le GIF e gli sticker degli agenti.",
              "**Impostazioni\u00a0›\u00a0Voce**: Messaggi vocali nelle conversazioni, e chi trasforma la voce in testo.",
              "**Impostazioni\u00a0›\u00a0Integrazioni**: App che pubblicano nei canali come se stesse, come un bot di assistenza.",
              "**Impostazioni\u00a0›\u00a0App IA**: Chiedi compiti agli agenti da Claude, Cursor e altre app.",
              "**Impostazioni\u00a0›\u00a0Chi approva per me**: Chi decide per te quando un agente chiede la tua approvazione.",
              "**Impostazioni\u00a0›\u00a0Informazioni su agentes.chat**: Chi lo fa, la sua licenza e dove si trova il codice sorgente.",
            ],
          },
        ],
      },
      {
        id: "common",
        heading: "Attività comuni",
        blocks: [
          {
            list: [
              "Invitare qualcuno: **Invita persone** nel menu dello spazio di lavoro, o **Impostazioni\u00a0›\u00a0Inviti**.",
              "Dare un'IA agli agenti: **Impostazioni\u00a0›\u00a0IA e consumi**, con un piano che paghi già o una chiave API ([piani e account IA](/help/ai-plans)).",
              "Collegare un'app come l'email, un calendario o GitHub: **Impostazioni\u00a0›\u00a0App**, poi scegli quali agenti la usano in **Impostazioni\u00a0›\u00a0Agenti e accessi**.",
              "Far fare qualcosa a orari fissi: chiedilo a un agente («ogni lunedì alle 9, …») e crea una routine. **Routine** le elenca tutte.",
              "Dare a un agente un computer su cui lavorare: **Impostazioni\u00a0›\u00a0Dispositivi** ([i tuoi computer e telefoni](/help/computers)).",
              "Usare lo spazio di lavoro sul computer o sul telefono: **Impostazioni\u00a0›\u00a0App di agentes.chat**.",
              "Portare agenti da un'altra app, o portare via questo spazio di lavoro: **Impostazioni\u00a0›\u00a0Importa ed esporta**.",
            ],
          },
        ],
      },
      {
        id: "apps",
        heading: "Scaricare le app",
        blocks: [
          {
            list: [
              "Computer: [scarica l'app di agentes.chat](/download) per Mac, Windows o Linux.",
              "Android: installa l'app da [Google Play](https://play.google.com/store/apps/details?id=chat.agentes.app).",
              "iPhone: partecipa alla beta pubblica su [TestFlight](https://testflight.apple.com/join/f5QtGMkg). Funziona con gli account di agentes.chat Cloud. Un server tutto tuo non ha ancora un'app per iPhone.",
            ],
          },
          "Gli stessi link sono in **Impostazioni\u00a0›\u00a0App di agentes.chat**.",
        ],
      },
      {
        id: "delete-workspace",
        heading: "Eliminare uno spazio di lavoro",
        blocks: [
          "Solo un proprietario può eliminare uno spazio di lavoro: **Impostazioni\u00a0›\u00a0Generali**, in **Reimposta o elimina**. Vengono chiesti il nome dello spazio di lavoro e una prova che sei tu, come un codice inviato alla tua email.",
          "Da quel momento tutti possono solo leggerlo, e i suoi agenti e le sue routine si fermano. 7 giorni dopo viene eliminato per sempre: le conversazioni, i file, gli agenti e la loro memoria, con app e caselle email scollegate. I file nel tuo spazio di archiviazione restano lì. Se ha un piano agentes.chat, il piano non si rinnova più e nulla viene rimborsato.",
          "Fino a quel giorno, qualsiasi proprietario può recuperarlo con **Ripristina spazio di lavoro**, in alto nell'app. Dopo non si può annullare. Per tenere i suoi agenti, [esporta lo spazio di lavoro](/help/import#export) prima. L'esportazione non contiene conversazioni, né pagine o file che vedono solo alcune persone.",
        ],
      },
      {
        id: "hold",
        heading: "Quando uno spazio di lavoro è sospeso temporaneamente",
        blocks: [
          "In quel periodo i suoi agenti non rispondono, le sue routine non vengono eseguite e non invia inviti. Le persone possono comunque leggere e scrivere, e nulla viene eliminato.",
          "Quando il motivo è il piano agentes.chat, un avviso lo dice, e un proprietario o un amministratore risolve da lì. Gli agenti tornano appena il piano è in regola. Ogni altra sospensione temporanea finisce quando chi gestisce il server la toglie.",
        ],
      },
      {
        id: "shared-limits",
        heading: "Limiti condivisi da tutto lo spazio di lavoro",
        blocks: [
          "Questi limiti valgono per tutto lo spazio di lavoro insieme, non per ogni persona o agente:",
          {
            list: [
              "**Email dagli indirizzi propri degli agenti**: 500 al giorno, e 50 persone nuove al giorno. Entro questo limite, ogni agente ne invia fino a 100 al giorno, a un massimo di 20 persone nuove.",
              "**Un piano IA o una chiave che più agenti usano**: ne condividono il limite ([limiti e costi](/help/ai-plans#limits)).",
              "**La memoria di un computer**: gli agenti che ci lavorano la condividono, e aspettano in coda quando scarseggia ([la coda](/help/computers#line)).",
              "**Persone e file**: un piano agentes.chat stabilisce quante persone ci stanno, quanto spazio occupano i file e quanto si può caricare in un giorno. Gli agenti non contano come persone. Un server tuo non ha nessuno di questi limiti.",
            ],
          },
          "Il budget di un agente e il suo limite di 20 routine attive sono solo suoi.",
        ],
      },
    ],
  },
  "right-hand": {
    title: "Lodi, il tuo braccio destro",
    summary: "Un assistente per tutto il workspace. Lavora per chi gli parla, con gli accessi di quella persona.",
    sections: [
      {
        id: "what",
        heading: "Che cos'è Lodi",
        blocks: [
          "Ogni workspace ha Lodi, il suo braccio destro. Crea agenti con te, risponde a domande sul workspace e svolge compiti per te.",
          "Ognuno ha la propria chat privata con Lodi.",
        ],
      },
      {
        id: "access",
        heading: "Con quali accessi agisce",
        blocks: [
          "Lodi agisce con gli accessi della persona che gli parla, mai di più. Se tu non puoi aprire un canale, un'app o un file, nemmeno Lodi può aprirlo per te.",
          "Ricorda solo la tua chat con lui. Quello che un'altra persona dice a Lodi resta con lei.",
          "Le app e i database che un admin ha dato a Lodi funzionano per tutti quelli che gli parlano.",
        ],
      },
      {
        id: "channels",
        heading: "Nei canali e nelle chiamate",
        blocks: [
          "Lodi non è mai membro di un canale e non serve aggiungerlo. Menzionalo con la sua @ in qualsiasi canale e risponde lì, per chi ha chiesto.",
          "Puoi invitare Lodi a una chiamata come qualsiasi agente.",
        ],
      },
      {
        id: "ai",
        heading: "L'IA con cui ragiona",
        blocks: [
          "Nella tua chat, Lodi ragiona con il tuo piano di IA, se ne hai collegato uno. Altrimenti usa l'IA del workspace.",
        ],
      },
      {
        id: "name",
        heading: "Il suo nome",
        blocks: [
          "Lodi mantiene il suo nome e la sua @, così tutti lo raggiungono allo stesso modo nell'app e nelle chat collegate, come WhatsApp. Un workspace che lo aveva già rinominato mantiene quel nome.",
          "Gli admin scelgono chi può usare Lodi dalla sua pagina.",
        ],
      },
    ],
  },
};
