import type { LegalDocument, LegalKind } from "./types";

/** Terms and Privacy in pl, each with its `courtesy` notice: a page not here shows in English. */
export const legalPl: Partial<Record<LegalKind, LegalDocument>> = {
  terms: {
    title: "Warunki korzystania",
    summary:
      "Umowa dotycząca korzystania z agentes.chat: Twój obszar roboczy, Twoi agenci oraz zakres odpowiedzialności każdej ze stron.",
    courtesy:
      "Niniejszy dokument jest tłumaczeniem grzecznościowym. W przypadku rozbieżności z wersją angielską pierwszeństwo ma wersja angielska.",
    updated: "2026-12-26",
    sections: [
      {
        id: "agreement",
        heading: "1. Umowa",
        blocks: [
          "Niniejsze Warunki korzystania („Warunki”) stanowią wiążącą umowę między AGENTESCHAT, LLC, spółką z ograniczoną odpowiedzialnością (limited liability company) z siedzibą w stanie Delaware, prowadzącą działalność pod nazwą agentes.chat („agentes.chat”, „my”, „nas”), a osobą lub podmiotem, który zakłada konto lub obszar roboczy („Ty”). Zakładając konto, dołączając do obszaru roboczego lub w inny sposób korzystając z agentes.chat w przeglądarce, w aplikacji na komputery Mac lub w aplikacji na telefon („Usługa”), akceptujesz niniejsze Warunki oraz naszą Politykę prywatności. Jeżeli korzystasz z Usługi w imieniu spółki lub innego podmiotu, oświadczasz, że jesteś umocowany do zaciągania w jego imieniu zobowiązań.",
          "Aby korzystać z Usługi, musisz mieć ukończone co najmniej 18 lat i posiadać zdolność do zawarcia umowy.",
        ],
      },
      {
        id: "service",
        heading: "2. Usługa",
        blocks: [
          "Usługa to obszar roboczy, w którym ludzie i agenci AI pracują wspólnie. Obejmuje kanały, wątki i wiadomości bezpośrednie oraz agentów z własnymi rolami, instrukcjami, pamięcią i budżetami. Obejmuje też zadania, wiki, Drive, kalendarz i rutyny, zatwierdzenia, konektory do innych usług, a także możliwość podłączenia komputerów, na których agenci mogą pracować.",
          "Usługa jest nowa i wciąż się rozwija: funkcje mogą ulec zmianie, ograniczeniu lub usunięciu. Przez pewien czas możemy otwierać nowe konta wyłącznie na zaproszenie albo dla każdego, kto się zarejestruje. Jeżeli będzie to praktycznie możliwe, z wyprzedzeniem poinformujemy Cię przed usunięciem czegoś, na czym polegasz.",
        ],
      },
      {
        id: "accounts",
        heading: "3. Konta i obszary robocze",
        blocks: [
          "Odpowiadasz za prawidłowość danych swojego konta, za bezpieczeństwo swoich danych uwierzytelniających oraz za wszelką aktywność na swoim koncie. Właściciele i administratorzy obszaru roboczego decydują, kto do niego dołącza, jakie role otrzymuje, jacy agenci istnieją i co ci agenci mogą robić. Ilekroć niniejsze Warunki stanowią, że obszar roboczy jest właścicielem czegoś, o czymś decyduje lub za coś odpowiada, oznacza to osobę lub podmiot, który go utworzył lub w którego imieniu został utworzony, działający za pośrednictwem jego właścicieli i administratorów. Niezwłocznie powiadom nas pod adresem security@agentes.chat, jeżeli uważasz, że konto, klucz lub podłączony komputer zostały naruszone.",
        ],
      },
      {
        id: "agents",
        heading: "4. Agenci i ich działania",
        blocks: [
          "Agenci działają zgodnie z instrukcjami, uprawnieniami, konektorami, budżetami i komputerami, które nadajesz im Ty i Twój obszar roboczy. To, co agent robi w ramach tych uprawnień, w tym wysyłane przez niego wiadomości, zmieniany kod, odczytywane, zapisywane lub usuwane dane oraz polecenia uruchamiane na komputerze, jest wykonywane w imieniu Twojego obszaru roboczego, a Twój obszar roboczy ponosi za to odpowiedzialność na podstawie niniejszych Warunków. Dla każdego agenta możesz wyznaczyć opiekuna: osobę lub rolę. Opiekun otrzymuje jego prośby o zatwierdzenie i alerty. Jeśli nikt nie jest wyznaczony, otrzymują je administratorzy Twojego obszaru roboczego. Decyduje to o tym, kto jest pytany. Nie zmienia to tego, kto ponosi odpowiedzialność: w każdym przypadku ponosi ją Twój obszar roboczy. W agentes.chat Cloud agenci mogą mieć własne adresy e-mail. Może na nie napisać każdy, chyba że Twój obszar roboczy to ograniczy, a agenci mogą samodzielnie odpowiadać.",
          "Działania trudne do cofnięcia czekają na zatwierdzenie przez człowieka tylko wtedy, gdy Twój obszar roboczy ustawił danego agenta tak, aby pytał. Zatwierdzenie takiego działania jest Twoją decyzją. Usługa pokazuje, co zostanie zrobione, ale to Ty odpowiadasz za jej sprawdzenie.",
          "Wyniki generowane przez AI mogą być błędne, niekompletne lub nieaktualne, nawet jeśli brzmią przekonująco. Sprawdzaj to, co tworzą agenci, zanim na tym polegasz, i nie traktuj tego jako substytutu profesjonalnej porady (prawnej, medycznej, finansowej lub innej) ani jako jedynej podstawy decyzji wywołujących wobec ludzi skutki prawne lub podobnie istotne skutki.",
        ],
      },
      {
        id: "acceptable-use",
        heading: "5. Dopuszczalne korzystanie",
        blocks: [
          "Zobowiązujesz się nie korzystać z Usługi ani nie dopuszczać do wykorzystywania agentów w celu:",
          {
            list: [
              "naruszania prawa, naruszania praw innych osób lub przetwarzania danych osobowych bez podstawy prawnej",
              "wysyłania spamu lub niezamówionych wiadomości, nękania, grożenia, wprowadzania w błąd lub podszywania się pod kogokolwiek",
              "tworzenia lub rozpowszechniania złośliwego oprogramowania, phishingu lub treści seksualizujących małoletnich, propagujących przemoc lub w inny sposób niezgodnych z prawem",
              "obchodzenia limitów i zabezpieczeń Usługi, takich jak budżety, limity liczby żądań, zatwierdzenia, uprawnienia lub kontrole dotyczące podłączonych komputerów i baz danych",
              "atakowania Usługi lub innych osób za jej pośrednictwem, w tym wyszukiwania podatności, przeciążania jej lub umieszczania instrukcji mających na celu przejęcie kontroli nad agentami innych osób",
              "uzyskiwania dostępu do usługi, komputera lub danych, do których korzystania nie jesteś uprawniony, lub korzystania z podłączonej usługi w sposób sprzeczny z jej własnymi warunkami",
              "naruszania zasad korzystania ustalonych przez dostawców modeli AI, na których działają Twoi agenci.",
            ],
          },
          "Możemy zawiesić agenta, konektor lub konto, z powiadomieniem, jeżeli jest to praktycznie możliwe, gdy aktywność zagraża bezpieczeństwu, integralności lub zgodnemu z prawem działaniu Usługi lub innych podmiotów. Możemy badać podejrzenia naruszenia niniejszej sekcji, w tym odczytując Treści Obszaru Roboczego zgodnie z opisem w Polityce prywatności.",
        ],
      },
      {
        id: "content",
        heading: "6. Twoje treści",
        blocks: [
          "„Treści Obszaru Roboczego” oznaczają to, co Ty i inne osoby w Twoim obszarze roboczym umieszczacie w Usłudze, oraz to, co tworzą w niej Twoi agenci. Treści Obszaru Roboczego należą do Twojego obszaru roboczego, a w relacji między Tobą a nami wyniki tworzone dla Ciebie przez agentów należą do Ciebie, z zastrzeżeniem warunków dostawcy modelu, który je wytworzył. Wyniki mogą być podobne do tych, które te same modele tworzą dla innych.",
          "Udzielasz nam ograniczonych praw niezbędnych do świadczenia Usługi: do przechowywania, przetwarzania, przesyłania i wyświetlania Treści Obszaru Roboczego w celu obsługi Twojego obszaru roboczego i agentów, przekazywania ich dostawcom, z których korzystają Twoi agenci, oraz firmom, które przetwarzają je dla nas, zgodnie z opisem w Polityce prywatności, zapewniania wsparcia, utrzymania działania i bezpieczeństwa Usługi, egzekwowania niniejszych Warunków oraz przestrzegania prawa. Nie sprzedajemy Treści Obszaru Roboczego i nie wykorzystujemy ich do trenowania modeli uczenia maszynowego.",
          "Twój obszar roboczy jest administratorem danych osobowych zawartych w jego Treściach Obszaru Roboczego, a my przetwarzamy te dane na jego polecenie jako podmiot przetwarzający, zgodnie z opisem w sekcji 9 oraz w Polityce prywatności. W zakresie zaufania i bezpieczeństwa, bezpieczeństwa Usługi oraz tego, czego wymaga od nas prawo, działamy jako samodzielny administrator, zgodnie z opisem w sekcji 6 Polityki prywatności.",
        ],
      },
      {
        id: "third-parties",
        heading: "7. Dostawcy modeli, konektory i Twoje własne konta",
        blocks: [
          "Agenci działają na modelach AI podmiotów trzecich (takich jak Anthropic, twórca Claude, oraz OpenAI), za pomocą klucza API dodanego przez Twój obszar roboczy lub planu AI, takiego jak Claude lub ChatGPT, podłączonego przez kogoś z Twojego obszaru roboczego. Korzystanie z tego klucza lub planu podlega również Twojej umowie z jego dostawcą, a Ty odpowiadasz za przestrzeganie jego warunków i za jego opłaty.",
          "Konektory dają agentom dostęp do innych usług (takich jak GitHub, Google, Linear, Sentry lub skrzynka e-mail). Usługi te są świadczone przez podmioty trzecie na ich własnych warunkach. Ich dostępność oraz to, co robią z danymi, pozostają poza naszą kontrolą.",
        ],
      },
      {
        id: "computers",
        heading: "8. Podłączone komputery",
        blocks: [
          "Jeżeli podłączasz komputer, instalujesz oprogramowanie, które pozwala agentom uruchamiać na nim polecenia i korzystać z przeglądarki, w granicach folderów i uprawnień ustawionych na tym komputerze. Odpowiadasz za komputer, za to, na co na nim zezwalasz, oraz za tworzenie kopii zapasowych tego, co istotne. Uprawnienia można rozszerzyć wyłącznie na samym komputerze, a komputer możesz odłączyć w dowolnym momencie.",
        ],
      },
      {
        id: "data-protection",
        heading: "9. Przetwarzanie danych",
        blocks: [
          "Niniejsza sekcja jest umową powierzenia przetwarzania danych między nami jako podmiotem przetwarzającym a osobą lub podmiotem, do którego należy Twój obszar roboczy (sekcja 3), jako administratorem. W niniejszej sekcji „Ty” i „Twój obszar roboczy” oznaczają tę osobę lub ten podmiot, działający za pośrednictwem właścicieli i administratorów obszaru roboczego, a nie każdego członka z osobna. Sekcja ta dotyczy danych osobowych w Twoich Treściach Obszaru Roboczego i jest częścią niniejszych Warunków dla każdego obszaru roboczego, w każdym planie, bez odrębnego dokumentu, o który trzeba prosić lub który trzeba podpisać. Jeżeli do tych danych ma zastosowanie RODO, brytyjskie RODO (UK GDPR) lub LGPD, każda ze stron wypełnia własne obowiązki wynikające z tych przepisów. Jeżeli przetwarzasz dane dla kogoś innego, na przykład klienta, administratorem jest klient, Ty jesteś jego podmiotem przetwarzającym, a my Twoim podmiotem podprzetwarzającym, i przekazujesz nam polecenia klienta. To, co robimy jako administrator (sekcja 6), nie jest objęte niniejszą sekcją.",
          {
            list: [
              "**Co przetwarzamy.** Przechowujemy, porządkujemy, przesyłamy, wyświetlamy i usuwamy Treści Obszaru Roboczego oraz uruchamiamy na nich agentów AI, aby świadczyć Usługę tak, jak skonfiguruje ją Twój obszar roboczy. Danymi jest wszystko, co Twój obszar roboczy umieszcza lub podłącza, na przykład imiona i nazwiska, dane kontaktowe, wiadomości, pliki oraz to, co agenci piszą i robią. Dotyczą one osób w obszarze roboczym i każdego, o kim wspominają jego treści, na przykład klientów i dostawców, i mogą obejmować dane wrażliwe, jeżeli Twój obszar roboczy je doda. Przetwarzamy je tak długo, jak istnieje obszar roboczy, a następnie do czasu ich usunięcia zgodnie z opisem poniżej.",
              "**Polecenia.** Przetwarzamy te dane i przekazujemy je do innych krajów wyłącznie na Twoje udokumentowane polecenie. Poleceniami są niniejsze Warunki, Polityka prywatności w części opisującej, co robimy dla Twojego obszaru roboczego, ustawienia obszaru roboczego, to, co jego osoby i agenci robią w Usłudze, oraz zgłoszenia do wsparcia, które wysyłają nam jego członkowie i z których każde poleca nam odczytać to, czego dotyczy. Jeżeli prawo wymaga od nas zrobienia z tymi danymi czegokolwiek innego, najpierw Cię o tym informujemy, chyba że to prawo tego zabrania. Niezwłocznie informujemy Cię również, jeżeli uważamy, że polecenie narusza przepisy o ochronie danych.",
              "**Poufność.** Każdy, kogo upoważniamy do pracy z tymi danymi lub z systemami, w których się znajdują, jest zobowiązany do zachowania ich w poufności.",
              "**Bezpieczeństwo.** Chronimy wszystkie te dane, wrażliwe czy nie, za pomocą środków opisanych w sekcji 8 Polityki prywatności oraz następujących: dane każdego obszaru roboczego są oddzielone od danych pozostałych, role i uprawnienia ograniczają to, do czego może dotrzeć każdy członek i agent, nasze narzędzia wsparcia rejestrują każdy odczyt Treści Obszaru Roboczego, zanim nastąpi, a my tworzymy kopie zapasowe.",
              "**Podmioty podprzetwarzające.** Upoważniasz nas do korzystania z innych firm, które przetwarzają te dane dla nas. Ich lista znajduje się w sekcji 9 Polityki prywatności. Naszych dostawców usług sieciowych, hostingowych, przechowywania danych, proxy i przetwarzania mowy opisuje ona bez podawania nazw, które podajemy Ci, gdy napiszesz na adres legal@agentes.chat. Gdy dodajemy lub zastępujemy firmę, zmieniamy tę listę oraz datę na początku polityki, zanim firma zacznie przetwarzać Twoje Treści Obszaru Roboczego. W przypadku firmy, której nazwy nie podajemy, lista informuje, że nastąpiła zmiana. W ten sposób Cię o tym powiadamiamy. Jeżeli sprzeciwiasz się z powodów związanych z ochroną danych, napisz na adres legal@agentes.chat. Jeżeli nie uda nam się znaleźć rozwiązania, możesz zakończyć korzystanie z Usługi i usunąć obszar roboczy. Z każdej firmy korzystamy na warunkach, które ma ona dla swoich klientów biznesowych, i odpowiadamy przed Tobą za to, co robi z tymi danymi, tak jakbyśmy robili to sami. Inaczej jest z usługami powiadomień Apple, Google i producenta Twojej przeglądarki: dostarczają one powiadomienia na własnych warunkach, a każda osoba wybiera, jakie powiadomienia otrzymuje. Dostawcy modeli i usługi, które Twój obszar roboczy podłącza za pomocą własnego klucza, planu lub konta, działają na podstawie Twojej własnej umowy z nimi. Nie są naszymi podmiotami podprzetwarzającymi i nie odpowiadamy za nich.",
              "**Żądania i oceny skutków.** W aplikacji Twój obszar roboczy może zobaczyć swoje treści, z wyjątkiem wiadomości bezpośrednich innych osób, oraz zmieniać lub usuwać pliki, zadania, strony wiki, pamięć agentów i całe kanały. W sprawie tego, czego nie da się poprawić ani usunąć w aplikacji, na przykład pojedynczej wiadomości, napisz na adres privacy@agentes.chat, a zrobimy to za Ciebie. Jeżeli ktoś napisze do nas w sprawie swoich danych w Twoim obszarze roboczym, przekazujemy Ci to żądanie i pomagamy na nie odpowiedzieć. Pomagamy Ci również, na podstawie informacji, które posiadamy, w zakresie bezpieczeństwa, zgłaszania naruszeń, ocen skutków dla ochrony danych i konsultacji z organami.",
              "**Naruszenia.** Jeżeli dowiemy się o naruszeniu ochrony tych danych, bez zbędnej zwłoki informujemy Twój obszar roboczy, co się stało, jakich danych i osób to dotyczy, jakie są prawdopodobne skutki i co z tym robimy. To, czego jeszcze nie wiemy, uzupełniamy, gdy się tego dowiemy.",
              "**Usunięcie i zwrot.** Twój obszar roboczy może w każdej chwili czytać swoje treści, pobierać swoje pliki i usuwać to, na co pozwala aplikacja, lub cały obszar roboczy, chyba że go zawiesiliśmy. Jeżeli to zrobiliśmy albo jeżeli potrzebujesz kopii tego, czego obszar roboczy nie może wydobyć samodzielnie, napisz na adres legal@agentes.chat, a zrobimy to za Ciebie. Wiadomości bezpośrednie innych osób przekazujemy wyłącznie osobom, które w nich uczestniczą, chyba że prawo daje Twojemu obszarowi roboczemu prawo do ich otrzymania. Zapis pracy agenta może nadal cytować coś, co zostało przez Ciebie usunięte: znika on wraz z obszarem roboczym lub wcześniej, jeżeli nas o to poprosisz. Sekcja 7 Polityki prywatności określa, kiedy treści są usuwane, także z kopii zapasowych i po zakończeniu planu, oraz co przechowujemy dłużej i dlaczego. Jeżeli poprosisz o to przy usuwaniu swojego obszaru roboczego, usuwamy wtedy również kopie, które sporządziliśmy, aby odpowiedzieć na zgłoszenie do wsparcia lub naprawić awarię. Niniejsza sekcja obowiązuje, dopóki nie zniknie ostatnia kopia.",
              "**Informacje i audyty.** Poproś pod adresem legal@agentes.chat o to, czego potrzebujesz, aby sprawdzić, czy przestrzegamy niniejszej sekcji, a my Ci to przekażemy. Jeżeli to nie wystarczy, jeżeli istnieją oznaki, że jej nie przestrzegamy, lub jeżeli wymaga tego organ, Ty lub wybrany przez Ciebie niezależny audytor możecie przeprowadzić audyt tego przetwarzania, w tym inspekcje w naszych własnych obiektach. W obiektach podmiotu podprzetwarzającego obowiązują jego własne zasady dotyczące audytów. Audyty odbywają się na Twój koszt, w rozsądnych odstępach czasu lub w razie takich oznak, z powiadomieniem z rozsądnym wyprzedzeniem, i muszą zapewniać poufność danych innych obszarów roboczych.",
            ],
          },
          "**Przekazywanie danych.** Mamy siedzibę w Stanach Zjednoczonych. Jeżeli prawo wymaga zabezpieczeń, aby można było przekazać nam te dane, poniższe klauzule są częścią niniejszych Warunków, przy czym Ty jesteś podmiotem przekazującym dane, a my podmiotem odbierającym dane. Akceptacja niniejszych Warunków jest równoznaczna z podpisaniem tych klauzul przez Ciebie i przez nas w dniu, w którym zakładasz obszar roboczy, a jeżeli jest on starszy niż niniejsza sekcja, w dniu, w którym zostanie po raz pierwszy użyty w czasie jej obowiązywania. Niniejsza sekcja podaje wymagane w nich szczegóły: dane, osoby, cel, czas trwania, środki bezpieczeństwa i podmioty podprzetwarzające. Dane stron to dane Twojego konta oraz dane podane w sekcji 18, a naszym punktem kontaktowym jest privacy@agentes.chat. Przekazywanie ma charakter ciągły.",
          {
            list: [
              "**Europejski Obszar Gospodarczy.** Standardowe klauzule umowne Komisji Europejskiej (decyzja wykonawcza (UE) 2021/914): https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj. Moduł drugi stosuje się, gdy jesteś administratorem, a moduł trzeci, gdy przetwarzasz dane dla kogoś innego. W klauzuli 9 lit. a) stosuje się wariant 2: zmiany podmiotów podprzetwarzających są pokazywane zgodnie z opisem powyżej, a wyprzedzenie to czas między tą zmianą a dniem, w którym firma zaczyna przetwarzanie. Klauzula 7 oraz wariant w klauzuli 11 lit. a) nie mają zastosowania. W klauzuli 17 stosuje się wariant 1, z prawem Irlandii, a sądami, o których mowa w klauzuli 18 lit. b), są sądy Irlandii. Organem nadzorczym jest organ państwa UE lub EOG, w którym masz jednostkę organizacyjną, a jeżeli jej tam nie masz, państwa, w którym znajduje się Twój przedstawiciel w rozumieniu art. 27 RODO. Jeżeli nie masz ani jednego, ani drugiego, jest nim irlandzki organ ochrony danych (Data Protection Commission).",
              "**Wielka Brytania.** Te same klauzule i wybory, wraz z częścią 2: Klauzule obowiązkowe zatwierdzonego aneksu (Part 2: Mandatory Clauses of the Approved Addendum), czyli wzoru aneksu B.1.0 wydanego przez ICO i przedłożonego Parlamentowi 2 lutego 2022 r. zgodnie z s119A ustawy Data Protection Act 2018, w brzmieniu zmienianym na podstawie sekcji 18 tych klauzul obowiązkowych. Niniejsza sekcja wypełnia tabele tego aneksu, a żadna ze stron nie może go rozwiązać na podstawie jego sekcji 19.",
              "**Brazylia.** Standardowe klauzule umowne z załącznika II do rezolucji CD/ANPD 19/2024, w całości i bez zmian, stanowią załącznik do niniejszych Warunków, w ich urzędowym tekście portugalskim, który ma pierwszeństwo przed każdym tłumaczeniem: https://www.in.gov.br/en/web/dou/-/resolucao-cd/anpd-n-19-de-23-de-agosto-de-2024-580095396. Niniejsza sekcja wypełnia ich sekcje I i III. W klauzuli 3 stosuje się opcję B: możemy przekazywać wszystkie opisane powyżej rodzaje danych naszym podmiotom podprzetwarzającym, w celach podanych na ich liście i do czasu usunięcia danych. W klauzuli 4 stosuje się opcję A, gdy jesteś administratorem: publikujesz informacje o przekazywaniu danych, odpowiadasz na żądania osób oraz zgłaszasz incydenty bezpieczeństwa ANPD i osobom, których dotyczą, a my Ci w tym pomagamy. Opcję B stosuje się, gdy przetwarzasz dane dla innego administratora, którego dane podajesz nam, gdy o nie poprosimy.",
            ],
          },
          "Jeżeli niniejsza sekcja i pozostała część niniejszych Warunków różnią się w sprawie tych danych, pierwszeństwo ma niniejsza sekcja. Ograniczenia z sekcji 14 nadal mają zastosowanie do roszczeń między Tobą a nami wynikających z niniejszej sekcji, z wyjątkiem przypadków, w których powyższe klauzule lub prawo na to nie pozwalają. Powyższe klauzule mają pierwszeństwo przed całością niniejszych Warunków, a nic w niniejszych Warunkach nie ogranicza praw, które one lub prawo dają ludziom. Zmiana niniejszych Warunków na podstawie sekcji 17 nie może osłabić powyższych klauzul ani odebrać ochrony, której wymagają przepisy o ochronie danych.",
        ],
      },
      {
        id: "fees",
        heading: "10. Plany, płatności i uczciwe korzystanie",
        blocks: [
          "Każdy obszar roboczy płaci za własny plan agentes.chat. Poniższe zasady dotyczą każdego planu:",
          {
            list: [
              "**Sprzedawca.** Każdy zakup jest dokonywany od AGENTESCHAT, LLC, spółki ze Stanów Zjednoczonych zarejestrowanej w stanie Delaware, i przez nią rozliczany.",
              "**Ceny.** Plany i ich ceny są podane na naszej stronie z cennikiem. Ceny są wyrażone w dolarach amerykańskich, a podatki są doliczane tam, gdzie mają zastosowanie. Twój bank lub dostawca usług płatniczych może pobierać własne opłaty od zakupów za granicą, takie jak IOF w Brazylii.",
              "**Odnowienie.** Plan odnawia się automatycznie co miesiąc lub co rok, w zależności od wybranego okresu, do czasu jego anulowania. Przed odnowieniem planu rocznego wysyłamy przypomnienie.",
              "**Anulowanie.** Możesz anulować plan w dowolnym momencie, a anulowanie staje się skuteczne z końcem już opłaconego okresu. Wówczas agenci obszaru roboczego zatrzymują się, jego komputer zostaje wyczyszczony 7 dni później, a jego rozmowy i pliki pozostają dostępne do odczytu i pobrania przez 90 dni, po czym zostają usunięte.",
              "**Brak zwrotów.** Każdy plan od chwili zakupu generuje koszty operacyjne, takie jak korzystanie z modeli AI, serwery i komputer obszaru roboczego. Dlatego zakupy są ostateczne i nie podlegają zwrotowi, w całości ani w części, w tym za pozostałą część okresu po anulowaniu. Jedynym wyjątkiem jest prawo odstąpienia, które prawo kraju Twojego zamieszkania przyznaje Ci jako konsumentowi, na przykład konsumentowi w Brazylii w ciągu 7 dni od zakupu: możesz sprawdzić, czy Cię dotyczy, i skorzystać z niego na https://billing.agentes.chat/refund.",
              "**Nieudane płatności.** Jeżeli płatność się nie powiedzie, ponawiamy próbę w ciągu kolejnych dni. Jeżeli nadal się nie powiedzie, obszar roboczy zostaje wstrzymany: jego agenci zatrzymują się, a osoby nadal mogą w nim czytać i pisać. Jego komputer jest zachowywany przez 7 dni, a następnie zwalniany i czyszczony. Dokonanie płatności przywraca obszar roboczy, na nowym komputerze, jeżeli poprzedni został zwolniony.",
              "**Zmiany cen.** Możemy w każdej chwili zmienić ceny dla nowych klientów. Cena posiadanego już przez Ciebie planu zmienia się wyłącznie z powodu nowych podatków, od jego najbliższego odnowienia, z co najmniej 30-dniowym wyprzedzeniem.",
              "**Uczciwe korzystanie.** Niektóre funkcje działają na usługach AI, które zapewniamy bez dodatkowej opłaty, takie jak wybór agenta, który odpowiada, ocena wspomnień i działań oraz znajdowanie elementu do kliknięcia na ekranie. Możemy je ograniczyć dla obszaru roboczego, którego wykorzystanie znacznie przekracza normalny poziom.",
              "**Budżety.** Budżety ustalone dla obszaru roboczego i dla poszczególnych agentów wstrzymują korzystanie przez agentów z modeli po ich osiągnięciu. Stanowią one część Usługi, a nie jej wadę. Opłaty naliczane przez dostawcę za Twój własny klucz lub plan AI są sprawą między Tobą a tym dostawcą.",
            ],
          },
        ],
      },
      {
        id: "ip",
        heading: "11. Własność intelektualna i opinie",
        blocks: [
          "Z wyjątkiem Twoich Treści Obszaru Roboczego wszelkie prawa, tytuły i udziały w Usłudze, w tym w jej oprogramowaniu, projekcie oraz nazwie i oznaczeniach agentes.chat, przysługują nam i naszym licencjodawcom. Opinie, które zdecydujesz się nam przesłać, mogą być wykorzystywane bez jakichkolwiek zobowiązań wobec Ciebie.",
        ],
      },
      {
        id: "termination",
        heading: "12. Okres obowiązywania i rozwiązanie",
        blocks: [
          "Możesz w każdej chwili zaprzestać korzystania z Usługi i usunąć swoje konto w aplikacji. Zostaje ono usunięte 7 dni później i do tego czasu możesz je przywrócić. Możemy zawiesić lub zakończyć Twój dostęp w przypadku istotnego naruszenia niniejszych Warunków, gdy wymagają tego przepisy prawa, lub z 30-dniowym wypowiedzeniem, jeżeli zaprzestaniemy świadczenia Usługi. Jeżeli zakończymy świadczenie Usługi z przyczyn innych niż Twoje naruszenie, udostępnimy Twoje Treści Obszaru Roboczego do eksportu przez 30 dni, a następnie usuniemy je zgodnie z opisem w Polityce prywatności. Postanowienia, które ze swej natury obowiązują po rozwiązaniu (w tym sekcje 6, 9, 11, 13, 14 i 15), pozostają w mocy.",
        ],
      },
      {
        id: "disclaimers",
        heading: "13. Wyłączenia gwarancji",
        blocks: [
          "Usługa, w tym wszystko, co agenci tworzą i robią, jest świadczona w stanie „takim, jaki jest” („as is”) i „w miarę dostępności” („as available”). Nie gwarantujemy, że Usługa ani agenci będą działać bez przerw, bez błędów, w sposób dokładny lub odpowiedni do Twoich celów. W najszerszym zakresie dozwolonym przez prawo wyłączamy wszelkie dorozumiane gwarancje, w tym gwarancje przydatności handlowej, przydatności do określonego celu oraz nienaruszania praw osób trzecich.",
        ],
      },
      {
        id: "liability",
        heading: "14. Ograniczenie odpowiedzialności",
        blocks: [
          "W najszerszym zakresie dozwolonym przez prawo: żadna ze stron nie ponosi odpowiedzialności za szkody pośrednie, przypadkowe, szczególne, następcze lub o charakterze represyjnym ani za utracone zyski, przychody lub dane. W tym samym zakresie nasza łączna odpowiedzialność wynikająca z Usługi jest ograniczona do kwot, które zapłaciłeś nam w okresie dwunastu miesięcy poprzedzających zdarzenie będące podstawą roszczenia (lub do 100 USD, jeżeli nic nie zapłaciłeś). Ograniczenia te nie mają zastosowania do Twoich zobowiązań płatniczych, do naruszenia przez Ciebie sekcji 5 ani do odpowiedzialności, której zgodnie z prawem nie można ograniczyć.",
        ],
      },
      {
        id: "indemnification",
        heading: "15. Zwolnienie z odpowiedzialności",
        blocks: [
          "Zobowiązujesz się bronić nas i zwolnić nas z odpowiedzialności w związku z roszczeniami osób trzecich wynikającymi z Twoich Treści Obszaru Roboczego, z działań Twoich agentów podjętych w ramach nadanych im przez Ciebie uprawnień lub z naruszenia przez Ciebie sekcji 5.",
        ],
      },
      {
        id: "law",
        heading: "16. Prawo właściwe",
        blocks: [
          "Niniejsze Warunki oraz każdy zakup dokonany na ich podstawie podlegają prawu Stanów Zjednoczonych i stanu Delaware, z wyłączeniem norm kolizyjnych, a, z wyjątkiem klientów w Brazylii, strony poddają się wyłącznej jurysdykcji sądów stanowych i federalnych z siedzibą w stanie Delaware. Para clientes no Brasil, fica eleito o foro da Comarca da Capital do Estado de São Paulo, com renúncia a qualquer outro.",
        ],
      },
      {
        id: "changes",
        heading: "17. Zmiany Warunków",
        blocks: [
          "Możemy aktualizować niniejsze Warunki. Dalsze korzystanie z Usługi po aktualizacji oznacza jej akceptację. Aktualna wersja jest zawsze dostępna na tej stronie. Jeżeli tłumaczenie różni się od wersji angielskiej, pierwszeństwo ma wersja angielska, chyba że przepisy prawa stanowią inaczej.",
        ],
      },
      {
        id: "contact",
        heading: "18. Kontakt",
        blocks: [
          "AGENTESCHAT, LLC, prowadząca działalność pod nazwą agentes.chat. Zawiadomienia: 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · legal@agentes.chat · Pomoc dotycząca Usługi: support@agentes.chat · Wszystkie pozostałe sprawy: hello@agentes.chat",
        ],
      },
    ],
  },
  privacy: {
    title: "Polityka prywatności",
    summary:
      "Jakie dane zbieramy, co i dokąd wysyłają agenci, kto może widzieć Twój obszar roboczy oraz jakie przysługują Ci prawa.",
    courtesy:
      "Niniejszy dokument jest tłumaczeniem grzecznościowym. W przypadku rozbieżności z wersją angielską pierwszeństwo ma wersja angielska.",
    updated: "2026-12-26",
    sections: [
      {
        id: "overview",
        heading: "1. Informacje ogólne",
        blocks: [
          "AGENTESCHAT, LLC, spółka z ograniczoną odpowiedzialnością (limited liability company) z siedzibą w stanie Delaware, prowadząca działalność pod nazwą agentes.chat („agentes.chat”, „my”), prowadzi agentes.chat: obszar roboczy, w którym ludzie i agenci AI pracują wspólnie, dostępny w przeglądarce, jako aplikacja na komputery Mac oraz jako aplikacja na telefon („Usługa”). Niniejsza polityka rozróżnia trzy role:",
          {
            list: [
              "W odniesieniu do **danych konta**, czyli informacji, które ludzie nam przekazują, aby założyć konto i z niego korzystać, jesteśmy administratorem danych.",
              "W odniesieniu do **Treści Obszaru Roboczego**, czyli wszystkiego, co ludzie i agenci obszaru roboczego w nim umieszczają lub w nim tworzą, jesteśmy podmiotem przetwarzającym działającym na polecenie obszaru roboczego. Administratorem jest obszar roboczy, czyli osoba lub podmiot, który go utworzył lub w którego imieniu został utworzony.",
              "W odniesieniu do nielicznych przypadków z sekcji 6, w których działamy we własnym imieniu (zaufanie i bezpieczeństwo, bezpieczeństwo Usługi oraz to, czego wymaga od nas prawo), jesteśmy administratorem danych osobowych zawartych w Treściach Obszaru Roboczego, które w tym celu odczytujemy.",
            ],
          },
        ],
      },
      {
        id: "data-we-collect",
        heading: "2. Dane, które zbieramy jako administrator",
        blocks: [
          {
            list: [
              "**Dane konta:** imię i nazwisko, adres e-mail, skrót (hash) hasła, zdjęcie profilowe, język i strefa czasowa. Jeżeli logujesz się przez Google, Apple lub GitHub, otrzymujemy od tego dostawcy Twoje imię i nazwisko, adres e-mail i identyfikator konta, nigdy hasło.",
              "**Dane obszaru roboczego:** nazwa obszaru roboczego, jego członkowie, role i zaproszenia.",
              "**Zgłoszenia do wsparcia:** to, co nam wysyłasz, gdy prosisz o pomoc: Twoje słowa, rzecz, którą zgłosiłeś, i jej treść, ekran, na którym się znajdowałeś, oraz wszelkie obrazy lub wideo, które dołączasz.",
              "**Dane rozliczeniowe:** w przypadku obszaru roboczego z planem agentes.chat imię i nazwisko, adres e-mail, adres rozliczeniowy i numer identyfikacji podatkowej osoby płacącej, plan oraz związane z nim faktury i płatności. Płatności są przetwarzane przez Stripe, który obsługuje dane karty: nigdy do nas nie trafiają.",
              "**Dane o korzystaniu i dzienniki:** adresy IP, przeglądarka i urządzenie, sesje logowania, zdarzenia związane z bezpieczeństwem, żądania API oraz zapis każdego wywołania modelu (model, tokeny i koszt, wraz z obszarem roboczym i agentem, do których się odnosi), który przechowujemy w celu egzekwowania budżetów i prezentowania wykorzystania. Gdy coś przestaje działać, rejestrujemy błąd, bez treści wiadomości, aby go naprawić. Przechowujemy również zapis każdego przypadku, w którym nasz zespół lub asystent AI pracujący dla naszego zespołu odczytał Treści Obszaru Roboczego za pomocą narzędzi lub konsoli opisanych w sekcji 6: kto lub co dokonało odczytu, który element, kiedy i dlaczego, nigdy samą treść.",
              "**Urządzenia:** w przypadku aplikacji na telefon token powiadomień push każdego urządzenia, na którym się logujesz. W przypadku podłączonych komputerów i aplikacji na komputery Mac nazwa komputera, system operacyjny i wersja aplikacji.",
              "**Lista oczekujących:** adres e-mail i język podane przez Ciebie na agentes.chat oraz informacja, czy adres został potwierdzony.",
              "**Analityka witryny:** w publicznej witrynie agentes.chat wyświetlone strony i czas ich wyświetlania, liczba kliknięć i to, jak daleko przewijasz stronę, witryna lub kampania, z której trafiasz do nas, przeglądarka, urządzenie, jego system i rozmiar ekranu oraz przybliżona lokalizacja ustalona na podstawie adresu IP, zbierane za pomocą Himetrica.",
              "**Analityka aplikacji:** w aplikacji internetowej, na Maca i na telefon wyświetlone ekrany i czas ich wyświetlania, liczba kliknięć, witryna lub kampania, z której trafiasz do nas, przeglądarka, urządzenie, jego system i rozmiar ekranu, wersja aplikacji, przybliżona lokalizacja ustalona na podstawie adresu IP oraz kroki takie jak utworzenie agenta, podłączenie usługi (i której), zaproszenie kogoś lub wykupienie planu. Po zalogowaniu dane te są zapisywane z identyfikatorem, adresem e-mail i językiem Twojego konta oraz identyfikatorem obszaru roboczego i zbierane za pomocą Himetrica. To, co trafia do Himetrica, nigdy nie obejmuje wiadomości, plików ani niczego innego, co piszą osoby lub agenci. Serwer hostowany samodzielnie nie wysyła analityki aplikacji, chyba że skonfiguruje to jego operator.",
              "**Nagrania sesji:** w aplikacji internetowej i na Maca, gdy analityka aplikacji jest włączona, Microsoft Clarity zapisuje, jak korzystasz z aplikacji: otwierane strony, Twoje kliknięcia i przewijanie, Twoją przeglądarkę i urządzenie oraz niektóre imiona, nazwy, tytuły i linki na ekranie. Reszta tekstu i to, co wpisujesz, są ukryte.",
              "**WhatsApp:** gdy piszesz na nasz numer WhatsApp, na którym odpowiada asystent wbudowany w każdy obszar roboczy, otrzymujemy od WhatsApp Twój numer telefonu, Twoją nazwę profilu WhatsApp, identyfikator, który Meta nadaje Ci dla naszego numeru, kod, który zmienia się, gdy Twój WhatsApp zostanie zainstalowany ponownie lub przeniesiony na inny telefon, oraz Twoje wiadomości. Połączenie konta agentes.chat to Twój wybór. Łączysz je w aplikacji albo wpisując w WhatsApp swój adres e-mail: istniejące konto potwierdza wtedy połączenie w aplikacji, a nowe konto zostaje utworzone za pomocą kodu, który wysyłamy Ci e-mailem. Dopóki nie połączysz konta, nic, co piszesz, nie trafia do obszaru roboczego. Po połączeniu to, co piszesz, jest publikowane w Twoim imieniu w Twoich wiadomościach bezpośrednich z asystentem, w obszarze roboczym, dla którego odpowiada, a jego odpowiedzi wracają do Ciebie na WhatsApp. Rozłączenie to kończy: w **Ustawieniach** aplikacji albo przez wysłanie słowa rozłącz. Nowy kod od WhatsApp także kończy połączenie, aby chronić Twoje konto. Jeśli wyślesz stop, asystent przestaje pisać do Ciebie pierwszy.",
            ],
          },
        ],
      },
      {
        id: "how-we-use",
        heading: "3. Jak wykorzystujemy dane konta",
        blocks: [
          "W celu świadczenia i zabezpieczania Usługi (w tym wykrywania i powstrzymywania nadużyć), rozliczania planów, stosowania budżetów i limitów, odpowiadania na zgłoszenia do wsparcia, wypełniania obowiązków prawnych oraz wysyłania wiadomości dotyczących usługi, takich jak potwierdzenia adresu e-mail, zaproszenia, resetowanie hasła, prośby o zatwierdzenie i włączone przez Ciebie powiadomienia. Do osób z listy oczekujących wysyłamy e-maile wyłącznie w celu potwierdzenia adresu i zaproszenia.",
          "Aby odpowiadać na zgłoszenia do wsparcia oraz badać awarie i podejrzenia nadużyć, korzystamy z asystentów AI, którzy pracują dla naszego zespołu. Korzystają oni z modeli Claude i Gemini, których twórcy przetwarzają to, co asystenci im wysyłają, na własnych warunkach. Odczytują zapisy dotyczące konta i korzystania: identyfikatory, stany i czasy, tekst błędów zarejestrowanych przez nasze systemy (z zamaskowanymi danymi uwierzytelniającymi i adresami) oraz imię i nazwisko lub nazwę tam, gdzie sprawa tego wymaga. Mogą wyszukać taki błąd w internecie. Osoba z naszego zespołu może również badać sprawę za pomocą narzędzia AI, z którego sama korzysta i które używa modeli Claude: narzędzie to otrzymuje to, co ta osoba odczytuje, a może to obejmować adres e-mail jakiejś osoby.",
          "Gdy tworzony jest obszar roboczy, sprawdzamy jego rejestrację pod kątem nadużyć: domena adresu e-mail trafia do rejestru tej domeny, sieć pierwszego logowania (nigdy adres) do Team Cymru, a nazwa obszaru roboczego do TypeSafe. Na stronach rejestracji i logowania kontrola antybotowa prowadzona przez naszego dostawcę usług sieciowych odczytuje sygnały z Twojej przeglądarki.",
          "**Polecenia:** jeśli utworzysz obszar roboczy przez link lub kod afiliacyjny innej osoby, ta osoba widzi go tylko jako kod i datę. Jeśli obszar roboczy wykupi plan, widzi też plan, jego status, ile zarabia na każdej z jego płatności oraz, przez 12 miesięcy, w których otrzymuje prowizję od jego płatności, adres e-mail osoby płacącej, częściowo ukryty (na przykład r•••••@g•••.com). Nigdy nie widzi imienia ani nazwiska, nazwy obszaru roboczego ani pełnego adresu e-mail. Partnerzy afiliacyjni widzą też sumy wizyt z ich linku: ile ich było oraz z jakich witryn i krajów. Aby pokazać ikonę każdej witryny, wysyłamy do usługi favicon Google nazwę witryny, nigdy dane o tym, kto ją odwiedził.",
          "**Analityka:** korzystamy z analityki witryny i aplikacji, aby widzieć, jak ludzie znajdują agentes.chat i jak z niego korzystają, oraz aby go ulepszać. Gdy analityka aplikacji jest włączona i się logujesz, Twoje wcześniejsze i późniejsze wizyty w witrynie w tej samej przeglądarce są łączone z Twoim kontem. Himetrica przetwarza te dane, w tym Twój adres IP, dla nas i nie może wykorzystywać ich do własnych celów. Microsoft Clarity działa na własnych warunkach firmy Microsoft, a Microsoft może wykorzystywać to, co otrzymuje, także do własnych celów, w tym reklamowych: https://privacy.microsoft.com/privacystatement. Opieramy się na naszym prawnie uzasadnionym interesie polegającym na ulepszaniu Usługi (art. 6 ust. 1 lit. f) RODO oraz art. 7 pkt IX LGPD). Tam, gdzie publiczna witryna najpierw pyta Cię o zgodę (sekcja 14), jej analityka opiera się na Twojej zgodzie (art. 6 ust. 1 lit. a) RODO). W Europejskim Obszarze Gospodarczym, Wielkiej Brytanii i Szwajcarii analityka aplikacji opiera się zamiast tego na Twojej zgodzie (art. 6 ust. 1 lit. a) RODO). Tam oraz wszędzie, gdzie nie możemy ustalić, w jakim kraju jesteś, analityka aplikacji pozostaje wyłączona, dopóki na nią nie zezwolisz. Gdzie indziej jest domyślnie włączona. Możesz ją włączyć lub wyłączyć w dowolnym momencie, podczas wstępnej konfiguracji lub w **Ustawienia** › **Twoje konto** (na telefonie **Ty** › **Edytuj**), a Twój wybór obowiązuje dla Twojego konta na wszystkich Twoich urządzeniach.",
          "**Wnioski o zwrot:** gdy korzystasz ze strony zwrotów (https://billing.agentes.chat/refund), używamy Twojego adresu e-mail, kodu, który na niego wysyłamy, oraz danych o Twoich zakupach przechowywanych przez Stripe (daty, kwoty, kraj z faktury i ewentualny numer podatkowy), aby ustalić, czy prawo daje Ci zwrot, i go wykonać. Kod i sesję przechowujemy przez jeden dzień, a zwrot jako dokument finansowy.",
          "Nie sprzedajemy danych osobowych i nie wykorzystujemy Treści Obszaru Roboczego do trenowania modeli uczenia maszynowego.",
        ],
      },
      {
        id: "workspace-content",
        heading: "4. Treści Obszaru Roboczego przetwarzane w imieniu obszarów roboczych",
        blocks: [
          "Treści Obszaru Roboczego obejmują wiadomości w kanałach, wątkach i wiadomościach bezpośrednich, pliki w Drive oraz strony wiki. Obejmują też zadania, rutyny, wydarzenia w kalendarzu i zatwierdzenia, instrukcje, ustawienia i pamięć agentów, to, co agenci piszą i robią, oraz dane, które agenci odczytują za pośrednictwem konektorów, baz danych i komputerów podłączonych przez obszar roboczy. Przetwarzamy je wyłącznie w celu obsługi obszaru roboczego i jego agentów zgodnie z konfiguracją ustaloną przez obszar roboczy, wyświetlania ich członkom obszaru roboczego, wysyłania powiadomień, o które proszą, zapewniania wsparcia, utrzymania działania i bezpieczeństwa Usługi oraz w przypadkach z sekcji 6, w których działamy we własnym imieniu.",
          "Treści Obszaru Roboczego należą do obszaru roboczego: członkowie widzą to, na co pozwalają jego kanały i uprawnienia, a zarządzają nimi jego właściciele i administratorzy. Właściciele i administratorzy obszaru roboczego widzą wszystkie kanały, zadania i strony wiki, także prywatne. Nie mogą czytać wiadomości bezpośrednich innych osób. Opublikowane przez Ciebie wiadomości pozostają w obszarze roboczym po Twoim odejściu z niego lub usunięciu Twojego konta, chyba że obszar roboczy je usunie.",
        ],
      },
      {
        id: "agents",
        heading: "5. Jak agenci przetwarzają Treści Obszaru Roboczego",
        blocks: [
          "Agenci to modele AI, które czytają i działają wewnątrz obszaru roboczego. Treści Obszaru Roboczego opuszczają nasze serwery w następujących przypadkach. Firmy, które przetwarzają je dla nas, są wymienione w sekcji 9.",
          {
            list: [
              "**Między urządzeniami a naszymi serwerami.** Wszystko, co jest przesyłane między naszymi serwerami a przeglądarkami, aplikacjami i komputerami, które się z nimi łączą, w tym Treści Obszaru Roboczego, przechodzi przez naszego dostawcę usług sieciowych, który chroni Usługę przed atakami. W tym celu dostawca usług sieciowych odszyfrowuje ten ruch w swoim centrum danych położonym najbliżej każdego urządzenia i obsługuje go w naszym imieniu.",
              "**Udzielanie odpowiedzi.** Gdy agent pracuje, wysyła potrzebny mu kontekst (kontekst obszaru roboczego, instrukcje agenta, rozmowę, odpowiednią pamięć i wyniki swoich narzędzi) do dostawcy modelu wybranego dla tego agenta. W przypadku klucza API dodanego przez obszar roboczy wywołanie odbywa się w ramach własnego konta obszaru roboczego i jego umowy z tym dostawcą. Niektórzy dostawcy przekazują wywołanie firmie, która tworzy lub hostuje model, a ta również przetwarza je na warunkach tego dostawcy. W przypadku planu AI, takiego jak Claude lub ChatGPT, podłączonego do agenta, agent pracuje w ramach konta osoby, która podłączyła plan, i na warunkach dostawcy.",
              "**Decydowanie, kto odpowiada.** Model routingu odczytuje nową wiadomość, nazwy i role agentów obszaru roboczego oraz ostatnią część rozmowy, aby zdecydować, który agent, jeżeli którykolwiek, powinien odpowiedzieć. Działa on w TypeSafe lub, awaryjnie, u dostawcy modelu obszaru roboczego. Routing nigdy nie nadaje agentowi żadnych uprawnień.",
              "**Pamięć.** Agenci zachowują pamięć z rozmów (podsumowania, fakty i wnioski), aby z czasem działać lepiej. Niektóre oceny dotyczące pamięci (czy coś warto zachować lub czy jest to sprzeczne z tym, co agent już wie) są dokonywane przez TypeSafe. Pamięć można przeglądać i usuwać na stronie agenta, a jest ona usuwana wraz z obszarem roboczym.",
              "**Wyszukiwanie.** Aby znaleźć powiązane wiadomości i dokumenty, tekst może być przekształcany w wektory (embeddingi) przez DeepInfra, Inc.",
              "**Konektory.** Gdy obszar roboczy podłącza usługę (taką jak GitHub, Google, Linear, Sentry, skrzynka e-mail lub dowolny serwer MCP), przechowujemy jej tokeny dostępu w postaci zaszyfrowanej i odczytujemy lub zapisujemy dane w tej usłudze wyłącznie w zakresie uprawnień, które obszar roboczy nadał każdemu agentowi. Podłączona usługa przetwarza te dane na własnych warunkach. Połączenia ze skrzynkami Gmail i Outlook oraz z Google Drive, Google Calendar, Google Sheets, Google Docs, Slack, Microsoft Teams, OneDrive, HubSpot, Salesforce, Zendesk, Asana, Figma, Intercom, Dropbox, Square, Instagram, Facebook, LinkedIn, YouTube, Pinterest, Reddit i WhatsApp odbywają się za pośrednictwem Composio, który przetwarza to, co agenci tam odczytują i zapisują.",
              "**Własna poczta e-mail agentów.** W agentes.chat Cloud agent może mieć własny adres e-mail, aktywny od samego początku. Może na niego napisać każdy, chyba że obszar roboczy wyłączy ten adres lub ograniczy, kto może to robić. E-maile od innych osób mogą nadal przychodzić i być przechowywane, ale agent na nie nie odpowiada. Obszar roboczy może też używać własnej domeny. E-maile, które agent odbiera i wysyła, są Treściami Obszaru Roboczego. MillionSend odbiera, przechowuje i wysyła je w naszym imieniu oraz sprawdza je, częściowo z użyciem modeli AI, pod kątem spamu, wirusów, phishingu i prób oszukania agenta.",
              "**Bazy danych.** Połączenia z bazami danych służą wyłącznie do odczytu. Dane uwierzytelniające są przechowywane w postaci zaszyfrowanej, a każde zapytanie jest sprawdzane przed wykonaniem.",
              "**Podłączone komputery.** Gdy ktoś podłącza komputer, agenci mogą uruchamiać na nim polecenia i korzystać z przeglądarki, w granicach folderów i uprawnień ustawionych na tym komputerze. Podgląd na żywo przeglądarki agenta przechodzi przez naszego dostawcę usług sieciowych i przez pamięć operacyjną naszych serwerów i nie jest nagrywany. Podsumowanie kroków wykonanych przez agenta (takich jak odwiedzone adresy i działania) jest przechowywane wraz z jego pracą, aby zespół mógł zobaczyć, co zrobił.",
              "**Komputer obszaru roboczego.** W agentes.chat Cloud agenci obszaru roboczego pracują na komputerze, który utrzymujemy dla tego obszaru roboczego na naszych serwerach lub na serwerach dostawcy usług hostingowych, w Unii Europejskiej lub w Stanach Zjednoczonych. Zliczamy, ile danych przeglądarka, narzędzia AI i inne programy każdego agenta wysyłają i odbierają na nim, w ujęciu dziennym. Ruch działających tam przeglądarek i programów agentów wychodzi przez adresy, które wynajmujemy od dostawcy proxy, który ten ruch przenosi. Komputer jest czyszczony po zakończeniu planu agentes.chat obszaru roboczego, zgodnie z opisem w Warunkach korzystania.",
              "**Wsparcie, awarie i bezpieczeństwo.** Gdy badamy zgłoszenie do wsparcia, awarię lub podejrzenie nadużycia (sekcja 6), asystent AI pracujący dla naszego zespołu może odczytać dany element. Element ten jest wówczas wysyłany do dostawcy modelu asystenta, Google lub twórcy Claude, który przetwarza go w Stanach Zjednoczonych, a w innych krajach, gdy kieruje tam żądanie, na własnych warunkach. Gdy osoba z naszego zespołu odczytuje ten element za pomocą narzędzia AI, z którego sama korzysta, trafia on do twórcy Claude za pośrednictwem tego narzędzia.",
              "**Przechowywanie, e-mail i powiadomienia.** Przesłane pliki i kopie zapasowe są przechowywane u naszych dostawców usług przechowywania danych. E-maile i powiadomienia na telefon, które cytują wiadomość, przechodzą przez naszego dostawcę poczty e-mail oraz przez Apple i Google. Zgłoszenie do wsparcia, które nam wysyłasz, wraz z tym, co dołączasz, dociera do naszego zespołu e-mailem.",
              "**Kontrole pod kątem nadużyć.** Zautomatyzowany sędzia działający w TypeSafe odczytuje próbkę tego, co zrobili agenci. Zachowujemy wyłącznie jego werdykt.",
              "**Inne usługi AI, które zapewniamy.** TypeSafe ocenia również, czy działanie agenta powinno poczekać na człowieka, wybiera model lub narzędzia do zadania oraz odczytuje tekst lub obraz ekranu, aby znaleźć to, co należy kliknąć, gdy agent korzysta z komputera.",
              "**Wiadomości głosowe i rozmowy.** Wiadomość głosowa jest zamieniana na tekst na naszych własnych serwerach lub, gdy nie mogą tego zrobić, przez DeepInfra, Inc. W rozmowie głosowej lub wideo z agentem nasz dostawca usług przetwarzania mowy albo nasze własne oprogramowanie na serwerach naszego dostawcy usług sieciowych zamienia to, co mówią ludzie, na tekst, a odpowiedzi agenta na mowę. Dostawca usług sieciowych przesyła też dźwięk i obraz takiej rozmowy oraz tworzy jej nagranie, gdy ktoś ją nagrywa. Tekst takiej rozmowy i jej nagranie są Treściami Obszaru Roboczego.",
              "**Wyszukiwanie w internecie.** Gdy agent szuka w internecie, słowa, których szuka, trafiają do wyszukiwarki: DuckDuckGo z naszych serwerów albo tej, którą agent otwiera we własnej przeglądarce. Gdy otwiera stronę, witryna widzi adres, o który poprosił, tak jak w przypadku każdego odwiedzającego.",
              "**Ikony witryn.** Aby wyświetlić ikonę witryny, nasze serwery proszą tę witrynę o nią, podając wyłącznie jej domenę główną (example.com dla docs.example.com), najwyżej mniej więcej raz dziennie. Gdy nie da się pobrać własnej ikony powszechnie znanej witryny, proszą o nią zamiast tego usługę ikon DuckDuckGo, podając wyłącznie tę domenę, i nigdy nie przekazują tej usłudze nazwy żadnej innej witryny. Żadne z tych żądań nie zawiera niczego, co identyfikuje Ciebie lub Twój obszar roboczy.",
              "**GIF-y.** Gdy agent lub człowiek szuka GIF-a, wyszukiwane słowa trafiają do dostawcy GIF-ów, GIPHY.",
              "**WhatsApp.** Wiadomości między osobą a asystentem na WhatsApp, wraz z jego odpowiedziami, plikami i zatwierdzeniami, o które Cię prosi, przechodzą przez WhatsApp Business Platform firmy Meta, prowadzoną przez Meta Platforms, Inc. lub Meta Platforms Ireland Limited, która przekazuje je w naszym imieniu. Korzystanie z samego WhatsApp podlega własnym warunkom i polityce prywatności WhatsApp.",
              "**Inne usługi.** Niektóre funkcje korzystają z usług zewnętrznych, które otrzymują tylko to, czego potrzebują, i działają na własnych warunkach: X, gdy oznaczasz tam asystenta, Google Meet lub Microsoft Teams, gdy ktoś wysyła asystenta na spotkanie, oraz usługi rozwiązujące CAPTCHA dla przeglądarek agentów, które otrzymują adres strony i szczegóły CAPTCHA.",
            ],
          },
          "**Jeśli jesteś spoza obszaru roboczego i wymieniasz e-maile z jednym z jego agentów:** adres i podpis agenta wskazują, do którego obszaru roboczego należy. Przetwarzamy Twoje imię i nazwisko, Twój adres, to, co piszesz, i pliki, które wysyłasz, na rzecz tego obszaru roboczego, który odpowiada za to, co robią z nimi jego agenci. Aby zobaczyć, poprawić lub usunąć te dane, zwróć się do obszaru roboczego lub napisz na adres privacy@agentes.chat, a my przekażemy Twoją prośbę.",
          "Działania trudne do cofnięcia (takie jak scalanie kodu, wdrażanie lub wysyłanie w czyimś imieniu) czekają na zatwierdzenie przez człowieka tylko wtedy, gdy obszar roboczy ustawił danego agenta tak, aby pytał. Gdy ktoś z zewnątrz napisze na własny adres agenta, agent może odpowiedzieć samodzielnie, a jego odpowiedź może wykorzystywać jego instrukcje i opis obszaru roboczego. Jeśli na potrzeby tej odpowiedzi sprawdził coś wewnątrz obszaru roboczego, osoba z obszaru roboczego czyta całą odpowiedź, zanim zostanie ona wysłana. Tekst pochodzący spoza obszaru roboczego (strony internetowe, e-maile, pliki) jest oznaczany jako niezaufany, zanim agent go przeczyta.",
        ],
      },
      {
        id: "staff-access",
        heading: "6. Kiedy pracownicy agentes.chat mogą widzieć Treści Obszaru Roboczego",
        blocks: [
          "Nie przeglądamy obszarów roboczych. Poza obsługą Twojego obszaru roboczego opisaną w sekcjach 4 i 5 nasz zespół i asystenci AI, którzy pracują dla naszego zespołu, odczytują Treści Obszaru Roboczego wyłącznie:",
          {
            list: [
              "**Na Twoją prośbę,** aby pomóc w obsłudze zgłoszenia do wsparcia, które wysłał nam członek Twojego obszaru roboczego: z aplikacji, z adresu e-mail swojego konta lub w inny sposób, gdy potwierdzimy, że pochodzi ono od niego. Odczytujemy to, czego dotyczy zgłoszenie, i nie więcej, niż może zobaczyć członek, który zwrócił się z prośbą. Gdy odpowiada nasz asystent AI, odpowiada wyłącznie na adres konta tego członka. W tym celu wiadomość bezpośrednia jest odczytywana tylko wtedy, gdy z prośbą zwrócił się ktoś z tej rozmowy.",
              "**Aby naprawić awarię,** gdy coś w Usłudze zawiodło lub utknęło, na przykład praca agenta, która zakończyła się błędem lub przestała postępować. Odczytujemy to, czego dotyczy to niepowodzenie, i nigdy nie odczytujemy wiadomości bezpośredniej.",
              "**W celu zapewnienia zaufania i bezpieczeństwa,** aby wykrywać i badać podejrzenia nadużycia, oszustwa, treści niezgodnych z prawem lub zagrożenia dla bezpieczeństwa Usługi lub innych osób albo aby egzekwować nasze Warunki korzystania. Możemy to robić, nie informując o tym obszaru roboczego w danym momencie. Jeżeli ograniczamy obszar roboczy lub konto, mówimy, dlaczego i jak to zakwestionować, chyba że nakaz organu władzy zabrania nam o tym mówić. W tym celu w rozmowie bezpośredniej odczytujemy wyłącznie to, co powiedziano agentowi lub co powiedział agent, nigdy wiadomości między ludźmi, chyba że ktoś z tej rozmowy je zgłosił lub wymaga tego prawo.",
              "**Gdy wymaga tego prawo.**",
            ],
          },
          "Na Twoją prośbę i w celu naprawienia awarii działamy na polecenie obszaru roboczego. W celu zapewnienia zaufania i bezpieczeństwa opieramy się na naszym prawnie uzasadnionym interesie polegającym na dbaniu o bezpieczeństwo Usługi i innych osób (art. 6 ust. 1 lit. f) RODO oraz art. 7 pkt IX LGPD), a tam, gdzie wymaga tego prawo, na tym obowiązku prawnym. Możesz wnieść sprzeciw zgodnie z opisem w sekcjach 11 i 12.",
          "Nasz zespół i asystenci AI, którzy dla niego pracują, czytają za pomocą narzędzi, które podają po jednym elemencie na raz. Każdy odczyt dokonany za pomocą tych narzędzi jest dokonywany z jednego z tych powodów i jest rejestrowany, zanim nastąpi: kto lub co dokonało odczytu, który element, kiedy i dlaczego. Osoby kierujące agentes.chat otrzymują te zapisy każdego ranka. Odczyt tego, co napisał Twój obszar roboczy, dokonany za pomocą tych narzędzi na Twoją prośbę lub w celu naprawienia awarii, pojawia się również w dzienniku audytu Twojego obszaru roboczego: element, to, który z tych powodów miał zastosowanie, oraz, w przypadku prośby, czyja to była prośba (w przypadku wiadomości bezpośredniej tylko to, że odczyt nastąpił i na czyją prośbę). Odczyt dokonany za ich pomocą w celu zapewnienia zaufania i bezpieczeństwa jest tam odnotowywany, gdy postępowanie wyjaśniające się kończy, i najpóźniej siedem dni po odczycie, chyba że prawo zabrania nam o tym mówić. Gdy narzędzia te podają imię i nazwisko lub nazwę albo tekst błędu z zapisów dotyczących konta i korzystania opisanych w sekcji 3, odczyt ten jest rejestrowany wyłącznie po naszej stronie. Osoba z naszego zespołu może również otworzyć, w naszej konsoli operatora i z zarejestrowanego powodu, to, co nasze kontrole pod kątem nadużyć oceniły w obszarze roboczym. Odczyt ten jest rejestrowany po naszej stronie.",
          "Osoby obsługujące naszą infrastrukturę oraz narzędzia, za pomocą których ją obsługują, mają dostęp do serwerów i baz danych przechowujących Treści Obszaru Roboczego. Korzystają z tego dostępu wyłącznie w celu utrzymania działania Usługi, na przykład przywracania kopii zapasowych, lub w celu wypełnienia obowiązku prawnego. Żadna z tych ścieżek nie jest wykorzystywana do tworzenia profili, reklam ani danych treningowych.",
        ],
      },
      {
        id: "retention",
        heading: "7. Okres przechowywania",
        blocks: [
          {
            list: [
              "**Dane konta:** przez cały okres istnienia konta. Gdy usuniesz konto w aplikacji, zostaje ono natychmiast wylogowane wszędzie i usunięte 7 dni później, chyba że wcześniej je przywrócisz, a następnie znika z naszych kopii zapasowych w ciągu 30 dni, z wyjątkiem zapisów, które musimy przechowywać na podstawie przepisów prawa. Każdy obszar roboczy, którego byłeś jedynym członkiem, zostaje jednocześnie zamknięty, a jego treści są usuwane 7 dni później, zgodnie z opisem poniżej. Obszary robocze, do których należałeś, zachowują Twoje imię i nazwisko oraz adres e-mail w swoich dziennikach audytu przez cały okres istnienia każdego z nich.",
              "**Treści Obszaru Roboczego:** przez cały okres istnienia obszaru roboczego, z wyjątkiem poczty agentów (poniżej), a wcześniej, gdy obszar roboczy usuwa określone treści. Gdy plan agentes.chat obszaru roboczego się kończy, jego treści pozostają dostępne przez 90 dni, a następnie są usuwane. Gdy właściciel usuwa obszar roboczy, zostaje on natychmiast zamknięty dla wszystkich, a jego treści są usuwane 7 dni później, chyba że właściciel przywróci go wcześniej, i znikają z naszych kopii zapasowych w ciągu kolejnych 30 dni, z wyjątkiem treści, które musimy przechowywać na podstawie przepisów prawa lub jako zapis nadużycia (poniżej), oraz z wyjątkiem fragmentów, które odczytujemy na potrzeby wsparcia lub postępowania wyjaśniającego, a które podlegają własnemu punktowi poniżej.",
              "**Poczta agentów:** każda rozmowa jest usuwana 180 dni po ostatniej wiadomości albo wraz z jej agentem lub obszarem roboczym, jeśli nastąpi to wcześniej. Kopie w naszych kopiach zapasowych i w MillionSend mogą pozostać do 30 dni dłużej. Zapis pracy agenta nad tą rozmową, to, co ludzie lub agenci przenieśli z niej do reszty obszaru roboczego, oraz adres nadawcy, którego ktoś oznaczył jako spam, pozostają z innymi Treściami Obszaru Roboczego.",
              "**Dzienniki:** dzienniki żądań i bezpieczeństwa do 90 dni. Zapisy dotyczące wykorzystania modeli (tokeny i koszt) przez cały okres istnienia obszaru roboczego, ponieważ zależą od nich budżety i raporty wykorzystania.",
              "**Analityka:** tak długo, jak potrzebujemy jej do zrozumienia i ulepszania Usługi. Gdy Twoje konto zostaje trwale usunięte, zlecamy Himetrica usunięcie Twojego adresu e-mail i identyfikatora konta z Twoich danych analityki aplikacji. Wizyty i zdarzenia pozostają bez nich. Możesz też w dowolnym momencie napisać na privacy@agentes.chat, a usuniemy lub zanonimizujemy te dane.",
              "**Zgłoszenia do wsparcia:** to, co nam wysłałeś, prosząc o pomoc, przez 90 dni. E-mail, w którym to dotarło, pozostaje w skrzynce pocztowej naszego zespołu przez 90 dni. Obrazy i wideo przez 30 dni (nie licząc kopii zawartej w tym e-mailu).",
              "**Wsparcie i postępowania wyjaśniające:** to, co odczytujemy, aby odpowiedzieć na zgłoszenie do wsparcia lub zbadać awarię albo podejrzenie nadużycia, oraz każda kopia tego w naszym wątku roboczym, przez okres do 90 dni od odczytania, nawet jeśli obszar roboczy usunie to wcześniej, chyba że jest to zapis nadużycia (poniżej). Nasza konkluzja dotycząca sprawy, która nie zawiera nic z tej treści, pozostaje przy zapisie sprawy. Nasz zapis każdego odczytu dokonanego za pomocą narzędzi opisanych w sekcji 6 (kto, kiedy, który element i dlaczego, nigdy treść) przez jeden rok.",
              "**Dane rozliczeniowe:** przez okres, w którym płacisz za obszar roboczy, a następnie tak długo, jak wymagają tego przepisy podatkowe i rachunkowe.",
              "**Lista oczekujących:** do czasu otrzymania zaproszenia i przez 12 miesięcy po nim albo do czasu, gdy poprosisz nas o usunięcie Cię z listy.",
              "**WhatsApp:** nasza usługa WhatsApp usuwa tekst każdej wysłanej przez Ciebie wiadomości, gdy tylko zostanie obsłużona, a resztę swojego zapisu tej wiadomości po 8 dniach. Twoja najnowsza reakcja na każdą wiadomość asystenta jest przechowywana bez reszty przez maksymalnie 400 dni, aby nowa mogła ją zastąpić. Wiadomość, którą członek zespołu poprosił asystenta przekazać Tobie, czeka tam do 7 dni, gdy WhatsApp najpierw potrzebuje Twojego dotknięcia. To, co wysłano po połączeniu, zostaje w obszarze roboczym jako Treści Obszaru Roboczego. Dla każdej wiadomości, którą Ci wysyłamy, przechowujemy na potrzeby rozliczeń, kiedy wyszła, czy dotarła i ile kosztowała, nigdy jej tekstu. Zapis Twojego numeru (numer i jego kraj, Twoja nazwa profilu, identyfikator od Meta, Twój język oraz to, czy wysłano stop) jest przechowywany niezależnie od tego, czy połączysz konto, także po rozłączeniu lub usunięciu konta, dopóki nie poprosisz nas o jego usunięcie pod adresem privacy@agentes.chat.",
              "**Konta zawieszone lub zamknięte przez nas z powodu nadużyć:** możemy przechowywać zapisy dotyczące konta i nadużycia dłużej niż przez powyższe okresy, w tym po złożeniu żądania usunięcia, tak długo, jak jest to konieczne do ustalenia, dochodzenia lub obrony roszczeń, wypełnienia obowiązków prawnych oraz zapobieżenia ponownemu nadużywaniu Usługi przez te same osoby, na podstawie art. 17 ust. 3 lit. b) i e) oraz art. 6 ust. 1 lit. f) RODO, a także art. 7 pkt VI, art. 7 pkt IX i art. 16 pkt I LGPD.",
            ],
          },
        ],
      },
      {
        id: "security",
        heading: "8. Bezpieczeństwo",
        blocks: [
          "Dane są szyfrowane podczas przesyłania (TLS). Klucze dostawców modeli, tokeny konektorów i dane uwierzytelniające do baz danych są szyfrowane metodą szyfrowania kopertowego odrębną dla każdego obszaru roboczego i nigdy nie są odsyłane do przeglądarki ani do aplikacji. Komputery obszarów roboczych na serwerach, które utrzymujemy samodzielnie, oraz kopie zapasowe ich plików są szyfrowane w spoczynku. Dostęp do systemów produkcyjnych jest ograniczony i rejestrowany. Jeżeli dowiemy się o naruszeniu ochrony danych osobowych, powiadomimy dotknięte nim obszary robocze bez zbędnej zwłoki i w terminach wymaganych przez RODO i LGPD.",
        ],
      },
      {
        id: "transfers",
        heading: "9. Przekazywanie danych za granicę",
        blocks: [
          "Nasza aplikacja i jej baza danych działają w Stanach Zjednoczonych, a dostawcy wymienieni w niniejszej polityce przetwarzają dane w Stanach Zjednoczonych, z wyjątkiem dostawców modeli i podłączonych usług wybranych przez obszar roboczy oraz firm, którym przekazują one wywołania, a wszystkie te podmioty mogą przetwarzać dane w innych krajach na własnych warunkach, a także z wyjątkiem DuckDuckGo, GIPHY, DeepInfra, Inc., Meta, Team Cymru, rejestru domeny adresu e-mail, naszego dostawcy proxy, naszego dostawcy usług przetwarzania mowy, usługi push producenta Twojej przeglądarki i naszych dostawców usług przechowywania danych, których lokalizacji nie podajemy. Dostawca modelu naszych asystentów AI (sekcja 5) przetwarza dane w Stanach Zjednoczonych, a w innych krajach, gdy kieruje tam żądanie. Komputery obszarów roboczych działają w Stanach Zjednoczonych i w Unii Europejskiej. Nasz dostawca usług sieciowych obsługuje ruch w swoim centrum danych położonym najbliżej każdego urządzenia, w Stanach Zjednoczonych lub gdzie indziej. Himetrica to brazylijska usługa, która przetwarza dane głównie w Stanach Zjednoczonych. TypeSafe przetwarza dane w Stanach Zjednoczonych i w innych regionach, w których działa. Gdy dostawca przetwarza dane poza Stanami Zjednoczonymi, obowiązują zabezpieczenia opisane poniżej.",
          "**Podmioty podprzetwarzające.** Te firmy przetwarzają dla nas Treści Obszaru Roboczego:",
          {
            list: [
              "**Nasz dostawca usług sieciowych:** sieć, ochrona przed atakami oraz dźwięk, obraz i nagrania rozmów głosowych i wideo. Lokalizacja: Stany Zjednoczone oraz jego centrum danych położone najbliżej każdego urządzenia.",
              "**Nasi dostawcy usług hostingowych:** hosting aplikacji i jej bazy danych oraz komputerów obszarów roboczych. Lokalizacja: Stany Zjednoczone w przypadku aplikacji i jej bazy danych, Stany Zjednoczone i Unia Europejska w przypadku komputerów obszarów roboczych.",
              "**Nasz dostawca proxy:** przenosi ruch internetowy przeglądarek i programów agentów na komputerach obszarów roboczych.",
              "**Nasi dostawcy usług przechowywania plików i przechowywania kopii zapasowych:** przechowywanie przesłanych plików i kopii zapasowych bazy danych oraz zaszyfrowane kopie zapasowe komputerów obszarów roboczych.",
              "**MillionSend, usługa CODARI GLOBAL, LLC:** dostarczanie i odbieranie poczty e-mail, własna poczta agentów oraz skrzynki pocztowe naszego zespołu, do których trafiają zgłoszenia do wsparcia. Lokalizacja: Stany Zjednoczone.",
              "**TypeSafe:** usługi AI, które zapewniamy: wybór agenta, który odpowiada, ocena pamięci i działań, odczytywanie ekranu, kontrole pod kątem nadużyć. Lokalizacja: Stany Zjednoczone i inne regiony, w których działa.",
              "**DeepInfra, Inc.:** wyszukiwanie (embeddingi tekstu).",
              "**DeepInfra, Inc. i nasz dostawca usług przetwarzania mowy:** mowa. DeepInfra zamienia wiadomości głosowe na tekst, gdy nie mogą tego zrobić nasze własne serwery. Dostawca usług przetwarzania mowy zamienia to, co ludzie mówią w rozmowach z agentami, na tekst, a odpowiedzi agentów na mowę.",
              "**Composio:** połączenia z usługami wymienionymi w sekcji 5. Lokalizacja: Stany Zjednoczone.",
              "**Apple Inc., Google LLC oraz usługa push producenta Twojej przeglądarki:** dostarczanie powiadomień. Lokalizacja: Stany Zjednoczone w przypadku Apple i Google.",
              "**Modele AI (Claude i Gemini):** dostarczają je Anthropic, twórca Claude, oraz Google LLC, dla asystentów AI do wsparcia, awarii i bezpieczeństwa, dla narzędzi AI, z których korzysta nasz zespół, oraz na potrzeby rozmów głosowych i wideo z agentami. Lokalizacja: Stany Zjednoczone, a inne kraje, gdy kierują tam żądanie.",
              "**Meta Platforms, Inc. i Meta Platforms Ireland Limited:** WhatsApp Business Platform, która przekazuje wiadomości między ludźmi a asystentem na WhatsApp.",
            ],
          },
          "Dostawcy modeli i usługi, które Twój obszar roboczy podłącza za pomocą własnego klucza, planu lub konta, działają na podstawie Twojej własnej umowy z nimi i nie znajdują się na tej liście. Nie ma na niej również innych wymienionych w niniejszej polityce usług, które działają na własnych warunkach, takich jak DuckDuckGo, GIPHY, X i Microsoft Clarity. Gdy dodajemy lub zastępujemy firmę, zmieniamy tę listę oraz datę na początku niniejszej polityki, zanim firma zacznie przetwarzać Treści Obszaru Roboczego. Sekcja 9 Warunków korzystania określa, jak zgłosić sprzeciw. Pełna lista firm, która wymienia również naszego dostawcę usług sieciowych oraz naszych dostawców usług hostingowych, przechowywania danych, proxy i przetwarzania mowy, jest dostępna na żądanie pod adresem legal@agentes.chat. Gdy zastępujemy jedną z tych firm, niniejsza lista informuje, że nastąpiła zmiana.",
          "**Przekazywanie danych za granicę.** Dane są przekazywane w sposób ciągły, tak długo, jak istnieje obszar roboczy lub konto, w celu świadczenia Usługi. W odniesieniu do danych konta oraz tego, co odczytujemy we własnym imieniu (sekcja 6), administratorem jest AGENTESCHAT, LLC (privacy@agentes.chat). W odniesieniu do pozostałych Treści Obszaru Roboczego jest nim obszar roboczy, a my jesteśmy jego podmiotem przetwarzającym. Udostępniamy dane podmiotom podprzetwarzającym wymienionym powyżej oraz dostawcom wymienionym w niniejszej polityce, każdemu w podanym tam celu. Gdy dane osobowe podlegające RODO lub brytyjskiemu RODO (UK GDPR) są przekazywane do państwa trzeciego, opieramy się na standardowych klauzulach umownych Komisji Europejskiej oraz na brytyjskim aneksie (UK Addendum). W przypadku Treści Obszaru Roboczego podlegających LGPD standardowe klauzule umowne zatwierdzone przez brazylijski organ ochrony danych (rezolucja ANPD 19/2024) są częścią Warunków korzystania, których sekcja 9 obejmuje również środki bezpieczeństwa, i mają zastosowanie do każdego obszaru roboczego. Twoje prawa i sposób korzystania z nich opisano w sekcjach 11 i 12, w tym prawo do złożenia wniosku do ANPD.",
        ],
      },
      {
        id: "apps",
        heading: "10. Aplikacje na telefon i na komputery Mac",
        blocks: [
          "Aplikacja na telefon wysyła powiadomienia za pośrednictwem Apple i Google. Powiadomienie może wyświetlać nazwę autora i początek wiadomości, a Ty wybierasz, jakie powiadomienia otrzymujesz. Aplikacja na komputery Mac i podłączone komputery przechowują dane logowania na urządzeniu. Usunięcie konta (dostępne również w aplikacjach) wylogowuje wszystkie urządzenia.",
        ],
      },
      {
        id: "gdpr",
        heading: "11. Twoje prawa na podstawie RODO",
        blocks: [
          "Jeżeli przebywasz w EOG lub w Wielkiej Brytanii, możesz żądać dostępu do danych, ich sprostowania, usunięcia, ograniczenia przetwarzania i przeniesienia, a także wnieść sprzeciw wobec przetwarzania. Możesz również wnieść skargę do właściwego organu nadzorczego. W sprawie danych konta skontaktuj się bezpośrednio z nami. Możesz także samodzielnie poprawić swój profil i usunąć konto w aplikacji. W sprawie danych osobowych w Treściach Obszaru Roboczego skontaktuj się z właścicielami lub administratorami obszaru roboczego, który jest ich administratorem. Otrzymane żądania przekażemy temu obszarowi roboczemu i będziemy go wspierać jako podmiot przetwarzający. W sprawie tego, co przetwarzamy jako administrator na podstawie sekcji 6, napisz bezpośrednio do nas.",
        ],
      },
      {
        id: "lgpd",
        heading: "12. Twoje prawa na podstawie LGPD",
        blocks: [
          "Jeżeli przebywasz w Brazylii, Lei Geral de Proteção de Dados przyznaje Ci odpowiadające im prawa: do potwierdzenia przetwarzania, dostępu, sprostowania, anonimizacji, zablokowania lub usunięcia, przenoszenia danych, informacji o udostępnianiu oraz wycofania zgody. Żądania składa się tymi samymi kanałami co w sekcji 11. Możesz również złożyć wniosek do ANPD. Nasz zespół ds. prywatności, dostępny pod adresem privacy@agentes.chat, pełni funkcję naszego punktu kontaktowego (encarregado).",
        ],
      },
      {
        id: "dpa",
        heading: "13. Warunki przetwarzania danych",
        blocks: [
          "Warunki, na których przetwarzamy Treści Obszaru Roboczego dla Twojego obszaru roboczego, znajdują się w sekcji 9 Warunków korzystania: https://agentes.chat/pl/terms#data-protection. Obejmują one standardowe klauzule umowne, brytyjski aneks (UK Addendum) oraz brazylijskie standardowe klauzule umowne i mają zastosowanie do każdego obszaru roboczego, bez potrzeby proszenia o cokolwiek lub podpisywania czegokolwiek.",
        ],
      },
      {
        id: "cookies",
        heading: "14. Pliki cookie i pamięć lokalna",
        blocks: [
          "Obszar roboczy korzysta z plików cookie i pamięci lokalnej do utrzymania Twojego zalogowania, ochrony formularzy oraz zapamiętania preferencji, takich jak motyw i język. Publiczna witryna agentes.chat zapamiętuje wybrany przez Ciebie język. Zarówno obszar roboczy, jak i witryna korzystają również z opisanych poniżej analitycznych plików cookie. Sami nie zapisujemy reklamowych plików cookie, ale w aplikacji internetowej i na Maca, gdy analityka aplikacji jest włączona, Microsoft Clarity zapisuje własne pliki cookie i pliki cookie firmy Microsoft, których Microsoft może używać w różnych witrynach i do celów reklamowych.",
          "**Analityczne pliki cookie:** publiczna witryna i aplikacja współdzielą pliki cookie Himetrica, zapisywane w naszej własnej domenie (hm_vid, hm_sid, hm_sts, hm_ref i hm_utm). Przechowują one losowy identyfikator odwiedzającego przez maksymalnie 12 miesięcy, Twoją wizytę do 30 minut po Twojej ostatniej aktywności, a witrynę i kampanię, z której trafiasz do nas, do zamknięcia przeglądarki. Aplikacja na telefon przechowuje identyfikatory odwiedzającego i wizyty oraz niewysłane jeszcze dane analityczne we własnej pamięci. Tam, gdzie analityka aplikacji czeka na Twoje zezwolenie (sekcja 3), aplikacja nie zapisuje wcześniej żadnej z tych rzeczy. Jeśli wyłączysz analitykę aplikacji, aplikacja usuwa te pliki cookie i identyfikatory i przestaje z nich korzystać, dopóki jesteś zalogowany. Twoje późniejsze wizyty w publicznej witrynie otrzymują nowe, które nie są łączone z Twoim kontem. Jeśli Twoja przeglądarka wysyła sygnał Do Not Track lub Global Privacy Control, ani publiczna witryna, ani aplikacja nie korzystają w niej z tych plików cookie. W Europejskim Obszarze Gospodarczym, Wielkiej Brytanii i Szwajcarii oraz gdy nie możemy ustalić Twojego kraju, publiczna witryna korzysta z nich dopiero po wyrażeniu przez Ciebie zgody. Jeśli trafiasz do nas przez link polecający, jedno pytanie dotyczy tych plików cookie i pliku cookie polecenia. Witryna przechowuje Twoją odpowiedź na Twoim urządzeniu przez 6 miesięcy. Aby wycofać zgodę i zapomnieć każde polecenie, otwórz https://agentes.chat/pl/privacy?forget-referral#cookies. Możesz też usunąć lub zablokować te pliki cookie w swojej przeglądarce.",
          "**Plik cookie polecenia:** gdy otworzysz link polecający do agentes.chat, nasz serwis rozliczeń zapisuje polecenie w jednym pliku cookie w Twojej przeglądarce na 60 dni, aby osoba, do której należy link, otrzymała polecenie, jeśli wykupisz subskrypcję. W Europejskim Obszarze Gospodarczym, Wielkiej Brytanii i Szwajcarii ustawiamy go dopiero po wyrażeniu przez Ciebie zgody w agentes.chat. Dopóki ten plik cookie jest aktywny, strona przechowuje na Twoim urządzeniu także rabat z linku, aby pokazywać Ci ceny po rabacie. Zapomnienie polecenia usuwa jedno i drugie. Aby zapomnieć polecenie na tym urządzeniu, otwórz https://agentes.chat/pl/privacy?forget-referral#cookies.",
        ],
      },
      {
        id: "children",
        heading: "15. Dzieci",
        blocks: [
          "Usługa jest narzędziem pracy dla osób dorosłych. Nie jest skierowana do osób poniżej 18. roku życia i nie zbieramy świadomie ich danych osobowych. Jeżeli uważasz, że osoba małoletnia przekazała nam dane osobowe, napisz na adres privacy@agentes.chat, a usuniemy je.",
        ],
      },
      {
        id: "changes",
        heading: "16. Zmiany niniejszej polityki",
        blocks: [
          "Możemy aktualizować niniejszą politykę. Aktualna wersja jest zawsze dostępna na tej stronie. Jeżeli tłumaczenie różni się od wersji angielskiej, pierwszeństwo ma wersja angielska, chyba że przepisy prawa stanowią inaczej.",
        ],
      },
      {
        id: "contact",
        heading: "17. Kontakt",
        blocks: [
          "AGENTESCHAT, LLC, prowadząca działalność pod nazwą agentes.chat. Zawiadomienia: 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · privacy@agentes.chat. Zapytania dotyczące ochrony danych z UE, Wielkiej Brytanii i Brazylii trafiają do naszego zespołu ds. prywatności pod tym samym adresem. Aby uzyskać pomoc dotyczącą Usługi, napisz na adres support@agentes.chat. We wszystkich innych sprawach napisz na adres hello@agentes.chat.",
        ],
      },
    ],
  },
};
