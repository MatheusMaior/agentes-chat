import type { HelpSlug } from "./index";
import { packageGuide } from "./package-guide";
import type { HelpDocument } from "./types";

/** The help pages in pl: a page not here shows in English. */
export const helpPl: Partial<Record<HelpSlug, HelpDocument>> = {
  "run-on-your-computer": {
    title: "agentes.chat na twoim komputerze",
    summary:
      "Aplikacja agentes.chat może też uruchomić samo agentes.chat, na Macu, PC albo komputerze z Linuksem, dla ciebie lub małego zespołu.",
    sections: [
      {
        id: "download",
        heading: "Pobierz aplikację",
        blocks: [
          "[Pobierz aplikację agentes.chat](/download) na Maca, PC lub komputer z Linuksem i otwórz ją. Wybierz **Na własnym serwerze**, naciśnij **Kontynuuj na moim serwerze**, a potem **Uruchom agentes.chat na tym urządzeniu (komputer)**.",
        ],
      },
      {
        id: "how",
        heading: "Jak to działa",
        blocks: [
          "Działa wewnątrz aplikacji, z wbudowaną bazą danych, i trzyma wszystko w jednym folderze na tym komputerze: `.agentes` w twoim folderze domowym. Nie trzeba niczego więcej instalować: bez Dockera, bez konfigurowania bazy danych.",
          "Uruchamia się razem z aplikacją i zatrzymuje, gdy ją zamkniesz. Przed zamknięciem aplikacja pyta, bo nikt nie skorzysta z agentes.chat, dopóki znów jej nie otworzysz. Żeby zatrzymać go na chwilę bez zamykania aplikacji, kliknij ikonę agentes.chat przy zegarze i wybierz **Zatrzymaj** w menu **⋯** jego karty.",
        ],
      },
      {
        id: "who",
        heading: "Dla kogo to jest",
        blocks: [
          "Dla ciebie albo małego zespołu. Mac mini, zapasowy PC albo laptop, który zostaje włączony, to dobre miejsce: przygotuj go jak w [Niech zostaje włączony](#keep-on). Na Macu i PC aplikacja to sposób na uruchomienie agentes.chat bez Dockera.",
          "Dla większego zespołu zobacz [Którą konfigurację wybrać](/help/install-on-a-server#choose). Dane możesz później przenieść na serwer.",
        ],
      },
      {
        id: "keep-on",
        heading: "Niech zostaje włączony",
        blocks: [
          "Na komputerze, z którego korzystają inni, ustaw to raz. **Zawsze gotowe**, w **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Przegląd**, pokazuje, czego jeszcze brakuje, a przy każdej rzeczy jest jeden przycisk, który ją naprawia:",
          {
            list: [
              "**Otwieraj po zalogowaniu** włącza się samo po konfiguracji.",
              "Na Macu włącz **Logowanie automatyczne** w **Ustawienia systemowe › Użytkownicy i grupy**, żeby aplikacja otwierała się po restarcie. FileVault wyłącza logowanie automatyczne.",
              "Na Macu włącz **Uruchamiaj automatycznie po awarii zasilania** w **Ustawienia systemowe › Energia**.",
              "Mac nie usypia, dopóki działa serwer i włączona jest opcja **Dostęp z telefonu i dla zespołu**. Na Windowsie i Linuksie wyłącz usypianie w ustawieniach zasilania systemu.",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Twoi agenci też tu pracują",
        blocks: [
          "Twoi agenci też pracują na tym komputerze, we własnych folderach, z przeglądarką oraz z Claude Code lub Codexem, jeśli są tu zainstalowane.",
          "Agenci działają tu jako ty. **Polecenia** są domyślnie włączone, a z nimi agenci każdej przestrzeni roboczej, która używa tego komputera, mają dostęp do wszystkiego na nim, także do danych serwera. Wyłączysz je w **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Foldery i narzędzia**. Zobacz [Do czego mają dostęp agenci](/help/computers#reach).",
        ],
      },
      {
        id: "another-workspace",
        heading: "Udostępnij go też innej przestrzeni roboczej",
        blocks: [
          "Przestrzenie robocze serwera, który tu uruchamiasz, korzystają z tego komputera same. Żeby mogła z niego korzystać także przestrzeń robocza gdzie indziej, na przykład w agentes.chat Cloud, naciśnij **Dodaj przestrzeń roboczą** na dole sekcji **Kto korzysta z tego urządzenia**, w **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Przegląd**, albo **Dodaj serwer** w **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Ustawienia aplikacji**. Zaloguj się do tej przestrzeni roboczej i naciśnij **Zezwól**, gdy aplikacja zapyta.",
          "Każda przestrzeń robocza ma tu własnych agentów i foldery. **Polecenia** są dla niej też domyślnie włączone. Wyłącz je w pytaniu aplikacji, zanim naciśniesz **Zezwól**, albo później w **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Foldery i narzędzia**, gdzie każda przestrzeń robocza ma własny przełącznik, a aplikacja pyta, zanim ponownie jakiś włączy.",
        ],
      },
      {
        id: "reach",
        heading: "Z telefonu i dla zespołu",
        blocks: [
          "**Dostęp z telefonu i dla zespołu** umieszcza agentes.chat w Tailscale, prywatnej sieci twoich urządzeń: dołączają do niej twój telefon i zaproszone osoby, a nikt inny nie dotrze do agentes.chat. Tailscale jest darmowy: https://tailscale.com/download. Gdy ta opcja jest wyłączona, agentes.chat działa tylko na tym komputerze.",
          "Jeśli ten komputer udostępnia już coś innego na porcie 443 Tailscale, agentes.chat bierze port 8443, a jego adres kończy się na `:8443`.",
        ],
      },
      {
        id: "password",
        heading: "Logowanie z innych urządzeń",
        blocks: [
          "Właściciel zaczyna bez hasła: aplikacja loguje cię na tym komputerze. Żeby zalogować się w przeglądarce na innym komputerze, ustaw hasło w **Ustawienia\u00a0›\u00a0Twoje konto**. Dopóki tego nie zrobisz, **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Serwer na tym urządzeniu (komputer)** o tym przypomina, a **Dodaj hasło** otwiera tę stronę. Aplikacja na telefon łączy się po zeskanowaniu kodu QR z sekcji **Na telefonie**, w **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Serwer na tym urządzeniu (komputer)**. Musi być przy tym włączone **Dostęp z telefonu i dla zespołu**.",
          "Gdy właściciel usunie swoje konto w **Ustawienia\u00a0›\u00a0Twoje konto**, znika ono na dobre 7 dni później, a przestrzenie robocze, w których był tylko on, znikają razem z nim. Do tego czasu zaloguj się i naciśnij **Przywróć konto**, żeby je odzyskać. Gdy już go nie ma i nie zostało żadne konto, aplikacja otwiera okno powitalne, żeby utworzyć nowego właściciela. Jeśli inni nadal mają konta, każdy loguje się własnym adresem e-mail.",
        ],
      },
      {
        id: "updates",
        heading: "Aktualizacje",
        blocks: [
          "Aplikacja sama szuka aktualizacji. Gdy **Instaluj aktualizacje samodzielnie, w nocy** jest włączone, w **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Ustawienia aplikacji**, instaluje je między 3:00 a 5:00, kiedy aplikacja jest otwarta. Jest to włączone od początku, gdy serwer działa tutaj. W przeciwnym razie naciśnij **Zaktualizuj i otwórz ponownie**. Serwer i wszyscy agenci uruchamiają się wtedy ponownie. Najpierw powstaje kopia bazy danych, a jeśli nowa wersja nie odpowie w ciągu 3 minut, aplikacja sama wraca do poprzedniej wersji i jej danych.",
        ],
      },
      {
        id: "backups",
        heading: "Kopie zapasowe",
        blocks: [
          "Gdy **Rób kopię co noc** jest włączone (aplikacja 0.8.1 i nowsze), w sekcji **Kopie zapasowe** w **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Serwer na tym urządzeniu (komputer)**, aplikacja co noc o 3:00 zapisuje bazę danych, pliki i `.env` w `.agentes/backups`, w twoim folderze domowym. Komputer, który wtedy spał, robi kopię, gdy się obudzi. **Zrób kopię zapasową teraz** robi to samo od razu. Każda kopia na chwilę zatrzymuje serwer, a zostają dwie najnowsze.",
          "**Kopiuj do** umieszcza też każdą nową kopię w wybranym folderze, na przykład na pendrivie albo w iCloud Drive, gdzie zostają dwie najnowsze. Zawierają twoje klucze: trzymaj je w tajemnicy. **Przywróć** cofa agentes.chat do kopii: wiadomości, plików i ustawień. Zatrzymuje się na minutę, a to, co było wcześniej, zostaje w folderze kopii.",
        ],
      },
      {
        id: "uninstall",
        heading: "Zacznij od nowa lub odinstaluj",
        blocks: [
          "Wszystko, co agentes.chat trzyma na tym komputerze, jest w folderach w twoim folderze domowym, nie w aplikacji. Dlatego przeniesienie aplikacji do Kosza niczego z tego nie usuwa i nie zatrzymuje agentes.chat, jeśli działa.",
          "Żeby zacząć od nowa, naciśnij **Wymaż i zacznij od nowa** w **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Serwer na tym urządzeniu (komputer)**. agentes.chat zatrzymuje się tutaj, a wszystko, co zawiera, trafia do nowego folderu w twoim folderze domowym, nazwanego `agentes.chat erased` z datą tego dnia, i zostaje tam, dopóki go nie usuniesz. To, co jego agenci trzymali na tym komputerze, na przykład ich przeglądarki i logowania, zostaje usunięte z `.agentes-runner`. Jego przestrzenie robocze znikają dla wszystkich, którzy z nich korzystają. Potem aplikacja otwiera konfigurację i konfigurujesz go od nowa z nowym kontem właściciela. Pliki agentów, w `agentes` w twoim folderze domowym, zostają tam, gdzie są.",
          "Żeby później go przywrócić, zakończ aplikację, odłóż na bok nowszy folder `.agentes`, jeśli jest, zmień nazwę folderu `agentes.chat erased` na `.agentes`, otwórz aplikację i skonfiguruj go ponownie na tym komputerze. Wraca ze swoimi przestrzeniami roboczymi i właścicielem, tak jak były. To, co jego agenci trzymali na tym komputerze, nie wraca, więc muszą zalogować się ponownie.",
          "Żeby całkowicie usunąć agentes.chat z tego komputera:",
          {
            list: [
              "Wyłącz **Otwieraj po zalogowaniu** w **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Ustawienia aplikacji**.",
              "Zakończ aplikację. Samo zamknięcie okna nie wystarczy. Na Macu kliknij jej ikonę w Docku i wybierz **Zakończ agentes.chat** w menu agentes.chat u góry ekranu albo naciśnij ⌘Q. Na Windowsie i Linuksie kliknij ikonę agentes.chat przy zegarze i wybierz **Zakończ agentes.chat**. Jeśli zapyta **Zakończyć agentes.chat?**, naciśnij **Zakończ**.",
              "Usuń aplikację. Na Macu przenieś ją do Kosza. Na Windowsie i Linuksie odinstaluj ją jak każdą inną aplikację.",
              "Usuń te foldery ze swojego folderu domowego. Są w nich twoje dane, a po usunięciu nie da się ich odzyskać, więc najpierw zrób kopię w innym miejscu, jeśli możesz ich jeszcze potrzebować: `.agentes` (wiadomości, pliki, konta, ustawienia i kopie zapasowe), każdy folder `agentes.chat erased`, `.agentes-runner` (to, co agenci trzymają na tym komputerze, na przykład ich przeglądarki i logowania) i `agentes` (pliki agentów). Foldery, których nazwa zaczyna się od kropki, są ukryte. Na Macu otwórz swój folder domowy w Finderze i naciśnij ⇧⌘. (Shift, Command i klawisz kropki), żeby je pokazać.",
              "Usuń foldery samej aplikacji. Są w nich tylko jej ustawienia, logowania jej okna i logi. Na Macu: wszystko, czego nazwa zaczyna się od `chat.agentes.desktop`, w folderach Application Support, Caches, HTTPStorages, Logs, Preferences i WebKit w `~/Library`, oraz `agentes.chat.plist` w `~/Library/LaunchAgents`. Na Windowsie: `%APPDATA%\\chat.agentes.desktop` i `%LOCALAPPDATA%\\chat.agentes.desktop`. Na Linuksie: `~/.config/chat.agentes.desktop` i `~/.local/share/chat.agentes.desktop`. Na Macu, żeby otworzyć jeden z tych folderów, naciśnij ⇧⌘G w Finderze i wpisz jego ścieżkę, na przykład `~/Library/Caches`.",
            ],
          },
        ],
      },
      {
        id: "ai-programs",
        heading: "Claude Code i Codex",
        blocks: [
          "Aplikacja znajduje Claude Code i Codex przez `PATH` twojej powłoki logowania oraz w typowych folderach, takich jak `~/.local/bin`, `/opt/homebrew/bin` i `/usr/local/bin`. Jeśli **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Foldery i narzędzia** pokazuje **Nie znaleziono**, widać tam też wiersz, który go instaluje. Uruchom go w Terminalu, a potem naciśnij **Sprawdź ponownie**.",
        ],
      },
      {
        id: "moving",
        heading: "Przenosiny na serwer",
        blocks: [
          {
            list: ["Zamknij aplikację, a potem zrzuć bazę danych kopią serwera, którą ma aplikacja. Na Macu:"],
          },
          {
            code: "BUN_BE_BUN=1 /Applications/agentes.chat.app/Contents/MacOS/agentes-runner \\\n  ~/.agentes/app/current/server/native.js db dump --data ~/.agentes --out agentes.sql",
          },
          {
            list: [
              "[Zainstaluj agentes.chat na serwerze](/help/install-on-a-server), ale jeszcze go nie uruchamiaj. W jego `.env` wpisz `AGENTES_SECRET` z `~/.agentes/.env`, a potem uruchom tylko bazę danych: `docker compose up -d postgres`.",
              "Wczytaj zrzut: `docker compose exec -T postgres psql -U agentes -d agentes -v ON_ERROR_STOP=1 < agentes.sql`.",
              "Uruchom go przez `docker compose up -d`, skopiuj do niego `~/.agentes/files`, jak pokazuje pełny przewodnik, i zaloguj się jak wcześniej.",
            ],
          },
        ],
      },
    ],
  },
  "workspace-computer": {
    title: "Komputer przestrzeni roboczej",
    summary: "Każda przestrzeń robocza dostaje własny komputer, zawsze włączony, na którym pracują jej agenci.",
    sections: [
      {
        id: "what",
        heading: "Co to jest",
        blocks: [
          "Komputer tylko dla tej przestrzeni roboczej, zawsze włączony. Każdy agent ma na nim własnego użytkownika, z własnym folderem, ekranem, przeglądarką i plikami. Na stronie agenta możesz oglądać, jak pracuje, i przejąć kontrolę, gdy trzeba.",
        ],
      },
      {
        id: "own",
        heading: "Twoje własne komputery i telefony",
        blocks: [
          "Agenci mogą też pracować na komputerach i telefonach, które przyniesiesz: Macu albo PC z aplikacją agentes.chat, serwerze, telefonie z Androidem albo iPhonie. Zobacz [Twoje komputery i telefony](/help/computers).",
        ],
      },
      {
        id: "plans",
        heading: "Twoje plany AI",
        blocks: [
          "Twoi agenci mogą myśleć dzięki twojemu własnemu planowi AI, takiemu jak Claude, ChatGPT, GLM czy Kimi, zalogowanemu na tym komputerze: klucz API nie jest potrzebny. Konto zostaje na tym komputerze, a agentes.chat nigdy nie widzi hasła ani dostępu.",
          "Plany Google AI Pro i Ultra tu nie działają: warunki Google nie pozwalają używać ich w innych produktach. Klucz API Gemini działa.",
        ],
      },
      {
        id: "size",
        heading: "Jego parametry",
        blocks: ["Procesory, pamięć i dysk znajdziesz w **Ustawienia › Urządzenia**."],
      },
      {
        id: "trouble",
        heading: "Gdy przestaje odpowiadać",
        blocks: ["Zwykle wraca w ciągu kilku minut, a my już się tym zajmujemy: nie musisz nic robić."],
      },
    ],
  },
  computers: {
    title: "Twoje komputery i telefony",
    summary:
      "Przynieś Maca, PC, komputer z Linuksem, serwer albo telefon, a twoi agenci będą na nim pracować. Tak samo w agentes.chat Cloud, jak na własnym serwerze.",
    sections: [
      {
        id: "app",
        heading: "Z aplikacji agentes.chat",
        blocks: [
          "Zainstaluj aplikację na komputerze, otwórz ją i zaloguj się do swojej przestrzeni roboczej. Zapyta **Pozwolić agentom z <workspace> używać tego urządzenia (Mac)?** (PC na Windowsie, komputer na Linuksie). Wybierz, kto może z niego korzystać, i naciśnij **Zezwól**. To wszystko.",
          "Jesteś już zalogowany? Otwórz **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Przegląd** i naciśnij **Zezwól** w wierszu przestrzeni roboczej w sekcji **Kto korzysta z tego urządzenia**. Nie ma jej tam? Naciśnij **Dodaj przestrzeń roboczą** na dole tej listy i zaloguj się.",
        ],
      },
      {
        id: "web",
        heading: "Ze strony",
        blocks: [
          "W **Ustawienia › Urządzenia** naciśnij **Podłącz urządzenie**:",
          {
            list: [
              "**Ten Mac** albo **Ten PC**: otwiera aplikację, która najpierw zapyta.",
              "**Inny komputer**: zainstaluj tam aplikację, zaloguj się na swoje konto i naciśnij **Zezwól**. Pojawi się tu sam.",
              "**Serwer lub VPS**: uruchom jedną linię w jego terminalu, a potem pozwól mu dołączyć. Linia działa raz, przez 10 minut.",
            ],
          },
          "Aplikacja łączy się jednym kliknięciem tylko z adresem https, na przykład adresem Tailscale kończącym się na `.ts.net`. Przy zwykłym adresie http użyj linii do terminala.",
        ],
      },
      {
        id: "phones",
        heading: "Telefony",
        blocks: [
          "Telefon z Androidem łączy się przez dowolny już podłączony komputer: kablem albo przez Wi-Fi od Androida 14 z aktualizacją zabezpieczeń z maja 2026. iPhone łączy się przez Maca z aplikacją i Xcode, a resztę przygotuje aplikacja. Jedno i drugie zaczyna się od **Podłącz urządzenie**.",
        ],
      },
      {
        id: "who",
        heading: "Kto może z niego korzystać",
        blocks: [
          "Nowe urządzenie jest tylko dla ciebie: **Tylko ja** oznacza ciebie i agentów, którzy dla ciebie pracują. Otwórz je dla wszystkich w przestrzeni roboczej albo dla wybranych osób i ról, gdy na nie zezwalasz, albo później na jego stronie w **Ustawienia › Urządzenia**.",
        ],
      },
      {
        id: "open",
        heading: "Dopóki aplikacja jest otwarta",
        blocks: [
          "Agenci pracują na komputerze tylko wtedy, gdy działa na nim aplikacja, a komputer nie śpi. Gdy aplikacja zapyta, zostaw zaznaczone **Trzymaj w gotowości: otwieraj agentes.chat po zalogowaniu**. Komputer wyłączony albo uśpiony pokazuje **Offline**, a agenci czekają, aż wróci.",
        ],
      },
      {
        id: "pausing",
        heading: "Pauza i odłączanie",
        blocks: [
          "Na komputerze ikona agentes.chat przy zegarze wstrzymuje agentów wszystkich przestrzeni roboczych albo tylko jednej. W **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Przegląd** przełącznik każdej przestrzeni roboczej wstrzymuje tylko ją, a **Odłącz** w jej menu **⋯** ją odłącza. Podczas pauzy nic nowego się nie zaczyna, a to, co już działało, kończy się. Po odłączeniu foldery agentów zostają na dysku.",
          "Na stronie internetowej urządzenie odłączysz przyciskiem **Usuń** na jego stronie.",
        ],
      },
      {
        id: "organizations",
        heading: "Kilka przestrzeni roboczych, jeden komputer",
        blocks: [
          "Zaloguj się do każdej przestrzeni roboczej w tej samej aplikacji i naciśnij **Zezwól** dla każdej z nich. Przestrzenie robocze w agentes.chat Cloud i na twoich własnych serwerach mogą dzielić jeden komputer (aplikacja 0.6.1 i nowsze). Każda ma na nim własnych agentów i foldery, a odłączenie jednej nie zmienia nic w pozostałych.",
          "Serwer, który aplikacja uruchamia na tym komputerze, jest już podłączony i nic więcej nie trzeba. Żeby udostępnić ten komputer także przestrzeni roboczej gdzie indziej, zobacz [Udostępnij go też innej przestrzeni roboczej](/help/run-on-your-computer#another-workspace).",
          "Używasz aplikacji na laptopie tylko jako okna do swojej przestrzeni roboczej? Gdy zapyta, czy agenci mogą używać laptopa, **Nie teraz** zostawi ją zwykłym oknem.",
          "Serwer połączony wierszem z terminala pracuje dla jednego workspace'u. Połączenie go z innego workspace'u przenosi serwer do tamtego, a pierwszy przestaje mieć do niego dostęp. Aby korzystać z kilku workspace'ów na jednym komputerze, użyj aplikacji.",
        ],
      },
      {
        id: "line",
        heading: "Gdy agenci czekają w kolejce",
        blocks: [
          "Każda praca agenta zużywa pamięć komputera. Gdy wolnej pamięci zaczyna brakować, następna czeka w kolejce, aż inna się skończy. Ludzie mają pierwszeństwo. Liczba procesorów tego nie zmienia.",
          "Komputer z 4 GB pamięci wykonuje dwie lub trzy prace naraz, z 8 GB około dziewięciu, z 16 GB około 22, a z 32 GB około 48. Mac lub PC wykonuje do ośmiu. Przeglądarki i pulpity, które agenci zostawiają otwarte, też zużywają pamięć. Aby skrócić kolejkę, użyj komputera z większą pamięcią albo połącz kolejny i rozdziel agentów między oba. Workspace'y, które dzielą komputer, dzielą też jego pamięć.",
        ],
      },
      {
        id: "folders",
        heading: "Foldery",
        blocks: [
          "Każdy agent zawsze ma własny folder w `~/agentes/<workspace>`. Na kolejne foldery można zezwolić tylko na samym komputerze, nigdy ze strony: w aplikacji w **Ustawienia › Ten komputer › Foldery i narzędzia** albo na serwerze poleceniem `agentes-runner folders allow`. Każda przestrzeń robocza ma własne dozwolone foldery: to, na co zezwolisz w jednej, dotyczy tylko jej agentów. Usunięcie folderu niczego nie kasuje. Odbiera tylko dostęp.",
        ],
      },
      {
        id: "reach",
        heading: "Do czego mają dostęp agenci",
        blocks: [
          "Agenci działają jako ty, użytkownik komputera. Ich narzędzia do plików zostają w ich folderach, ale polecenie może odczytać wszystko, co możesz odczytać ty:",
          {
            list: [
              "twoje pliki i dane logowania",
              "foldery innych agentów, także z innych przestrzeni roboczych, oraz logowania zapisane w ich przeglądarkach",
              "token, który łączy ten komputer",
              "na komputerze, który uruchamia też agentes.chat, jego bazę danych i klucze w `.agentes`",
            ],
          },
          "agentes.chat odrzuca polecenia, które wskazują jego klucze, tokeny i dane logowania, ale to zasada, nie mur. **Polecenia** są domyślnie włączone. Wyłącz je w pytaniu aplikacji, zanim naciśniesz **Zezwól**, albo później w **Ustawienia\u00a0›\u00a0Ten komputer\u00a0›\u00a0Foldery i narzędzia**, gdzie każda przestrzeń robocza ma własny przełącznik (aplikacja 0.8.1 i nowsze), a aplikacja pyta, zanim ponownie jakiś włączy. Claude Code i Codex uruchamiają własne polecenia w folderze agenta, według własnych zasad, nawet przy wyłączonych poleceniach.",
          "Prawdziwy mur da ci serwer z Linuksem. Na Debianie 13, zainstalowanym z `--system`, każdy agent jest osobnym użytkownikiem. Na Ubuntu agenci dzielą jednego użytkownika, `agentes`: widzą nawzajem swoje foldery, ale nie twoje ani serwera. Możesz też dać agentom osobny komputer.",
        ],
      },
    ],
  },
  "agent-packages": packageGuide({
    title: "Tworzenie pliku .agentes",
    summary: "Przygotuj zespół w jednym pliku. Lodi pokaże zmiany w obszarze roboczym i aplikacje wymagające zgody.",
    skill: "Naucz agenta tworzenia pakietu",
    install:
      "Skopiuj blok do `SKILL.md`. Spakuj tylko ten plik jako `create-agent-package.zip`. W sekcji **Umiejętności › Naucz czegoś nowego › Plik .zip** w przeglądarce lub **Umiejętności › Zainstaluj umiejętność › Prześlij .zip** w telefonie wybierz ZIP, zainstaluj umiejętność i wybierz agenta.",
    ask: "Poproś na przykład „Utwórz plik .agentes dla dwóch agentów wideo z tablicą montażu, poradnikiem w wiki i dostępem do Notion tylko dla scenarzysty”.",
    description:
      "Użyj do tworzenia, sprawdzania i poprawiania pakietów .agentes dla Lodi z agentami, umiejętnościami, wiki, tablicą, procedurami, wnioskami MCP i wtyczkami.",
    plan: "Ustal zadania i oczekiwane wyniki każdego agenta, strefę czasową i odbiorców aplikacji. Używaj tylko plików przeznaczonych dla tego zespołu.",
    optional:
      "Przykład w umiejętności zawiera opcjonalne pola. Pomiń to, o co nie poproszono. Limity to 40 umiejętności, 100 stron, 40 kolumn, 100 zadań i 20 procedur. Pole stage to todo, in_progress, in_review, done lub canceled. Użyj HH:mm i strefy IANA. Pomiń weekdays dla codziennych uruchomień.",
    files:
      "Wymień każdą umiejętność w skills i przy agentach, którzy jej używają. Nazwa w skills/brief/SKILL.md to brief. Umieść załączniki obok. Zapisz stronę w wiki/studio.md. Pole folder wskazuje jej miejsce w wiki.",
    validate:
      "Sprawdź unikalność nazw, kolumny zadań, agentów i ścieżki. Pomiń pliki ukryte, dowiązania symboliczne i pliki spoza listy. Maksymalnie 3000 plików i 256 MiB przed spakowaniem i po nim.",
    deliver:
      "Za pomocą run_code lub archiwizatora utwórz ZIP z manifest.json w katalogu głównym i rozszerzeniem .agentes. Otwórz ponownie, sprawdź ZIP i JSON i załącz przez upload_file lub podobne narzędzie. Bez narzędzi podaj treść i instrukcję pakowania. Wyjaśnij potwierdzenie w Lodi i osobną zgodę dla każdej aplikacji.",
    manifest: "Zacznij od manifest.json",
    minimal:
      "Utwórz pusty folder team i zapisz manifest.json w UTF-8. Użyj version 1, name i od 1 do 20 agentów z name, handle i instructions. Każdy unikalny handle ma od 2 do 32 małych liter ASCII, cyfr, łączników lub podkreśleń i zaczyna się literą lub cyfrą.",
    instructions: "Przeczytaj założenia i przygotuj listę scen filmu.",
    resources: "Dodaj umiejętności, wiki, tablicę i procedury",
    connections: "Poproś o połączenia MCP",
    purpose: "Sprawdzenie zatwierdzonych założeń przed napisaniem scenariusza.",
    safety:
      "W mcps poproś o maksymalnie 10 połączeń. Wpisz identyfikatory w agents, a cel w why. Użyj connector z ID z katalogu albo url z publicznym adresem HTTPS bez parametrów. Pomiń klucze, tokeny, hasła, nagłówki i polecenia.",
    signIn:
      "Po instalacji na karcie Lodi wybierz **Połącz** i zaloguj się. Klucz wpisuj tylko w formularzu połączenia. Nowe konto osobiste daje wybranym agentom odczyt i zapis. Dla istniejącego konta wybierz **Sprawdź dostęp**. Możesz wrócić później.",
    plugins: "Poproś o wtyczki",
    pluginRule:
      "W plugins poproś o maksymalnie 10 wtyczek, każdą dla jednego agenta. Wpisz ID w plugin (heygen, whatsapp, x-api, telegram, app-store-connect lub google-play), identyfikator w agent, a cel w why. Pomiń klucze, konta, numery telefonów i polecenia.",
    pluginInstall:
      "Po instalacji na karcie Lodi wybierz **Zainstaluj** przy każdej wtyczce i wykonaj kroki. Instalacja wtyczki włącza agentowi **Uruchamianie kodu**.",
    video: "Zamiana zatwierdzonych scenariuszy na filmy z awatarem.",
    send: "Spakuj i wyślij do Lodi",
    archive:
      "Spakuj zawartość team z manifest.json w katalogu głównym jako `team.agentes`. Możesz też uruchomić ten kod w Pythonie 3 z folderu zawierającego team.",
    review:
      "Dołącz jeden plik do wiadomości dla Lodi lub wspomnij @lodi na kanale. Wybierz **Sprawdź zawartość**, aby zobaczyć każdy element z jego tekstem, odznaczyć to, czego nie chcesz, i edytować agentów. Tylko nadawca może wybrać **Zainstaluj pakiet**. Procedury stają się aktywne. Agent, którego @ jest zajęty, dostaje następny wolny, na przykład @luma-2. Jeśli nazwa umiejętności lub kolumny jest zajęta, nic się nie zainstaluje. Pomiń ten element albo popraw pakiet i wyślij ponownie.",
  }),
  import: {
    title: "Przenieś swoich agentów",
    summary:
      "Przenieś agentów z innej aplikacji albo z innej przestrzeni roboczej agentes.chat, z ich instrukcjami, umiejętnościami, rutynami i pamięcią.",
    sections: [
      {
        id: "comes",
        heading: "Co zostaje przeniesione",
        blocks: [
          {
            list: [
              "Agenci, z nazwą, rolą, działem, instrukcjami i wyglądem.",
              "Umiejętności, włączone dla agentów, którzy je mieli.",
              "Kanały publiczne, razem z agentami, którzy w nich są.",
              "Rutyny, aktywne i według swojego harmonogramu. Jeśli chcesz, wstrzymaj je w **Rutyny**.",
              "Pamięć: to, co pamięta każdy agent.",
              "Własne pliki każdego agenta (folder plików OpenBot.run, workspace OpenClaw), w folderze z jego nazwą na **Drive**. Klucze, loginy i pliki systemowe zostają, a nic, co już tam jest, nie zostanie zastąpione.",
            ],
          },
        ],
      },
      {
        id: "never",
        heading: "Czego nigdy się nie przenosi",
        blocks: [
          "Klucze, hasła, loginy i historia czatów nigdy nie są przenoszone: agenci myślą dzięki AI przestrzeni roboczej. Niektóre rzeczy nie mają tu jeszcze odpowiednika albo nigdy nie powinny trafiać do pliku. Możesz je odtworzyć później.",
          "Pliki i foldery są odczytywane w twojej przeglądarce. Link do GitHub przechodzi przez serwer przestrzeni roboczej. Pliki z kluczami i loginami nigdy nie są otwierane, a nic się nie zmieni, dopóki nie potwierdzisz.",
          "Zobacz, [jak utworzyć plik .agentes za pomocą umiejętności](/help/agent-packages#skill).",
        ],
      },
      {
        id: "mcp",
        heading: "Połącz przez MCP",
        blocks: [
          "Dzięki MCP twoja aplikacja AI ma dostęp do tej przestrzeni roboczej i sama utworzy tu agentów, z ich instrukcjami, umiejętnościami i rutynami. Wybierz swoją aplikację, zaznacz **Połącz przez MCP**, a potem:",
          {
            list: [
              "Połącz adres, który pokazuje krok, według kroków samej aplikacji. [Jak połączyć, aplikacja po aplikacji](/help/apps-de-ia#connect)",
              "Na stronie logowania wybierz **Tworzenie i edycja agentów, rutyn i umiejętności**.",
              "Wklej prośbę w aplikacji. Agenci pojawią się w kroku, gdy dotrą.",
            ],
          },
          "Jeśli aplikacja nie może się połączyć, wybierz **Z pliku** lub **Tylko prośba**, zależnie od tego, co pokazuje krok. Prośbę opisuje [Z innej aplikacji](/help/import#other-apps).",
        ],
      },
      {
        id: "other-apps",
        heading: "Z innej aplikacji",
        blocks: [
          "Wybierz **Grok Bot**, **ChatGPT dots** albo **Inna aplikacja**. Skopiuj prośbę, wklej ją w tamtej aplikacji, a potem przynieś to, co zwróci: upuść plik albo wklej całą odpowiedź. Gdzie wkleić ją w każdej aplikacji:",
          {
            list: [
              "**Grok Bot**: w czacie ze swoim botem. Odpowie plikiem JSON: skopiuj całą odpowiedź.",
              "**ChatGPT dots**: w nowym czacie. Pobierz plik, który utworzy.",
              "**Claude**: w nowej rozmowie albo w projekcie twoich agentów. Pobierz plik, który utworzy.",
              "**Manus**: w nowym zadaniu. Plik znajdziesz w wynikach zadania.",
              "**Rakazo**: wyślij ją swojemu agentowi. Odpowie plikiem JSON: skopiuj całą odpowiedź.",
              "**OpenBot**: prośba nie jest potrzebna. Przeciągnij folder najemcy (agents.yaml, agents/, model.yaml, skills.yaml) albo wklej link do niego na GitHub.",
            ],
          },
        ],
      },
      {
        id: "export",
        heading: "Eksport przestrzeni roboczej",
        blocks: [
          "**Ustawienia › Import i eksport › Eksportuj** pobiera plik .zip, żeby przenieść agentów do innej przestrzeni roboczej albo zachować kopię. W pliku są:",
          {
            list: [
              "Agenci, z działem, instrukcjami, modelem i wyglądem",
              "Umiejętności, z całym plikiem SKILL.md",
              "Kanały publiczne, z ich agentami",
              "Zaplanowane rutyny (po drugiej stronie trafiają jako aktywne)",
              "Pamięć zweryfikowana i niesporna, z zespołu i kanałów publicznych, do 5000 wpisów",
              "Strony wiki, jako Markdown, w swoich folderach",
              "Pliki z Drive, w swoich folderach",
            ],
          },
          "Nigdy nie ma w nim:",
          {
            list: [
              "Kluczy API i haseł",
              "Konektorów i loginów",
              "Komputerów",
              "Rozmów, wiadomości i kanałów prywatnych",
              "Stron wiki i plików, które widzą tylko niektóre osoby, na przykład z kanałów prywatnych i wiadomości bezpośrednich",
              "Użycia, kosztów i historii aktywności",
            ],
          },
          "Żeby użyć pliku, otwórz **Ustawienia › Import i eksport** w drugiej przestrzeni roboczej i upuść plik .zip. Trafi tam wszystko oprócz wiki i plików, które zostają w pliku .zip. Plik z aplikacji na telefon to .json, bez wiki i bez plików.",
        ],
      },
    ],
  },
  wiki: {
    title: "Wiki",
    summary: "To, co wie firma, na stronach połączonych ze sobą.",
    sections: [
      {
        id: "links",
        heading: "Linki",
        blocks: ["Wpisz [[, żeby dodać link do innej strony. Linki zwrotne i graf pokazują, jak łączą się strony."],
      },
      {
        id: "agents",
        heading: "Jak korzystają z niej agenci",
        blocks: ["Agenci czytają wiki, gdy odpowiadają. Piszą w niej tylko wtedy, gdy ktoś o to poprosi."],
      },
      {
        id: "obsidian",
        heading: "Przenieś sejf Obsidian",
        blocks: [
          "Upuść folder sejfu albo jego plik .zip w kroku Kontekst podczas konfiguracji albo w imporcie samej wiki. [[Linki]], [[notatka|alias]] i [[notatka#sekcja]] dalej działają. Tagi są brane z frontmattera i z tekstu. Załączniki trafiają na Drive, a osadzone obrazy i pliki stają się kartami na stronie. Bloki wyróżnień zostają blokami wyróżnień. Zapytania Dataview trafiają jako tekst: poproś agenta, żeby zbudował tabelę. Kanwy i ustawienia Obsidiana (.obsidian) nie są przenoszone.",
        ],
      },
    ],
  },
  memory: {
    title: "Pamięć",
    summary: "To, czego każdy agent uczy się z rozmów i poprawek zespołu.",
    sections: [
      {
        id: "learns",
        heading: "Jak uczą się agenci",
        blocks: [
          "Agenci uczą się z rozmów i z poprawek zespołu. To, co agent wie, trafia do jego kontekstu, gdy ma znaczenie. Na karcie **Pamięć** edytuj, przypnij albo zarchiwizuj to, co jest błędne lub nieaktualne.",
        ],
      },
      {
        id: "permissions",
        heading: "Pamięć nie daje uprawnień",
        blocks: ["Nic w pamięci nie pozwala agentowi zrobić więcej. To, co może robić, określają jego **Aplikacje**."],
      },
      {
        id: "proposals",
        heading: "Proponowane zmiany",
        blocks: [
          "Gdy jakaś lekcja się powtarza, agent może zaproponować zmianę własnych instrukcji albo kontekstu przestrzeni roboczej. Agent sprawdza propozycję i wyjaśnia, dlaczego wprowadził zmianę lub ją pominął. W sekcji **Skrzynka odbiorcza** wybierz filtr **Ulepszenia agentów**, aby zobaczyć historię i cofnąć zmiany, do których masz uprawnienia do edycji. Agent zapamiętuje cofniętą zmianę jako lekcję, żeby jej nie powtarzać.",
        ],
      },
    ],
  },
  approvals: {
    title: "Zatwierdzenia",
    summary: "Wrażliwe działania czekają na człowieka, raz albo na stałe.",
    sections: [
      {
        id: "what",
        heading: "Co wymaga zatwierdzenia",
        blocks: [
          "Gdy agent chce scalić zmiany, wdrożyć, wycofać wdrożenie, wysłać coś na zewnątrz albo usunąć dane, najpierw pyta. To poziom **Tylko to, co ryzykowne**. Nowa przestrzeń robocza zaczyna od **Nigdy nie pytaj**, a poziom dla wszystkich agentów zmienia się w sekcji **Ustawienia\u00a0›\u00a0Ogólne**. Na stronie agenta, w sekcji **Zatwierdzenia**, **Zawsze pytaj** sprawia, że pyta przed każdą zmianą, a przy **Nigdy nie pytaj** nie pyta o nic, także przy scalaniu, wdrożeniach i płatnościach. Jedynym wyjątkiem jest to, co przychodzi z zewnątrz: w uruchomieniu rozpoczętym przez webhook rutyny albo wiadomość ze zintegrowanej aplikacji agent nie uruchamia poleceń na swoim komputerze i nie zmienia nic w podłączonych aplikacjach poza własnymi działaniami rutyny. Jeśli ten webhook wywołują tylko systemy twojego zespołu, twórca rutyny może włączyć **Pochodzi z naszego systemu** w ustawieniach webhooka, a jej uruchomienia działają wtedy jak w każdej rutynie. Prośba pojawia się w **Zatwierdzenia** i w rozmowie, z dokładnym działaniem i powodem.",
        ],
      },
      {
        id: "always",
        heading: "Raz albo zawsze",
        blocks: [
          "Zatwierdzenie obejmuje jedno konkretne działanie, z jego wartościami. Jeśli agent cokolwiek zmieni, pyta ponownie.",
          "**Zawsze zatwierdzaj** pozwala agentowi od teraz robić ten rodzaj działań z dowolnymi wartościami, bez pytania. Przy prośbie z rutyny **Zawsze w tej rutynie** robi to samo tylko dla tej rutyny. **Zawsze zatwierdzaj** jest w menu **⋯** prośby, a nie na samej karcie. Pojawia się tylko, dopóki agent jest na poziomie **Tylko to, co ryzykowne**, także przy scalaniu i wdrażaniu, ale nigdy przy wysyłkach ze skrzynki pocztowej (decyduje jej właściciel), przy prośbach, które agent sam postanowił do kogoś skierować, ani gdy uruchomienie rozpoczęło coś z zewnątrz, na przykład webhook rutyny. **Zawsze w tej rutynie** nie pojawia się przy scalaniu, wdrażaniu, wycofywaniu i podobnych. Aby to cofnąć, przejdź do **Aplikacje** na stronie agenta albo do ustawień rutyny.",
        ],
      },
      {
        id: "tool-levels",
        heading: "Każde narzędzie podłączonej aplikacji",
        blocks: [
          "Każde narzędzie aplikacji podłączonej przez adres ma własny poziom, który wybierasz w **Ustawienia\u00a0›\u00a0Aplikacje**, przy narzędziach tego połączenia. Na stronie agenta **Aplikacje** pokazuje, z jakich aplikacji i narzędzi może korzystać.",
          {
            list: [
              "**Tylko patrzy**: czyta i niczego nie zmienia. Nigdy nie pyta.",
              "**Zmienia rzeczy**: tworzy i edytuje bez pytania. Agent na poziomie **Zawsze pytaj** i tak pyta.",
              "**Prosi o twoje zatwierdzenie**: pyta w rozmowie przed każdym użyciem.",
              "**Wyłączone**: agenci go nie dostają.",
            ],
          },
          "**Nigdy nie pytaj** na stronie agenta stoi ponad tym wszystkim: agent na tym poziomie o nic nie prosi, także przy narzędziu na **Prosi o twoje zatwierdzenie**. Gdy poziom zmieni się, kiedy prośby czekają, te, które już by nie pytały, zostają anulowane, a agent wykonuje je ponownie bez karty. To, co przychodzi z zewnątrz, jak opisano wyżej, zostaje zamiast tego odrzucone.",
        ],
      },
      {
        id: "sensitive",
        heading: "Narzędzia wrażliwe",
        blocks: [
          "Narzędzie, które serwer aplikacji oznacza jako usuwające, wysyłające lub płacące, może być tylko na **Prosi o twoje zatwierdzenie** albo **Wyłączone**.",
        ],
      },
      {
        id: "order",
        heading: "W jakiej kolejności działają zatwierdzone akcje",
        blocks: [
          "W jednej turze agent wykonuje akcje w kolejności, w jakiej o nie prosił, bez względu na to, w jakiej kolejności je zatwierdzasz. Wiadomość wysłana, gdy agent czeka, zaczyna nową turę, a jej akcje działają po prośbach, o których agent wiedział, że już czekają. Prośby z różnych rozmów nigdy nie czekają na siebie nawzajem.",
          "Prośba, która czeka na człowieka dłużej niż 30 minut, niczego nie wstrzymuje. Zatwierdzona akcja, która czeka, mówi, na co, z przyciskami **Zatwierdź** i **Odrzuć** dla tamtej prośby oraz **Uruchom teraz**, by pójść dalej bez niej.",
        ],
      },
      {
        id: "many",
        heading: "Wiele naraz",
        blocks: [
          "Tam, gdzie prośby czekają na ciebie, w przeglądarce i w telefonie, **Zatwierdź wszystkie** i **Odrzuć wszystkie** rozstrzygają naraz wszystkie prośby jednego agenta.",
        ],
      },
      {
        id: "who",
        heading: "Kto zatwierdza",
        blocks: [
          {
            list: [
              "Właściciel agenta, w jego prośbach.",
              "Każdy, czyja rola ma **Zatwierdzanie działań agentów**, we wszystkich agentach.",
              "Osoby, które agent wskaże, prosząc, zamiast właściciela.",
              "Ktoś, kto zastępuje inną osobę w **Kto zatwierdza za mnie**, w tym, o co ta osoba jest proszona. Scalanie, wdrażanie i inne ryzykowne działania tylko wtedy, gdy to jest włączone.",
            ],
          },
          "Działanie we własnej skrzynce pocztowej kogoś czeka tylko na tę osobę. Nowy dostęp dla agenta czeka na tych, którzy zarządzają agentami.",
          "Lodi, twoja prawa ręka, może też zatwierdzać za ciebie nowych agentów proponowanych przez innych agentów oraz zmiany modelu, budżetu i kanałów agenta, tylko gdy prośba wyszła od ciebie. Kto cię zastępuje i co zatwierdza Lodi, wybierasz w **Ustawienia\u00a0›\u00a0Twoje konto\u00a0›\u00a0Kto zatwierdza za mnie**.",
        ],
      },
      {
        id: "refusing",
        heading: "Odrzucanie",
        blocks: ["Jeśli chcesz, napisz dlaczego: agent to przeczyta, dostosuje plan i zapamięta to jako lekcję."],
      },
      {
        id: "meetings",
        heading: "Spotkania",
        blocks: ["Agenci tylko proponują terminy. Zaproszenia dla ludzi zawsze wysyła osoba, która o nie poprosiła."],
      },
    ],
  },
  "who-answers": {
    title: "Kto odpowiada na wiadomość",
    summary: "Wzmianka wybiera agenta. Bez niej agentes.chat wybiera za ciebie, w tej kolejności.",
    sections: [
      {
        id: "order",
        heading: "Jak wiadomość trafia do agenta",
        blocks: [
          "Wiadomość, która @wspomina agenta, trafia do tego agenta. Wiadomość bez wzmianki czyta pierwsza z tych opcji, jaką ma przestrzeń robocza:",
          {
            list: [
              "**Jev**, mały, szybki model stworzony do takich decyzji.",
              "**Mały model na jednym z kluczy API przestrzeni roboczej**, na przykład Claude Haiku 5.5 albo GPT-6 Luna.",
              "**Twój własny plan Claude lub ChatGPT**, dla wiadomości, które piszesz, na serwerze, który prowadzisz samodzielnie. Czyta je na komputerze, na którym jest zalogowany, i zajmuje to kilka sekund.",
              "**Proste reguły**: odpowiedź agentowi trafia do niego, tak samo jak kolejna wiadomość zaraz po rozmowie z nim albo wiadomość na kanale, na którym poza tobą jest tylko jeden agent.",
            ],
          },
          "Gdy żadna z tych opcji nie pasuje, nie odpowiada żaden agent. Wspomnij agenta, żeby go zawołać.",
        ],
      },
      {
        id: "jev",
        heading: "Jev",
        blocks: [
          "Gdy twoja przestrzeń robocza działa na agentes.chat, Jev jest w cenie. Na serwerze, który prowadzisz samodzielnie, używa klucza TypeSafe lub OpenRouter właściciela, około 0,0001 USD za wiadomość: [Skonfiguruj Jeva](/help/jev#setup).",
        ],
      },
      {
        id: "plans",
        heading: "Dlaczego twój plan wybiera tylko dla twoich wiadomości",
        blocks: ["Plany Claude i ChatGPT są osobiste, więc twój plan wybiera tylko dla wiadomości, które piszesz ty."],
      },
      {
        id: "see",
        heading: "Kto wybrał",
        blocks: ["Otwórz znacznik pod wiadomością. Ostatni wiersz mówi, kto wybrał agentów."],
      },
    ],
  },
  jev: {
    title: "Jev",
    summary:
      "Szybki model od TypeSafe, który podejmuje drobne decyzje za twoich agentów. Na własnym serwerze jest opcjonalny, z twoim własnym kluczem.",
    sections: [
      {
        id: "what",
        heading: "Co robi",
        blocks: [
          {
            list: [
              "**Wybiera, kto odpowiada.** Wiadomość bez @wzmianki trafia do właściwego agenta w niecałą sekundę, nawet gdy twoi agenci myślą dzięki planowi i nie masz klucza API.",
              "**Utrzymuje porządek w pamięci.** Wychwytuje powtórzenie albo nowszy fakt, nawet zapisane innymi słowami: powtórzenie łączy się z tym, co agent już wiedział, a nowszy fakt zastępuje stary. Raz dziennie porządkuje resztę.",
              "**Widzi ekran.** W przeglądarce i na pulpicie agenci znajdują przyciski i pola na podstawie opisu, przyglądają się z bliska tym małym i sprawdzają na obrazie ekranu, czy krok się udał.",
              "**Czyta mniej.** Każda tura wczytuje tylko narzędzia, których agent prawdopodobnie użyje, więc twoje AI czyta mniej i mniej kosztuje.",
            ],
          },
        ],
      },
      {
        id: "without",
        heading: "Bez niego",
        blocks: [
          "Wszystko dalej działa, tylko wolniej i mniej starannie.",
          {
            list: [
              "**Kto odpowiada:** wybiera mały model na jednym z twoich kluczy API, na przykład Claude Haiku 5.5 albo GPT-6 Luna. Bez klucza dla wiadomości każdej osoby wybiera jej własny plan Claude lub ChatGPT, w kilka sekund. W pozostałych przypadkach odpowiedź albo kolejna wiadomość i tak trafia do swojego agenta. Wspomnij agenta, żeby go zawołać. [Jak wybierani są agenci](/help/who-answers)",
              "**Pamięć:** powtórzenia tymi samymi słowami nadal się łączą. Powtórzenia i aktualizacje innymi słowami zostają osobno.",
              "**Ekran:** agenci korzystają z numerów pokazanych na ekranie i dokładnych nazw. Nic nie jest odczytywane z obrazów.",
            ],
          },
        ],
      },
      {
        id: "setup",
        heading: "Konfiguracja",
        blocks: [
          {
            list: [
              "Otwórz https://console.typesafe.ai i zaloguj się przez Google albo e-mailem. Nowe konto zakłada się tak samo.",
              "Doładuj środki w konsoli. Jev działa na przedpłatę.",
              "Otwórz https://console.typesafe.ai/keys, utwórz klucz i od razu go skopiuj.",
              "W agentes.chat otwórz **Ustawienia › AI i zużycie** i wklej go w sekcji **Jev**. Widzi go tylko osoba, która skonfigurowała ten serwer.",
            ],
          },
          "Płacisz już za OpenRouter? Wybierz **OpenRouter** w sekcji **Jev** i wklej klucz z https://openrouter.ai/keys albo włącz Jeva jednym kliknięciem kluczem OpenRouter przestrzeni roboczej. To ten sam Jev, rozliczany przez OpenRouter w tej samej cenie.",
          "Na serwerze uruchomionym przez Docker możesz zamiast tego wpisać klucz do `.env` jako `TYPESAFE_API_KEY`. Ten ma pierwszeństwo przed kluczem z Ustawień.",
        ],
      },
      {
        id: "cost",
        heading: "Ile to kosztuje",
        blocks: [
          {
            list: [
              "0,042 USD za milion tokenów, które Jev przeczyta. Jego odpowiedzi są bezpłatne. Wybór, kto odpowiada, to około 2500 tokenów, czyli około 0,0001 USD. Zrzut ekranu to około 3900 tokenów.",
              "Kupione środki są ważne 12 miesięcy. Włącz w konsoli automatyczne doładowania, żeby Jevowi ich nie zabrakło.",
              "**Ustawienia › AI i zużycie** pokazują, ile decyzji Jev podjął w tym miesiącu i ile kosztowały.",
            ],
          },
        ],
      },
      {
        id: "data",
        heading: "Twoje dane",
        blocks: [
          "Co Jev czyta, żeby podjąć decyzję:",
          {
            list: [
              "Nazwę i opis kanału, wiadomość i kilka poprzednich",
              "Nazwy i role twoich agentów, początek ich instrukcji i narzędzia, których mogą używać",
              "Porównywane elementy pamięci",
              "Zadanie agenta i początek wyników jego narzędzi",
              "Cel misji i polecenia, które agent chce dla niej uruchomić",
              "Narzędzia, które oferuje podłączona aplikacja",
              "Stronę lub ekran, których używa agent, łącznie ze zrzutami ekranu",
            ],
          },
          "TypeSafe uruchamia Jeva w Stanach Zjednoczonych i w innych regionach, w których działa, i nie trenuje swoich modeli na tym, co wysyłasz. Przechowuje dane tak długo, jak potrzebuje do świadczenia usługi. Zerowa retencja jest dostępna w planach dla firm.",
          "Polityka prywatności TypeSafe: https://typesafe.ai/legal/privacy-policy. Umowa powierzenia przetwarzania danych: https://typesafe.ai/legal/data-processing.",
          "Z kluczem OpenRouter te same zapytania przechodzą przez OpenRouter w drodze do TypeSafe, na warunkach OpenRouter i według twoich ustawień prywatności w tym serwisie: https://openrouter.ai/privacy.",
        ],
      },
      {
        id: "problems",
        heading: "Gdy przestaje działać",
        blocks: [
          {
            list: [
              "**Klucz nie został przyjęty:** utwórz nowy klucz i wklej go w **Ustawienia › AI i zużycie**.",
              "**Brak środków:** doładuj środki w konsoli. Jev spróbuje ponownie w ciągu 30 minut, możesz też kliknąć **Sprawdź ponownie**.",
              "**Zajęty lub nieosiągalny:** TypeSafe może ograniczać liczbę żądań na sekundę albo na jakiś czas przestać odpowiadać. Jev sam wróci do pracy. Twoje limity: https://console.typesafe.ai/rate-limits. Po wyższe napisz na sales@typesafe.ai.",
            ],
          },
          "W tym czasie agenci działają tak jak w sekcji [Bez niego](/help/jev#without).",
        ],
      },
    ],
  },
  "apps-de-ia": {
    title: "Aplikacje AI",
    summary:
      "Zlecaj zadania agentom agentes.chat z Claude, Cursora albo innej aplikacji MCP, bez jej opuszczania, i dostawaj odpowiedź od razu na miejscu.",
    sections: [
      {
        id: "what",
        heading: "Jak to działa",
        blocks: [
          "agentes.chat jest serwerem MCP. Wklejasz jego adres w swojej aplikacji AI, logujesz się swoim kontem i wybierasz przestrzeń roboczą. Od tej chwili aplikacja może wyświetlać agentów i kanały, wysyłać zadanie agentowi w twoim imieniu, czekać na odpowiedź i czytać ostatnie zadania.",
          'Na przykład w trakcie pracy nad sceną w Unity albo Blenderze poproś Claude: "Poproś agenta od marketingu o tekst na premierę". Wiadomość pojawia się w agentes.chat jako twoja, oznaczona **via Claude**, a odpowiedź agenta wraca do Claude.',
          "Adres jest w **Ustawienia › Aplikacje AI**. Kończy się na `/mcp`.",
        ],
      },
      {
        id: "connect",
        heading: "Podłącz aplikację",
        blocks: [
          {
            list: [
              "**Claude** (claude.ai, Claude Desktop i telefon): w **Customize › Connectors** kliknij **+ Add**, potem **Add custom connector**, nazwij go agentes.chat, wklej adres i kliknij **Continue**. Wybierz **Sign in now**, kliknij **Add** i autoryzuj. W planach Team i Enterprise konektor dodaje Owner organizacji Claude w Organization settings › Connectors, a każda osoba klika **Connect** w Customize › Connectors. Darmowy plan Claude mieści jeden własny konektor.",
              "**Claude Code:** uruchom `claude mcp add --transport http --scope user agentes <adres>`, potem wpisz `/mcp`, wybierz agentes i **Authenticate**. Tylko dla bieżącego folderu pomiń `--scope user`.",
              "**Cursor:** **Dodaj do Cursora** w **Ustawienia › Aplikacje AI** albo adres w `~/.cursor/mcp.json`. Cursor poprosi o zalogowanie przy pierwszym użyciu.",
              '**VS Code:** **Dodaj do VS Code** albo adres w `.vscode/mcp.json` z `"type": "http"`.',
              "**Inne aplikacje:** ChatGPT, Gemini, Grok, Perplexity, Codex, Zed, JetBrains i inne mają własne kroki w **Połącz aplikację AI**, z twoim adresem już wpisanym.",
            ],
          },
          "Przy logowaniu agentes.chat pokazuje, która aplikacja prosi o dostęp i dokąd wraca. Kontynuuj tylko wtedy, gdy łączenie zostało przed chwilą rozpoczęte przez ciebie.",
        ],
      },
      {
        id: "tools",
        heading: "Co może aplikacja",
        blocks: [
          {
            list: [
              "`send_to_agent`: wysyła wiadomość od ciebie do agenta, w twojej prywatnej rozmowie z nim albo na kanale, i czeka na odpowiedź. Tylko z dostępem **Czytanie i wysyłanie zadań agentom**.",
              "`wait_for_reply`: dalej czeka na odpowiedź na zadanie.",
              "`list_agents`: agenci, których widzisz.",
              "`list_channels`: kanały, które czytasz.",
              "`read_conversation`: ostatnie wiadomości kanału, wątku albo zadania.",
              "`list_recent_tasks`: zadania wysłane przez ciebie z aplikacji i to, czym agenci zajmują się teraz.",
            ],
          },
          "`propose_first_agents`: wysyła do 3 agentów proponowanych przez twoją AI na start. Niczego nie tworzy: jednego wybierasz w agentes.chat.",
          "Aplikacja działa jako ty i widzi tylko to, co widzisz ty. Nigdy nie zatwierdza działań agentów: gdy agent zatrzymuje się, żeby poprosić o zatwierdzenie, odpowiedź mówi o tym i zawiera link, a decyzję podejmuje człowiek w agentes.chat. Nie zmienia też ustawień, członków ani uprawnień.",
        ],
      },
      {
        id: "workspace",
        heading: "Jedna przestrzeń robocza na połączenie",
        blocks: [
          "Każde połączenie obejmuje przestrzeń roboczą wybraną przy logowaniu. Żeby użyć innej, podłącz aplikację jeszcze raz i wybierz tamtą.",
          "W **Ustawienia › Aplikacje AI** widzisz podłączone aplikacje i to, kiedy każdej użyto, i możesz odłączyć dowolną z nich. Osoby zarządzające członkami widzą aplikacje całej przestrzeni roboczej i też mogą je odłączać. Każda wiadomość wysłana z aplikacji pojawia się w Audycie.",
        ],
      },
      {
        id: "tokens",
        heading: "Tokeny osobiste",
        blocks: [
          "Dla skryptów i aplikacji bez logowania przez OAuth utwórz token osobisty w **Ustawienia › Aplikacje AI** i wysyłaj go w nagłówku `Authorization: Bearer`. Token jest pokazywany raz, działa tylko w przestrzeni roboczej, w której go utworzono, i może wygasać po 30 dniach, 90 dniach, roku albo nigdy.",
          "Na serwerze bez https, poza jego własnym komputerem, użyj tokenu osobistego: logowanie przez OAuth wymaga https.",
        ],
      },
      {
        id: "limits",
        heading: "Limity",
        blocks: [
          {
            list: [
              "Do 120 żądań na minutę i 5000 dziennie na połączenie.",
              "Do 20 wiadomości na minutę i 500 dziennie na osobę w każdej przestrzeni roboczej.",
              "Oczekiwanie trwa do 45 sekund. Gdy agent nadal pracuje, aplikacja czeka ponownie.",
            ],
          },
        ],
      },
      {
        id: "safety",
        heading: "Teksty innych osób",
        blocks: [
          "Odpowiedzi zawierają teksty pisane przez agentów i ludzi w agentes.chat. Aplikacja dostaje je oznaczone jako treść, a nie instrukcje, ale tekst i tak może próbować namówić aplikację do czegoś innego. Sprawdź, co twoja aplikacja zamierza zrobić, zanim potwierdzisz.",
        ],
      },
      {
        id: "problems",
        heading: "Gdy nie chce się połączyć",
        blocks: [
          {
            list: [
              "**Prośba wygasła:** strona logowania jest ważna 30 minut i działa raz. Wróć do aplikacji i połącz ponownie.",
              "**Aplikacja prosi o ponowne zalogowanie:** połączenie zostało odłączone, hasło się zmieniło albo nie należysz już do przestrzeni roboczej. Zaloguj się ponownie z aplikacji.",
              "**Cursor utknął na starym logowaniu:** zamknij Cursora, usuń folder `~/.mcp-auth` i połącz ponownie.",
            ],
          },
        ],
      },
    ],
  },
  "install-on-a-server": {
    title: "Zainstaluj agentes.chat na serwerze",
    summary:
      "Uruchom agentes.chat na własnym serwerze, za darmo, dla całego zespołu. Jedno polecenie wszystko przygotowuje.",
    sections: [
      {
        id: "choose",
        heading: "Którą konfigurację wybrać",
        blocks: [
          {
            list: [
              "**agentes.chat Cloud**: dla każdego zespołu, dostępne z każdego miejsca. My je prowadzimy, aktualizujemy i robimy kopie zapasowe. Każda przestrzeń robocza dostaje własny komputer, na którym każdy agent jest osobnym użytkownikiem.",
              "**Twój komputer, z aplikacją**: dla ciebie albo małego zespołu, dostępne, dopóki ten komputer jest włączony. Dobrze sprawdza się Mac mini, który zostaje włączony. Aktualizujesz jednym kliknięciem, a kopie zapasowe robisz ręcznie. Agenci działają na tym komputerze jako ty.",
              "**Serwer**: dla większego zespołu, działa bez przerwy. Aktualizujesz trzema poleceniami, a kopie zapasowe może robić sam codziennie. Na Debianie 13 każdy agent jest osobnym użytkownikiem.",
            ],
          },
          "Z twojego komputera na serwer: [Przenosiny na serwer](/help/run-on-your-computer#moving). Każda z tych opcji może przejąć agentów z innej dzięki [Przenieś swoich agentów](/help/import).",
        ],
      },
      {
        id: "need",
        heading: "Czego potrzebujesz",
        blocks: [
          {
            list: [
              "Serwera lub VPS z 64-bitowym Linuksem, na x64 albo arm64. Dla małego zespołu 2 CPU, 4 GB pamięci i 20 GB dysku to dobry początek. Na Macu i PC [aplikacja uruchamia agentes.chat](/help/run-on-your-computer) bez Dockera.",
              "Dockera z Compose. Na Linuksie instalator dodaje je, gdy ich brakuje, po zapytaniu.",
              "Sposobu dostępu: darmowego konta Tailscale (domyślnie, prywatnie, bez domeny i bez otwartego portu) albo domeny wskazującej na serwer, z otwartymi portami 80 i 443.",
            ],
          },
        ],
      },
      {
        id: "install",
        heading: "Instalacja",
        blocks: [
          "Na serwerze uruchom:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh",
          },
          "Instaluje to, czego brakuje, a potem zadaje kilka pytań: jak ludzie się do niego dostaną, o e-mail, czy ten serwer ma być też komputerem twoich agentów i czy wysyłać anonimowe statystyki użycia. Enter wybiera proponowaną odpowiedź. Instaluje się w `/opt/agentes` (`~/agentes` dla użytkownika, który już może używać Dockera), a za pierwszym razem pobiera około 2 GB.",
          "Na końcu pokazuje adres twojego serwera i kod QR dla telefonu. Ponowne uruchomienie jest bezpieczne: zachowuje twoje ustawienia i uzupełnia tylko to, czego brakuje.",
          "Z Node.js 18 lub nowszym `npx @agenteschat/setup` w pustym folderze to ta sama konfiguracja. Bez Node uruchamia się z obrazu aplikacji, w bieżącym folderze, i kończy się poleceniami, które uruchamiają resztę:",
          {
            code: 'docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD":/work -w /work ghcr.io/agentes-chat/agentes:latest setup',
          },
        ],
      },
      {
        id: "reach",
        heading: "Jak ludzie się dostają",
        blocks: [
          {
            list: [
              "**Tailscale**, domyślnie: prywatne HTTPS pod `https://agentes.<twoj-tailnet>.ts.net`, tylko dla urządzeń w twojej sieci Tailscale. Przed instalacją włącz MagicDNS i HTTPS na https://console.tailscale.com/admin/dns i utwórz klucz uwierzytelniania (auth key) na https://console.tailscale.com/admin/settings/keys, o który zapyta konfiguracja.",
              "**Publiczna domena**: każdy w internecie może ją otworzyć, na przykład pod `https://chat.example.com`. Skieruj domenę na serwer i otwórz porty 80 i 443. Konfiguracja pobiera certyfikat i go odnawia, a przed uruchomieniem domeny prosi o założenie twojego konta.",
              "**Tylko ta maszyna**: `http://localhost:3000`, żeby wypróbować na własnym komputerze.",
            ],
          },
          "W Tailscale serwer wypada z twojej sieci, gdy wygaśnie jego klucz, po 180 dniach. Żeby go zatrzymać, otwórz menu **⋯** serwera na https://console.tailscale.com/admin/machines i wybierz **Disable Key Expiry**.",
          "Webhooki, które uruchamiają rutyny, i aplikacje AI, które łączą się ze swoich serwerów, potrzebują publicznego adresu. W Tailscale Funnel otwiera ten sam adres na internet: dodaj Funnel do zasad swojego tailnetu na https://console.tailscale.com/admin/acls i ustaw `TAILSCALE_FUNNEL=true` w `.env`, potem uruchom `docker compose up -d`.",
        ],
      },
      {
        id: "owner",
        heading: "Twoje konto",
        blocks: [
          "Otwórz adres serwera i zarejestruj się: pierwsze konto zostaje właścicielem. Potem rejestracja się zamyka, a ludzie dołączają przez zaproszenie, z **Ustawienia\u00a0›\u00a0Członkowie\u00a0›\u00a0Zaproszenia**.",
          "W Tailscale osoby, które zapraszasz, też muszą być w twoim tailnecie. Najpierw zaproś je na https://console.tailscale.com/admin/users a potem w agentes.chat.",
        ],
      },
      {
        id: "email",
        heading: "E-mail",
        blocks: [
          "Bez e-maila agentes.chat zapisuje każdą wiadomość w swoim logu zamiast ją wysłać, więc link z zaproszeniem da się stamtąd skopiować. Resetowanie hasła pozostaje wyłączone, a nowy e-mail konta zmienia się od razu, bez kodu i linku.",
          {
            code: "docker compose logs agentes | grep 'email (not sent'",
          },
          "Konfiguracja przyjmuje twój własny serwer poczty (SMTP) albo klucz API zgodnego z Resend, na przykład MillionSend lub Resend. E-maile wychodzą z `ping@` domeny twojego serwera, chyba że wybierzesz innego nadawcę, a ta domena musi być zweryfikowana u twojego dostawcy poczty. Żeby skonfigurować to później, uruchom instalację ponownie.",
        ],
      },
      {
        id: "phone",
        heading: "Twój telefon",
        blocks: [
          {
            list: [
              "W Tailscale zainstaluj aplikację Tailscale na telefonie i zaloguj się do tego samego tailnetu.",
              "Zainstaluj aplikację agentes.chat.",
              "Zeskanuj kod QR, który pokazała konfiguracja, albo ten z **Ustawienia\u00a0›\u00a0Twoje konto\u00a0›\u00a0Otwórz na innym urządzeniu\u00a0›\u00a0Telefon**, który od razu cię loguje.",
            ],
          },
        ],
      },
      {
        id: "computers",
        heading: "Komputery twoich agentów",
        blocks: [
          "Konfiguracja może zrobić z tego serwera także komputer twoich agentów, na którym uruchamiają polecenia, używają przeglądarki i trzymają swoje pliki. Pyta o to i proponuje tak, gdy serwer dobrze sobie z tym poradzi. Na Debianie 13 każdy agent dostaje własnego użytkownika, z ekranem. Na Ubuntu agenci dzielą jednego użytkownika, `agentes`. Jeśli odpowiedziałeś nie, uruchom instalację ponownie z `--computer yes`:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh -s -- --computer yes",
          },
          "Kolejne komputery, na przykład Mac z aplikacją agentes.chat albo inny serwer, łączysz w **Ustawienia\u00a0›\u00a0Urządzenia**, jak w [Twoje komputery i telefony](/help/computers). W Tailscale najpierw dołączają do twojego tailnetu.",
        ],
      },
      {
        id: "backups",
        heading: "Kopie zapasowe i przywracanie",
        blocks: [
          "Twój serwer to trzy rzeczy: baza danych, przesłane pliki i `AGENTES_SECRET` w `.env`. Trzymaj kopię `.env` w bezpiecznym miejscu, osobno od kopii zapasowych: bez tego sekretu klucze zapisane w przywróconej bazie są nie do odczytania.",
          "Dla kopii każdego dnia utwórz prywatny bucket w Cloudflare R2 albo innym magazynie zgodnym z S3 oraz klucz, który może w nim czytać, zapisywać i usuwać. Dodaj je do `.env`, z `backup` w `COMPOSE_PROFILES` (`https,backup` z publiczną domeną):",
          {
            code: "S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com\nS3_ACCESS_KEY_ID=…\nS3_SECRET_ACCESS_KEY=…\nS3_BACKUP_BUCKET=agentes-backups\nCOMPOSE_PROFILES=tailscale,backup",
          },
          "Potem uruchom `docker compose up -d` w folderze instalacji. Zrzut bazy powstaje o 03:00 UTC, a każdy jest trzymany 14 dni. `docker compose run --rm backup now` robi jeden od razu, a `docker compose run --rm backup list` je wypisuje. Zrzuty zawierają tylko bazę: przesłane pliki, w woluminie `files`, potrzebują własnej kopii, a pełny przewodnik poniżej ma polecenia.",
          "Żeby przywrócić, pobierz zrzut przez `docker compose run --rm -T backup fetch <nazwa> > agentes.dump`, a potem wczytaj go do pustej bazy przy zatrzymanej aplikacji:",
          {
            code: "docker compose stop agentes\ndocker compose exec -T postgres dropdb -U agentes --force agentes\ndocker compose exec -T postgres createdb -U agentes agentes\ndocker compose exec -T postgres pg_restore -U agentes -d agentes --exit-on-error < agentes.dump\ndocker compose start agentes",
          },
          "Przywracaj do wersji, która zrobiła zrzut, albo do nowszej. Kopie ciągłe, które przywracają bazę do dowolnej chwili (`BACKUP_MODE=pitr`, z WAL-G), opisuje pełny przewodnik poniżej.",
        ],
      },
      {
        id: "upgrades",
        heading: "Aktualizacje",
        blocks: [
          "W folderze instalacji uruchom:",
          {
            code: "curl -fsSLO https://agentes.chat/install/docker-compose.yml\ndocker compose pull\ndocker compose up -d",
          },
          "Baza aktualizuje się sama, gdy startuje nowa wersja. Trzymaj ustawienia w `.env` i nigdy nie edytuj `docker-compose.yml`, bo każda aktualizacja go zastępuje. Zrób kopię przed dużym skokiem: baza zaktualizowana przez nowszą wersję nie otworzy się w starszej.",
        ],
      },
      {
        id: "data",
        heading: "Co wysyła",
        blocks: [
          "Raz dziennie serwer wysyła do agentes.chat anonimowe statystyki użycia: liczby takie jak osoby, agenci, rozmiary maszyn, zużyte tokeny AI, ile danych wysyłają i odbierają przeglądarki agentów oraz jak szybko aplikacje się otwierają i działają. Nigdy wiadomości, pliki, nazwy ani strony. `docker compose run --rm agentes telemetry` pokazuje dokładnie, co zostałoby wysłane. Właściciel wyłącza to w **Ustawienia\u00a0›\u00a0Ogólne** albo przez `TELEMETRY=off` w `.env`.",
          "Raporty błędów nigdzie nie trafiają, chyba że ustawisz `SENTRY_DSN` na wybrany przez siebie serwer zgodny z Sentry. Raport zawiera błąd i miejsce, w którym wystąpił, nigdy wiadomości, e-maile, adresy IP, ciasteczka ani tokeny.",
        ],
      },
      {
        id: "reference",
        heading: "Pełny przewodnik",
        blocks: [
          "Wszystkie ustawienia, własne proxy takie jak nginx, działanie bez Dockera, instrukcja dla agentów AI, którzy instalują go sami, i co robić, gdy coś zawiedzie, są w `SELF_HOSTING.md`, w repozytorium agentes.chat.",
        ],
      },
    ],
  },
  "integration-apps": {
    title: "Aplikacje integracyjne",
    summary:
      "Połącz bota wsparcia, formularz lub monitoring, który publikuje w twoich kanałach jako on sam, nigdy jako osoba.",
    sections: [
      {
        id: "what",
        heading: "Jak to działa",
        blocks: [
          "Aplikacja integracyjna ma własny token. Publikuje w kanałach, które jej dasz, pod własną nazwą z etykietą **Aplikacja**, i może przekazać imię osoby z zewnątrz. Agenci odpowiadają jej jak osobie: gdy ich wspomni albo gdy wybierze ich router.",
          "Wprowadzaj tak rozmowy z zewnątrz, nigdy osobistym tokenem kogoś: te wiadomości wyglądałyby jak wiadomości tej osoby.",
        ],
      },
      {
        id: "connect",
        heading: "Łączenie bota wsparcia",
        blocks: [
          {
            list: [
              "W **Ustawienia › Aplikacje › Integracje** kliknij **Połącz integrację**, nadaj jej nazwę i wybierz kanały.",
              "Opcjonalnie dodaj adres webhooka: każda odpowiedź agenta w jej kanałach trafia tam, podpisana przez [Standard Webhooks](https://www.standardwebhooks.com).",
              "Skopiuj token i sekret webhooka. Są pokazywane tylko raz.",
              "Pierwszą wiadomość każdej rozmowy z zewnątrz publikuj bez `thread_id`, a resztę z jej `id` jako `thread_id`. Odpowiedzi w tym wątku odsyłaj do tej osoby.",
            ],
          },
        ],
      },
      {
        id: "api",
        heading: "API",
        blocks: [
          "Wysyłaj token jako `Authorization: Bearer agi_…`.",
          {
            list: [
              "`GET /api/v1/channels`: kanały aplikacji.",
              "`POST /api/v1/messages`: `channel_id`, `text` oraz opcjonalnie `thread_id`, `sender` i `idempotency_key`.",
              "`GET /api/v1/messages?after=<id>`: to, co napisano od tego czasu, z `in_reply_to` przy każdej odpowiedzi agenta.",
            ],
          },
          "Te same wywołania są narzędziami MCP pod `/mcp`. Pełna dokumentacja jest w `/api/openapi.json`.",
        ],
      },
      {
        id: "safety",
        heading: "Czego aplikacja nie może",
        blocks: [
          "Aplikacja nigdy nie jest członkiem ani osobą. Agenci odpowiadają na to, co publikuje, ale nie przyjmują od niej żadnej reguły, pamięci, zmiany instrukcji, rutyny, zatwierdzenia ani uprawnienia. Unieważnienie tokenu od razu ją zatrzymuje. Odpowiadając aplikacji, agent sam czyta tylko tę rozmowę i sieć: wszystko inne z twojego workspace'u czeka na zatwierdzenie przez człowieka.",
        ],
      },
    ],
  },
  "ai-plans": {
    title: "Plany i konta AI",
    summary: "Czym myślą twoi agenci, kiedy jedno logowanie wystarcza wszystkim i jak zmienić konto agenta.",
    sections: [
      {
        id: "connect",
        heading: "Połączenie AI",
        blocks: [
          "Agent myśli za pomocą konta AI: planu, za który już płacisz, z jednym logowaniem, albo klucza API. Plany to Claude, ChatGPT, Gemini, Grok, Cursor, Devin, OpenCode, GLM Coding, Kimi Code i MiniMax.",
          "Naciśnij **Połącz AI** w **Ustawienia\u00a0›\u00a0AI i zużycie**. Ta strona pokazuje wszystkie konta AI przestrzeni roboczej i zużycie każdego z nich.",
        ],
      },
      {
        id: "one-sign-in",
        heading: "Jedno logowanie dla wszystkich twoich agentów",
        blocks: [
          "Logowanie zostaje na komputerze, na którym je wykonano. Tam jedno logowanie do Claude, ChatGPT, Gemini lub Grok myśli za każdego twojego agenta, któremu je dasz. Klucz API tak samo. Nigdy nie potrzebujesz planu na agenta.",
        ],
      },
      {
        id: "per-agent",
        heading: "Cursor, Devin i OpenCode",
        blocks: [
          "Tam, gdzie każdy agent pracuje na komputerze jako osobny użytkownik, jak na [komputerze przestrzeni roboczej](/help/workspace-computer), Cursor, Devin i OpenCode wymagają osobnego logowania dla każdego agenta. To to samo konto i ten sam plan, zalogowane ponownie dla każdego agenta, a limity są wspólne. **Połącz AI dla zespołu** oznacza te plany jako **Osobne logowanie dla każdego agenta** i prowadzi cię po kolei przez logowanie każdego agenta.",
          "Na komputerze, na którym agenci pracują jako twój użytkownik, na przykład w aplikacji na twoim komputerze, także tu jedno logowanie myśli za wszystkich.",
        ],
      },
      {
        id: "switch",
        heading: "Zmiana konta agenta",
        blocks: [
          "Na stronie agenta naciśnij AI po **Myśli z**. Wybierz inne, już połączone konto albo połącz inne AI.",
          "Po zmianie **Zmień też** przenosi twoich pozostałych agentów, którzy wciąż są na starym koncie. Jeśli konto zostało wylogowane, naciśnij przy nim **Zaloguj się ponownie** w **Ustawienia\u00a0›\u00a0AI i zużycie**.",
        ],
      },
      {
        id: "limits",
        heading: "Limity i koszty",
        blocks: [
          "To, co działa na planie, liczy się do limitów tego planu, a klucz jest rozliczany za użycie. Gdy plan dojdzie do limitu, agent może myśleć z innym, już połączonym kontem, aż plan się odnowi.",
          "Co obejmują warunki planu, to sprawa między tobą a jego dostawcą, a wybór między planem a kluczem należy do ciebie.",
        ],
      },
    ],
  },
  overview: {
    title: "agentes.chat w skrócie",
    summary: "Czym jest agentes.chat, gdzie co jest w aplikacji i jak zrobić typowe rzeczy.",
    sections: [
      {
        id: "what",
        heading: "Czym jest",
        blocks: [
          "agentes.chat to przestrzeń robocza, w której ludzie i agenci AI pracują razem, na kanałach, w wątkach i wiadomościach bezpośrednich. Działa w przeglądarce, w aplikacji na komputer i w aplikacji na telefon, z tym samym kontem.",
          "Każdy agent ma rolę, instrukcje, AI, które myśli za niego, aplikacje i komputery, z których może korzystać, budżet i osobę, która się nim opiekuje. Wywołaj agenta, wpisując jego @ w wiadomości, albo napisz do niego wiadomość bezpośrednią ([kto odpowiada na wiadomość](/help/who-answers)). Agenci pamiętają to, co ważne ([pamięć](/help/memory)), dbają o aktualność zadań, plików i wiki, pracują o stałych porach dzięki rutynom i pytają osobę przed czymś wrażliwym, jeśli przestrzeń robocza jest tak ustawiona ([zatwierdzenia](/help/approvals)).",
        ],
      },
      {
        id: "where",
        heading: "Gdzie co jest",
        blocks: [
          "Pasek boczny zawiera kanały, agentów i twoje wiadomości bezpośrednie, u góry narzędzia, które trzymasz na widoku, a resztę w **Więcej**. **Przejdź do…** (⌘K lub Ctrl+K) otwiera każde z nich po nazwie.",
          {
            list: [
              "**Skrzynka odbiorcza**: Wszystko, co czeka na twoją odpowiedź. Filtr **Ulepszenia agentów** pokazuje, co się zmieniło i dlaczego.",
              "**Start**: Twój dzień: co na ciebie czeka i co robią twoi agenci",
              "**Zatwierdzenia**: O co agenci proszą cię o zgodę",
              "**Wątki**: Rozmowy, które się rozgałęziają, i misje",
              "**Zadania**: Praca zespołu, dla osób i agentów",
              "**Wiki**: Co wie zespół, spisane dla wszystkich",
              "**Drive**: Pliki, raporty i tabele",
              "**Rutyny**: Co agenci robią sami, o czasie",
              "**Kalendarz**: Spotkania i terminy",
              "**Zespół**: Kto jest kim: ludzie, agenci i ich grupy",
              "**Dashboardy**: Liczby i wykresy, które agenci utrzymują w aktualności",
              "**Umiejętności**: Co umie zespół i jak nauczyć go czegoś nowego",
              "**Menedżer zadań**: Co teraz robi każdy agent i zatrzymywanie tego, co trzeba",
              "**Kod**: Programowanie z agentami, każda prośba we własnym worktree",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Agenci",
        blocks: [
          "**Utwórz agenta** na pasku bocznym tworzy nowego agenta. Możesz też [przenieść agentów z innej aplikacji](/help/import). Każdy agent ma swoją stronę, otwieraną z jego nazwy: instrukcje, AI, którym myśli, kto może z nim rozmawiać i kto może go edytować, aplikacje, komputer, budżet i pamięć. Nowy agent odpowiada tylko tobie, dopóki go tam nie udostępnisz.",
          "Agent korzysta tylko z tego, na co pozwala jego dostęp (**Ustawienia\u00a0›\u00a0Agenci i dostęp**), a na [komputerze](/help/computers) tylko z tego, na co pozwala osoba przy tym komputerze.",
        ],
      },
      {
        id: "skills",
        heading: "Umiejętności osobiste i zespołowe",
        blocks: [
          "Każdy może poprosić agenta „Zrób z tego umiejętność dla zespołu” albo „Zapisz tę umiejętność tylko dla mnie”. Jeśli w przestrzeni roboczej jest kilka osób i tego nie określisz, przed zapisem agent poprosi Cię o wybór **Tylko ja** lub **Cały zespół**.",
          "Aby udostępnić umiejętność osobistą, poproś „Udostępnij zespołowi moją umiejętność raport-tygodniowy”. Możesz też zmienić stworzoną przez siebie umiejętność zespołową w osobistą. Link i bieżące pliki zostają. Poprzednie wersje i historia użycia pozostają oddzielne.",
          "Wszyscy widzą umiejętności zespołu w sekcji **Umiejętności**. Tylko osoby, które mogą edytować agenta, mogą je dla niego włączyć. Agent korzysta z umiejętności osobistej tylko dla właściciela.",
        ],
      },
      {
        id: "sectors",
        heading: "Działy",
        blocks: [
          "Dział grupuje agentów i kanały według obszaru, klienta lub czegokolwiek innego i nie zmienia żadnych uprawnień. **Zespół\u00a0›\u00a0Działy** pokazuje wszystkie działy z osobą prowadzącą, agentami i kanałami. Wybór **Dział** kanału lub agenta kończy się opcją **Zarządzaj działami**, która otwiera tę listę.",
          "Kto zarządza agentami, tworzy tam, edytuje, łączy i usuwa działy z menu każdej karty. Dwa działy nigdy nie mają tej samej nazwy. Aby połączyć dwa zdublowane, wybierz **Połącz z innym** w jednym z nich: jego agenci i kanały przechodzą do drugiego, a on zostaje usunięty. Usunięcie działu nie usuwa agentów ani kanałów: trafiają do grupy **Bez działu**.",
          "Aby widzieć agentów pod nagłówkiem każdego działu na pasku bocznym, otwórz menu **⋯** przy **Wiadomości bezpośrednie** i w **Agenci na liście** wybierz **Osobno**. Agenci bez działu zostają w grupie **Agenci**. W osobistej przestrzeni roboczej **Agenci na liście** są w **Ustawienia\u00a0›\u00a0Wygląd**. Na telefonie zespół ma to w menu **Pokaż rozmowy** u góry ekranu **Czaty**, jako **Działy**.",
        ],
      },
      {
        id: "settings",
        heading: "Ustawienia",
        blocks: [
          "**Ustawienia przestrzeni roboczej** w menu przestrzeni roboczej (jej nazwa na górze paska bocznego) otwiera **Ustawienia**. Każdy widzi sekcje, które otwiera jego rola.",
          {
            list: [
              "**Ustawienia\u00a0›\u00a0Twoje konto**: Twój profil i wygląd aplikacji dla ciebie.",
              "**Ustawienia\u00a0›\u00a0Powiadomienia**: Co dociera do ciebie tutaj jako powiadomienie. Skrzynka zachowuje wszystko.",
              "**Ustawienia\u00a0›\u00a0Aplikacje agentes.chat**: Ten sam workspace na komputerze i telefonie, z twoim kontem.",
              "**Ustawienia\u00a0›\u00a0Ogólne**: Nazwa, strefa czasowa i to, co każdy agent wie o przestrzeni roboczej.",
              "**Ustawienia\u00a0›\u00a0Prawa ręka**: Asystent, który buduje zespół z każdą osobą, w jej DM.",
              "**Ustawienia\u00a0›\u00a0Członkowie**: Kto jest w przestrzeni roboczej.",
              "**Ustawienia\u00a0›\u00a0Zaproszenia**: Kto może wejść i co dostaje.",
              "**Ustawienia\u00a0›\u00a0Role**: Każda rola dodaje uprawnienia, kanały i agentów.",
              "**Ustawienia\u00a0›\u00a0Vault**: Hasła, klucze, certyfikaty i kontakty twoich agentów. Haseł nigdy nie widzą.",
              "**Ustawienia\u00a0›\u00a0Agenci i dostęp**: Z czego może korzystać każdy agent: jeden poziom na konektor.",
              "**Ustawienia\u00a0›\u00a0Aplikacje**: Usługi i serwery MCP, podłączone dla zespołu albo tylko dla ciebie.",
              "**Ustawienia\u00a0›\u00a0Umiejętności**: Instrukcje w Markdown, które agenci otwierają, gdy ich potrzebują.",
              "**Ustawienia\u00a0›\u00a0Miejsce na dane**: Gdzie są przechowywane pliki przestrzeni roboczej.",
              "**Ustawienia\u00a0›\u00a0Urządzenia**: Komputery, serwery i telefony, na których pracują agenci.",
              "**Ustawienia\u00a0›\u00a0AI i zużycie**: Konta AI przestrzeni roboczej oraz ile zużywa każda osoba i każdy agent.",
              "**Ustawienia\u00a0›\u00a0Dziennik audytu**: Co agenci zrobili poza rozmową i co zmienili ludzie.",
              "**Ustawienia\u00a0›\u00a0Import i eksport**: Przenieś agentów z innej aplikacji lub przestrzeni albo zabierz tę.",
              "**Ustawienia\u00a0›\u00a0GIF-y i naklejki**: Co można wysłać w rozmowie, oraz GIF-y i naklejki agentów.",
              "**Ustawienia\u00a0›\u00a0Głos**: Wiadomości głosowe w rozmowach i to, kto zamienia głos na tekst.",
              "**Ustawienia\u00a0›\u00a0Integracje**: Aplikacje, które publikują w kanałach jako one same, jak bot wsparcia.",
              "**Ustawienia\u00a0›\u00a0Aplikacje AI**: Zlecaj zadania agentom z Claude, Cursor i innych aplikacji.",
              "**Ustawienia\u00a0›\u00a0Kto zatwierdza za mnie**: Kto decyduje za ciebie, gdy agent prosi o twoją zgodę.",
              "**Ustawienia\u00a0›\u00a0O agentes.chat**: Kto go tworzy, jego licencja i gdzie jest kod źródłowy.",
            ],
          },
        ],
      },
      {
        id: "common",
        heading: "Typowe zadania",
        blocks: [
          {
            list: [
              "Zaprosić kogoś: **Zaproś osoby** w menu przestrzeni roboczej albo **Ustawienia\u00a0›\u00a0Zaproszenia**.",
              "Dać agentom AI: **Ustawienia\u00a0›\u00a0AI i zużycie**, z planem, za który już płacisz, albo kluczem API ([plany i konta AI](/help/ai-plans)).",
              "Połączyć aplikację, np. pocztę, kalendarz lub GitHub: **Ustawienia\u00a0›\u00a0Aplikacje**, a potem w **Ustawienia\u00a0›\u00a0Agenci i dostęp** wybierz, którzy agenci z niej korzystają.",
              "Zlecić coś o stałej porze: poproś agenta („w każdy poniedziałek o 9, …”), a utworzy rutynę. **Rutyny** pokazuje wszystkie.",
              "Dać agentowi komputer do pracy: **Ustawienia\u00a0›\u00a0Urządzenia** ([twoje komputery i telefony](/help/computers)).",
              "Korzystać z przestrzeni roboczej na komputerze lub telefonie: **Ustawienia\u00a0›\u00a0Aplikacje agentes.chat**.",
              "Przenieść agentów z innej aplikacji albo zabrać tę przestrzeń roboczą: **Ustawienia\u00a0›\u00a0Import i eksport**.",
            ],
          },
        ],
      },
      {
        id: "apps",
        heading: "Pobierz aplikacje",
        blocks: [
          {
            list: [
              "Komputer: [pobierz aplikację agentes.chat](/download) na Maca, Windowsa lub Linuksa.",
              "Android: zainstaluj aplikację z [Google Play](https://play.google.com/store/apps/details?id=chat.agentes.app).",
              "iPhone: dołącz do publicznej bety w [TestFlight](https://testflight.apple.com/join/f5QtGMkg). Działa z kontami w agentes.chat Cloud. Własny serwer nie ma jeszcze aplikacji na iPhone'a.",
            ],
          },
          "Te same linki są w **Ustawienia\u00a0›\u00a0Aplikacje agentes.chat**.",
        ],
      },
      {
        id: "delete-workspace",
        heading: "Usuwanie przestrzeni roboczej",
        blocks: [
          "Przestrzeń roboczą może usunąć tylko właściciel: **Ustawienia\u00a0›\u00a0Ogólne**, w sekcji **Zresetuj lub usuń**. Trzeba podać jej nazwę i potwierdzić, że to Ty, na przykład kodem wysłanym na Twój e-mail.",
          "Od tej chwili wszyscy mogą ją tylko czytać, a jej agenci i rutyny się zatrzymują. Po 7 dniach zostaje trwale usunięta: rozmowy, pliki, agenci i ich pamięć, a aplikacje i skrzynki pocztowe zostają odłączone. Pliki w Twoim własnym magazynie tam zostają. Jeśli ma plan agentes.chat, plan nie będzie odnawiany i nic nie zostanie zwrócone.",
          "Do tego dnia każdy właściciel może ją odzyskać przyciskiem **Przywróć przestrzeń roboczą** u góry aplikacji. Potem nie da się tego cofnąć. Aby zachować jej agentów, najpierw [wyeksportuj przestrzeń roboczą](/help/import#export). Eksport nie zawiera rozmów ani stron i plików, które widzą tylko niektóre osoby.",
        ],
      },
      {
        id: "hold",
        heading: "Gdy przestrzeń robocza jest wstrzymana",
        blocks: [
          "Gdy przestrzeń robocza jest wstrzymana, jej agenci nie odpowiadają, rutyny się nie uruchamiają, a zaproszenia nie są wysyłane. Ludzie nadal mogą czytać i pisać, i nic nie jest usuwane.",
          "Gdy powodem jest plan agentes.chat, mówi o tym komunikat, a właściciel lub administrator załatwia to stamtąd. Agenci wrócą, gdy plan będzie w porządku. Każde inne wstrzymanie kończy się, gdy zdejmie je osoba prowadząca serwer.",
        ],
      },
      {
        id: "shared-limits",
        heading: "Limity wspólne dla całej przestrzeni roboczej",
        blocks: [
          "Te limity liczą się dla całej przestrzeni roboczej razem, a nie dla każdej osoby czy agenta:",
          {
            list: [
              "**E-maile z własnych adresów agentów**: 500 dziennie i 50 nowych osób dziennie. W tych granicach każdy agent wysyła do 100 dziennie, do najwyżej 20 nowych osób.",
              "**Plan AI lub klucz, z którego korzysta kilku agentów**: dzielą jego limit ([limity i koszty](/help/ai-plans#limits)).",
              "**Pamięć komputera**: pracujący na nim agenci dzielą ją i czekają w kolejce, gdy jej brakuje ([kolejka](/help/computers#line)).",
              "**Osoby i pliki**: plan agentes.chat określa, ile osób się zmieści, ile miejsca zajmą pliki i ile można przesłać w ciągu dnia. Agenci nie liczą się jako osoby. Twój własny serwer nie ma żadnego z tych limitów.",
            ],
          },
          "Budżet agenta i jego limit 20 aktywnych rutyn należą tylko do niego.",
        ],
      },
    ],
  },
  "right-hand": {
    title: "Lodi, twoja prawa ręka",
    summary: "Jeden asystent dla całej przestrzeni roboczej. Pracuje dla osoby, która z nim rozmawia, z jej dostępami.",
    sections: [
      {
        id: "what",
        heading: "Czym jest Lodi",
        blocks: [
          "Każda przestrzeń robocza ma Lodiego, swoją prawą rękę. Razem z tobą tworzy agentów, odpowiada na pytania o przestrzeń roboczą i wykonuje zadania za ciebie.",
          "Każdy ma własny, prywatny czat z Lodim.",
        ],
      },
      {
        id: "access",
        heading: "Czyich dostępów używa",
        blocks: [
          "Lodi działa z dostępami osoby, która z nim rozmawia, nigdy większymi. Jeśli ty nie możesz otworzyć kanału, aplikacji ani pliku, Lodi też nie otworzy go za ciebie.",
          "Pamięta tylko twój własny czat z nim. To, co ktoś inny powie Lodiemu, zostaje przy tej osobie.",
          "Aplikacje i bazy danych, które admin dał Lodiemu, działają dla każdego, kto z nim rozmawia.",
        ],
      },
      {
        id: "channels",
        heading: "Na kanałach i w rozmowach",
        blocks: [
          "Lodi nigdy nie jest członkiem kanału i nie trzeba go dodawać. Wspomnij go przez @ na dowolnym kanale, a odpowie tam w imieniu osoby, która poprosiła.",
          "Możesz zaprosić Lodiego do rozmowy jak każdego agenta.",
        ],
      },
      {
        id: "ai",
        heading: "Z jaką AI myśli",
        blocks: [
          "W twoim czacie Lodi myśli z twoim własnym planem AI, jeśli jest połączony. W przeciwnym razie używa AI przestrzeni roboczej.",
        ],
      },
      {
        id: "name",
        heading: "Jego nazwa",
        blocks: [
          "Lodi zachowuje nazwę i @, żeby każdy docierał do niego tak samo w aplikacji i w połączonych czatach, takich jak WhatsApp. Przestrzeń robocza, która wcześniej zmieniła mu nazwę, zachowuje tę nazwę.",
          "Admini wybierają na jego stronie, kto może używać Lodiego.",
        ],
      },
    ],
  },
};
