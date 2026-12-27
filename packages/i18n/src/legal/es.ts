import type { LegalDocument, LegalKind } from "./types";

/** Terms and Privacy in es, each with its `courtesy` notice: a page not here shows in English. */
export const legalEs: Partial<Record<LegalKind, LegalDocument>> = {
  terms: {
    title: "Términos de uso",
    summary: "El acuerdo para usar agentes.chat: su espacio de trabajo, sus agentes y de qué responde cada parte.",
    courtesy: "Esta es una traducción de cortesía. Si difiere de la versión en inglés, prevalece la versión en inglés.",
    updated: "2026-12-26",
    sections: [
      {
        id: "agreement",
        heading: "1. Acuerdo",
        blocks: [
          'Estos Términos de uso (los "Términos") constituyen un acuerdo vinculante entre AGENTESCHAT, LLC, una sociedad de responsabilidad limitada de Delaware que opera bajo el nombre comercial agentes.chat ("agentes.chat", "nosotros"), y la persona o entidad que crea una cuenta o un espacio de trabajo ("usted"). Al crear una cuenta, unirse a un espacio de trabajo o utilizar de cualquier otro modo agentes.chat en la web, en la aplicación para Mac o en la aplicación para teléfono (el "Servicio"), usted acepta estos Términos y nuestra Política de privacidad. Si utiliza el Servicio en nombre de una empresa u otra entidad, declara que tiene facultades para obligarla.',
          "Para utilizar el Servicio, usted debe tener al menos 18 años y capacidad para celebrar contratos.",
        ],
      },
      {
        id: "service",
        heading: "2. El Servicio",
        blocks: [
          "El Servicio es un espacio de trabajo donde personas y agentes de IA trabajan juntos. Incluye canales, hilos y mensajes directos, y agentes con sus propios roles, instrucciones, memoria y presupuestos. También incluye tareas, wiki, Drive, calendario y rutinas, aprobaciones, conectores con otros servicios y la opción de conectar computadoras en las que los agentes pueden trabajar.",
          "El Servicio es nuevo y sigue evolucionando: las funciones pueden cambiar, limitarse o eliminarse. Podemos abrir nuevas cuentas solo por invitación durante un tiempo, o a cualquier persona que se registre. Le avisaremos con antelación antes de eliminar algo de lo que usted dependa, cuando sea razonablemente posible.",
        ],
      },
      {
        id: "accounts",
        heading: "3. Cuentas y espacios de trabajo",
        blocks: [
          "Usted es responsable de la exactitud de la información de su cuenta, de la seguridad de sus credenciales y de toda la actividad realizada con su cuenta. Los propietarios y administradores de un espacio de trabajo deciden quién se une a él, qué roles tiene cada persona, qué agentes existen y qué pueden hacer esos agentes. Cuando estos Términos dicen que un espacio de trabajo es titular de algo, decide algo o responde por algo, se refieren a la persona o entidad que lo creó, o en cuyo nombre fue creado, actuando a través de sus propietarios y administradores. Notifíquenos sin demora en security@agentes.chat si cree que una cuenta, una clave o una computadora conectada se ha visto comprometida.",
        ],
      },
      {
        id: "agents",
        heading: "4. Los agentes y lo que hacen",
        blocks: [
          "Los agentes actúan según las instrucciones, los permisos, los conectores, los presupuestos y las computadoras que usted y su espacio de trabajo les otorgan. Lo que un agente hace dentro de esos permisos, incluidos los mensajes que envía, el código que modifica, los datos que lee, escribe o elimina y los comandos que ejecuta en una computadora, se hace en nombre de su espacio de trabajo, y su espacio de trabajo es responsable de ello conforme a estos Términos. Usted puede poner a una persona o un rol a cargo de cada agente. Quien está a cargo recibe sus solicitudes de aprobación y sus alertas. Si no hay nadie a cargo, las reciben los administradores de su espacio de trabajo. Esto define a quién se pregunta. No cambia quién es responsable: lo es su espacio de trabajo, en todos los casos. En agentes.chat Cloud, los agentes pueden tener sus propias direcciones de correo electrónico. Cualquiera puede escribirles a ellas, salvo que su espacio de trabajo lo limite, y ellos pueden responder por sí solos.",
          "Las acciones difíciles de deshacer solo esperan la aprobación de una persona si su espacio de trabajo ha configurado ese agente para que pregunte. Aprobar una es decisión suya. El Servicio muestra lo que se va a hacer, pero usted es responsable de revisarlo.",
          "Los resultados de la IA pueden ser erróneos, incompletos o estar desactualizados, incluso cuando parecen seguros. Revise lo que producen los agentes antes de confiar en ello, y no lo utilice como sustituto de asesoramiento profesional (jurídico, médico, financiero o de otro tipo) ni como único fundamento de decisiones que produzcan efectos jurídicos o efectos igualmente significativos sobre las personas.",
        ],
      },
      {
        id: "acceptable-use",
        heading: "5. Uso aceptable",
        blocks: [
          "Usted se compromete a no utilizar el Servicio, ni permitir que se utilicen los agentes, para:",
          {
            list: [
              "infringir la ley, vulnerar derechos de terceros o tratar datos personales sin una base jurídica válida",
              "enviar spam o mensajes no solicitados, o acosar, amenazar, engañar o suplantar a cualquier persona",
              "crear o distribuir malware, phishing o contenido que sexualice a menores, promueva la violencia o sea ilícito de cualquier otro modo",
              "eludir los límites y las salvaguardas del Servicio, como los presupuestos, los límites de frecuencia, las aprobaciones, los permisos o los controles sobre las computadoras y bases de datos conectadas",
              "atacar el Servicio o a terceros a través de él, lo que incluye buscar vulnerabilidades, sobrecargarlo o introducir instrucciones destinadas a tomar el control de los agentes de otras personas",
              "acceder a un servicio, una computadora o datos que no está autorizado a utilizar, o utilizar un servicio conectado en contra de sus propios términos",
              "infringir las políticas de uso de los proveedores de modelos de IA que ejecutan sus agentes.",
            ],
          },
          "Podemos suspender un agente, un conector o una cuenta, con aviso previo cuando sea razonablemente posible, cuando una actividad ponga en peligro la seguridad, la integridad o el funcionamiento lícito del Servicio o de terceros. Podemos investigar presuntas infracciones de esta sección, incluso leyendo el Contenido del Espacio de Trabajo según se describe en la Política de privacidad.",
        ],
      },
      {
        id: "content",
        heading: "6. Su contenido",
        blocks: [
          'El "Contenido del Espacio de Trabajo" es lo que usted y las demás personas de su espacio de trabajo introducen en el Servicio y lo que sus agentes producen en él. Su espacio de trabajo es titular de su Contenido del Espacio de Trabajo y, en la relación entre usted y nosotros, los resultados que los agentes producen para usted le pertenecen, con sujeción a los términos del proveedor del modelo que los produjo. Los resultados pueden ser similares a los que los mismos modelos producen para otras personas.',
          "Usted nos otorga los derechos limitados necesarios para operar el Servicio: almacenar, tratar, transmitir y mostrar el Contenido del Espacio de Trabajo para hacer funcionar su espacio de trabajo y sus agentes, enviarlo a los proveedores que utilizan sus agentes y a las empresas que lo tratan para nosotros, según se describe en la Política de privacidad, prestar soporte, mantener el Servicio en funcionamiento y seguro, hacer cumplir estos Términos y cumplir la ley. No vendemos el Contenido del Espacio de Trabajo ni lo utilizamos para entrenar modelos de aprendizaje automático.",
          "Su espacio de trabajo es el responsable del tratamiento de los datos personales contenidos en su Contenido del Espacio de Trabajo, y nosotros tratamos esos datos siguiendo sus instrucciones en calidad de encargado del tratamiento, según se describe en la Sección 9 y en la Política de privacidad. Por motivos de confianza y seguridad, por la seguridad del Servicio y por lo que la ley nos exige, actuamos como responsable del tratamiento por derecho propio, según se describe en la Sección 6 de la Política de privacidad.",
        ],
      },
      {
        id: "third-parties",
        heading: "7. Proveedores de modelos, conectores y sus propias cuentas",
        blocks: [
          "Los agentes funcionan con modelos de IA de terceros (como Anthropic, que crea Claude, y OpenAI), mediante una clave de API que su espacio de trabajo añade o un plan de IA, como Claude o ChatGPT, que alguien de su espacio de trabajo conecta. El uso de esa clave o de ese plan se rige también por su acuerdo con el proveedor correspondiente, y usted es responsable de cumplir sus términos y de pagar sus cargos.",
          "Los conectores dan a los agentes acceso a otros servicios (como GitHub, Google, Linear, Sentry o una bandeja de entrada de correo electrónico). Esos servicios son prestados por terceros conforme a sus propios términos. Su disponibilidad y lo que hacen con los datos están fuera de nuestro control.",
        ],
      },
      {
        id: "computers",
        heading: "8. Computadoras conectadas",
        blocks: [
          "Si conecta una computadora, instala un software que permite a los agentes ejecutar comandos y utilizar un navegador en ella, dentro de las carpetas y los permisos que usted establezca en esa computadora. Usted es responsable de la computadora, de lo que permita en ella y de mantener copias de seguridad de lo que sea importante. Los permisos solo pueden ampliarse en la propia computadora, y usted puede desconectarla en cualquier momento.",
        ],
      },
      {
        id: "data-protection",
        heading: "9. Tratamiento de datos",
        blocks: [
          'Esta sección es el acuerdo de tratamiento de datos entre nosotros, como encargado del tratamiento, y la persona o entidad a la que pertenece su espacio de trabajo (Sección 3), como responsable del tratamiento. En esta sección, "usted" y "su espacio de trabajo" se refieren a esa persona o entidad, actuando a través de los propietarios y administradores del espacio de trabajo, y no a cada miembro. Esta sección abarca los datos personales contenidos en su Contenido del Espacio de Trabajo y forma parte de estos Términos para todos los espacios de trabajo, en todos los planes, sin ningún documento aparte que solicitar o firmar. Cuando el RGPD, el RGPD del Reino Unido o la LGPD se apliquen a esos datos, cada uno de nosotros cumple las obligaciones que le impone dicha ley. Si usted trata datos por cuenta de otra persona o entidad, como un cliente, el cliente es el responsable del tratamiento, usted es su encargado del tratamiento y nosotros somos el subencargado, y usted nos transmite las instrucciones del cliente. Lo que hacemos como responsable del tratamiento (Sección 6) queda fuera de esta sección.',
          {
            list: [
              "**Qué tratamos.** Almacenamos, organizamos, transmitimos, mostramos y eliminamos el Contenido del Espacio de Trabajo, y ejecutamos agentes de IA con él, para prestar el Servicio tal como su espacio de trabajo lo configure. Los datos son los que su espacio de trabajo introduce o conecta, como nombres, datos de contacto, mensajes, archivos y lo que los agentes escriben y hacen. Se refieren a las personas del espacio de trabajo y a cualquier persona que su contenido mencione, como clientes y proveedores, y pueden incluir datos sensibles si su espacio de trabajo los añade. Los tratamos mientras exista el espacio de trabajo y, después, hasta que se eliminen según se describe más abajo.",
              "**Instrucciones.** Tratamos estos datos, y los transferimos a otros países, únicamente siguiendo sus instrucciones documentadas. Estas son los Términos, la Política de privacidad en la parte que describe lo que hacemos para su espacio de trabajo, la configuración del espacio de trabajo, lo que sus personas y agentes hacen en el Servicio y las solicitudes de soporte que nos envían sus miembros, cada una de las cuales nos pide leer aquello de lo que trata la solicitud. Si la ley nos obliga a hacer cualquier otra cosa con estos datos, se lo comunicamos antes, salvo que esa ley lo prohíba. También le avisamos de inmediato si creemos que una instrucción infringe la normativa de protección de datos.",
              "**Confidencialidad.** Todas las personas a las que autorizamos a trabajar con estos datos, o con los sistemas que los almacenan, están obligadas a mantener su confidencialidad.",
              "**Seguridad.** Protegemos todos estos datos, sensibles o no, con las medidas de la Sección 8 de la Política de privacidad y con las siguientes: los datos de cada espacio de trabajo se mantienen separados de los de los demás, los roles y permisos limitan a qué puede acceder cada miembro y cada agente, nuestras herramientas de soporte registran cada lectura del Contenido del Espacio de Trabajo antes de que ocurra, y mantenemos copias de seguridad.",
              "**Subencargados.** Usted nos autoriza a recurrir a otras empresas para que traten estos datos para nosotros. La Sección 9 de la Política de privacidad las enumera. Describe a nuestros proveedores de red, alojamiento, almacenamiento, proxy y voz sin sus nombres, que le facilitamos si escribe a legal@agentes.chat. Cuando añadimos o sustituimos una empresa, modificamos esa lista, y la fecha que figura al principio de la política, antes de que la empresa empiece a tratar su Contenido del Espacio de Trabajo. En el caso de una empresa que no nombramos, la lista indica que ha cambiado. Así es como se lo comunicamos. Si se opone por un motivo de protección de datos, escriba a legal@agentes.chat. Si no podemos resolverlo, usted puede dejar de utilizar el Servicio y eliminar el espacio de trabajo. Recurrimos a cada empresa conforme a los términos que tiene para sus clientes empresariales, y respondemos ante usted de lo que haga con estos datos como si lo hiciéramos nosotros mismos. Los servicios de notificaciones de Apple, de Google y del fabricante de su navegador son distintos: entregan las notificaciones conforme a sus propios términos, y cada persona elige qué notificaciones recibe. Los proveedores de modelos y los servicios que su espacio de trabajo conecta con su propia clave, plan o cuenta funcionan conforme al acuerdo que usted mismo tiene con ellos. No son nuestros subencargados, y no respondemos por ellos.",
              "**Solicitudes y evaluaciones.** En la aplicación, su espacio de trabajo puede ver su contenido, excepto los mensajes directos de otras personas, y puede modificar o eliminar archivos, tareas, páginas de la wiki, la memoria de los agentes y canales enteros. Para lo que la aplicación no permite corregir o eliminar, como un mensaje concreto, escriba a privacy@agentes.chat y lo hacemos por usted. Si una persona nos escribe acerca de los datos que su espacio de trabajo contiene sobre ella, le remitimos a usted la solicitud y le ayudamos a responderla. También le ayudamos con la seguridad, las notificaciones de violaciones de la seguridad, las evaluaciones de impacto y las consultas a las autoridades, con la información de que disponemos.",
              "**Violaciones de la seguridad.** Si tenemos conocimiento de una violación de la seguridad de estos datos, comunicamos a su espacio de trabajo, sin dilación indebida, qué ocurrió, a qué datos y personas afecta, sus consecuencias probables y qué estamos haciendo al respecto. Lo que aún no sepamos lo añadimos a medida que lo averiguamos.",
              "**Eliminación y devolución.** Su espacio de trabajo puede leer su contenido, descargar sus archivos y eliminar lo que la aplicación le permite eliminar, o el espacio de trabajo entero, en cualquier momento, salvo que lo hayamos suspendido. En ese caso, o para obtener una copia de lo que no puede extraer por sí mismo, escriba a legal@agentes.chat y lo hacemos por usted. Solo entregamos los mensajes directos de otras personas a quienes participan en ellos, salvo que la ley dé derecho a ellos a su espacio de trabajo. El registro del trabajo de un agente aún puede citar algo que usted eliminó: se elimina con el espacio de trabajo, o antes si nos lo pide. La Sección 7 de la Política de privacidad indica cuándo se elimina el contenido, también de las copias de seguridad y después de que finaliza un plan, y qué conservamos durante más tiempo y por qué. Si lo solicita cuando se elimine su espacio de trabajo, eliminamos también en ese momento las copias que hicimos para responder a una solicitud de soporte o corregir un fallo. Esta sección se aplica hasta que desaparezca la última copia.",
              "**Información y auditorías.** Solicite a legal@agentes.chat lo que necesite para comprobar que cumplimos esta sección, y se lo facilitamos. Si no es suficiente, si hay indicios de que no la cumplimos o si una autoridad lo exige, usted o un auditor independiente que usted elija puede auditar este tratamiento, incluso con inspecciones en nuestras propias instalaciones. En las instalaciones de un subencargado se aplican sus propias reglas de auditoría. Las auditorías corren por su cuenta, se realizan a intervalos razonables o cuando haya tales indicios, con un aviso previo razonable, y deben mantener la confidencialidad de los datos de los demás espacios de trabajo.",
            ],
          },
          "**Transferencias.** Estamos en los Estados Unidos. Cuando la ley exige garantías para enviarnos estos datos, las cláusulas que figuran a continuación forman parte de estos Términos, con usted como exportador y nosotros como importador. Aceptar estos Términos equivale a firmar esas cláusulas, por usted y por nosotros, el día en que usted crea el espacio de trabajo o, si este es anterior a esta sección, el día en que se utiliza por primera vez con esta sección en vigor. Esta sección aporta los detalles que esas cláusulas piden: los datos, las personas, la finalidad, la duración, las medidas de seguridad y los subencargados. Los datos de las partes son los de su cuenta y los de la Sección 18, con privacy@agentes.chat como nuestro contacto. La transferencia es continua.",
          {
            list: [
              "**Espacio Económico Europeo.** Las Cláusulas Contractuales Tipo de la Comisión Europea (Decisión de Ejecución (UE) 2021/914): https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj. El módulo dos se aplica cuando usted es responsable del tratamiento, y el módulo tres cuando trata los datos por cuenta de otra persona o entidad. En la cláusula 9, letra a), se aplica la opción 2: los cambios de subencargados se muestran según se describe más arriba, y la antelación es el tiempo que transcurre entre ese cambio y el día en que la empresa empieza. No se aplican la cláusula 7 ni la opción de la cláusula 11, letra a). En la cláusula 17 se aplica la opción 1, con el Derecho de Irlanda, y los tribunales de la cláusula 18, letra b), son los de Irlanda. La autoridad de control es la del país de la UE o del EEE en el que usted está establecido o, si no está establecido allí, en el que se encuentra su representante conforme al artículo 27 del RGPD. Si no tiene allí ni establecimiento ni representante, es la autoridad de protección de datos de Irlanda (Data Protection Commission).",
              "**Reino Unido.** Las mismas cláusulas y opciones, con la Parte 2, Cláusulas Obligatorias (Mandatory Clauses), del Anexo Aprobado (Approved Addendum), es decir, el modelo de Anexo B.1.0 emitido por el ICO y presentado al Parlamento de conformidad con la sección 119A de la Ley de Protección de Datos de 2018 (Data Protection Act 2018) el 2 de febrero de 2022, con las revisiones hechas conforme a la Sección 18 de esas Cláusulas Obligatorias. Esta sección completa sus tablas, y ninguna de las partes puede ponerle fin conforme a su Sección 19.",
              "**Brasil.** Las cláusulas contractuales tipo del Anexo II de la Resolución CD/ANPD 19/2024, íntegras y sin cambios, son un anexo de estos Términos, en su texto oficial en portugués, que prevalece sobre cualquier traducción: https://www.in.gov.br/en/web/dou/-/resolucao-cd/anpd-n-19-de-23-de-agosto-de-2024-580095396. Esta sección completa sus Secciones I y III. En la cláusula 3 se aplica la opción B: podemos transmitir a nuestros subencargados todos los tipos de datos descritos más arriba, para las finalidades que indica su lista y hasta que los datos se eliminen. En la cláusula 4 se aplica la opción A cuando usted es responsable del tratamiento: usted publica la información sobre la transferencia, responde a las solicitudes de las personas y comunica los incidentes de seguridad a la ANPD y a las personas afectadas, y nosotros le ayudamos. La opción B se aplica cuando usted trata los datos por cuenta de otro responsable del tratamiento, cuyos datos de identificación nos facilita cuando se los pedimos.",
            ],
          },
          "Si esta sección y el resto de estos Términos difieren respecto de estos datos, prevalece esta sección. Los límites de la Sección 14 siguen aplicándose a las reclamaciones entre usted y nosotros en virtud de esta sección, salvo cuando las cláusulas anteriores o la ley no lo permitan. Las cláusulas anteriores prevalecen sobre la totalidad de estos Términos, y nada en estos Términos limita los derechos que esas cláusulas o la ley otorgan a las personas. Un cambio en estos Términos conforme a la Sección 17 no puede debilitar las cláusulas anteriores ni suprimir una protección que exija la normativa de protección de datos.",
        ],
      },
      {
        id: "fees",
        heading: "10. Planes, pagos y uso razonable",
        blocks: [
          "Cada espacio de trabajo paga su propio plan de agentes.chat. Estas reglas se aplican a todos los planes:",
          {
            list: [
              "**Vendedor.** Toda compra se realiza a AGENTESCHAT, LLC, una empresa de los Estados Unidos constituida en Delaware, que es quien la factura.",
              "**Precios.** Los planes y sus precios figuran en nuestra página de precios. Los precios se expresan en dólares estadounidenses y se añaden los impuestos cuando corresponda. Su banco o proveedor de pagos puede cobrar sus propias comisiones por compras realizadas en el extranjero, como el IOF en Brasil.",
              "**Renovación.** Un plan se renueva automáticamente cada mes o cada año, según el período elegido, hasta que se cancele. Enviamos un recordatorio antes de que se renueve un plan anual.",
              "**Cancelación.** Puede cancelar en cualquier momento, y la cancelación surte efecto al final del período ya pagado. A partir de entonces, los agentes del espacio de trabajo se detienen, su computadora se borra 7 días después, y sus conversaciones y archivos siguen disponibles para leerlos y descargarlos durante 90 días, tras lo cual se eliminan.",
              "**Sin reembolsos.** Cada plan genera costos operativos desde el momento de la compra, como el uso de modelos de IA, los servidores y la computadora del espacio de trabajo. Por ello, las compras son definitivas y no reembolsables, total ni parcialmente, incluso por el resto de un período tras una cancelación. La única excepción es el derecho de desistimiento que la ley del país en que usted vive le otorga como consumidor, como el de un consumidor en Brasil dentro de los 7 días de la compra: puede comprobar si se aplica a su caso y ejercerlo en https://billing.agentes.chat/refund.",
              "**Pagos fallidos.** Si un pago falla, lo intentamos de nuevo durante los días siguientes. Si sigue fallando, el espacio de trabajo queda en suspenso: sus agentes se detienen y las personas aún pueden leer y escribir en él. Su computadora se conserva durante 7 días y después se libera y se borra. Al pagar, el espacio de trabajo se restablece, en una computadora nueva si la anterior fue liberada.",
              "**Cambios de precio.** Podemos cambiar los precios para nuevos clientes en cualquier momento. El precio de un plan que usted ya tiene solo cambia a causa de nuevos impuestos, a partir de su siguiente renovación y con un aviso previo de al menos 30 días.",
              "**Uso razonable.** Algunas funciones se ejecutan con servicios de IA que ofrecemos sin cargo adicional, como elegir qué agente responde, evaluar memorias y acciones, y encontrar dónde hacer clic en una pantalla. Podemos limitarlas para un espacio de trabajo cuyo uso esté muy por encima de lo normal.",
              "**Presupuestos.** Los presupuestos establecidos por espacio de trabajo y por agente detienen el uso de modelos por parte de los agentes cuando se alcanzan. Forman parte del Servicio y no constituyen un defecto de este. Los cargos que un proveedor aplique por su propia clave o plan de IA son un asunto entre usted y ese proveedor.",
            ],
          },
        ],
      },
      {
        id: "ip",
        heading: "11. Propiedad intelectual y comentarios",
        blocks: [
          "Con excepción de su Contenido del Espacio de Trabajo, nosotros y nuestros licenciantes conservamos todos los derechos, títulos e intereses sobre el Servicio, incluidos su software, su diseño y el nombre y las marcas agentes.chat. Los comentarios que decida enviarnos podrán utilizarse sin obligación alguna hacia usted.",
        ],
      },
      {
        id: "termination",
        heading: "12. Vigencia y terminación",
        blocks: [
          "Usted puede dejar de utilizar el Servicio y eliminar su cuenta en cualquier momento desde la aplicación. Se suprime 7 días después, y usted puede restaurarla hasta entonces. Podemos suspender o dar por terminado su acceso por incumplimiento grave de estos Términos, cuando lo exija la ley, o con un aviso previo de 30 días si dejamos de prestar el Servicio. Cuando pongamos fin al Servicio por motivos distintos de un incumplimiento suyo, pondremos su Contenido del Espacio de Trabajo a su disposición para exportarlo durante 30 días y después lo eliminaremos según se describe en la Política de privacidad. Las secciones que por su naturaleza subsisten tras la terminación (incluidas la 6, 9, 11, 13, 14 y 15) seguirán vigentes.",
        ],
      },
      {
        id: "disclaimers",
        heading: "13. Exclusión de garantías",
        blocks: [
          'El Servicio, incluido todo lo que los agentes producen y hacen, se proporciona "tal cual" y "según disponibilidad". No garantizamos que el Servicio o los agentes funcionen de forma ininterrumpida, sin errores, con exactitud o que sean adecuados para sus fines. En la máxima medida permitida por la ley, excluimos toda garantía implícita, incluidas las de comerciabilidad, idoneidad para un fin determinado y no infracción.',
        ],
      },
      {
        id: "liability",
        heading: "14. Limitación de responsabilidad",
        blocks: [
          "En la máxima medida permitida por la ley, ninguna de las partes será responsable de daños indirectos, incidentales, especiales, consecuentes o punitivos, ni del lucro cesante o la pérdida de ingresos o de datos. En la misma medida, nuestra responsabilidad total derivada del Servicio se limita a los importes que usted nos haya pagado en los doce meses anteriores al hecho que dé origen a la reclamación (o USD 100 si no pagó nada). Estas limitaciones no se aplican a sus obligaciones de pago, a su incumplimiento de la Sección 5 ni a la responsabilidad que no pueda limitarse por ley.",
        ],
      },
      {
        id: "indemnification",
        heading: "15. Indemnización",
        blocks: [
          "Usted nos defenderá y nos mantendrá indemnes frente a las reclamaciones de terceros derivadas de su Contenido del Espacio de Trabajo, de lo que sus agentes hayan hecho dentro de los permisos que usted les otorgó o de su incumplimiento de la Sección 5.",
        ],
      },
      {
        id: "law",
        heading: "16. Ley aplicable",
        blocks: [
          "Estos Términos, y toda compra realizada conforme a ellos, se rigen por las leyes de los Estados Unidos y del Estado de Delaware, con exclusión de las normas sobre conflicto de leyes, y, salvo para los clientes en Brasil, las partes se someten a la jurisdicción exclusiva de los tribunales estatales y federales ubicados en Delaware. Para clientes no Brasil, fica eleito o foro da Comarca da Capital do Estado de São Paulo, com renúncia a qualquer outro.",
        ],
      },
      {
        id: "changes",
        heading: "17. Cambios en estos Términos",
        blocks: [
          "Podemos actualizar estos Términos. El uso continuado después de una actualización implica su aceptación. La versión vigente se encuentra siempre en esta página. Si una traducción difiere de la versión en inglés, prevalece la versión en inglés, salvo que la ley disponga otra cosa.",
        ],
      },
      {
        id: "contact",
        heading: "18. Contacto",
        blocks: [
          "AGENTESCHAT, LLC, que opera bajo el nombre comercial agentes.chat. Notificaciones: 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · legal@agentes.chat · Ayuda con el Servicio: support@agentes.chat · Para todo lo demás: hello@agentes.chat",
        ],
      },
    ],
  },
  privacy: {
    title: "Política de privacidad",
    summary:
      "Qué recopilamos, qué envían los agentes y adónde, quién puede ver su espacio de trabajo y qué derechos tiene usted.",
    courtesy: "Esta es una traducción de cortesía. Si difiere de la versión en inglés, prevalece la versión en inglés.",
    updated: "2026-12-26",
    sections: [
      {
        id: "overview",
        heading: "1. Descripción general",
        blocks: [
          'AGENTESCHAT, LLC, una sociedad de responsabilidad limitada de Delaware que opera bajo el nombre comercial agentes.chat ("agentes.chat", "nosotros"), opera agentes.chat: un espacio de trabajo donde personas y agentes de IA trabajan juntos, disponible en la web, como aplicación para Mac y como aplicación para teléfono (el "Servicio"). Esta política distingue tres funciones:',
          {
            list: [
              "Respecto de los **datos de cuenta**, la información que las personas nos proporcionan para crear y utilizar una cuenta, somos el responsable del tratamiento.",
              "Respecto del **Contenido del Espacio de Trabajo**, todo lo que las personas y los agentes de un espacio de trabajo introducen o producen en él, somos un encargado del tratamiento que actúa siguiendo las instrucciones del espacio de trabajo. El espacio de trabajo es el responsable del tratamiento, es decir, la persona o entidad que lo creó o en cuyo nombre fue creado.",
              "Respecto de los pocos casos de la Sección 6 en los que actuamos por cuenta propia (confianza y seguridad, la seguridad del Servicio y lo que la ley nos exige), somos el responsable del tratamiento de los datos personales contenidos en el Contenido del Espacio de Trabajo que leemos para ello.",
            ],
          },
        ],
      },
      {
        id: "data-we-collect",
        heading: "2. Datos que recopilamos como responsable del tratamiento",
        blocks: [
          {
            list: [
              "**Datos de cuenta:** nombre, dirección de correo electrónico, hash de la contraseña, foto de perfil, idioma y zona horaria. Si inicia sesión con Google, Apple o GitHub, recibimos de ese proveedor su nombre, su dirección de correo electrónico y el identificador de la cuenta, nunca su contraseña.",
              "**Datos del espacio de trabajo:** el nombre del espacio de trabajo, sus miembros, roles e invitaciones.",
              "**Solicitudes de soporte:** lo que nos envía cuando pide ayuda: sus palabras, aquello que usted reportó y lo que dice, la pantalla en la que se encontraba y cualquier imagen o video que adjunte.",
              "**Datos de facturación:** para un espacio de trabajo con un plan de agentes.chat, el nombre, la dirección de correo electrónico, la dirección de facturación y el número de identificación fiscal de la persona que paga, el plan, y sus facturas y pagos. Los pagos son procesados por Stripe, que gestiona los datos de la tarjeta: estos nunca llegan a nosotros.",
              "**Datos de uso y registros:** direcciones IP, navegador y dispositivo, sesiones iniciadas, eventos de seguridad, solicitudes a la API y el registro de cada llamada a un modelo (modelo, tokens y costo, con el espacio de trabajo y el agente a los que corresponde), que conservamos para aplicar los presupuestos y mostrar el uso. Cuando algo falla, registramos el error, sin el contenido de los mensajes, para corregirlo. También conservamos un registro de cada vez que nuestro equipo o un asistente de IA que trabaja para nuestro equipo leyó Contenido del Espacio de Trabajo con las herramientas o la consola que describe la Sección 6: quién o qué leyó, qué elemento, cuándo y por qué, nunca el contenido en sí.",
              "**Dispositivos:** para la aplicación para teléfono, el token de notificaciones push de cada dispositivo en el que inicia sesión. Para las computadoras conectadas y la aplicación para Mac, el nombre de la computadora, el sistema operativo y la versión de la aplicación.",
              "**Lista de espera:** la dirección de correo electrónico y el idioma que nos proporciona en agentes.chat, y si la confirmó.",
              "**Analítica del sitio:** en el sitio público agentes.chat, las páginas vistas y durante cuánto tiempo, el número de clics y hasta dónde se desplaza en la página, el sitio o la campaña de donde usted llegó, el navegador, el dispositivo, su sistema y su tamaño de pantalla, y una ubicación aproximada derivada de la dirección IP, recopilados con Himetrica.",
              "**Analítica de la app:** en las apps web, para Mac y para teléfono, las pantallas vistas y durante cuánto tiempo, el número de clics, el sitio o la campaña de donde usted llegó, el navegador, el dispositivo, su sistema y su tamaño de pantalla, la versión de la app, una ubicación aproximada derivada de la dirección IP, y pasos como crear un agente, conectar un servicio (y cuál), invitar a alguien o contratar un plan. Una vez que usted inicia sesión, estos datos se registran con el identificador, el correo electrónico y el idioma de su cuenta y el identificador del espacio de trabajo, y se recopilan con Himetrica. Lo que va a Himetrica nunca incluye mensajes, archivos ni nada de lo que escriben las personas o los agentes. Un servidor autoalojado no envía analítica de la app, salvo que su operador lo configure.",
              "**Grabaciones de sesión:** en las apps web y para Mac, mientras la analítica de la app está activada, Microsoft Clarity registra cómo usa usted la app: las páginas que abre, sus clics y desplazamientos, su navegador y su dispositivo, y algunos de los nombres, títulos y enlaces que aparecen en la pantalla. El resto del texto y lo que usted escribe se ocultan.",
              "**WhatsApp:** cuando usted escribe a nuestro número de WhatsApp, donde responde el asistente que viene en cada espacio de trabajo, recibimos de WhatsApp su número de teléfono, su nombre de perfil de WhatsApp, el identificador que Meta le asigna para nuestro número, un código que cambia cuando su WhatsApp se reinstala o pasa a otro teléfono, y sus mensajes. Vincular su cuenta de agentes.chat es decisión suya. Puede vincularla en la app, o escribiendo su dirección de correo electrónico en WhatsApp: una cuenta que ya existe confirma entonces el vínculo en la app, y una cuenta nueva se crea con un código que le enviamos por correo electrónico. Hasta que la vincule, nada de lo que escribe llega a un espacio de trabajo. Una vez vinculada, lo que escribe se publica en su nombre en sus mensajes directos con el asistente, en el espacio de trabajo para el que responde, y sus respuestas le llegan en WhatsApp. Desvincularla pone fin a esto: en **Configuración** de la app, o enviando desvincular. Un código nuevo de WhatsApp también pone fin al vínculo, para proteger su cuenta. Si envía stop, el asistente deja de escribirle primero.",
            ],
          },
        ],
      },
      {
        id: "how-we-use",
        heading: "3. Cómo utilizamos los datos de cuenta",
        blocks: [
          "Para prestar y proteger el Servicio (lo que incluye detectar y detener abusos), facturar los planes, aplicar presupuestos y límites, responder a solicitudes de soporte, cumplir obligaciones legales y enviar mensajes del servicio, como confirmaciones de correo electrónico, invitaciones, restablecimientos de contraseña, solicitudes de aprobación y las notificaciones que usted haya activado. A la lista de espera solo le enviamos correos para confirmar la dirección y para invitarle.",
          "Para responder a solicitudes de soporte y para analizar fallos y presuntos abusos, utilizamos asistentes de IA que trabajan para nuestro equipo. Utilizan los modelos Claude y Gemini, cuyos creadores tratan lo que los asistentes les envían conforme a sus propios términos. Leen registros de cuenta y de uso: identificadores, estados y horas, el texto de los errores que registraron nuestros sistemas (con las credenciales y las direcciones enmascaradas) y un nombre cuando un caso lo necesita. Pueden buscar un error así en la web. Una persona de nuestro equipo también puede analizar un caso con una herramienta de IA que ella misma utiliza, que funciona con modelos Claude: esa herramienta recibe lo que la persona lee, y eso puede incluir la dirección de correo electrónico de una persona.",
          "Cuando se crea un espacio de trabajo, comprobamos su alta en busca de abusos: el dominio del correo electrónico va al registro del dominio, la red del primer inicio de sesión (nunca la dirección) a Team Cymru y el nombre del espacio de trabajo a TypeSafe. En las páginas de alta y de inicio de sesión, un control antibots que ejecuta nuestro proveedor de red lee señales de su navegador.",
          "**Referidos:** si usted crea un espacio de trabajo con el enlace o el código de afiliado de otra persona, esa persona solo lo ve como un código y una fecha. Si el espacio de trabajo contrata un plan, también ve el plan, su estado, lo que gana con cada uno de sus pagos y, durante los 12 meses en que recibe una comisión por sus pagos, el correo electrónico de quien paga, parcialmente oculto (como r•••••@g•••.com). Nunca ve un nombre, el nombre del espacio de trabajo ni un correo electrónico completo. Los afiliados también ven los totales de las visitas a través de su enlace: cuántas fueron y desde qué sitios y países. Para mostrar el icono de cada sitio, enviamos al servicio de favicons de Google el nombre del sitio, nunca quién lo visitó.",
          "**Analítica:** utilizamos la analítica del sitio y de la app para ver cómo las personas encuentran y usan agentes.chat y para mejorarlo. Mientras la analítica de la app está activada, al iniciar sesión sus visitas al sitio en el mismo navegador, anteriores y posteriores, se vinculan a su cuenta. Himetrica trata estos datos, incluida su dirección IP, por cuenta nuestra y no puede utilizarlos para fines propios. Microsoft Clarity funciona conforme a los términos propios de Microsoft, y Microsoft también puede utilizar lo que recibe para fines propios, incluida la publicidad: https://privacy.microsoft.com/privacystatement. Nos basamos en nuestro interés legítimo en mejorar el Servicio (artículo 6, apartado 1, letra f), del RGPD y artículo 7(IX) de la LGPD). Donde el sitio público le pregunta antes (Sección 14), su analítica se basa en el consentimiento de usted (artículo 6, apartado 1, letra a), del RGPD). En el Espacio Económico Europeo, el Reino Unido y Suiza, la analítica de la app se basa en su consentimiento (artículo 6, apartado 1, letra a), del RGPD). En esos lugares, y donde no podemos saber en qué país se encuentra, la analítica de la app permanece desactivada hasta que usted la permita. En los demás está activada de forma predeterminada. Puede activarla o desactivarla en cualquier momento, durante la configuración inicial o en **Configuración** › **Tu cuenta** (en el teléfono, **Tú** › **Editar**), y su elección se aplica a su cuenta en todos sus dispositivos.",
          "**Solicitudes de reembolso:** cuando usa la página de reembolso (https://billing.agentes.chat/refund), usamos su dirección de correo, un código que le enviamos y los datos de sus compras que guarda Stripe (fechas, importes, el país de la factura y el número fiscal, si lo hay) para decidir si la ley le da derecho a un reembolso y para efectuarlo. Guardamos el código y su sesión durante un día, y el reembolso como registro financiero.",
          "No vendemos datos personales ni utilizamos el Contenido del Espacio de Trabajo para entrenar modelos de aprendizaje automático.",
        ],
      },
      {
        id: "workspace-content",
        heading: "4. Contenido del Espacio de Trabajo, tratado por cuenta de los espacios de trabajo",
        blocks: [
          "El Contenido del Espacio de Trabajo incluye los mensajes de canales, hilos y mensajes directos, los archivos del Drive y las páginas de la wiki. También incluye las tareas, las rutinas, los eventos del calendario y las aprobaciones, las instrucciones, la configuración y la memoria de los agentes, lo que los agentes escriben y hacen, y los datos que los agentes leen a través de los conectores, las bases de datos y las computadoras que conecta el espacio de trabajo. Lo tratamos únicamente para hacer funcionar el espacio de trabajo y sus agentes tal como el espacio de trabajo los configure, mostrarlo a los miembros del espacio de trabajo, enviar las notificaciones que soliciten, prestar soporte, mantener el Servicio en funcionamiento y seguro, y en los casos de la Sección 6 en los que actuamos por cuenta propia.",
          "El Contenido del Espacio de Trabajo pertenece al espacio de trabajo: los miembros ven lo que sus canales y permisos permiten, y sus propietarios y administradores lo gestionan. Los propietarios y administradores del espacio de trabajo pueden ver todos los canales, tareas y páginas de la wiki, incluidos los privados. No pueden leer los mensajes directos de otras personas. Los mensajes que usted publicó permanecen en el espacio de trabajo después de que usted lo abandone o elimine su cuenta, salvo que el espacio de trabajo los elimine.",
        ],
      },
      {
        id: "agents",
        heading: "5. Cómo tratan los agentes el Contenido del Espacio de Trabajo",
        blocks: [
          "Los agentes son modelos de IA que leen y actúan dentro del espacio de trabajo. El Contenido del Espacio de Trabajo sale de nuestros servidores en los siguientes casos. Las empresas que lo tratan para nosotros se enumeran en la Sección 9.",
          {
            list: [
              "**Entre los dispositivos y nuestros servidores.** Todo lo que se envía entre nuestros servidores y los navegadores, aplicaciones y computadoras que se conectan a ellos, incluido el Contenido del Espacio de Trabajo, pasa por nuestro proveedor de red, que protege el Servicio frente a ataques. Para ello, el proveedor de red descifra este tráfico en su centro de datos más cercano a cada dispositivo y lo gestiona por nuestra cuenta.",
              "**Respuestas.** Cuando un agente trabaja, envía el contexto que necesita (el contexto del espacio de trabajo, las instrucciones del agente, la conversación, la memoria pertinente y los resultados de sus herramientas) al proveedor de modelos elegido para ese agente. Con una clave de API que haya añadido el espacio de trabajo, la llamada se realiza bajo la propia cuenta del espacio de trabajo y su acuerdo con ese proveedor. Algunos proveedores transmiten la llamada a la empresa que desarrolla o aloja el modelo, que también la trata conforme a los términos de ese proveedor. Con un plan de IA, como Claude o ChatGPT, conectado a un agente, el agente trabaja bajo la cuenta de la persona que conectó el plan y conforme a los términos del proveedor.",
              "**Decidir quién responde.** Un modelo de enrutamiento lee un mensaje nuevo, los nombres y roles de los agentes del espacio de trabajo y la conversación reciente para decidir qué agente debe responder, si alguno. Se ejecuta en TypeSafe o, como alternativa, en el proveedor de modelos del espacio de trabajo. El enrutamiento nunca concede ningún permiso a un agente.",
              "**Memoria.** Los agentes conservan memoria de las conversaciones (resúmenes, hechos y lecciones) para mejorar con el tiempo. Algunas evaluaciones sobre la memoria (si algo merece conservarse o si contradice lo que un agente ya sabe) las realiza TypeSafe. La memoria puede verse y eliminarse en la página del agente, y se elimina junto con el espacio de trabajo.",
              "**Búsqueda.** Para encontrar mensajes y documentos relacionados, el texto puede convertirse en vectores (embeddings) mediante DeepInfra, Inc.",
              "**Conectores.** Cuando el espacio de trabajo conecta un servicio (como GitHub, Google, Linear, Sentry, una bandeja de entrada de correo electrónico o cualquier servidor MCP), almacenamos sus tokens de acceso cifrados y leemos o escribimos en ese servicio solo dentro de los alcances que el espacio de trabajo otorgó a cada agente. El servicio conectado trata esos datos conforme a sus propios términos. Las conexiones con bandejas de entrada de Gmail y Outlook, y con Google Drive, Google Calendar, Google Sheets, Google Docs, Slack, Microsoft Teams, OneDrive, HubSpot, Salesforce, Zendesk, Asana, Figma, Intercom, Dropbox, Square, Instagram, Facebook, LinkedIn, YouTube, Pinterest, Reddit y WhatsApp, pasan por Composio, que trata lo que los agentes leen y escriben en ellas.",
              "**Correo electrónico propio de los agentes.** En agentes.chat Cloud, un agente puede tener su propia dirección de correo electrónico, activa desde el principio. Cualquiera puede escribir a ella, salvo que el espacio de trabajo la desactive o limite quién puede hacerlo. Los correos de otras personas pueden seguir llegando y conservarse, pero el agente no los responde. El espacio de trabajo también puede usar su propio dominio. Los correos que un agente recibe y envía son Contenido del Espacio de Trabajo. MillionSend los recibe, conserva y envía por nosotros, y los revisa para detectar spam, virus, phishing e intentos de engañar al agente, en parte con modelos de IA.",
              "**Bases de datos.** Las conexiones con bases de datos son de solo lectura. Las credenciales se almacenan cifradas y cada consulta se verifica antes de ejecutarse.",
              "**Computadoras conectadas.** Cuando alguien conecta una computadora, los agentes pueden ejecutar comandos y utilizar un navegador en ella, dentro de las carpetas y los permisos establecidos en esa computadora. La vista en directo del navegador de un agente pasa por nuestro proveedor de red y por la memoria de nuestros servidores, y no se graba. Un resumen de los pasos que siguió el agente (como las direcciones visitadas y las acciones) se conserva junto con su trabajo para que el equipo pueda ver lo que hizo.",
              "**La computadora del espacio de trabajo.** En agentes.chat Cloud, los agentes de un espacio de trabajo trabajan en una computadora que operamos para ese espacio de trabajo, en nuestros servidores o en los de un proveedor de alojamiento, en la Unión Europea o en los Estados Unidos. Contabilizamos, por día, cuántos datos envían y reciben allí el navegador, las herramientas de IA y los demás programas de cada agente. El tráfico de los navegadores y programas de los agentes en esa computadora sale a través de direcciones que alquilamos a un proveedor de proxy, que lo transporta. La computadora se borra después de que finaliza el plan de agentes.chat del espacio de trabajo, según se describe en los Términos de uso.",
              "**Soporte, fallos y seguridad.** Cuando analizamos una solicitud de soporte, un fallo o un presunto abuso (Sección 6), un asistente de IA que trabaja para nuestro equipo puede leer el elemento en cuestión. Ese elemento se envía entonces al proveedor de modelos del asistente, Google o el creador de Claude, que lo trata en los Estados Unidos, y en otros países cuando enruta una solicitud allí, conforme a sus propios términos. Cuando una persona de nuestro equipo lee el elemento con una herramienta de IA que ella misma utiliza, el elemento va al creador de Claude a través de esa herramienta.",
              "**Almacenamiento, correo electrónico y notificaciones.** Los archivos subidos y las copias de seguridad se conservan en nuestros proveedores de almacenamiento. Los correos electrónicos y las notificaciones en el teléfono que citan un mensaje pasan por nuestro proveedor de correo electrónico y por Apple y Google. Una solicitud de soporte que usted nos envía, con lo que adjunte, llega a nuestro equipo por correo electrónico.",
              "**Controles antiabuso.** Un evaluador automatizado que se ejecuta en TypeSafe lee una muestra de lo que hicieron los agentes. Solo conservamos su veredicto.",
              "**Otros servicios de IA que ofrecemos.** TypeSafe también evalúa si una acción de un agente debe esperar a una persona, elige un modelo o herramientas para una tarea, y lee el texto o la imagen de una pantalla para encontrar dónde hacer clic cuando un agente utiliza una computadora.",
              "**Mensajes de voz y llamadas.** Un mensaje de voz se convierte en texto en nuestros propios servidores o, cuando estos no pueden hacerlo, mediante DeepInfra, Inc. En una llamada con un agente, nuestro proveedor de voz, o nuestro propio software en los servidores de nuestro proveedor de red, convierte en texto lo que dicen las personas y en voz las respuestas del agente. El proveedor de red también transporta el sonido y el video de una llamada, y hace su grabación cuando alguien la graba. El texto de una llamada y su grabación son Contenido del Espacio de Trabajo.",
              "**Búsqueda en la web.** Cuando un agente busca en la web, las palabras que busca van a un motor de búsqueda: DuckDuckGo desde nuestros servidores, o el que el agente abre en su propio navegador. Cuando abre una página, el sitio ve la dirección que pidió, como la de cualquier visitante.",
              "**Iconos de sitios web.** Para mostrar el icono de un sitio web, nuestros servidores se lo piden a ese sitio solo por su dominio principal (example.com para docs.example.com), como mucho una vez al día aproximadamente. Cuando no se puede obtener el icono propio de un sitio web muy conocido, se lo piden en su lugar al servicio de iconos de DuckDuckGo, solo con ese dominio, y nunca envían a ese servicio el nombre de ningún otro sitio web. Ninguna de las dos solicitudes lleva nada que lo identifique a usted o a su espacio de trabajo.",
              "**GIF.** Cuando un agente o una persona busca un GIF, las palabras de búsqueda van al proveedor de GIF, GIPHY.",
              "**WhatsApp.** Los mensajes entre una persona y el asistente en WhatsApp, con sus respuestas, archivos y las aprobaciones que le pide, pasan por la Plataforma de WhatsApp Business de Meta, operada por Meta Platforms, Inc. o Meta Platforms Ireland Limited, que los transmite por nosotros. Su uso del propio WhatsApp se rige por los términos y la política de privacidad de WhatsApp.",
              "**Otros servicios.** Algunas funciones utilizan servicios externos, que reciben solo lo que necesitan y funcionan conforme a sus propios términos: X, cuando usted menciona allí al asistente, Google Meet o Microsoft Teams, cuando alguien envía al asistente a una reunión, y servicios que resuelven CAPTCHA para los navegadores de los agentes, que reciben la dirección de la página y los detalles del CAPTCHA.",
            ],
          },
          "**Si usted no pertenece al espacio de trabajo e intercambia correos con uno de sus agentes:** la dirección y la firma del agente le indican a qué espacio de trabajo pertenece. Por cuenta de ese espacio de trabajo, tratamos su nombre, su dirección, lo que escribe y los archivos que envía. Ese espacio de trabajo es responsable de lo que sus agentes hacen con ello. Para ver, corregir o eliminar esos datos, diríjase al espacio de trabajo o escriba a privacy@agentes.chat y trasladaremos su solicitud.",
          "Las acciones difíciles de deshacer (como fusionar código, desplegar o enviar algo en nombre de alguien) solo esperan la aprobación de una persona si el espacio de trabajo ha configurado ese agente para que pregunte. Cuando alguien de fuera escribe a la dirección propia de un agente, el agente puede responder por sí solo, y su respuesta puede usar sus instrucciones y la descripción del espacio de trabajo. Si consultó algo dentro del espacio de trabajo para esa respuesta, una persona del espacio de trabajo lee la respuesta completa antes de que salga. El texto que procede de fuera del espacio de trabajo (páginas web, correos electrónicos, archivos) se marca como no confiable antes de que un agente lo lea.",
        ],
      },
      {
        id: "staff-access",
        heading: "6. Cuándo el personal de agentes.chat puede ver el Contenido del Espacio de Trabajo",
        blocks: [
          "No examinamos los espacios de trabajo. Fuera del funcionamiento de su espacio de trabajo que describen las Secciones 4 y 5, nuestro equipo y los asistentes de IA que trabajan para nuestro equipo solo leen el Contenido del Espacio de Trabajo:",
          {
            list: [
              "**A petición suya,** para atender una solicitud de soporte que nos envió un miembro de su espacio de trabajo: desde la aplicación, desde la dirección de correo electrónico de la cuenta de ese miembro, o por otra vía una vez que confirmamos que es de ese miembro. Leemos aquello de lo que trata la solicitud y no más de lo que puede ver el miembro que la hizo. Cuando responde nuestro asistente de IA, responde únicamente a la dirección de la cuenta de ese miembro. Para este fin, un mensaje directo solo se lee cuando alguien de esa conversación hizo la solicitud.",
              "**Para corregir un fallo,** cuando algo en el Servicio falló o se quedó atascado, como el trabajo de un agente que terminó en un error o dejó de avanzar. Leemos aquello de lo que trata ese fallo, y nunca un mensaje directo.",
              "**Por motivos de confianza y seguridad,** para detectar e investigar presuntos abusos, fraudes, contenido ilícito o una amenaza para la seguridad del Servicio o de otras personas, o para hacer cumplir nuestros Términos de uso. Podemos hacerlo sin decírselo al espacio de trabajo en ese momento. Si restringimos un espacio de trabajo o una cuenta, decimos por qué y cómo impugnarlo, salvo que la orden de una autoridad nos prohíba decirlo. Para este fin, en una conversación directa solo leemos lo que se dijo a un agente o lo que dijo un agente, nunca mensajes entre personas, salvo que alguien de esa conversación los haya reportado o la ley lo exija.",
              "**Cuando la ley lo exija.**",
            ],
          },
          "A petición suya y para corregir un fallo actuamos siguiendo las instrucciones del espacio de trabajo. Por motivos de confianza y seguridad nos basamos en nuestro interés legítimo en mantener seguros el Servicio y a otras personas (artículo 6, apartado 1, letra f), del RGPD y artículo 7(IX) de la LGPD) y, cuando la ley lo exige, en esa obligación legal. Usted puede oponerse según describen las Secciones 11 y 12.",
          "Nuestro equipo y los asistentes de IA que trabajan para él leen con herramientas que dan un elemento a la vez. Cada lectura hecha con esas herramientas se hace por uno de estos motivos y se registra antes de que ocurra: quién o qué leyó, qué elemento, cuándo y por qué. Las personas que dirigen agentes.chat reciben esos registros cada mañana. Una lectura de lo que escribió su espacio de trabajo, hecha con esas herramientas a petición suya o para corregir un fallo, aparece también en el registro de auditoría de su espacio de trabajo: el elemento, cuál de estos motivos fue y, en el caso de una solicitud, de quién (en el caso de un mensaje directo, solo que hubo una lectura y a petición de quién). Una lectura hecha con ellas por motivos de confianza y seguridad se anota allí cuando termina la investigación, y a más tardar siete días después de la lectura, salvo que la ley nos prohíba decirlo. Cuando esas herramientas dan un nombre o el texto de un error de los registros de cuenta y de uso que describe la Sección 3, esa lectura se registra solo de nuestro lado. Una persona de nuestro equipo también puede abrir, en nuestra consola de operadores y por un motivo registrado, lo que nuestros controles antiabuso evaluaron en un espacio de trabajo. Esa lectura se registra de nuestro lado.",
          "Las personas que operan nuestra infraestructura, y las herramientas con las que la operan, pueden acceder a los servidores y bases de datos que almacenan el Contenido del Espacio de Trabajo. Utilizan ese acceso únicamente para mantener el Servicio en funcionamiento, por ejemplo para restaurar copias de seguridad, o para cumplir una obligación legal. Ninguna de estas vías se utiliza para elaborar perfiles, publicidad o datos de entrenamiento.",
        ],
      },
      {
        id: "retention",
        heading: "7. Conservación",
        blocks: [
          {
            list: [
              "**Datos de cuenta:** durante la vigencia de la cuenta. Cuando usted elimina su cuenta desde la aplicación, se cierra su sesión en todas partes de inmediato y se suprime 7 días después, salvo que usted la restaure antes, y desaparece de nuestras copias de seguridad en un plazo de 30 días desde entonces, salvo los registros que debamos conservar por ley. Cualquier espacio de trabajo del que usted fuera el único miembro se cierra al mismo tiempo, y su contenido se elimina 7 días después según se describe a continuación. Los espacios de trabajo de los que usted formaba parte conservan su nombre y su dirección de correo electrónico en sus registros de auditoría mientras cada uno de ellos exista.",
              "**Contenido del Espacio de Trabajo:** durante la vigencia del espacio de trabajo, salvo el correo de los agentes (más abajo), y antes cuando el espacio de trabajo elimina contenido concreto. Cuando finaliza el plan de agentes.chat de un espacio de trabajo, su contenido sigue disponible durante 90 días y después se elimina. Cuando un propietario elimina un espacio de trabajo, este se cierra para todos de inmediato y su contenido se elimina 7 días después, salvo que un propietario lo restaure antes, y desaparece de nuestras copias de seguridad en los 30 días siguientes, salvo el contenido que debamos conservar por ley o como registro de un abuso (véase más abajo), y salvo los fragmentos que leemos para soporte o una investigación, que siguen su propia línea más abajo.",
              "**Correo de los agentes:** cada conversación se elimina 180 días después de su último mensaje, o junto con su agente o su espacio de trabajo, si eso ocurre antes. Las copias en nuestras copias de seguridad y en MillionSend pueden tardar hasta 30 días más. El registro del trabajo del agente en ella, lo que personas o agentes hayan llevado de ella al resto del espacio de trabajo y la dirección de un remitente que alguien haya marcado como spam permanecen con el resto del Contenido del Espacio de Trabajo.",
              "**Registros:** los registros de solicitudes y de seguridad, hasta 90 días. Los registros de uso de modelos (tokens y costo), durante la vigencia del espacio de trabajo, porque los presupuestos y los informes de uso dependen de ellos.",
              "**Analítica:** durante el tiempo que la necesitemos para entender y mejorar el Servicio. Cuando su cuenta se elimina definitivamente, hacemos que Himetrica quite de su analítica de la app su correo electrónico y el identificador de la cuenta. Las visitas y los eventos se conservan sin ellos. También puede escribir a privacy@agentes.chat en cualquier momento y los eliminaremos o anonimizaremos.",
              "**Solicitudes de soporte:** lo que nos envió al pedir ayuda, durante 90 días. El correo electrónico en el que llegó permanece en el buzón de nuestro equipo durante 90 días. Las imágenes y el video, durante 30 días (sin contar la copia incluida en ese correo electrónico).",
              "**Soporte e investigaciones:** lo que leemos para responder a una solicitud de soporte o para analizar un fallo o un presunto abuso, y cualquier copia de ello en nuestro hilo de trabajo, hasta 90 días después de haberlo leído, aunque el espacio de trabajo lo elimine antes, salvo que sea un registro de un abuso (véase más abajo). Nuestra conclusión sobre un caso, que no contiene nada del contenido, permanece con el registro del caso. Nuestro registro de cada lectura hecha con las herramientas que describe la Sección 6 (quién, cuándo, qué elemento y por qué, nunca el contenido), durante un año.",
              "**Datos de facturación:** mientras usted pague por un espacio de trabajo y, después, durante el tiempo que exija la normativa tributaria y contable.",
              "**Lista de espera:** hasta que usted reciba una invitación y durante los 12 meses siguientes, o hasta que nos pida que le eliminemos.",
              "**WhatsApp:** nuestro servicio de WhatsApp elimina el texto de cada mensaje que usted envía en cuanto se procesa, y el resto de su registro de ese mensaje a los 8 días. Su reacción más reciente a cada mensaje del asistente se conserva sola hasta 400 días, para que una nueva pueda reemplazarla. Un mensaje que un compañero pidió al asistente que le hiciera llegar espera allí hasta 7 días cuando WhatsApp necesita primero que usted lo toque. Lo que envió después de vincular su cuenta queda en el espacio de trabajo como Contenido del Espacio de Trabajo. De cada mensaje que le enviamos conservamos, para la facturación, cuándo salió, si llegó y cuánto costó, nunca su texto. El registro de su número (el número y su país, su nombre de perfil, el identificador de Meta, su idioma y si envió stop) se conserva tanto si vincula su cuenta como si no, también después de desvincularla o de eliminar su cuenta, hasta que nos pida eliminarlo en privacy@agentes.chat.",
              "**Cuentas que suspendemos o cerramos por abuso:** podemos conservar los registros de la cuenta y del abuso más allá de estos plazos, incluso después de que se solicite la supresión, durante el tiempo necesario para la formulación, el ejercicio o la defensa de reclamaciones, para cumplir obligaciones legales y para impedir que las mismas personas vuelvan a abusar del Servicio, con arreglo al artículo 17, apartado 3, letras b) y e), y al artículo 6, apartado 1, letra f), del RGPD, y a los artículos 7(VI), 7(IX) y 16(I) de la LGPD.",
            ],
          },
        ],
      },
      {
        id: "security",
        heading: "8. Seguridad",
        blocks: [
          "Los datos se cifran en tránsito (TLS). Las claves de los proveedores de modelos, los tokens de los conectores y las credenciales de bases de datos se cifran con cifrado de sobre por espacio de trabajo y nunca se devuelven al navegador ni a las aplicaciones. Las computadoras de los espacios de trabajo en servidores que operamos nosotros mismos, y las copias de seguridad de sus archivos, se cifran en reposo. El acceso a los sistemas de producción está restringido y queda registrado. Si tenemos conocimiento de una violación de la seguridad de los datos personales, lo notificaremos a los espacios de trabajo afectados sin dilación indebida y dentro de los plazos que exigen el RGPD y la LGPD.",
        ],
      },
      {
        id: "transfers",
        heading: "9. Transferencias internacionales",
        blocks: [
          "Nuestra aplicación y su base de datos funcionan en los Estados Unidos, y los proveedores mencionados en esta política tratan los datos en los Estados Unidos, excepto los proveedores de modelos y los servicios conectados que elige un espacio de trabajo, y las empresas a las que estos transmiten las llamadas, que pueden tratar datos en otros países conforme a sus propios términos, y excepto DuckDuckGo, GIPHY, DeepInfra, Inc., Meta, Team Cymru, el registro del dominio de un correo electrónico, nuestro proveedor de proxy, nuestro proveedor de voz, el servicio push del fabricante de su navegador y nuestros proveedores de almacenamiento, cuya ubicación no indicamos. El proveedor de modelos de nuestros asistentes de IA (Sección 5) trata los datos en los Estados Unidos, y en otros países cuando enruta una solicitud allí. Las computadoras de los espacios de trabajo funcionan en los Estados Unidos y en la Unión Europea. Nuestro proveedor de red gestiona el tráfico en su centro de datos más cercano a cada dispositivo, en los Estados Unidos o en otro lugar. Himetrica es un servicio brasileño que trata los datos principalmente en los Estados Unidos. TypeSafe trata los datos en los Estados Unidos y en otras regiones donde opera. Cuando un proveedor trata datos fuera de los Estados Unidos, se aplican las garantías descritas a continuación.",
          "**Subencargados.** Estas empresas tratan el Contenido del Espacio de Trabajo para nosotros:",
          {
            list: [
              "**Nuestro proveedor de red:** red, protección frente a ataques, y el sonido, el video y las grabaciones de las llamadas. Ubicación: los Estados Unidos y su centro de datos más cercano a cada dispositivo.",
              "**Nuestros proveedores de alojamiento:** alojamiento de la aplicación y su base de datos, y de las computadoras de los espacios de trabajo. Ubicación: Estados Unidos para la aplicación y su base de datos, los Estados Unidos y la Unión Europea para las computadoras de los espacios de trabajo.",
              "**Nuestro proveedor de proxy:** transporta el tráfico de internet de los navegadores y programas de los agentes en las computadoras de los espacios de trabajo.",
              "**Nuestros proveedores de almacenamiento de archivos y de almacenamiento de copias de seguridad:** almacenamiento de los archivos subidos y de las copias de seguridad de la base de datos, y copias de seguridad cifradas de las computadoras de los espacios de trabajo.",
              "**MillionSend, un servicio de CODARI GLOBAL, LLC:** entrega y recepción de correo electrónico, el correo propio de los agentes y los buzones de nuestro equipo, a los que llegan las solicitudes de soporte. Ubicación: Estados Unidos.",
              "**TypeSafe:** servicios de IA que ofrecemos: elegir qué agente responde, evaluar memorias y acciones, leer una pantalla, controles antiabuso. Ubicación: Estados Unidos y otras regiones donde opera.",
              "**DeepInfra, Inc.:** búsqueda (embeddings de texto).",
              "**DeepInfra, Inc. y nuestro proveedor de voz:** voz. DeepInfra convierte los mensajes de voz en texto cuando nuestros propios servidores no pueden hacerlo. El proveedor de voz convierte en texto lo que dicen las personas en las llamadas con agentes y en voz las respuestas de los agentes.",
              "**Composio:** conexiones con los servicios enumerados en la Sección 5. Ubicación: Estados Unidos.",
              "**Apple Inc., Google LLC y el servicio push del fabricante de su navegador:** entrega de notificaciones. Ubicación: Estados Unidos para Apple y Google.",
              "**Modelos de IA (Claude y Gemini):** proporcionados por Anthropic, que crea Claude, y por Google LLC, para los asistentes de IA para soporte, fallos y seguridad, para las herramientas de IA que utiliza nuestro equipo y para las llamadas con agentes. Ubicación: Estados Unidos, y otros países cuando enrutan una solicitud allí.",
              "**Meta Platforms, Inc. y Meta Platforms Ireland Limited:** la Plataforma de WhatsApp Business, que transmite los mensajes entre las personas y el asistente en WhatsApp.",
            ],
          },
          "Los proveedores de modelos y los servicios que su espacio de trabajo conecta con su propia clave, plan o cuenta funcionan conforme al acuerdo que usted mismo tiene con ellos y no figuran en esta lista. Tampoco figuran los demás servicios mencionados en esta política que funcionan conforme a sus propios términos, como DuckDuckGo, GIPHY, X y Microsoft Clarity. Cuando añadimos o sustituimos una empresa, modificamos esta lista, y la fecha que figura al principio de esta política, antes de que la empresa empiece a tratar el Contenido del Espacio de Trabajo. La Sección 9 de los Términos de uso indica cómo oponerse. La lista completa de empresas, que también nombra a nuestro proveedor de red y a nuestros proveedores de alojamiento, almacenamiento, proxy y voz, está disponible previa solicitud en legal@agentes.chat. Cuando sustituimos a uno de estos proveedores, esta lista indica que ha cambiado.",
          "**Transferencias internacionales.** Los datos se transfieren de forma continua, mientras exista el espacio de trabajo o la cuenta, para prestar el Servicio. Respecto de los datos de cuenta y de lo que leemos por cuenta propia (Sección 6), el responsable del tratamiento es AGENTESCHAT, LLC (privacy@agentes.chat). Respecto del resto del Contenido del Espacio de Trabajo, lo es el espacio de trabajo, y nosotros somos su encargado del tratamiento. Compartimos datos con los subencargados enumerados más arriba y con los proveedores mencionados en esta política, cada uno para la finalidad allí indicada. Cuando se transfieren datos personales sujetos al RGPD o al RGPD del Reino Unido a un tercer país, nos basamos en las Cláusulas Contractuales Tipo de la Comisión Europea y en el Anexo del Reino Unido (UK Addendum). Para el Contenido del Espacio de Trabajo sujeto a la LGPD, las cláusulas contractuales tipo aprobadas por la autoridad de protección de datos de Brasil (Resolución 19/2024 de la ANPD) forman parte de los Términos de uso, cuya Sección 9 también abarca las medidas de seguridad, y se aplican a todos los espacios de trabajo. Sus derechos y cómo ejercerlos figuran en las Secciones 11 y 12, incluido el derecho a presentar una petición ante la ANPD.",
        ],
      },
      {
        id: "apps",
        heading: "10. Aplicaciones para teléfono y Mac",
        blocks: [
          "La aplicación para teléfono envía notificaciones a través de Apple y Google. Una notificación puede mostrar el nombre de quien escribió y el comienzo del mensaje, y usted elige qué notificaciones recibe. La aplicación para Mac y las computadoras conectadas mantienen la sesión iniciada en el dispositivo. Al eliminar su cuenta (opción también disponible en las aplicaciones) se cierra la sesión en todos los dispositivos.",
        ],
      },
      {
        id: "gdpr",
        heading: "11. Sus derechos conforme al RGPD",
        blocks: [
          "Si se encuentra en el EEE o en el Reino Unido, puede solicitar el acceso, la rectificación, la supresión, la limitación del tratamiento y la portabilidad, así como oponerse al tratamiento, y puede presentar una reclamación ante su autoridad de control. Para los datos de cuenta, contáctenos directamente. También puede corregir su perfil y eliminar su cuenta usted mismo desde la aplicación. Para los datos personales contenidos en el Contenido del Espacio de Trabajo, contacte con los propietarios o administradores del espacio de trabajo, que es su responsable del tratamiento. Remitiremos a ese espacio de trabajo las solicitudes que recibamos y le prestaremos asistencia como encargado del tratamiento. Para lo que tratamos como responsable del tratamiento conforme a la Sección 6, escríbanos directamente.",
        ],
      },
      {
        id: "lgpd",
        heading: "12. Sus derechos conforme a la LGPD",
        blocks: [
          "Si se encuentra en Brasil, la Lei Geral de Proteção de Dados le otorga los derechos correspondientes: confirmación de la existencia del tratamiento, acceso, corrección, anonimización, bloqueo o eliminación, portabilidad, información sobre el uso compartido y revocación del consentimiento. Las solicitudes se tramitan por los mismos canales que en la Sección 11, y puede presentar una petición ante la ANPD. Nuestro equipo de privacidad, al que puede escribir en privacy@agentes.chat, actúa como nuestro punto de contacto (encarregado).",
        ],
      },
      {
        id: "dpa",
        heading: "13. Términos de tratamiento de datos",
        blocks: [
          "Los términos conforme a los cuales tratamos el Contenido del Espacio de Trabajo para su espacio de trabajo figuran en la Sección 9 de los Términos de uso: https://agentes.chat/es/terms#data-protection. Incluyen las Cláusulas Contractuales Tipo, el Anexo del Reino Unido (UK Addendum) y las cláusulas contractuales tipo de Brasil, y se aplican a todos los espacios de trabajo, sin nada que solicitar ni firmar.",
        ],
      },
      {
        id: "cookies",
        heading: "14. Cookies y almacenamiento local",
        blocks: [
          "El espacio de trabajo utiliza cookies y almacenamiento local para mantener su sesión iniciada, proteger los formularios y recordar preferencias como el tema y el idioma. El sitio público agentes.chat recuerda el idioma que usted eligió. Ambos utilizan además las cookies de analítica que se describen más abajo. Nosotros no instalamos cookies publicitarias, pero en las apps web y para Mac, mientras la analítica de la app está activada, Microsoft Clarity instala sus propias cookies y las de Microsoft, que Microsoft puede utilizar en distintos sitios y para publicidad.",
          "**Cookies de analítica:** el sitio público y la app comparten cookies de Himetrica, instaladas en nuestro propio dominio (hm_vid, hm_sid, hm_sts, hm_ref y hm_utm). Guardan un identificador aleatorio de visitante hasta 12 meses, su visita hasta 30 minutos después de su última actividad, y el sitio y la campaña de donde usted llegó hasta que cierra el navegador. La app para teléfono guarda los identificadores del visitante y de la visita, y los datos de analítica aún no enviados, en su propio almacenamiento. Donde la analítica de la app espera su permiso (Sección 3), la app no guarda nada de esto antes de recibirlo. Si desactiva la analítica de la app, la app elimina estas cookies e identificadores y deja de utilizarlos mientras tenga la sesión iniciada. Sus visitas posteriores al sitio público reciben otros nuevos, que no se vinculan a su cuenta. Si su navegador envía una señal Do Not Track o Global Privacy Control, ni el sitio público ni la app utilizan estas cookies en él. En el Espacio Económico Europeo, el Reino Unido y Suiza, y cuando no podemos saber su país, el sitio público solo las utiliza después de que usted lo acepte. Si usted llegó por un enlace de referido, una sola pregunta vale para estas cookies y para la cookie de referido. El sitio guarda su respuesta en su dispositivo durante 6 meses. Para retirar su sí y olvidar cualquier referido, abra https://agentes.chat/es/privacy?forget-referral#cookies. También puede eliminar o bloquear las cookies en su navegador.",
          "**Cookie de referido:** cuando usted abre un enlace de referido de agentes.chat, nuestro servicio de facturación guarda el referido en una cookie en su navegador durante 60 días, para que la persona dueña del enlace reciba el crédito si usted se suscribe. En el Espacio Económico Europeo, el Reino Unido y Suiza, solo la establecemos después de que usted lo acepte en agentes.chat. Mientras esa cookie dure, el sitio también guarda en su dispositivo el descuento del enlace, para mostrarle los precios con descuento. Olvidar el referido elimina ambos. Para olvidar el referido en este dispositivo, abra https://agentes.chat/es/privacy?forget-referral#cookies.",
        ],
      },
      {
        id: "children",
        heading: "15. Menores",
        blocks: [
          "El Servicio es una herramienta de trabajo para adultos. No está dirigido a menores de 18 años, y no recopilamos a sabiendas sus datos personales. Si cree que un menor nos ha proporcionado datos personales, escriba a privacy@agentes.chat y los eliminaremos.",
        ],
      },
      {
        id: "changes",
        heading: "16. Cambios en esta política",
        blocks: [
          "Podemos actualizar esta política. La versión vigente se encuentra siempre en esta página. Si una traducción difiere de la versión en inglés, prevalece la versión en inglés, salvo que la ley disponga otra cosa.",
        ],
      },
      {
        id: "contact",
        heading: "17. Contacto",
        blocks: [
          "AGENTESCHAT, LLC, que opera bajo el nombre comercial agentes.chat. Notificaciones: 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · privacy@agentes.chat. Las consultas sobre protección de datos de la UE, el Reino Unido y Brasil llegan a nuestro equipo de privacidad en la misma dirección. Para obtener ayuda con el Servicio, escriba a support@agentes.chat. Para cualquier otro asunto, escriba a hello@agentes.chat.",
        ],
      },
    ],
  },
};
