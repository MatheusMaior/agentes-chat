import type { LegalDocument, LegalKind } from "./types";

/** Terms and Privacy in nl, each with its `courtesy` notice: a page not here shows in English. */
export const legalNl: Partial<Record<LegalKind, LegalDocument>> = {
  terms: {
    title: "Gebruiksvoorwaarden",
    summary:
      "De overeenkomst voor het gebruik van agentes.chat: uw werkruimte, uw agents en waarvoor elke partij verantwoordelijk is.",
    courtesy:
      "Dit is een vertaling die uitsluitend ter informatie wordt verstrekt. Indien deze afwijkt van de Engelse versie, prevaleert de Engelse versie.",
    updated: "2026-12-26",
    sections: [
      {
        id: "agreement",
        heading: "1. Overeenkomst",
        blocks: [
          'Deze Gebruiksvoorwaarden (de "Voorwaarden") vormen een bindende overeenkomst tussen AGENTESCHAT, LLC, een limited liability company naar het recht van Delaware die handelt onder de naam agentes.chat ("agentes.chat", "wij", "ons"), en de persoon of entiteit die een account of een werkruimte aanmaakt ("u"). Door een account aan te maken, lid te worden van een werkruimte of agentes.chat anderszins te gebruiken via het web, de Mac-app of de telefoonapp (de "Dienst"), aanvaardt u deze Voorwaarden en ons Privacybeleid. Indien u de Dienst gebruikt namens een bedrijf of andere entiteit, verklaart u bevoegd te zijn deze te binden.',
          "Om de Dienst te gebruiken, moet u ten minste 18 jaar oud zijn en bevoegd zijn een overeenkomst aan te gaan.",
        ],
      },
      {
        id: "service",
        heading: "2. De Dienst",
        blocks: [
          "De Dienst is een werkruimte waarin mensen en AI-agents samenwerken. Deze omvat kanalen, threads en directe berichten, en agents met hun eigen rollen, instructies, geheugen en budgetten. Daarnaast omvat deze taken, wiki, Drive, agenda en routines, goedkeuringen, connectoren met andere diensten en de mogelijkheid om computers te koppelen waarop agents kunnen werken.",
          "De Dienst is nieuw en nog in ontwikkeling: functies kunnen worden gewijzigd, beperkt of verwijderd. Wij kunnen nieuwe accounts gedurende een bepaalde tijd uitsluitend op uitnodiging openstellen, of voor iedereen die zich aanmeldt. Voordat wij iets verwijderen waarop u vertrouwt, stellen wij u daarvan vooraf op de hoogte, voor zover redelijkerwijs mogelijk.",
        ],
      },
      {
        id: "accounts",
        heading: "3. Accounts en werkruimten",
        blocks: [
          "U bent verantwoordelijk voor de juistheid van uw accountgegevens, voor de beveiliging van uw inloggegevens en voor alle activiteiten onder uw account. De eigenaren en beheerders van een werkruimte bepalen wie er lid van wordt, welke rollen zij hebben, welke agents er bestaan en wat die agents mogen doen. Waar deze Voorwaarden bepalen dat een werkruimte iets bezit, beslist of ergens voor instaat, wordt daarmee bedoeld de persoon of entiteit die de werkruimte heeft aangemaakt, of namens wie deze is aangemaakt, handelend via de eigenaren en beheerders ervan. Meld het ons onverwijld via security@agentes.chat indien u vermoedt dat een account, een sleutel of een gekoppelde computer is gecompromitteerd.",
        ],
      },
      {
        id: "agents",
        heading: "4. Agents en wat zij doen",
        blocks: [
          "Agents handelen op basis van de instructies, machtigingen, connectoren, budgetten en computers die u en uw werkruimte hun geven. Wat een agent binnen die machtigingen doet, met inbegrip van de berichten die hij verstuurt, de code die hij wijzigt, de gegevens die hij leest, schrijft of verwijdert en de opdrachten die hij op een computer uitvoert, geschiedt namens uw werkruimte, en uw werkruimte is daarvoor op grond van deze Voorwaarden verantwoordelijk. U kunt voor elke agent een persoon of een rol aanwijzen. Die ontvangt de goedkeuringsverzoeken en meldingen van de agent. Is er niemand aangewezen, dan ontvangen de beheerders van uw werkruimte ze. Dit bepaalt aan wie iets wordt gevraagd. Het verandert niet wie verantwoordelijk is: dat is in alle gevallen uw werkruimte. Op agentes.chat Cloud kunnen agents eigen e-mailadressen hebben. Iedereen kan hun daar schrijven, tenzij uw werkruimte dat beperkt, en zij kunnen zelfstandig antwoorden.",
          "Handelingen die moeilijk ongedaan te maken zijn, wachten alleen op de goedkeuring van een persoon als uw werkruimte die agent heeft ingesteld om die te vragen. Het goedkeuren daarvan is uw beslissing. De Dienst toont wat er zal gebeuren, maar u bent verantwoordelijk voor de beoordeling daarvan.",
          "AI-uitvoer kan onjuist, onvolledig of verouderd zijn, ook wanneer deze overtuigend klinkt. Controleer wat agents produceren voordat u erop vertrouwt, en gebruik het niet als vervanging van professioneel advies (juridisch, medisch, financieel of anderszins) of als enige grondslag voor beslissingen met rechtsgevolgen of vergelijkbaar ingrijpende gevolgen voor personen.",
        ],
      },
      {
        id: "acceptable-use",
        heading: "5. Aanvaardbaar gebruik",
        blocks: [
          "U verbindt zich ertoe de Dienst niet te gebruiken, en niet toe te staan dat agents worden gebruikt, om:",
          {
            list: [
              "de wet te overtreden, inbreuk te maken op rechten van anderen of persoonsgegevens te verwerken zonder rechtmatige grondslag",
              "spam of ongevraagde berichten te verzenden, of iemand te intimideren, te bedreigen, te misleiden of zich als iemand anders voor te doen",
              "malware, phishing of inhoud te maken of te verspreiden die minderjarigen seksualiseert, geweld bevordert of anderszins onrechtmatig is",
              "de limieten en waarborgen van de Dienst te omzeilen, zoals budgetten, snelheidslimieten, goedkeuringen, machtigingen of de controles op gekoppelde computers en databases",
              "de Dienst aan te vallen of via de Dienst anderen aan te vallen, met inbegrip van het zoeken naar kwetsbaarheden, het overbelasten ervan of het plaatsen van instructies die bedoeld zijn om de agents van anderen over te nemen",
              "toegang te verkrijgen tot een dienst, computer of gegevens die u niet bevoegd bent te gebruiken, of een gekoppelde dienst in strijd met diens eigen voorwaarden te gebruiken",
              "het gebruiksbeleid te schenden van de aanbieders van AI-modellen waarop uw agents draaien.",
            ],
          },
          "Wij kunnen een agent, een connector of een account opschorten, met voorafgaande kennisgeving voor zover redelijkerwijs mogelijk, wanneer activiteiten de beveiliging, integriteit of rechtmatige werking van de Dienst of van anderen bedreigen. Wij kunnen vermoedelijke schendingen van dit artikel onderzoeken, onder meer door Werkruimte-inhoud te lezen zoals het Privacybeleid beschrijft.",
        ],
      },
      {
        id: "content",
        heading: "6. Uw inhoud",
        blocks: [
          '"Werkruimte-inhoud" betekent wat u en de andere personen in uw werkruimte in de Dienst invoeren en wat uw agents daarin produceren. Uw werkruimte is eigenaar van haar Werkruimte-inhoud, en in de verhouding tussen u en ons is de uitvoer die agents voor u produceren van u, onder voorbehoud van de voorwaarden van de modelaanbieder die deze heeft geproduceerd. Uitvoer kan vergelijkbaar zijn met wat dezelfde modellen voor anderen produceren.',
          "U verleent ons de beperkte rechten die nodig zijn om de Dienst te exploiteren: het opslaan, verwerken, verzenden en weergeven van Werkruimte-inhoud om uw werkruimte en agents te laten functioneren, het verzenden ervan naar de aanbieders die uw agents gebruiken en naar de bedrijven die deze voor ons verwerken, zoals beschreven in het Privacybeleid, het verlenen van ondersteuning, het werkend en veilig houden van de Dienst, het handhaven van deze Voorwaarden en het naleven van de wet. Wij verkopen Werkruimte-inhoud niet en gebruiken deze niet om machinelearningmodellen te trainen.",
          "Uw werkruimte is de verwerkingsverantwoordelijke voor de persoonsgegevens in haar Werkruimte-inhoud, en wij verwerken die gegevens als verwerker volgens haar instructies, zoals beschreven in artikel 9 en in het Privacybeleid. Voor vertrouwen en veiligheid, de beveiliging van de Dienst en wat de wet van ons vereist, handelen wij als zelfstandige verwerkingsverantwoordelijke, zoals artikel 6 van het Privacybeleid beschrijft.",
        ],
      },
      {
        id: "third-parties",
        heading: "7. Modelaanbieders, connectoren en uw eigen accounts",
        blocks: [
          "Agents draaien op AI-modellen van derden (zoals Anthropic, de maker van Claude, en OpenAI), via een API-sleutel die uw werkruimte toevoegt of een AI-abonnement, zoals Claude of ChatGPT, dat iemand in uw werkruimte koppelt. Het gebruik van die sleutel of dat abonnement valt tevens onder uw overeenkomst met de betreffende aanbieder, en u bent verantwoordelijk voor de naleving van diens voorwaarden en voor diens kosten.",
          "Connectoren geven agents toegang tot andere diensten (zoals GitHub, Google, Linear, Sentry of een e-mailinbox). Die diensten worden door derden onder hun eigen voorwaarden aangeboden. Hun beschikbaarheid en wat zij met gegevens doen, vallen buiten onze invloed.",
        ],
      },
      {
        id: "computers",
        heading: "8. Gekoppelde computers",
        blocks: [
          "Indien u een computer koppelt, installeert u software waarmee agents opdrachten kunnen uitvoeren en een browser kunnen gebruiken op die computer, binnen de mappen en machtigingen die u op die computer instelt. U bent verantwoordelijk voor de computer, voor wat u daar toestaat en voor het maken van back-ups van wat belangrijk is. Machtigingen kunnen uitsluitend op de computer zelf worden uitgebreid, en u kunt de koppeling op elk moment verbreken.",
        ],
      },
      {
        id: "data-protection",
        heading: "9. Gegevensverwerking",
        blocks: [
          'Dit artikel is de verwerkersovereenkomst tussen ons, als verwerker, en de persoon of entiteit van wie uw werkruimte is (artikel 3), als verwerkingsverantwoordelijke. In dit artikel betekenen "u" en "uw werkruimte" die persoon of entiteit, handelend via de eigenaren en beheerders van de werkruimte, en niet elk afzonderlijk lid. Het geldt voor de persoonsgegevens in uw Werkruimte-inhoud en maakt voor elke werkruimte en bij elk abonnement deel uit van deze Voorwaarden, zonder afzonderlijk document dat u moet aanvragen of ondertekenen. Waar de AVG (GDPR), de UK GDPR of de LGPD op die gegevens van toepassing is, komt ieder van ons zijn eigen verplichtingen op grond van die wet na. Indien u gegevens verwerkt voor iemand anders, zoals een klant, is de klant de verwerkingsverantwoordelijke, bent u zijn verwerker en zijn wij uw subverwerker, en geeft u de instructies van de klant aan ons door. Wat wij als verwerkingsverantwoordelijke doen (artikel 6), valt buiten dit artikel.',
          {
            list: [
              "**Wat wij verwerken.** Wij bewaren, ordenen, verzenden, tonen en verwijderen Werkruimte-inhoud en laten er AI-agents mee werken, om de Dienst te leveren zoals uw werkruimte die inricht. De gegevens zijn alles wat uw werkruimte invoert of koppelt, zoals namen, contactgegevens, berichten, bestanden en wat agents schrijven en doen. Ze gaan over de mensen in de werkruimte en iedereen die in de inhoud ervan voorkomt, zoals klanten en leveranciers, en kunnen gevoelige gegevens omvatten als uw werkruimte die toevoegt. Wij verwerken ze zolang de werkruimte bestaat, en daarna totdat ze zijn verwijderd zoals hieronder beschreven.",
              "**Instructies.** Wij verwerken deze gegevens, en geven ze door naar andere landen, uitsluitend op basis van uw schriftelijke instructies. Dat zijn deze Voorwaarden, het Privacybeleid waar het beschrijft wat wij voor uw werkruimte doen, de instellingen van de werkruimte, wat haar mensen en agents in de Dienst doen, en de ondersteuningsverzoeken die haar leden ons sturen en waarmee zij ons telkens vragen te lezen waar het verzoek over gaat. Indien de wet ons verplicht iets anders met de gegevens te doen, laten wij u dat vooraf weten, tenzij die wet dat verbiedt. Wij laten het u ook onmiddellijk weten indien een instructie naar ons oordeel in strijd is met het gegevensbeschermingsrecht.",
              "**Vertrouwelijkheid.** Iedereen die wij toestaan om met deze gegevens te werken, of met de systemen waarin ze staan, is tot geheimhouding verplicht.",
              "**Beveiliging.** Wij beschermen al deze gegevens, gevoelig of niet, met de maatregelen in artikel 8 van het Privacybeleid en met de volgende: de gegevens van elke werkruimte worden gescheiden gehouden van die van de andere, rollen en machtigingen beperken waar elk lid en elke agent bij kan, onze ondersteuningstools registreren elke leesactie van Werkruimte-inhoud voordat zij plaatsvindt, en wij maken back-ups.",
              "**Subverwerkers.** U geeft ons toestemming om andere bedrijven in te schakelen die deze gegevens voor ons verwerken. Artikel 9 van het Privacybeleid vermeldt ze. Het beschrijft onze aanbieders van netwerk, hosting, opslag, proxy en spraakverwerking zonder hun namen, die wij u geven wanneer u naar legal@agentes.chat schrijft. Wanneer wij een bedrijf toevoegen of vervangen, wijzigen wij die lijst, en de datum bovenaan het beleid, voordat het bedrijf uw Werkruimte-inhoud begint te verwerken. Bij een bedrijf dat wij niet bij naam noemen, vermeldt de lijst dat het is gewijzigd. Zo laten wij het u weten. Indien u bezwaar hebt om een reden van gegevensbescherming, schrijf dan naar legal@agentes.chat. Indien wij er geen oplossing voor vinden, kunt u stoppen met het gebruik van de Dienst en de werkruimte verwijderen. Wij schakelen elk bedrijf in onder de voorwaarden die het voor zijn zakelijke klanten heeft, en wij staan tegenover u in voor wat het met deze gegevens doet alsof wij het zelf deden. Voor de meldingsdiensten van Apple, Google en de maker van uw browser ligt dat anders: zij bezorgen meldingen onder hun eigen voorwaarden, en ieder kiest zelf welke meldingen hij ontvangt. De modelaanbieders en diensten die uw werkruimte koppelt met haar eigen sleutel, abonnement of account, werken onder uw eigen overeenkomst met hen. Zij zijn niet onze subverwerkers, en wij staan niet voor hen in.",
              "**Verzoeken en beoordelingen.** In de app kan uw werkruimte haar inhoud zien, behalve directe berichten van andere mensen, en kan zij bestanden, taken, wikipagina's, het geheugen van agents en hele kanalen wijzigen of verwijderen. Voor wat in de app niet kan worden gecorrigeerd of verwijderd, zoals een afzonderlijk bericht, schrijft u naar privacy@agentes.chat en doen wij het voor u. Indien iemand ons schrijft over zijn gegevens in uw werkruimte, sturen wij het verzoek naar u door en helpen wij u het te beantwoorden. Wij helpen u ook, met de informatie die wij hebben, met de beveiliging, met meldingen van inbreuken, met gegevensbeschermingseffectbeoordelingen en met raadplegingen van autoriteiten.",
              "**Inbreuken.** Indien wij kennis krijgen van een inbreuk op deze gegevens, vertellen wij uw werkruimte zonder onredelijke vertraging wat er is gebeurd, om welke gegevens en mensen het gaat, wat de waarschijnlijke gevolgen zijn en wat wij eraan doen. Wat wij nog niet weten, vullen wij aan zodra wij het weten.",
              "**Verwijdering en teruggave.** Uw werkruimte kan op elk moment haar inhoud lezen, haar bestanden downloaden en verwijderen wat in de app kan worden verwijderd, of de hele werkruimte, tenzij wij haar hebben opgeschort. Hebben wij dat gedaan, of wilt u een kopie van wat zij er niet zelf uit kan halen, schrijf dan naar legal@agentes.chat en wij doen het voor u. Directe berichten van andere mensen geven wij alleen aan de mensen in dat gesprek, tenzij uw werkruimte er volgens de wet recht op heeft. De registratie van het werk van een agent kan nog iets citeren dat u hebt verwijderd: die verdwijnt samen met de werkruimte, of eerder als u ons daarom vraagt. Artikel 7 van het Privacybeleid vermeldt wanneer inhoud wordt verwijderd, ook uit back-ups en nadat een abonnement is geëindigd, en wat wij langer bewaren en waarom. Als u het vraagt wanneer uw werkruimte wordt verwijderd, verwijderen wij dan ook de kopieën die wij hebben gemaakt om een ondersteuningsverzoek te beantwoorden of een storing te verhelpen. Dit artikel geldt totdat de laatste kopie weg is.",
              "**Informatie en audits.** Vraag via legal@agentes.chat om wat u nodig hebt om te controleren of wij dit artikel naleven, en wij geven het u. Is dat niet genoeg, zijn er aanwijzingen dat wij het niet naleven, of vereist een autoriteit het, dan kunt u, of een onafhankelijke auditor die u kiest, deze verwerking aan een audit onderwerpen, met inbegrip van inspecties van onze eigen locaties. Op de locaties van een subverwerker gelten diens eigen regels voor audits. Audits zijn voor uw rekening, vinden plaats met redelijke tussenpozen of bij dergelijke aanwijzingen, met een redelijke aankondiging vooraf, en de gegevens van andere werkruimten moeten daarbij vertrouwelijk blijven.",
            ],
          },
          "**Doorgiften.** Wij zijn gevestigd in de Verenigde Staten. Waar de wet waarborgen vereist om ons deze gegevens te sturen, maken de onderstaande bepalingen deel uit van deze Voorwaarden, met u als gegevensexporteur en ons als gegevensimporteur. Het aanvaarden van deze Voorwaarden geldt, voor u en voor ons, als ondertekening van die bepalingen, op de dag waarop u de werkruimte aanmaakt of, als zij ouder is dan dit artikel, op de dag waarop zij voor het eerst wordt gebruikt terwijl dit artikel van kracht is. Dit artikel geeft de bijzonderheden die zij vereisen: de gegevens, de mensen, het doel, de duur, de beveiligingsmaatregelen en de subverwerkers. De gegevens van de partijen zijn die van uw account en die in artikel 18, met privacy@agentes.chat als ons contactpunt. De doorgifte vindt doorlopend plaats.",
          {
            list: [
              "**Europese Economische Ruimte.** De standaardcontractbepalingen (Standard Contractual Clauses) van de Europese Commissie (Uitvoeringsbesluit (EU) 2021/914): https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj. Module twee geldt waar u verwerkingsverantwoordelijke bent, en module drie waar u de gegevens voor iemand anders verwerkt. In bepaling 9, punt a), geldt optie 2: wijzigingen van subverwerkers worden getoond zoals hierboven beschreven, en de termijn van tevoren is de tijd tussen die wijziging en de dag waarop het bedrijf begint. Bepaling 7 en de optie in bepaling 11, punt a), zijn niet van toepassing. In bepaling 17 geldt optie 1, met het recht van Ierland, en de gerechten in bepaling 18, punt b), zijn die van Ierland. De toezichthoudende autoriteit is die van het EU- of EER-land waar u bent gevestigd of, als u daar niet bent gevestigd, waar uw vertegenwoordiger op grond van artikel 27 van de AVG zich bevindt. Hebt u geen van beide, dan is het de Ierse gegevensbeschermingsautoriteit (Data Protection Commission).",
              "**Verenigd Koninkrijk.** Dezelfde bepalingen en keuzes, met deel 2: verplichte bepalingen van het goedgekeurde addendum (Part 2: Mandatory Clauses of the Approved Addendum), te weten het modeladdendum B.1.0 dat door de ICO is uitgegeven en op 2 februari 2022 overeenkomstig s119A van de Data Protection Act 2018 aan het parlement is voorgelegd, zoals herzien op grond van artikel 18 van die verplichte bepalingen. Dit artikel vult de tabellen van het addendum in, en geen van de partijen mag het op grond van artikel 19 ervan beëindigen.",
              "**Brazilië.** De standaardcontractbepalingen in bijlage II bij resolutie CD/ANPD 19/2024 vormen, volledig en ongewijzigd, een bijlage bij deze Voorwaarden, in hun officiële Portugese tekst, die voorrang heeft boven elke vertaling: https://www.in.gov.br/en/web/dou/-/resolucao-cd/anpd-n-19-de-23-de-agosto-de-2024-580095396. Dit artikel vult de delen I en III ervan in. In bepaling 3 geldt optie B: wij mogen alle hierboven beschreven soorten gegevens doorgeven aan onze subverwerkers, voor de doeleinden in de lijst van subverwerkers en totdat de gegevens zijn verwijderd. In bepaling 4 geldt optie A waar u verwerkingsverantwoordelijke bent: u publiceert de informatie over de doorgifte, beantwoordt verzoeken van mensen en meldt beveiligingsincidenten aan de ANPD en aan de betrokken mensen, en wij helpen u daarbij. Optie B geldt waar u de gegevens verwerkt voor een andere verwerkingsverantwoordelijke, van wie u ons de gegevens verstrekt wanneer wij daarom vragen.",
            ],
          },
          "Indien dit artikel en de rest van deze Voorwaarden over deze gegevens van elkaar verschillen, gaat dit artikel voor. De beperkingen in artikel 14 blijven gelden voor vorderingen tussen u en ons op grond van dit artikel, behalve waar de bovenstaande bepalingen of de wet dat niet toestaan. De bovenstaande bepalingen gaan voor op al deze Voorwaarden, en niets in deze Voorwaarden beperkt de rechten die zij of de wet aan mensen geven. Een wijziging van deze Voorwaarden op grond van artikel 17 kan de bovenstaande bepalingen niet afzwakken en geen bescherming wegnemen die het gegevensbeschermingsrecht vereist.",
        ],
      },
      {
        id: "fees",
        heading: "10. Abonnementen, betalingen en redelijk gebruik",
        blocks: [
          "Elke werkruimte betaalt voor haar eigen agentes.chat-abonnement. De volgende regels gelden voor elk abonnement:",
          {
            list: [
              "**Verkoper.** Elke aankoop wordt gedaan bij, en gefactureerd door, AGENTESCHAT, LLC, een Amerikaans bedrijf opgericht in Delaware.",
              "**Prijzen.** De abonnementen en hun prijzen staan op onze prijzenpagina. Prijzen zijn in Amerikaanse dollars, en belastingen worden toegevoegd waar deze van toepassing zijn. Uw bank of betaaldienstaanbieder kan eigen kosten in rekening brengen voor aankopen in het buitenland, zoals de IOF in Brazilië.",
              "**Verlenging.** Een abonnement wordt automatisch elke maand of elk jaar verlengd, afhankelijk van de gekozen periode, totdat het wordt opgezegd. Wij sturen een herinnering voordat een jaarabonnement wordt verlengd.",
              "**Opzegging.** U kunt op elk moment opzeggen, en de opzegging gaat in aan het einde van de reeds betaalde periode. Daarna stoppen de agents van de werkruimte, wordt haar computer 7 dagen later gewist, en blijven haar gesprekken en bestanden 90 dagen beschikbaar om te lezen en te downloaden, waarna zij worden verwijderd.",
              "**Geen terugbetalingen.** Elk abonnement brengt vanaf de aankoop bedrijfskosten met zich mee, zoals het gebruik van AI-modellen, servers en de computer van de werkruimte. Daarom zijn aankopen definitief en worden ze niet, geheel noch gedeeltelijk, terugbetaald, ook niet voor het resterende deel van een periode na een opzegging. De enige uitzondering is een herroepingsrecht dat de wet van het land waar u woont u als consument geeft, zoals een consument in Brazilië binnen 7 dagen na de aankoop: u kunt nagaan of het voor u geldt en het uitoefenen op https://billing.agentes.chat/refund.",
              "**Mislukte betalingen.** Indien een betaling mislukt, proberen wij het in de daaropvolgende dagen opnieuw. Mislukt deze dan nog steeds, dan wordt de werkruimte gepauzeerd: haar agents stoppen, en mensen kunnen er nog steeds in lezen en schrijven. Haar computer wordt 7 dagen bewaard en daarna vrijgegeven en gewist. Na betaling wordt de werkruimte hersteld, op een nieuwe computer indien de oude is vrijgegeven.",
              "**Prijswijzigingen.** Wij kunnen de prijzen voor nieuwe klanten op elk moment wijzigen. De prijs van een abonnement dat u al heeft, wijzigt uitsluitend als gevolg van nieuwe belastingen, met ingang van de eerstvolgende verlenging, met een kennisgeving van ten minste 30 dagen.",
              "**Redelijk gebruik.** Sommige functies draaien op AI-diensten die wij zonder extra kosten leveren, zoals het kiezen welke agent antwoordt, het beoordelen van herinneringen en handelingen, en het vinden van waar op een scherm moet worden geklikt. Wij kunnen deze beperken voor een werkruimte waarvan het gebruik ver boven het normale ligt.",
              "**Budgetten.** Budgetten die per werkruimte en per agent zijn ingesteld, stoppen het modelgebruik van agents wanneer zij zijn bereikt. Zij maken deel uit van de Dienst en vormen geen gebrek daarvan. Kosten die een aanbieder in rekening brengt voor uw eigen sleutel of AI-abonnement, zijn een zaak tussen u en die aanbieder.",
            ],
          },
        ],
      },
      {
        id: "ip",
        heading: "11. Intellectuele eigendom en feedback",
        blocks: [
          "Met uitzondering van uw Werkruimte-inhoud behouden wij en onze licentiegevers alle rechten, aanspraken en belangen in de Dienst, met inbegrip van de software, het ontwerp en de naam en merken agentes.chat. Feedback die u ons vrijwillig toestuurt, mag worden gebruikt zonder enige verplichting jegens u.",
        ],
      },
      {
        id: "termination",
        heading: "12. Duur en beëindiging",
        blocks: [
          "U kunt op elk moment stoppen met het gebruik van de Dienst en uw account in de app verwijderen. Het wordt 7 dagen later verwijderd, en u kunt het tot die tijd herstellen. Wij kunnen uw toegang opschorten of beëindigen bij een wezenlijke schending van deze Voorwaarden, waar de wet dit vereist, of met een kennisgeving van 30 dagen indien wij de Dienst stopzetten. Wanneer wij de Dienst beëindigen om andere redenen dan uw schending, stellen wij uw Werkruimte-inhoud gedurende 30 dagen beschikbaar voor export en verwijderen wij deze daarna zoals beschreven in het Privacybeleid. Bepalingen die naar hun aard de beëindiging overleven (waaronder de artikelen 6, 9, 11, 13, 14 en 15), blijven van kracht.",
        ],
      },
      {
        id: "disclaimers",
        heading: "13. Uitsluiting van garanties",
        blocks: [
          'De Dienst, met inbegrip van alles wat agents produceren en doen, wordt geleverd "in de huidige staat" ("as is") en "zoals beschikbaar" ("as available"). Wij garanderen niet dat de Dienst of de agents ononderbroken, foutloos of nauwkeurig zullen zijn of geschikt voor uw doeleinden. Voor zover maximaal toegestaan door de wet sluiten wij alle stilzwijgende garanties uit, met inbegrip van verkoopbaarheid, geschiktheid voor een bepaald doel en het niet inbreuk maken op rechten van derden.',
        ],
      },
      {
        id: "liability",
        heading: "14. Beperking van aansprakelijkheid",
        blocks: [
          "Voor zover maximaal toegestaan door de wet: geen van de partijen is aansprakelijk voor indirecte, incidentele of bijzondere schade, gevolgschade of punitieve schadevergoeding, of voor gederfde winst, omzet of verloren gegevens. In dezelfde mate is onze totale aansprakelijkheid voortvloeiend uit de Dienst beperkt tot de bedragen die u ons hebt betaald in de twaalf maanden voorafgaand aan de gebeurtenis die tot de vordering heeft geleid (of USD 100 indien u niets hebt betaald). Deze beperkingen gelden niet voor uw betalingsverplichtingen, uw schending van artikel 5 of aansprakelijkheid die wettelijk niet kan worden beperkt.",
        ],
      },
      {
        id: "indemnification",
        heading: "15. Vrijwaring",
        blocks: [
          "U zult ons verdedigen tegen en vrijwaren voor vorderingen van derden die voortvloeien uit uw Werkruimte-inhoud, uit wat uw agents hebben gedaan binnen de machtigingen die u hun hebt gegeven, of uit uw schending van artikel 5.",
        ],
      },
      {
        id: "law",
        heading: "16. Toepasselijk recht",
        blocks: [
          "Op deze Voorwaarden, en op elke aankoop die op grond daarvan wordt gedaan, is het recht van de Verenigde Staten en van de staat Delaware van toepassing, met uitsluiting van conflictregels, en de partijen onderwerpen zich, behalve voor klanten in Brazilië, aan de exclusieve bevoegdheid van de staats- en federale rechtbanken in Delaware. Para clientes no Brasil, fica eleito o foro da Comarca da Capital do Estado de São Paulo, com renúncia a qualquer outro.",
        ],
      },
      {
        id: "changes",
        heading: "17. Wijzigingen van deze Voorwaarden",
        blocks: [
          "Wij kunnen deze Voorwaarden bijwerken. Voortgezet gebruik na het bijwerken van de Voorwaarden geldt als aanvaarding. De actuele versie staat altijd op deze pagina. Indien een vertaling afwijkt van de Engelse versie, prevaleert de Engelse versie, behalve waar de wet anders voorschrijft.",
        ],
      },
      {
        id: "contact",
        heading: "18. Contact",
        blocks: [
          "AGENTESCHAT, LLC, handelend onder de naam agentes.chat. Kennisgevingen: 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · legal@agentes.chat · Hulp bij de Dienst: support@agentes.chat · Al het overige: hello@agentes.chat",
        ],
      },
    ],
  },
  privacy: {
    title: "Privacybeleid",
    summary: "Wat wij verzamelen, wat agents waarheen sturen, wie uw werkruimte kan zien en welke rechten u hebt.",
    courtesy:
      "Dit is een vertaling die uitsluitend ter informatie wordt verstrekt. Indien deze afwijkt van de Engelse versie, prevaleert de Engelse versie.",
    updated: "2026-12-26",
    sections: [
      {
        id: "overview",
        heading: "1. Overzicht",
        blocks: [
          'AGENTESCHAT, LLC, een limited liability company naar het recht van Delaware die handelt onder de naam agentes.chat ("agentes.chat", "wij"), exploiteert agentes.chat: een werkruimte waarin mensen en AI-agents samenwerken, beschikbaar via het web, als Mac-app en als telefoonapp (de "Dienst"). Dit beleid onderscheidt drie rollen:',
          {
            list: [
              "Voor **accountgegevens**, de informatie die personen ons verstrekken om een account aan te maken en te gebruiken, zijn wij de verwerkingsverantwoordelijke.",
              "Voor **Werkruimte-inhoud**, alles wat de personen en agents van een werkruimte daarin invoeren of daarin produceren, zijn wij een verwerker die handelt volgens de instructies van de werkruimte. De werkruimte is de verwerkingsverantwoordelijke, dat wil zeggen de persoon of entiteit die de werkruimte heeft aangemaakt of namens wie deze is aangemaakt.",
              "Voor de weinige gevallen in artikel 6 waarin wij voor onszelf handelen (vertrouwen en veiligheid, de beveiliging van de Dienst en wat de wet van ons vereist), zijn wij de verwerkingsverantwoordelijke voor de persoonsgegevens in de Werkruimte-inhoud die wij daarvoor lezen.",
            ],
          },
        ],
      },
      {
        id: "data-we-collect",
        heading: "2. Gegevens die wij als verwerkingsverantwoordelijke verzamelen",
        blocks: [
          {
            list: [
              "**Accountgegevens:** naam, e-mailadres, wachtwoordhash, profielfoto, taal en tijdzone. Indien u zich aanmeldt met Google, Apple of GitHub, ontvangen wij van die aanbieder uw naam, e-mailadres en de accountidentificatie, nooit het wachtwoord.",
              "**Werkruimtegegevens:** de naam, leden, rollen en uitnodigingen van de werkruimte.",
              "**Ondersteuningsverzoeken:** wat u ons stuurt wanneer u om hulp vraagt: uw woorden, datgene wat u hebt gemeld en wat daarin staat, het scherm waarop u zich bevond, en eventuele afbeeldingen of video die u bijvoegt.",
              "**Factuurgegevens:** voor een werkruimte met een agentes.chat-abonnement de naam, het e-mailadres, het factuuradres en het fiscaal identificatienummer van de persoon die betaalt, het abonnement en de bijbehorende facturen en betalingen. Betalingen worden verwerkt door Stripe, dat de kaartgegevens verwerkt: deze bereiken ons nooit.",
              "**Gebruiks- en loggegevens:** IP-adressen, browser en apparaat, aanmeldsessies, beveiligingsgebeurtenissen, API-verzoeken en de registratie van elke modelaanroep (model, tokens en kosten, met de werkruimte en de agent waartoe deze behoort), die wij bewaren om budgetten te handhaven en het gebruik te tonen. Wanneer er iets misgaat, registreren wij de fout, zonder berichtinhoud, om deze te verhelpen. Wij bewaren ook een registratie van elke keer dat ons team of een AI-assistent die voor ons team werkt Werkruimte-inhoud heeft gelezen met de tools of de console die artikel 6 beschrijft: wie of wat heeft gelezen, welk item, wanneer en waarom, nooit de inhoud zelf.",
              "**Apparaten:** voor de telefoonapp het pushmeldingstoken van elk apparaat waarop u zich aanmeldt. Voor gekoppelde computers en de Mac-app de naam, het besturingssysteem en de appversie van de computer.",
              "**Wachtlijst:** het e-mailadres en de taal die u ons op agentes.chat opgeeft, en of u het adres hebt bevestigd.",
              "**Websiteanalyse:** op de openbare website agentes.chat de bekeken pagina's en hoe lang, het aantal klikken en hoe ver u scrolt, de website of campagne waarlangs u bent gekomen, de browser, het apparaat, het systeem en de schermgrootte ervan, en een bij benadering bepaalde locatie afgeleid van het IP-adres, verzameld met Himetrica.",
              "**App-analyse:** in de web-, Mac- en telefoonapp de bekeken schermen en hoe lang, het aantal klikken, de website of campagne waarlangs u bent gekomen, de browser, het apparaat, het systeem en de schermgrootte ervan, de appversie, een bij benadering bepaalde locatie afgeleid van het IP-adres, en stappen zoals het aanmaken van een agent, het koppelen van een dienst (en welke), het uitnodigen van iemand of het starten van een abonnement. Zodra u zich aanmeldt, worden deze gegevens vastgelegd met de identificatiecode, het e-mailadres en de taal van uw account en de identificatiecode van de werkruimte, en verzameld met Himetrica. Wat naar Himetrica gaat, bevat nooit berichten, bestanden of iets anders dat mensen of agents schrijven. Een zelfgehoste server verstuurt geen app-analyse, tenzij de beheerder ervan dit instelt.",
              "**Sessieopnamen:** in de web- en Mac-app legt Microsoft Clarity, zolang app-analyse aanstaat, vast hoe u de app gebruikt: de pagina's die u opent, uw klikken en scrollbewegingen, uw browser en apparaat, en sommige namen, titels en links op het scherm. De rest van de tekst en wat u typt, zijn verborgen.",
              "**WhatsApp:** wanneer u ons WhatsApp-nummer een bericht stuurt, waarop de assistent antwoordt die in elke werkruimte is ingebouwd, ontvangen wij van WhatsApp uw telefoonnummer, uw WhatsApp-profielnaam, de id die Meta u voor ons nummer geeft, een code die verandert wanneer uw WhatsApp opnieuw wordt geïnstalleerd of naar een andere telefoon gaat, en uw berichten. Of u uw agentes.chat-account koppelt, kiest u zelf. U koppelt het in de app, of door in WhatsApp uw e-mailadres te typen: een bestaand account bevestigt de koppeling dan in de app, en een nieuw account wordt aangemaakt met een code die wij u per e-mail sturen. Zolang u niet hebt gekoppeld, bereikt niets wat u schrijft een werkruimte. Na het koppelen wordt wat u schrijft namens u geplaatst in uw directe berichten met de assistent, in de werkruimte waarvoor die antwoordt, en de antwoorden komen bij u terug op WhatsApp. Ontkoppelen maakt hier een einde aan: in de **Instellingen** van de app, of door ontkoppelen te sturen. Ook een nieuwe code van WhatsApp beëindigt de koppeling, om uw account te beschermen. Als u stop stuurt, stuurt de assistent u niet meer als eerste een bericht.",
            ],
          },
        ],
      },
      {
        id: "how-we-use",
        heading: "3. Hoe wij accountgegevens gebruiken",
        blocks: [
          "Om de Dienst te leveren en te beveiligen (met inbegrip van het opsporen en stoppen van misbruik), abonnementen te factureren, budgetten en limieten toe te passen, op ondersteuningsverzoeken te reageren, aan wettelijke verplichtingen te voldoen en dienstberichten te versturen, zoals e-mailbevestigingen, uitnodigingen, wachtwoordherstel, goedkeuringsverzoeken en meldingen die u hebt ingeschakeld. Wij e-mailen de wachtlijst uitsluitend om het adres te bevestigen en om u uit te nodigen.",
          "Om ondersteuningsverzoeken te beantwoorden en om storingen en vermoedelijk misbruik te onderzoeken, gebruiken wij AI-assistenten die voor ons team werken. Zij gebruiken de AI-modellen Claude en Gemini, waarvan de makers wat de assistenten hun sturen onder hun eigen voorwaarden verwerken. Zij lezen account- en gebruiksregistraties: identificaties, statussen en tijdstippen, de tekst van fouten die onze systemen hebben geregistreerd (met gemaskeerde inloggegevens en adressen), en een naam waar een zaak die nodig heeft. Zij kunnen een dergelijke fout op het web opzoeken. Een persoon in ons team kan een zaak ook onderzoeken met een AI-tool die deze persoon zelf gebruikt en die Claude-modellen gebruikt: die tool ontvangt wat de persoon leest, en dat kan het e-mailadres van een persoon omvatten.",
          "Wanneer een werkruimte wordt aangemaakt, controleren wij de inschrijving ervan op misbruik: het domein van het e-mailadres gaat naar het register (registry) van dat domein, het netwerk van de eerste aanmelding (nooit het adres) naar Team Cymru, en de naam van de werkruimte naar TypeSafe. Op de inschrijf- en aanmeldpagina's leest een botcontrole die door onze netwerkaanbieder wordt uitgevoerd signalen uit uw browser.",
          "**Verwijzingen:** als u een werkruimte aanmaakt via de affiliatelink of -code van iemand anders, ziet die persoon de werkruimte alleen als een code met een datum. Neemt de werkruimte een abonnement, dan ziet die persoon ook het abonnement, de status ervan, wat elk van de betalingen die persoon oplevert en, gedurende de 12 maanden waarin die persoon commissie over de betalingen ontvangt, het e-mailadres van wie betaalt, gedeeltelijk verborgen (zoals r•••••@g•••.com). Die persoon ziet nooit een naam, de naam van de werkruimte of een volledig e-mailadres. Affiliates zien ook totalen van de bezoeken via hun link: hoeveel, en van welke sites en uit welke landen. Om het pictogram van elke site te tonen, sturen we de naam van de site naar de faviconservice van Google, nooit wie de site bezocht.",
          "**Analyse:** wij gebruiken website- en app-analyse om te zien hoe mensen agentes.chat vinden en gebruiken en om het te verbeteren. Zolang app-analyse aanstaat, worden bij het aanmelden uw eerdere en latere bezoeken aan de website in dezelfde browser aan uw account gekoppeld. Himetrica verwerkt deze gegevens, waaronder uw IP-adres, voor ons en mag ze niet voor eigen doeleinden gebruiken. Microsoft Clarity werkt onder de eigen voorwaarden van Microsoft, en Microsoft kan wat het ontvangt ook voor eigen doeleinden gebruiken, waaronder advertenties: https://privacy.microsoft.com/privacystatement. Wij baseren ons op ons gerechtvaardigd belang bij het verbeteren van de Dienst (artikel 6, lid 1, onder f), van de AVG en artikel 7(IX) van de LGPD). Waar de openbare website u eerst om toestemming vraagt (artikel 14), baseren wij ons voor de analyse ervan in plaats daarvan op uw toestemming (artikel 6, lid 1, onder a), van de AVG). In de Europese Economische Ruimte, het Verenigd Koninkrijk en Zwitserland is app-analyse in plaats daarvan gebaseerd op uw toestemming (artikel 6, lid 1, onder a), van de AVG). Daar, en waar wij niet kunnen zien in welk land u bent, blijft app-analyse uit totdat u deze toestaat. Elders staat app-analyse standaard aan. U kunt deze op elk moment aan- of uitzetten, tijdens de eerste configuratie of onder **Instellingen** › **Je account** (op de telefoon: **Jij** › **Bewerken**), en uw keuze geldt voor uw account op al uw apparaten.",
          "**Terugbetalingsverzoeken:** als u de terugbetalingspagina (https://billing.agentes.chat/refund) gebruikt, gebruiken we uw e-mailadres, een code die we ernaar sturen en de gegevens van uw aankopen die Stripe bewaart (data, bedragen, het land op de factuur en een eventueel btw-nummer) om te beslissen of de wet u recht geeft op een terugbetaling en om die uit te voeren. De code en de sessie bewaren we een dag, de terugbetaling als financieel stuk.",
          "Wij verkopen geen persoonsgegevens en gebruiken Werkruimte-inhoud niet om machinelearningmodellen te trainen.",
        ],
      },
      {
        id: "workspace-content",
        heading: "4. Werkruimte-inhoud, verwerkt namens werkruimten",
        blocks: [
          "Werkruimte-inhoud omvat berichten in kanalen, threads en directe berichten, bestanden in de Drive en wikipagina's. Daarnaast omvat deze taken, routines, agenda-items en goedkeuringen, de instructies, instellingen en het geheugen van agents, wat agents schrijven en doen, en de gegevens die agents lezen via de connectoren, databases en computers die de werkruimte koppelt. Wij verwerken deze uitsluitend om de werkruimte en haar agents te laten functioneren zoals de werkruimte die configureert, om deze te tonen aan de leden van de werkruimte, om de meldingen te versturen waarom zij vragen, om ondersteuning te verlenen, om de Dienst werkend en veilig te houden, en in de gevallen van artikel 6 waarin wij voor onszelf handelen.",
          "Werkruimte-inhoud behoort toe aan de werkruimte: leden zien wat de kanalen en machtigingen van de werkruimte toestaan, en de eigenaren en beheerders ervan beheren deze. Eigenaren en beheerders van de werkruimte kunnen elk kanaal, elke taak en elke wikipagina zien, ook als die privé zijn. Directe berichten van andere mensen kunnen ze niet lezen. Berichten die u hebt geplaatst, blijven in de werkruimte nadat u deze verlaat of uw account verwijdert, tenzij de werkruimte ze verwijdert.",
        ],
      },
      {
        id: "agents",
        heading: "5. Hoe agents Werkruimte-inhoud verwerken",
        blocks: [
          "Agents zijn AI-modellen die binnen de werkruimte lezen en handelen. Werkruimte-inhoud verlaat onze servers in de volgende gevallen. De bedrijven die deze voor ons verwerken, staan vermeld in artikel 9.",
          {
            list: [
              "**Tussen apparaten en onze servers.** Alles wat tussen onze servers en de browsers, apps en computers die daarmee verbinding maken wordt verzonden, Werkruimte-inhoud inbegrepen, gaat via onze netwerkaanbieder, die de Dienst tegen aanvallen beschermt. Daartoe ontsleutelt de netwerkaanbieder dit verkeer in zijn datacenter dat het dichtst bij elk apparaat ligt, en verwerkt hij dit namens ons.",
              "**Antwoorden.** Wanneer een agent werkt, stuurt hij de context die hij nodig heeft (de context van de werkruimte, de instructies van de agent, het gesprek, relevant geheugen en de resultaten van zijn tools) naar de modelaanbieder die voor die agent is gekozen. Met een API-sleutel die de werkruimte heeft toegevoegd, wordt de aanroep gedaan onder het eigen account van de werkruimte en haar eigen overeenkomst met die aanbieder. Sommige aanbieders sturen de aanroep door naar het bedrijf dat het model maakt of host, dat hem dan ook verwerkt onder de voorwaarden van die aanbieder. Met een AI-abonnement, zoals Claude of ChatGPT, dat aan een agent is gekoppeld, werkt de agent onder het account van de persoon die het abonnement heeft gekoppeld en onder de voorwaarden van de aanbieder.",
              "**Bepalen wie antwoordt.** Een routeringsmodel leest een nieuw bericht, de namen en rollen van de agents van de werkruimte en het recente gesprek om te bepalen welke agent, indien van toepassing, moet antwoorden. Het draait bij TypeSafe of, als terugvaloptie, bij de modelaanbieder van de werkruimte. Routering verleent een agent nooit enige machtiging.",
              "**Geheugen.** Agents bewaren geheugen uit gesprekken (samenvattingen, feiten en lessen) zodat zij in de loop van de tijd beter worden. Sommige oordelen over het geheugen (of iets het bewaren waard is, of strijdig is met wat een agent al weet) worden door TypeSafe gemaakt. Het geheugen kan op de pagina van de agent worden bekeken en verwijderd, en wordt samen met de werkruimte verwijderd.",
              "**Zoeken.** Om verwante berichten en documenten te vinden, kan tekst door DeepInfra, Inc. worden omgezet in vectoren (embeddings).",
              "**Connectoren.** Wanneer de werkruimte een dienst koppelt (zoals GitHub, Google, Linear, Sentry, een e-mailinbox of een MCP-server), slaan wij de toegangstokens daarvan versleuteld op en lezen of schrijven wij in die dienst uitsluitend binnen de bereiken (scopes) die de werkruimte aan elke agent heeft gegeven. De gekoppelde dienst verwerkt die gegevens onder zijn eigen voorwaarden. Koppelingen met Gmail- en Outlook-inboxen, en met Google Drive, Google Calendar, Google Sheets, Google Docs, Slack, Microsoft Teams, OneDrive, HubSpot, Salesforce, Zendesk, Asana, Figma, Intercom, Dropbox, Square, Instagram, Facebook, LinkedIn, YouTube, Pinterest, Reddit en WhatsApp, lopen via Composio, dat verwerkt wat agents daar lezen en schrijven.",
              "**Eigen e-mail van agents.** Op agentes.chat Cloud kan een agent een eigen e-mailadres hebben, dat vanaf het begin aanstaat. Iedereen kan ernaar schrijven, tenzij de werkruimte het uitzet of beperkt wie dat mag. E-mail van anderen kan nog steeds binnenkomen en worden bewaard, maar de agent beantwoordt die niet. De werkruimte kan ook een eigen domein gebruiken. De e-mails die een agent ontvangt en verstuurt, zijn Werkruimte-inhoud. MillionSend ontvangt, bewaart en verstuurt ze voor ons en controleert ze, deels met AI-modellen, op spam, virussen, phishing en pogingen om de agent te misleiden.",
              "**Databases.** Databaseverbindingen zijn alleen-lezen. Inloggegevens worden versleuteld opgeslagen en elke query wordt gecontroleerd voordat deze wordt uitgevoerd.",
              "**Gekoppelde computers.** Wanneer iemand een computer koppelt, kunnen agents daar opdrachten uitvoeren en een browser gebruiken, binnen de mappen en machtigingen die op die computer zijn ingesteld. De live weergave van de browser van een agent gaat via onze netwerkaanbieder en via het geheugen van onze servers, en wordt niet opgenomen. Een samenvatting van de stappen die de agent heeft gezet (zoals bezochte adressen en handelingen) wordt bij zijn werk bewaard, zodat het team kan zien wat hij heeft gedaan.",
              "**De computer van de werkruimte.** Op agentes.chat Cloud werken de agents van een werkruimte op een computer die wij voor die werkruimte beheren, op onze servers of die van een hostingaanbieder, in de Europese Unie of de Verenigde Staten. Wij meten per dag hoeveel gegevens de browser, de AI-tools en andere programma's van elke agent daar verzenden en ontvangen. Het verkeer van de browsers en programma's van agents daar gaat naar buiten via adressen die wij huren van een proxyaanbieder, die het transporteert. De computer wordt gewist nadat het agentes.chat-abonnement van de werkruimte is beëindigd, zoals beschreven in de Gebruiksvoorwaarden.",
              "**Ondersteuning, storingen en veiligheid.** Wanneer wij een ondersteuningsverzoek, een storing of vermoedelijk misbruik onderzoeken (artikel 6), kan een AI-assistent die voor ons team werkt het betreffende item lezen. Dat item wordt dan verzonden naar de modelaanbieder van de assistent, Google of de maker van Claude, die het verwerkt in de Verenigde Staten, en in andere landen wanneer hij een verzoek daarheen routeert, onder zijn eigen voorwaarden. Wanneer een persoon in ons team het item leest met een AI-tool die deze persoon zelf gebruikt, gaat het via die tool naar de maker van Claude.",
              "**Opslag, e-mail en meldingen.** Geüploade bestanden en back-ups worden bewaard bij onze opslagaanbieders. E-mails en telefoonmeldingen die een bericht citeren, gaan via onze e-mailaanbieder en via Apple en Google. Een ondersteuningsverzoek dat u ons stuurt, met wat u bijvoegt, bereikt ons team per e-mail.",
              "**Misbruikcontroles.** Een geautomatiseerde beoordelaar die bij TypeSafe draait, leest een steekproef van wat agents hebben gedaan. Wij bewaren alleen het oordeel ervan.",
              "**Andere AI-diensten die wij leveren.** TypeSafe beoordeelt ook of een handeling van een agent op een persoon moet wachten, kiest een model of tools voor een taak, en leest de tekst of het beeld van een scherm om te vinden waarop moet worden geklikt wanneer een agent een computer gebruikt.",
              "**Spraakberichten en gesprekken.** Een spraakbericht wordt op onze eigen servers omgezet in tekst of, wanneer die het niet kunnen, door DeepInfra, Inc. In een audio- of videogesprek met een agent zet onze aanbieder van spraakverwerking, of onze eigen software op de servers van onze netwerkaanbieder, wat mensen zeggen om in tekst en de antwoorden van de agent in spraak. De netwerkaanbieder brengt ook het geluid en beeld van een gesprek over en maakt de opname ervan wanneer iemand het opneemt. De tekst van een gesprek en de opname ervan zijn Werkruimte-inhoud.",
              "**Zoeken op het web.** Wanneer een agent op het web zoekt, gaan de woorden waarnaar hij zoekt naar een zoekmachine: DuckDuckGo vanaf onze servers, of de zoekmachine die de agent in zijn eigen browser opent. Wanneer hij een pagina opent, ziet de website het adres waar hij om vroeg, zoals dat van elke bezoeker.",
              "**Websitepictogrammen.** Om het pictogram van een website te tonen, vragen onze servers die website erom met alleen haar hoofddomein (example.com voor docs.example.com), hooguit ongeveer één keer per dag. Wanneer het eigen pictogram van een algemeen bekende website niet kan worden opgehaald, vragen ze het in plaats daarvan aan de pictogramdienst van DuckDuckGo, met alleen dat domein, en sturen ze die dienst nooit de naam van een andere website. Geen van beide verzoeken bevat iets waarmee u of uw werkruimte kan worden geïdentificeerd.",
              "**GIF's.** Wanneer een agent of een persoon naar een GIF zoekt, gaan de zoekwoorden naar de GIF-aanbieder, GIPHY.",
              "**WhatsApp.** Berichten tussen een persoon en de assistent op WhatsApp, met de antwoorden, bestanden en goedkeuringen die de assistent u vraagt, gaan via het WhatsApp Business Platform van Meta, beheerd door Meta Platforms, Inc. of Meta Platforms Ireland Limited, dat ze voor ons overbrengt. Voor uw gebruik van WhatsApp zelf gelden de eigen voorwaarden en het eigen privacybeleid van WhatsApp.",
              "**Andere diensten.** Sommige functies gebruiken externe diensten, die alleen krijgen wat zij nodig hebben en onder hun eigen voorwaarden werken: X, wanneer u de assistent daar vermeldt, Google Meet of Microsoft Teams, wanneer iemand de assistent naar een vergadering stuurt, en diensten die CAPTCHA's oplossen voor de browsers van agents, die het adres van de pagina en de gegevens van de CAPTCHA krijgen.",
            ],
          },
          "**Als u niet bij de werkruimte hoort en met een van haar agents e-mailt:** aan het adres en de handtekening van de agent ziet u bij welke werkruimte hij hoort. Voor die werkruimte verwerken wij uw naam, uw adres, wat u schrijft en de bestanden die u stuurt. Die werkruimte is verantwoordelijk voor wat haar agents daarmee doen. Wilt u die gegevens inzien, corrigeren of laten verwijderen, vraag het dan aan de werkruimte of schrijf naar privacy@agentes.chat, en wij geven uw verzoek door.",
          "Handelingen die moeilijk ongedaan te maken zijn (zoals het samenvoegen van code, het uitrollen of het verzenden namens iemand), wachten alleen op de goedkeuring van een persoon als de werkruimte die agent heeft ingesteld om die te vragen. Wanneer iemand van buiten naar het eigen adres van een agent schrijft, kan de agent zelfstandig antwoorden, en zijn antwoord kan zijn instructies en de beschrijving van de werkruimte gebruiken. Als hij voor dat antwoord iets binnen de werkruimte heeft opgezocht, leest een persoon uit de werkruimte het hele antwoord voordat het wordt verstuurd. Tekst die van buiten de werkruimte afkomstig is (webpagina's, e-mails, bestanden), wordt als onbetrouwbaar gemarkeerd voordat een agent deze leest.",
        ],
      },
      {
        id: "staff-access",
        heading: "6. Wanneer medewerkers van agentes.chat Werkruimte-inhoud kunnen zien",
        blocks: [
          "Wij kijken niet zomaar rond in werkruimten. Buiten het laten functioneren van uw werkruimte dat de artikelen 4 en 5 beschrijven, lezen ons team en de AI-assistenten die voor ons team werken Werkruimte-inhoud uitsluitend:",
          {
            list: [
              "**Op uw verzoek,** om te helpen bij een ondersteuningsverzoek dat een lid van uw werkruimte ons heeft gestuurd: vanuit de app, vanaf het e-mailadres van diens account, of op een andere manier zodra wij hebben bevestigd dat het van dat lid afkomstig is. Wij lezen waar het verzoek over gaat en niet meer dan het lid dat het verzoek deed kan zien. Wanneer onze AI-assistent antwoordt, antwoordt deze uitsluitend op het adres van het account van dat lid. Hiervoor wordt een direct bericht alleen gelezen wanneer iemand in dat gesprek het verzoek deed.",
              "**Om een storing te verhelpen,** wanneer iets in de Dienst is mislukt of is vastgelopen, zoals het werk van een agent dat in een fout is geëindigd of niet meer vooruitging. Wij lezen waar die mislukking over gaat, en nooit een direct bericht.",
              "**Ten behoeve van vertrouwen en veiligheid,** om vermoedelijk misbruik, fraude, onrechtmatige inhoud of een bedreiging van de beveiliging van de Dienst of van andere personen op te sporen en te onderzoeken, of om onze Gebruiksvoorwaarden te handhaven. Wij kunnen dit doen zonder het de werkruimte op dat moment te vertellen. Indien wij een werkruimte of een account beperken, zeggen wij waarom en hoe dit kan worden betwist, tenzij een bevel van een autoriteit ons verbiedt dat te zeggen. Hiervoor lezen wij in een direct gesprek alleen wat tegen een agent of door een agent is gezegd, nooit berichten tussen mensen, tenzij iemand in dat gesprek ze heeft gemeld of de wet dit vereist.",
              "**Wanneer de wet dit vereist.**",
            ],
          },
          "Op uw verzoek en om een storing te verhelpen handelen wij volgens de instructies van de werkruimte. Ten behoeve van vertrouwen en veiligheid baseren wij ons op ons gerechtvaardigd belang bij het veilig houden van de Dienst en van andere personen (artikel 6, lid 1, onder f), van de AVG en artikel 7(IX) van de LGPD) en, waar de wet dit vereist, op die wettelijke verplichting. U kunt bezwaar maken zoals de artikelen 11 en 12 beschrijven.",
          "Ons team en de AI-assistenten die voor het team werken, lezen met tools die één item per keer geven. Elke leesactie met die tools vindt plaats om een van deze redenen en wordt geregistreerd voordat zij plaatsvindt: wie of wat heeft gelezen, welk item, wanneer en waarom. De mensen die agentes.chat leiden, ontvangen die registraties elke ochtend. Een leesactie van wat uw werkruimte heeft geschreven, uitgevoerd met die tools op uw verzoek of om een storing te verhelpen, verschijnt ook in het auditlog van uw werkruimte: het item, welke van deze redenen het was, en, bij een verzoek, wiens verzoek (bij een direct bericht alleen dat er een leesactie heeft plaatsgevonden en op wiens verzoek). Een leesactie die daarmee ten behoeve van vertrouwen en veiligheid is uitgevoerd, wordt daar vermeld wanneer het onderzoek eindigt, en uiterlijk zeven dagen na de leesactie, tenzij de wet ons verbiedt dat te zeggen. Wanneer die tools een naam geven of de tekst van een fout uit de account- en gebruiksregistraties die artikel 3 beschrijft, wordt die leesactie uitsluitend aan onze kant geregistreerd. Een persoon in ons team kan ook, in onze operatorconsole en om een geregistreerde reden, openen wat onze misbruikcontroles in een werkruimte hebben beoordeeld. Die leesactie wordt aan onze kant geregistreerd.",
          "De personen die onze infrastructuur beheren, en de tools waarmee zij die beheren, hebben toegang tot de servers en databases waarin Werkruimte-inhoud is opgeslagen. Zij gebruiken die toegang uitsluitend om de Dienst draaiende te houden, zoals het terugzetten van back-ups, of om aan een wettelijke verplichting te voldoen. Geen van deze wegen wordt gebruikt voor het opstellen van profielen, voor advertenties of voor trainingsgegevens.",
        ],
      },
      {
        id: "retention",
        heading: "7. Bewaring",
        blocks: [
          {
            list: [
              "**Accountgegevens:** gedurende het bestaan van het account. Wanneer u uw account in de app verwijdert, wordt het onmiddellijk overal uitgelogd en 7 dagen later verwijderd, tenzij u het daarvoor herstelt, en verdwijnt het daarna binnen 30 dagen uit onze back-ups, met uitzondering van gegevens die wij wettelijk moeten bewaren. Elke werkruimte waarvan u het enige lid was, wordt tegelijkertijd gesloten, en de inhoud daarvan wordt 7 dagen later verwijderd zoals hierna beschreven. De werkruimten waarvan u lid was, behouden uw naam en e-mailadres in hun auditlogs zolang elk daarvan bestaat.",
              "**Werkruimte-inhoud:** gedurende het bestaan van de werkruimte, behalve de e-mail van agents (hieronder), en eerder wanneer de werkruimte specifieke inhoud verwijdert. Wanneer het agentes.chat-abonnement van een werkruimte eindigt, blijft de inhoud ervan 90 dagen beschikbaar en wordt deze daarna verwijderd. Wanneer een eigenaar een werkruimte verwijdert, wordt deze onmiddellijk voor iedereen gesloten en wordt de inhoud 7 dagen later verwijderd, tenzij een eigenaar de werkruimte vóór die tijd herstelt, en verdwijnt deze binnen 30 dagen daarna uit onze back-ups, met uitzondering van inhoud die wij wettelijk of als registratie van misbruik (hieronder) moeten bewaren, en met uitzondering van de fragmenten die wij voor ondersteuning of een onderzoek lezen, waarvoor hun eigen regel hieronder geldt.",
              "**E-mail van agents:** elk gesprek wordt 180 dagen na het laatste bericht verwijderd, of samen met de agent of de werkruimte als dat eerder is. Kopieën in onze back-ups en bij MillionSend kunnen tot 30 dagen langer blijven bestaan. De vastlegging van het werk van de agent eraan, wat personen of agents daaruit hebben overgenomen in de rest van de werkruimte en het adres van een afzender die iemand als spam heeft gemarkeerd, blijven bij de overige Werkruimte-inhoud.",
              "**Logs:** verzoek- en beveiligingslogs gedurende maximaal 90 dagen. Registraties van modelgebruik (tokens en kosten) gedurende het bestaan van de werkruimte, omdat budgetten en gebruiksrapporten daarvan afhankelijk zijn.",
              "**Analyse:** zo lang als wij de gegevens nodig hebben om de Dienst te begrijpen en te verbeteren. Wanneer uw account definitief wordt verwijderd, laten wij Himetrica uw e-mailadres en de identificatie van uw account uit uw app-analysegegevens verwijderen. De bezoeken en gebeurtenissen blijven zonder die gegevens bewaard. U kunt ook op elk moment naar privacy@agentes.chat schrijven en wij verwijderen of anonimiseren ze.",
              "**Ondersteuningsverzoeken:** wat u ons hebt gestuurd toen u om hulp vroeg, gedurende 90 dagen. De e-mail waarin het is binnengekomen, blijft 90 dagen in de mailbox van ons team. Afbeeldingen en video gedurende 30 dagen (de kopie in die e-mail niet meegerekend).",
              "**Ondersteuning en onderzoeken:** wat wij lezen om een ondersteuningsverzoek te beantwoorden of om een storing of vermoedelijk misbruik te onderzoeken, en elke kopie daarvan in onze werkthread, gedurende maximaal 90 dagen nadat wij het hebben gelezen, ook als de werkruimte het eerder verwijdert, tenzij het een registratie van misbruik is (hieronder). Onze conclusie over een zaak, die niets van de inhoud bevat, blijft bij de registratie van de zaak. Onze registratie van elke leesactie met de tools die artikel 6 beschrijft (wie, wanneer, welk item en waarom, nooit de inhoud) gedurende één jaar.",
              "**Factuurgegevens:** zolang u voor een werkruimte betaalt, en daarna zolang de fiscale en boekhoudkundige wetgeving dat vereist.",
              "**Wachtlijst:** totdat u wordt uitgenodigd en gedurende 12 maanden daarna, of totdat u ons vraagt u te verwijderen.",
              "**WhatsApp:** onze WhatsApp-dienst verwijdert de tekst van elk bericht dat u stuurt zodra het is afgehandeld, en de rest van zijn registratie van dat bericht na 8 dagen. Uw laatste reactie op elk bericht van de assistent wordt tot 400 dagen bewaard, zonder de rest, zodat een nieuwe haar kan vervangen. Een bericht dat een teamgenoot de assistent aan u liet doorgeven, wacht daar tot 7 dagen wanneer WhatsApp eerst een tik van u nodig heeft. Wat u na het koppelen hebt gestuurd, blijft in de werkruimte als Werkruimte-inhoud. Van elk bericht dat wij u sturen, bewaren wij voor de facturering wanneer het ging, of het aankwam en wat het kostte, nooit de tekst. De registratie van uw nummer (het nummer en het land ervan, uw profielnaam, de id van Meta, uw taal en of u stop hebt gestuurd) blijft bewaard, of u nu koppelt of niet, ook nadat u ontkoppelt of uw account verwijdert, totdat u ons via privacy@agentes.chat vraagt die te verwijderen.",
              "**Accounts die wij wegens misbruik opschorten of sluiten:** wij kunnen de gegevens van het account en van het misbruik langer dan deze termijnen bewaren, ook nadat om verwijdering is verzocht, zolang dat nodig is voor de vaststelling, uitoefening of verdediging van rechtsvorderingen, om aan wettelijke verplichtingen te voldoen en om te voorkomen dat dezelfde personen de Dienst opnieuw misbruiken, op grond van artikel 17, lid 3, onder b) en e), en artikel 6, lid 1, onder f), van de AVG en de artikelen 7(VI), 7(IX) en 16(I) van de LGPD.",
            ],
          },
        ],
      },
      {
        id: "security",
        heading: "8. Beveiliging",
        blocks: [
          "Gegevens worden versleuteld tijdens de overdracht (TLS). Sleutels van modelaanbieders, tokens van connectoren en inloggegevens van databases worden versleuteld met envelopversleuteling per werkruimte en worden nooit teruggestuurd naar de browser of de apps. De computers van werkruimten op servers die wij zelf beheren, en de back-ups van hun bestanden, zijn in rust versleuteld. De toegang tot productiesystemen is beperkt en wordt gelogd. Indien wij kennis krijgen van een inbreuk in verband met persoonsgegevens, stellen wij de betrokken werkruimten daarvan zonder onredelijke vertraging en binnen de termijnen die de AVG en de LGPD voorschrijven in kennis.",
        ],
      },
      {
        id: "transfers",
        heading: "9. Internationale doorgiften",
        blocks: [
          "Onze applicatie en de bijbehorende database draaien in de Verenigde Staten, en de in dit beleid genoemde aanbieders verwerken gegevens in de Verenigde Staten, behalve de modelaanbieders en gekoppelde diensten die een werkruimte kiest, en de bedrijven waarnaar zij aanroepen doorsturen, die gegevens in andere landen kunnen verwerken onder hun eigen voorwaarden, en behalve DuckDuckGo, GIPHY, DeepInfra, Inc., Meta, Team Cymru, het register van het domein van een e-mailadres, onze proxyaanbieder, onze aanbieder van spraakverwerking, de pushdienst van de maker van uw browser en onze opslagaanbieders, waarvan wij de locatie niet vermelden. De modelaanbieder van onze AI-assistenten (artikel 5) verwerkt gegevens in de Verenigde Staten, en in andere landen wanneer deze een verzoek daarheen routeert. De computers van de werkruimten draaien in de Verenigde Staten en de Europese Unie. Onze netwerkaanbieder verwerkt verkeer in zijn datacenter dat het dichtst bij elk apparaat ligt, in de Verenigde Staten of elders. Himetrica is een Braziliaanse dienst die gegevens voornamelijk in de Verenigde Staten verwerkt. TypeSafe verwerkt gegevens in de Verenigde Staten en in andere regio's waar het actief is. Wanneer een aanbieder gegevens buiten de Verenigde Staten verwerkt, gelden de hieronder beschreven waarborgen.",
          "**Subverwerkers.** Deze bedrijven verwerken Werkruimte-inhoud voor ons:",
          {
            list: [
              "**Onze netwerkaanbieder:** netwerk, bescherming tegen aanvallen, en het geluid, het beeld en de opnamen van gesprekken. Locatie: de Verenigde Staten en zijn datacenter dat het dichtst bij elk apparaat ligt.",
              "**Onze hostingaanbieders:** hosting van de applicatie en de bijbehorende database, en van de computers van werkruimten. Locatie: Verenigde Staten voor de applicatie en de bijbehorende database, de Verenigde Staten en de Europese Unie voor de computers van werkruimten.",
              "**Onze proxyaanbieder:** transporteert het internetverkeer van de browsers en programma's van agents op de computers van werkruimten.",
              "**Onze aanbieders van bestandsopslag en back-upopslag:** opslag van geüploade bestanden en van back-ups van de database, en versleutelde back-ups van de computers van werkruimten.",
              "**MillionSend, een dienst van CODARI GLOBAL, LLC:** het bezorgen en ontvangen van e-mail, de eigen e-mail van agents en de mailboxen van ons team, waar ondersteuningsverzoeken binnenkomen. Locatie: Verenigde Staten.",
              "**TypeSafe:** AI-diensten die wij leveren: het kiezen welke agent antwoordt, het beoordelen van geheugen en handelingen, het lezen van een scherm, misbruikcontroles. Locatie: Verenigde Staten en andere regio's waar het actief is.",
              "**DeepInfra, Inc.:** zoeken (tekst-embeddings).",
              "**DeepInfra, Inc. en onze aanbieder van spraakverwerking:** spraak. DeepInfra zet spraakberichten om in tekst wanneer onze eigen servers dat niet kunnen. De aanbieder van spraakverwerking zet in gesprekken met agents wat mensen zeggen om in tekst en de antwoorden van agents in spraak.",
              "**Composio:** koppelingen met de in artikel 5 vermelde diensten. Locatie: Verenigde Staten.",
              "**Apple Inc., Google LLC en de pushdienst van de maker van uw browser:** het bezorgen van meldingen. Locatie: Verenigde Staten voor Apple en Google.",
              "**AI-modellen (Claude en Gemini):** geleverd door Anthropic, de maker van Claude, en door Google LLC, voor de AI-assistenten voor ondersteuning, storingen en veiligheid, voor de AI-tools die ons team gebruikt en voor audio- en videogesprekken met agents. Locatie: Verenigde Staten, en andere landen wanneer zij een verzoek daarheen routeren.",
              "**Meta Platforms, Inc. en Meta Platforms Ireland Limited:** het WhatsApp Business Platform, dat berichten tussen personen en de assistent op WhatsApp overbrengt.",
            ],
          },
          "De modelaanbieders en diensten die uw werkruimte koppelt met haar eigen sleutel, abonnement of account, werken onder uw eigen overeenkomst met hen en staan niet op deze lijst. De andere in dit beleid genoemde diensten die onder hun eigen voorwaarden werken, zoals DuckDuckGo, GIPHY, X en Microsoft Clarity, staan er evenmin op. Wanneer wij een bedrijf toevoegen of vervangen, wijzigen wij deze lijst, en de datum bovenaan dit beleid, voordat het Werkruimte-inhoud begint te verwerken. Artikel 9 van de Gebruiksvoorwaarden vermeldt hoe u bezwaar kunt maken. De volledige lijst van bedrijven, die ook onze netwerkaanbieder en onze aanbieders van hosting, opslag, proxy en spraakverwerking noemt, is op verzoek verkrijgbaar via legal@agentes.chat. Wanneer wij een van die bedrijven vervangen, vermeldt deze lijst dat het is gewijzigd.",
          "**Internationale doorgiften.** Gegevens worden doorlopend doorgegeven, zolang de werkruimte of het account bestaat, om de Dienst te leveren. Voor accountgegevens en voor wat wij voor onszelf lezen (artikel 6) is AGENTESCHAT, LLC (privacy@agentes.chat) de verwerkingsverantwoordelijke. Voor de rest van de Werkruimte-inhoud is dat de werkruimte, en zijn wij haar verwerker. Wij delen gegevens met de hierboven vermelde subverwerkers en met de in dit beleid genoemde aanbieders, elk voor het daar vermelde doel. Wanneer persoonsgegevens die onder de AVG of de UK GDPR vallen naar een derde land worden doorgegeven, baseren wij ons op de standaardcontractbepalingen (Standard Contractual Clauses) van de Europese Commissie en het UK Addendum. Voor Werkruimte-inhoud die onder de LGPD valt, maken de door de Braziliaanse gegevensbeschermingsautoriteit goedgekeurde standaardcontractbepalingen (ANPD-resolutie 19/2024) deel uit van de Gebruiksvoorwaarden, waarvan artikel 9 ook de beveiligingsmaatregelen behandelt, en zij gelden voor elke werkruimte. Uw rechten en hoe u deze uitoefent, staan in de artikelen 11 en 12, met inbegrip van het recht om een verzoekschrift in te dienen bij de ANPD.",
        ],
      },
      {
        id: "apps",
        heading: "10. Telefoon- en Mac-apps",
        blocks: [
          "De telefoonapp verstuurt meldingen via Apple en Google. Een melding kan de naam tonen van degene die heeft geschreven en het begin van het bericht, en u kiest welke meldingen u ontvangt. De Mac-app en gekoppelde computers bewaren hun aanmelding op het apparaat. Het verwijderen van uw account (ook mogelijk in de apps) meldt elk apparaat af.",
        ],
      },
      {
        id: "gdpr",
        heading: "11. Uw rechten op grond van de AVG (GDPR)",
        blocks: [
          "Indien u zich in de EER of het Verenigd Koninkrijk bevindt, kunt u verzoeken om inzage, rectificatie, wissing, beperking van de verwerking en overdraagbaarheid, en bezwaar maken tegen de verwerking, en kunt u een klacht indienen bij uw toezichthoudende autoriteit. Neem voor accountgegevens rechtstreeks contact met ons op. U kunt uw profiel ook zelf corrigeren en uw account zelf verwijderen in de app. Neem voor persoonsgegevens in Werkruimte-inhoud contact op met de eigenaren of beheerders van de werkruimte, die daarvoor verwerkingsverantwoordelijke is. Verzoeken die wij ontvangen, verwijzen wij door naar die werkruimte, en wij staan haar als verwerker bij. Schrijf ons rechtstreeks voor wat wij op grond van artikel 6 als verwerkingsverantwoordelijke verwerken.",
        ],
      },
      {
        id: "lgpd",
        heading: "12. Uw rechten op grond van de LGPD",
        blocks: [
          "Indien u zich in Brazilië bevindt, kent de Lei Geral de Proteção de Dados u de overeenkomstige rechten toe: bevestiging van de verwerking, inzage, correctie, anonimisering, blokkering of verwijdering, overdraagbaarheid, informatie over het delen van gegevens en intrekking van toestemming. Verzoeken verlopen via dezelfde kanalen als in artikel 11, en u kunt een verzoekschrift indienen bij de ANPD. Ons privacyteam, bereikbaar via privacy@agentes.chat, treedt op als ons contactpunt (encarregado).",
        ],
      },
      {
        id: "dpa",
        heading: "13. Voorwaarden voor gegevensverwerking",
        blocks: [
          "De voorwaarden waaronder wij Werkruimte-inhoud voor uw werkruimte verwerken, staan in artikel 9 van de Gebruiksvoorwaarden: https://agentes.chat/nl/terms#data-protection. Zij omvatten de standaardcontractbepalingen (Standard Contractual Clauses), het UK Addendum en de Braziliaanse standaardcontractbepalingen, en gelden voor elke werkruimte, zonder dat u iets hoeft aan te vragen of te ondertekenen.",
        ],
      },
      {
        id: "cookies",
        heading: "14. Cookies en lokale opslag",
        blocks: [
          "De werkruimte gebruikt cookies en lokale opslag om u aangemeld te houden, formulieren te beschermen en voorkeuren zoals thema en taal te onthouden. De openbare website agentes.chat onthoudt de taal die u hebt gekozen. Beide gebruiken ook de hieronder beschreven analysecookies. Wij plaatsen zelf geen advertentiecookies, maar in de web- en Mac-app plaatst Microsoft Clarity, zolang app-analyse aanstaat, zijn eigen cookies en die van Microsoft, die Microsoft over websites heen en voor advertenties kan gebruiken.",
          "**Analysecookies:** de openbare website en de app delen Himetrica-cookies, die op ons eigen domein worden geplaatst (hm_vid, hm_sid, hm_sts, hm_ref en hm_utm). Ze bewaren een willekeurige bezoekersidentificatie gedurende maximaal 12 maanden, uw bezoek tot 30 minuten na uw laatste activiteit, en de website en campagne waarlangs u bent gekomen totdat u de browser sluit. De telefoonapp bewaart de identificaties van de bezoeker en het bezoek, en nog niet verzonden analysegegevens, in zijn eigen opslag. Waar app-analyse op uw toestemming wacht (artikel 3), slaat de app hier vooraf niets van op. Als u app-analyse uitzet, verwijdert de app deze cookies en identificaties en gebruikt de app ze niet meer zolang u bent aangemeld. Uw latere bezoeken aan de openbare website krijgen nieuwe, die niet aan uw account zijn gekoppeld. Als uw browser een Do Not Track- of Global Privacy Control-signaal verstuurt, gebruiken de openbare website en de app deze cookies daar geen van beide. In de Europese Economische Ruimte, het Verenigd Koninkrijk en Zwitserland, en wanneer wij uw land niet kunnen bepalen, gebruikt de openbare website ze pas nadat u toestemming hebt gegeven. Als u via een verwijzingslink bent gekomen, geldt één vraag voor deze cookies en de verwijzingscookie. De website bewaart uw antwoord 6 maanden op uw apparaat. Om uw ja in te trekken en elke verwijzing te vergeten, opent u https://agentes.chat/nl/privacy?forget-referral#cookies. U kunt de cookies ook in uw browser verwijderen of blokkeren.",
          "**Verwijzingscookie:** wanneer u een verwijzingslink naar agentes.chat opent, bewaart onze factureringsdienst de verwijzing 60 dagen in één cookie in uw browser, zodat de eigenaar van de link de verwijzing krijgt als u een abonnement neemt. In de Europese Economische Ruimte, het Verenigd Koninkrijk en Zwitserland plaatsen wij die pas nadat u op agentes.chat toestemming hebt gegeven. Zolang die cookie bestaat, bewaart de website op uw apparaat ook de korting van de link, om u de prijzen met korting te tonen. Als u de verwijzing vergeet, worden beide verwijderd. Om de verwijzing op dit apparaat te vergeten, opent u https://agentes.chat/nl/privacy?forget-referral#cookies.",
        ],
      },
      {
        id: "children",
        heading: "15. Kinderen",
        blocks: [
          "De Dienst is een werkinstrument voor volwassenen. Deze is niet gericht op personen jonger dan 18 jaar, en wij verzamelen niet bewust hun persoonsgegevens. Indien u meent dat een minderjarige ons persoonsgegevens heeft verstrekt, schrijf dan naar privacy@agentes.chat en wij zullen deze verwijderen.",
        ],
      },
      {
        id: "changes",
        heading: "16. Wijzigingen van dit beleid",
        blocks: [
          "Wij kunnen dit beleid bijwerken. De actuele versie staat altijd op deze pagina. Indien een vertaling afwijkt van de Engelse versie, prevaleert de Engelse versie, behalve waar de wet anders voorschrijft.",
        ],
      },
      {
        id: "contact",
        heading: "17. Contact",
        blocks: [
          "AGENTESCHAT, LLC, handelend onder de naam agentes.chat. Kennisgevingen: 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · privacy@agentes.chat. Vragen over gegevensbescherming uit de EU, het Verenigd Koninkrijk en Brazilië bereiken ons privacyteam via hetzelfde adres. Voor hulp bij de Dienst kunt u schrijven naar support@agentes.chat. Voor al het overige kunt u schrijven naar hello@agentes.chat.",
        ],
      },
    ],
  },
};
