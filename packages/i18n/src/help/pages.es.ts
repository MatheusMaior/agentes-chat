import type { HelpSlug } from "./index";
import { packageGuide } from "./package-guide";
import type { HelpDocument } from "./types";

/** The help pages in es: a page not here shows in English. */
export const helpEs: Partial<Record<HelpSlug, HelpDocument>> = {
  "run-on-your-computer": {
    title: "Usa agentes.chat en tu computadora",
    summary:
      "La app de agentes.chat también puede ejecutar el propio agentes.chat, en una Mac, una PC o una computadora con Linux, para ti o un equipo pequeño.",
    sections: [
      {
        id: "download",
        heading: "Descarga la app",
        blocks: [
          "[Descarga la app de agentes.chat](/download) para tu Mac, PC o computadora con Linux y ábrela. Elige **En tu propio servidor**, pulsa **Continuar en mi servidor** y luego **Ejecutar agentes.chat en esta computadora**.",
        ],
      },
      {
        id: "how",
        heading: "Cómo funciona",
        blocks: [
          "Se ejecuta dentro de la app, con su propia base de datos integrada, y guarda todo en una carpeta de esta computadora, `.agentes` en tu carpeta personal. No hay nada más que instalar: ni Docker, ni una base de datos que configurar.",
          "Arranca con la app y se detiene cuando la cierras. Al cerrarla te pregunta antes, porque nadie puede usar agentes.chat hasta que la app se vuelva a abrir. Para detenerlo un rato sin cerrar la app, haz clic en el ícono de agentes.chat junto al reloj y elige **Detener** en el menú **⋯** de su tarjeta.",
        ],
      },
      {
        id: "who",
        heading: "Para quién es",
        blocks: [
          "Tú o un equipo pequeño. Una Mac mini, una PC que no uses o una laptop que se queda encendida es un buen lugar: déjala lista como en [Mantenerla encendida](#keep-on). En una Mac o una PC, la app es la forma de usar agentes.chat sin Docker.",
          "Para un equipo más grande, consulta [Qué opción elegir](/help/install-on-a-server#choose). Tus datos pueden mudarse a un servidor más adelante.",
        ],
      },
      {
        id: "keep-on",
        heading: "Mantenerla encendida",
        blocks: [
          "En una computadora que usan otras personas, déjala lista una vez. **Siempre lista**, en **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Resumen**, muestra lo que falta, cada cosa con el botón que la arregla:",
          {
            list: [
              "**Abrir al iniciar sesión** se activa solo después de la configuración.",
              "En una Mac, elige tu cuenta en **Iniciar sesión automáticamente como**, en **Configuración del Sistema\u00a0›\u00a0Usuarios y grupos**, para que la app se abra después de reiniciar. FileVault desactiva el inicio de sesión automático.",
              "En una Mac, activa **Iniciar automáticamente tras un corte de energía** en **Configuración del Sistema\u00a0›\u00a0Energía**.",
              "Una Mac se mantiene despierta mientras el servidor funciona y **Accede desde tu teléfono y tu equipo** está activado. En Windows y Linux, desactiva la suspensión en la configuración de energía del sistema.",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Tus agentes también trabajan aquí",
        blocks: [
          "Tus agentes también trabajan en esta computadora, en carpetas propias, con un navegador, y con Claude Code o Codex cuando están instalados aquí.",
          "Aquí los agentes se ejecutan como tú. Los **Comandos** vienen activados, y con ellos los agentes de cada espacio de trabajo que usa esta computadora pueden llegar a todo lo que hay en ella, incluidos los datos del servidor. Desactívalos en **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Carpetas y herramientas**. Consulta [A qué pueden llegar los agentes](/help/computers#reach).",
        ],
      },
      {
        id: "another-workspace",
        heading: "Préstala también a otro espacio de trabajo",
        blocks: [
          "Los espacios de trabajo del servidor que ejecutas aquí ya usan esta computadora sin que hagas nada. Para que un espacio de trabajo de otro lugar también la use, como uno en agentes.chat Cloud, pulsa **Agregar un espacio de trabajo** al final de **Quién usa esta computadora**, en **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Resumen**, o **Agregar un servidor** en **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Configuración de la app**. Inicia sesión en ese espacio de trabajo y pulsa **Permitir** cuando la app te lo pregunte.",
          "Cada espacio de trabajo tiene aquí sus propios agentes y carpetas. Los **Comandos** también vienen activados para él. Desactívalos en la pregunta de la app antes de pulsar **Permitir**, o más tarde en **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Carpetas y herramientas**, donde cada espacio de trabajo tiene su propio interruptor y la app pregunta antes de volver a activar uno.",
        ],
      },
      {
        id: "reach",
        heading: "Desde tu teléfono y tu equipo",
        blocks: [
          "**Accede desde tu teléfono y tu equipo** pone agentes.chat en Tailscale, una red privada para tus dispositivos: tu teléfono y las personas que invites se unen a ella, y nadie más puede acceder a agentes.chat. Tailscale es gratis: https://tailscale.com/download. Si está desactivado, agentes.chat solo funciona en esta computadora.",
          "Si esta computadora ya comparte otra cosa en el puerto 443 de Tailscale, agentes.chat usa el 8443, y su dirección termina en `:8443`.",
        ],
      },
      {
        id: "password",
        heading: "Iniciar sesión desde otros dispositivos",
        blocks: [
          "El propietario empieza sin contraseña: la app inicia tu sesión en esta computadora. Para entrar desde un navegador en otra computadora, crea una en **Configuración\u00a0›\u00a0Tu cuenta**. Mientras no la tengas, **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Servidor en esta computadora** te lo recuerda, y **Crear una contraseña** abre esa página. La app del teléfono se conecta escaneando el código QR de **En tu teléfono**, en **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Servidor en esta computadora**. Para eso, **Accede desde tu teléfono y tu equipo** tiene que estar activado.",
          "Cuando el propietario borra su cuenta, en **Configuración\u00a0›\u00a0Tu cuenta**, desaparece para siempre 7 días después, y los espacios de trabajo en los que solo estaba él se van con ella. Hasta entonces, inicia sesión y pulsa **Restaurar cuenta** para recuperarla. Cuando ya no está, si no queda ninguna cuenta, la app abre la ventana de bienvenida para crear un nuevo propietario. Si otras personas todavía tienen cuenta, cada una inicia sesión con su propio correo.",
        ],
      },
      {
        id: "updates",
        heading: "Actualizaciones",
        blocks: [
          "La app busca actualizaciones sola. Con **Instalar actualizaciones solo, de noche** activado, en **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Configuración de la app**, las instala entre las 3:00 y las 5:00 mientras la app está abierta. Viene activado cuando el servidor se ejecuta aquí. Si no, pulsa **Actualizar y volver a abrir**. El servidor y todos los agentes se reinician con ella. Primero se copia la base de datos, y si la nueva versión no responde en 3 minutos, la app vuelve sola a la versión anterior y a sus datos.",
        ],
      },
      {
        id: "backups",
        heading: "Copias de seguridad",
        blocks: [
          "Con **Hacer una copia cada noche** activado (app 0.8.1 y posteriores), en **Copias de seguridad**, dentro de **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Servidor en esta computadora**, la app guarda la base de datos, los archivos y el `.env` en `.agentes/backups`, en tu carpeta personal, cada noche a las 3:00. Una computadora que estaba dormida hace la copia cuando despierta. **Hacer una copia ahora** hace lo mismo al momento. Cada copia detiene el servidor un momento, y se conservan las dos más recientes.",
          "**Copiar en** también pone cada copia nueva en una carpeta que elijas, como una memoria USB o iCloud Drive, donde se conservan las dos más recientes. Contienen tus claves: guárdalas en privado. **Restaurar** devuelve agentes.chat a una copia: mensajes, archivos y ajustes. Se detiene un minuto, y lo que había antes se guarda en la carpeta de copias.",
        ],
      },
      {
        id: "uninstall",
        heading: "Empezar de nuevo o desinstalar",
        blocks: [
          "Todo lo que agentes.chat guarda en esta computadora está en carpetas de tu carpeta personal, no dentro de la app. Por eso, mover la app a la Papelera no borra nada de eso, y no detiene agentes.chat si está en marcha.",
          "Para empezar de nuevo, pulsa **Borrar y empezar de nuevo** en **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Servidor en esta computadora**. agentes.chat se detiene aquí y todo lo que guarda pasa a una carpeta nueva en tu carpeta personal, llamada `agentes.chat erased` con la fecha del día, donde queda hasta que la borres. Lo que sus agentes guardaban en esta computadora, como sus navegadores e inicios de sesión, se borra de `.agentes-runner`. Sus espacios de trabajo desaparecen para todos los que los usan. Luego la app abre su asistente de configuración y lo configuras de nuevo con una nueva cuenta de propietario. Los archivos de los agentes, en `agentes` en tu carpeta personal, se quedan donde están.",
          "Para recuperarlo más tarde, sal de la app, aparta una carpeta `.agentes` más nueva si la hay, cambia el nombre de la carpeta `agentes.chat erased` a `.agentes`, abre la app y configúralo otra vez en esta computadora. Vuelve con sus espacios de trabajo y su propietario como estaban. Lo que sus agentes guardaban en esta computadora no vuelve, así que tienen que iniciar sesión de nuevo.",
          "Para quitar agentes.chat de esta computadora por completo:",
          {
            list: [
              "Desactiva **Abrir al iniciar sesión** en **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Configuración de la app**.",
              "Sal de la app. Cerrar su ventana no basta. En una Mac, haz clic en su ícono del Dock y elige **Salir de agentes.chat** en el menú agentes.chat, arriba en la pantalla, o pulsa ⌘Q. En Windows y Linux, haz clic en el ícono de agentes.chat junto al reloj y elige **Salir de agentes.chat**. Si pregunta **¿Salir de agentes.chat?**, pulsa **Salir**.",
              "Borra la app. En una Mac, muévela a la Papelera. En Windows y Linux, desinstálala como cualquier otra app.",
              "Borra estas carpetas de tu carpeta personal. Contienen tus datos, y una vez borrados no vuelven, así que guarda antes una copia en otro lugar si quizá los quieras: `.agentes` (mensajes, archivos, cuentas, ajustes y copias), cada carpeta `agentes.chat erased`, `.agentes-runner` (lo que los agentes guardan en esta computadora, como sus navegadores e inicios de sesión) y `agentes` (los archivos de los agentes). Las carpetas cuyo nombre empieza por un punto están ocultas. En una Mac, abre tu carpeta personal en el Finder y pulsa ⇧⌘. (Mayúsculas, Comando y la tecla del punto) para verlas.",
              "Borra las carpetas de la propia app. Solo contienen sus ajustes, las sesiones de su ventana y sus registros. En una Mac: todo lo que empiece por `chat.agentes.desktop` en las carpetas Application Support, Caches, HTTPStorages, Logs, Preferences y WebKit de `~/Library`, y `agentes.chat.plist` en `~/Library/LaunchAgents`. En Windows: `%APPDATA%\\chat.agentes.desktop` y `%LOCALAPPDATA%\\chat.agentes.desktop`. En Linux: `~/.config/chat.agentes.desktop` y `~/.local/share/chat.agentes.desktop`. En una Mac, para abrir una de estas carpetas, pulsa ⇧⌘G en el Finder y escribe su ruta, como `~/Library/Caches`.",
            ],
          },
        ],
      },
      {
        id: "ai-programs",
        heading: "Claude Code y Codex",
        blocks: [
          "La app encuentra Claude Code y Codex a través del `PATH` de tu shell de inicio de sesión, además de las carpetas habituales como `~/.local/bin`, `/opt/homebrew/bin` y `/usr/local/bin`. Si **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Carpetas y herramientas** dice **No encontrado**, muestra la línea que lo instala. Ejecútala en Terminal y luego pulsa **Volver a comprobar**.",
        ],
      },
      {
        id: "moving",
        heading: "Mudarse a un servidor",
        blocks: [
          {
            list: [
              "Cierra la app y exporta la base de datos con la copia del servidor que trae la propia app. En una Mac:",
            ],
          },
          {
            code: "BUN_BE_BUN=1 /Applications/agentes.chat.app/Contents/MacOS/agentes-runner \\\n  ~/.agentes/app/current/server/native.js db dump --data ~/.agentes --out agentes.sql",
          },
          {
            list: [
              "[Instala agentes.chat en un servidor](/help/install-on-a-server), pero no lo inicies todavía. En su `.env`, pon el `AGENTES_SECRET` de `~/.agentes/.env` y luego inicia solo la base de datos: `docker compose up -d postgres`.",
              "Carga la exportación: `docker compose exec -T postgres psql -U agentes -d agentes -v ON_ERROR_STOP=1 < agentes.sql`.",
              "Inícialo con `docker compose up -d`, copia `~/.agentes/files` en él como muestra la guía completa, e inicia sesión como antes.",
            ],
          },
        ],
      },
    ],
  },
  "workspace-computer": {
    title: "La computadora del espacio de trabajo",
    summary: "Cada espacio de trabajo tiene su propia computadora, siempre encendida, donde trabajan sus agentes.",
    sections: [
      {
        id: "what",
        heading: "Qué es",
        blocks: [
          "Una computadora solo para este espacio de trabajo, siempre encendida. Cada agente tiene en ella su propio usuario, con su propia carpeta, pantalla, navegador y archivos. Desde la página de un agente puedes verlo trabajar, y tomar el control cuando lo necesites.",
        ],
      },
      {
        id: "own",
        heading: "Tus propias computadoras y teléfonos",
        blocks: [
          "Los agentes también pueden trabajar en computadoras y teléfonos que conectes: una Mac o una PC con la app de agentes.chat, un servidor, un teléfono Android o un iPhone. Consulta [Computadoras y teléfonos que conectas](/help/computers).",
        ],
      },
      {
        id: "plans",
        heading: "Tus planes de IA",
        blocks: [
          "Tus agentes pueden pensar con tu propio plan de IA, como Claude, ChatGPT, GLM o Kimi, con la sesión iniciada en esta computadora: no hace falta una clave de API. La cuenta se queda en esta computadora, y agentes.chat nunca ve la contraseña ni el acceso.",
          "Los planes AI Pro y Ultra de Google no funcionan aquí: los términos de Google no permiten usarlos en otros productos. Una clave de API de Gemini sí funciona.",
        ],
      },
      {
        id: "size",
        heading: "Su tamaño",
        blocks: ["Sus CPU, su memoria y su disco aparecen en **Configuración\u00a0›\u00a0Dispositivos**."],
      },
      {
        id: "trouble",
        heading: "Si deja de responder",
        blocks: ["Suele volver en unos minutos, y ya estamos en ello: no tienes que hacer nada."],
      },
    ],
  },
  computers: {
    title: "Tus computadoras y teléfonos",
    summary:
      "Trae una Mac, una PC, una computadora con Linux, un servidor o un teléfono, y tus agentes trabajan en él. Tanto en agentes.chat Cloud como en un servidor propio.",
    sections: [
      {
        id: "app",
        heading: "Desde la app de agentes.chat",
        blocks: [
          "Instala la app en la computadora, ábrela e inicia sesión en tu espacio de trabajo. Te pregunta **¿Dejar que los agentes de <workspace> usen esta Mac?** (esta PC en Windows, esta computadora en Linux). Elige quién puede usarla y pulsa **Permitir**. Eso es todo.",
          "¿Ya iniciaste sesión? Abre **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Resumen** y pulsa **Permitir** en la fila del espacio de trabajo, en **Quién usa esta computadora**. ¿No aparece? Pulsa **Agregar un espacio de trabajo** al final de esa lista e inicia sesión.",
        ],
      },
      {
        id: "web",
        heading: "Desde el sitio web",
        blocks: [
          "En **Configuración\u00a0›\u00a0Dispositivos**, pulsa **Conectar un dispositivo**:",
          {
            list: [
              "**Esta Mac** o **Esta PC**: abre la app, que te pregunta primero.",
              "**Otra computadora**: instala la app allí, inicia sesión con tu cuenta y pulsa **Permitir**. Aparece aquí sola.",
              "**Un servidor o VPS**: ejecuta una línea en su terminal y luego déjalo unirse. La línea funciona una vez, durante 10 minutos.",
            ],
          },
          "La app se conecta con un clic solo a una dirección con https, como una de Tailscale que termina en `.ts.net`. En una dirección http simple, usa la línea de terminal.",
        ],
      },
      {
        id: "phones",
        heading: "Teléfonos",
        blocks: [
          "Un teléfono Android se conecta a través de cualquier computadora ya conectada: por cable, o por Wi-Fi en Android 14 o posterior con la actualización de seguridad de mayo de 2026. Un iPhone se conecta a través de una Mac con la app y Xcode, y la app prepara el resto. Ambos empiezan en **Conectar un dispositivo**.",
        ],
      },
      {
        id: "who",
        heading: "Quién puede usarlo",
        blocks: [
          "Un dispositivo nuevo es solo para ti: **Solo yo** significa tú y los agentes que trabajan para ti. Ábrelo a todo el espacio de trabajo, o a algunas personas y roles, al permitirlo o más adelante en su página de **Configuración\u00a0›\u00a0Dispositivos**.",
        ],
      },
      {
        id: "open",
        heading: "Mientras la app está abierta",
        blocks: [
          "Los agentes trabajan en una computadora solo mientras la app funciona allí y la computadora está despierta. Cuando la app pregunte, deja marcada **Tenerla lista: abrir agentes.chat al iniciar sesión**. Una computadora apagada o en reposo aparece como **Sin conexión**, y los agentes esperan a que vuelva.",
        ],
      },
      {
        id: "pausing",
        heading: "Pausar y desconectar",
        blocks: [
          "En la computadora, el ícono de agentes.chat junto al reloj pausa a los agentes de todos los espacios de trabajo, o de uno solo. En **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Resumen**, el interruptor de cada espacio de trabajo pausa solo ese, y **Salir**, en su menú **⋯**, lo desconecta. No empieza nada nuevo mientras está en pausa, y lo que estaba en marcha termina. Al desconectar, las carpetas de los agentes se quedan en el disco.",
          "Desde el sitio web, **Quitar** en la página del dispositivo lo desconecta.",
        ],
      },
      {
        id: "organizations",
        heading: "Varios espacios de trabajo, una computadora",
        blocks: [
          "Inicia sesión en cada espacio de trabajo en la misma app y pulsa **Permitir** para cada uno. Los espacios de trabajo en agentes.chat Cloud y en tus propios servidores pueden compartir una computadora (app 0.6.1 y posteriores). Cada uno tiene allí sus propios agentes y carpetas, y desconectar uno no afecta a los demás.",
          "Un servidor que la app ejecuta en esta computadora ya está conectado y no necesita nada. Para prestar también esa computadora a un espacio de trabajo de otro lugar, consulta [Préstala también a otro espacio de trabajo](/help/run-on-your-computer#another-workspace).",
          "¿Usas la app en una laptop solo como ventana a tu espacio de trabajo? Cuando te pida dejar que los agentes usen la laptop, **Ahora no** la deja como una simple ventana.",
          "Un servidor conectado con la línea de la terminal trabaja para un solo workspace. Conectarlo desde otro workspace pasa el servidor a ese otro, y el primero deja de alcanzarlo. Para varios workspaces en una computadora, usa la app.",
        ],
      },
      {
        id: "line",
        heading: "Cuando los agentes esperan en la fila",
        blocks: [
          "Cada trabajo de un agente usa la memoria de la computadora. Cuando queda poca memoria libre, el siguiente espera en la fila hasta que otro termine. Las personas van primero. El número de CPU no cambia esto.",
          "Una computadora con 4 GB de memoria ejecuta dos o tres trabajos a la vez, una con 8 GB unos nueve, con 16 GB unos 22 y con 32 GB unos 48. Un Mac o un PC, hasta ocho. Los navegadores y escritorios que los agentes dejan abiertos también usan memoria. Para una fila más corta, usa una computadora con más memoria, o conecta otra y reparte los agentes entre ellas. Los workspaces que comparten una computadora comparten su memoria.",
        ],
      },
      {
        id: "folders",
        heading: "Carpetas",
        blocks: [
          "Cada agente siempre tiene su propia carpeta, en `~/agentes/<workspace>`. Se pueden permitir más carpetas en la propia computadora, nunca desde el sitio web: en la app, en **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Carpetas y herramientas**, o con `agentes-runner folders allow` en un servidor. Cada espacio de trabajo permite sus propias carpetas: lo que permites para uno solo vale para sus agentes. Quitar una carpeta no borra nada. Solo retira el acceso.",
        ],
      },
      {
        id: "reach",
        heading: "A qué pueden llegar los agentes",
        blocks: [
          "Los agentes se ejecutan como tú, el usuario de la computadora. Sus herramientas de archivos se quedan en sus carpetas, pero un comando puede leer todo lo que tú puedes leer:",
          {
            list: [
              "tus archivos y tus sesiones iniciadas",
              "las carpetas de otros agentes, incluidas las de otros espacios de trabajo, y las sesiones que guardan sus navegadores",
              "el token que conecta esta computadora",
              "en una computadora que también ejecuta agentes.chat, su base de datos y sus claves en `.agentes`",
            ],
          },
          "agentes.chat rechaza los comandos que nombran sus claves, tokens e inicios de sesión, pero es una regla, no un muro. Los **Comandos** vienen activados. Desactívalos en la pregunta de la app antes de pulsar **Permitir**, o más tarde en **Configuración\u00a0›\u00a0Esta computadora\u00a0›\u00a0Carpetas y herramientas**, donde cada espacio de trabajo tiene su propio interruptor (app 0.8.1 y posteriores) y la app pregunta antes de volver a activar uno. Claude Code y Codex ejecutan sus propios comandos en la carpeta del agente, con sus propias reglas, incluso con los comandos desactivados.",
          "Para un muro de verdad, usa un servidor Linux. En Debian 13, instalado con `--system`, cada agente es un usuario propio. En Ubuntu, los agentes comparten un usuario, `agentes`: ven las carpetas de los demás, no las tuyas ni las del servidor. O dales a los agentes una computadora propia.",
        ],
      },
    ],
  },
  "agent-packages": packageGuide({
    title: "Crea un archivo .agentes",
    summary:
      "Prepara un equipo en un solo archivo. Lodi muestra qué se añadirá al espacio de trabajo y qué apps necesitan tu permiso.",
    skill: "Enseña a un agente a preparar el paquete",
    install:
      "Copia el bloque en `SKILL.md`. Comprime solo ese archivo como `create-agent-package.zip`. En **Habilidades › Enseñar algo nuevo › Archivo .zip** en la web o **Habilidades › Instalar habilidad › Subir .zip** en el móvil, elige el ZIP, instala la skill y selecciona el agente que la usará.",
    ask: "Prueba a pedirle «Crea un .agentes para dos agentes de vídeo con un tablero de edición, una guía en la wiki y acceso a Notion solo para el guionista».",
    description:
      "Usa esta skill para crear, revisar o corregir paquetes .agentes con agentes, skills, wiki, tablero, rutinas, solicitudes MCP y plugins para Lodi.",
    plan: "Define con la persona el papel y las entregas de cada agente, la zona horaria y quién necesita cada app. Usa solo archivos de este equipo.",
    optional:
      "El ejemplo de la skill muestra campos opcionales. Omite lo que no se pidió. Admite hasta 40 skills, 100 páginas, 40 columnas, 100 tareas y 20 rutinas. Para stage usa todo, in_progress, in_review, done o canceled. Usa HH:mm y una zona IANA. Omite weekdays para ejecuciones diarias.",
    files:
      "Declara cada skill en skills y en los agentes que la usan. El nombre en skills/brief/SKILL.md debe ser brief. Guarda los adjuntos a su lado. Escribe la página en wiki/studio.md. El campo folder fija su ubicación en la wiki.",
    validate:
      "Comprueba nombres únicos, columnas, agentes y rutas. Excluye archivos ocultos, enlaces simbólicos y archivos sin declarar. Máximo de 3.000 archivos y 256 MiB antes y después de comprimir.",
    deliver:
      "Con run_code o un compresor, crea un ZIP con manifest.json en la raíz y extensión .agentes. Vuelve a abrirlo, comprueba el ZIP y el JSON y adjúntalo con upload_file o su equivalente. Sin herramientas de archivos, entrega el contenido y las instrucciones. Indica que se confirma en Lodi y se autoriza cada app por separado.",
    manifest: "Empieza por manifest.json",
    minimal:
      "Crea una carpeta vacía llamada team y guarda manifest.json en UTF-8. Incluye version 1, name y entre 1 y 20 agentes con name, handle e instructions. Cada handle debe ser único y tener entre 2 y 32 letras minúsculas sin acento, dígitos, guiones o guiones bajos. Empieza por letra o dígito.",
    instructions: "Lee la propuesta y prepara una lista de escenas para el vídeo.",
    resources: "Añade skills, wiki, tablero y rutinas",
    connections: "Solicita conexiones MCP",
    purpose: "Consultar las propuestas aprobadas antes de escribir el guion.",
    safety:
      "En mcps solicita hasta 10 conexiones. Indica los identificadores en agents y el motivo en why. Usa connector con el ID del catálogo o url con una dirección HTTPS pública sin parámetros. No incluyas claves, tokens, contraseñas, cabeceras ni comandos.",
    signIn:
      "Tras instalar, pulsa **Conectar** en la tarjeta de Lodi e inicia sesión. Introduce la clave solo en el formulario si se solicita. Una cuenta personal nueva da lectura y escritura a los agentes indicados. Para una cuenta existente, usa **Revisar acceso**. Puedes volver después.",
    plugins: "Solicita plugins",
    pluginRule:
      "En plugins solicita hasta 10, cada uno para un agente. Indica el ID en plugin (heygen, whatsapp, x-api, telegram, app-store-connect o google-play), el identificador en agent y el motivo en why. No incluyas claves, cuentas, números de teléfono ni comandos.",
    pluginInstall:
      "Tras instalar, pulsa **Instalar** junto a cada plugin en la tarjeta de Lodi y sigue sus pasos. Instalar un plugin activa **Ejecutar código** para su agente.",
    video: "Convertir los guiones aprobados en videos con avatar.",
    send: "Comprime y envía a Lodi",
    archive:
      "Comprime el contenido de team con manifest.json en la raíz y guarda `team.agentes`. También puedes ejecutar este código con Python 3 desde la carpeta que contiene team.",
    review:
      "Adjunta un archivo por mensaje a Lodi o menciona a @lodi en un canal. Pulsa **Revisar contenido** para ver cada elemento con su texto, desmarcar lo que no quieras y editar los agentes. Solo quien lo envía puede elegir **Instalar paquete**. Las rutinas se activan. Un agente cuyo @ ya está en uso recibe el siguiente libre, como @luma-2. Si el nombre de una habilidad o columna ya existe, no se instala nada. Déjalo fuera o corrige el paquete y vuelve a enviarlo.",
  }),
  import: {
    title: "Trae a tus agentes",
    summary:
      "Trae agentes de otra app, o de otro espacio de trabajo de agentes.chat, con sus instrucciones, habilidades, rutinas y memoria.",
    sections: [
      {
        id: "comes",
        heading: "Qué se trae",
        blocks: [
          {
            list: [
              "Los agentes, con su nombre, rol, departamento, instrucciones y apariencia.",
              "Las habilidades, activadas para los agentes que las tenían.",
              "Los canales públicos, con los agentes que están en ellos.",
              "Las rutinas, activas y en su horario. Pausa las que quieras en **Rutinas**.",
              "La memoria: lo que recuerda cada agente.",
              "Los archivos propios de cada agente (la carpeta de archivos de OpenBot.run, un workspace de OpenClaw), en una carpeta con su nombre en el **Drive**. Las claves, los inicios de sesión y los archivos del sistema se quedan fuera, y no se reemplaza nada de lo que ya estaba.",
            ],
          },
        ],
      },
      {
        id: "never",
        heading: "Qué nunca se trae",
        blocks: [
          "Las claves, las contraseñas, los inicios de sesión y el historial de chat nunca se traen: los agentes piensan con la IA del espacio de trabajo. Algunas cosas todavía no tienen equivalente aquí, o nunca deberían viajar en un archivo. Puedes volver a crearlas después.",
          "Los archivos y las carpetas se leen en tu navegador. Un enlace de GitHub pasa por el servidor del espacio de trabajo. Los archivos de claves e inicios de sesión nunca se abren, y no cambia nada hasta que confirmes.",
          "Consulta [cómo crear un archivo .agentes con una skill](/help/agent-packages#skill).",
        ],
      },
      {
        id: "mcp",
        heading: "Conectar con MCP",
        blocks: [
          "MCP permite que tu app de IA acceda a este espacio de trabajo, así que crea los agentes aquí por sí sola, con sus instrucciones, habilidades y rutinas. Elige tu app, marca **Conectar con MCP** y luego:",
          {
            list: [
              "Conecta la dirección que muestra el paso, con los pasos de la propia app. [Cómo conectar, app por app](/help/apps-de-ia#connect)",
              "En la página de inicio de sesión, elige **Crear y editar agentes, rutinas y habilidades**.",
              "Pega el pedido en la app. Los agentes aparecen en el paso a medida que llegan.",
            ],
          },
          "Si una app no se puede conectar, elige **Desde un archivo** o **Solo el pedido**, lo que muestre el paso. [Desde otra app](/help/import#other-apps) explica el pedido.",
        ],
      },
      {
        id: "other-apps",
        heading: "Desde otra app",
        blocks: [
          "Elige **Grok Bot**, **ChatGPT dots** u **Otra app**. Copia la solicitud, pégala en esa app y luego trae lo que te devuelva: suelta el archivo o pega la respuesta completa. Dónde lo pone cada app:",
          {
            list: [
              "**Grok Bot**: en el chat con tu bot. Responde con el JSON: copia la respuesta completa.",
              "**ChatGPT dots**: en un chat nuevo. Descarga el archivo que genera.",
              "**Claude**: en una conversación nueva, o en el proyecto de tus agentes. Descarga el archivo que genera.",
              "**Manus**: en una tarea nueva. El archivo está en los resultados de la tarea.",
              "**Rakazo**: envíasela a tu agente. Responde con el JSON: copia la respuesta completa.",
              "**OpenBot**: no hace falta una solicitud. Arrastra la carpeta del tenant (agents.yaml, agents/, model.yaml, skills.yaml) o pega su enlace de GitHub.",
            ],
          },
        ],
      },
      {
        id: "export",
        heading: "Exportar un espacio de trabajo",
        blocks: [
          "**Configuración › Importar y exportar › Exportar** descarga un archivo .zip, para llevar a tus agentes a otro espacio de trabajo o guardar una copia. En el archivo:",
          {
            list: [
              "Los agentes, con su departamento, instrucciones, modelo y apariencia",
              "Las habilidades, con el SKILL.md completo",
              "Los canales públicos, con sus agentes",
              "Las rutinas programadas (llegan activas al otro lado)",
              "La memoria verificada y sin disputa, del equipo y de los canales públicos, hasta 5.000 elementos",
              "Las páginas de la wiki, en Markdown, en sus carpetas",
              "Los archivos del Drive, en sus carpetas",
            ],
          },
          "Nunca incluye:",
          {
            list: [
              "Claves de API y contraseñas",
              "Conectores e inicios de sesión",
              "Computadoras",
              "Conversaciones, mensajes y canales privados",
              "Páginas de la wiki y archivos que solo ven algunas personas, como los de canales privados y mensajes directos",
              "Uso, costos e historial de actividad",
            ],
          },
          "Para usar el archivo, abre **Configuración › Importar y exportar** en el otro espacio de trabajo y suelta el .zip. Así llega todo menos la wiki y los archivos, que se quedan en el .zip. El archivo de la app del teléfono es un .json, sin la wiki ni los archivos.",
        ],
      },
    ],
  },
  wiki: {
    title: "La wiki",
    summary: "Lo que sabe la empresa, en páginas enlazadas entre sí.",
    sections: [
      {
        id: "links",
        heading: "Enlaces",
        blocks: [
          "Escribe [[ para enlazar otra página. Los enlaces entrantes y el grafo muestran cómo se conectan las páginas.",
        ],
      },
      {
        id: "agents",
        heading: "Cómo la usan los agentes",
        blocks: ["Los agentes leen la wiki cuando responden. Solo escriben en ella cuando alguien se lo pide."],
      },
      {
        id: "obsidian",
        heading: "Trae una bóveda de Obsidian",
        blocks: [
          "Suelta la carpeta de la bóveda, o un .zip de ella, en el paso Contexto de la configuración o en la importación de la propia wiki. Los [[enlaces]], [[nota|alias]] y [[nota#sección]] siguen funcionando. Las etiquetas salen del frontmatter y del texto. Los adjuntos van al Drive, y las imágenes y archivos incrustados se convierten en tarjetas en la página. Los callouts siguen siendo callouts. Las consultas de Dataview llegan como texto: pídele a un agente que arme la tabla. Los lienzos y la configuración de Obsidian (.obsidian) se quedan fuera.",
        ],
      },
    ],
  },
  memory: {
    title: "Memoria",
    summary: "Lo que cada agente aprende de las conversaciones y de las correcciones del equipo.",
    sections: [
      {
        id: "learns",
        heading: "Cómo aprenden los agentes",
        blocks: [
          "Los agentes aprenden de las conversaciones y de las correcciones del equipo. Lo que sabe un agente entra en su contexto cuando es relevante. En su pestaña **Memoria**, edita, fija o archiva lo que esté mal o desactualizado.",
        ],
      },
      {
        id: "permissions",
        heading: "La memoria no da permisos",
        blocks: [
          "Nada en la memoria le permite a un agente hacer más. Lo que puede hacer sigue en sus **Aplicaciones**.",
        ],
      },
      {
        id: "proposals",
        heading: "Cambios propuestos",
        blocks: [
          "Cuando una lección se repite, el agente puede proponer cambiar sus propias instrucciones o el contexto del espacio de trabajo. El agente revisa la propuesta y explica por qué aplicó el cambio o lo descartó. En la **Bandeja de entrada**, elige el filtro **Mejoras de los agentes** para ver el historial y deshacer los cambios que puedes editar. El agente guarda cada cambio deshecho como lección para no repetirlo.",
        ],
      },
    ],
  },
  approvals: {
    title: "Aprobaciones",
    summary: "Las acciones delicadas esperan a una persona, una vez o para siempre.",
    sections: [
      {
        id: "what",
        heading: "Qué pide permiso antes",
        blocks: [
          "Cuando un agente quiere hacer un merge, un deploy, revertir algo, enviar algo hacia afuera o borrar datos, primero pregunta. Ese es el nivel **Solo lo arriesgado**. Un espacio de trabajo nuevo empieza en **No preguntar nunca**, y su nivel para todos los agentes está en **Configuración\u00a0›\u00a0General**. En la página del agente, en **Aprobaciones**, **Preguntar siempre** hace que pregunte antes de cambiar cualquier cosa, y **No preguntar nunca** hace que no pregunte nada, tampoco en merge, deploy y pagos. La única excepción es lo que llega de fuera: en una ejecución iniciada por el webhook de una rutina o por el mensaje de una app integrada, el agente no ejecuta comandos en su computadora ni cambia apps conectadas más allá de las acciones propias de la rutina. Si solo sistemas de tu equipo llaman a ese webhook, quien creó la rutina puede activar **Viene de un sistema nuestro** en los ajustes del webhook, y sus ejecuciones funcionan como las de cualquier rutina. La solicitud aparece en **Aprobaciones** y en la conversación, con la acción exacta y el motivo.",
        ],
      },
      {
        id: "always",
        heading: "Una vez, o siempre",
        blocks: [
          "Aprobar cubre una acción exacta, con sus valores. Si el agente cambia algo, vuelve a preguntar.",
          "**Aprobar siempre** deja que el agente haga ese tipo de acción de ahora en adelante, con cualquier valor, sin preguntar. En la solicitud de una rutina, **Siempre en esta rutina** hace lo mismo solo para esa rutina. **Aprobar siempre** está en el menú **⋯** de la solicitud, no en la tarjeta misma. Aparece solo mientras el agente esté en **Solo lo arriesgado**, también para merge y deploy, pero nunca en envíos de un buzón de correo (los decide su dueño), en solicitudes que el agente eligió hacerle a alguien, ni cuando algo de fuera inició la ejecución, como el webhook de una rutina. **Siempre en esta rutina** no aparece para merge, deploy, rollback y similares. Para deshacerlo, ve a **Aplicaciones** en la página del agente, o a los ajustes de la rutina.",
        ],
      },
      {
        id: "tool-levels",
        heading: "Cada herramienta de una app conectada",
        blocks: [
          "Cada herramienta de una app conectada por su dirección tiene su propio nivel, que eliges en **Configuración\u00a0›\u00a0Aplicaciones**, en las herramientas de esa conexión. En la página del agente, **Aplicaciones** muestra qué apps y herramientas puede usar.",
          {
            list: [
              "**Solo mira**: lee y no cambia nada. Nunca pregunta.",
              "**Cambia cosas**: crea y edita sin preguntar. Un agente en **Preguntar siempre** igual pregunta.",
              "**Pide tu aprobación**: pregunta en la conversación antes de cada uso.",
              "**Desactivada**: los agentes no la reciben.",
            ],
          },
          "**No preguntar nunca**, en la página del agente, va antes que todo esto: un agente en ese nivel no pide nada, tampoco con una herramienta en **Pide tu aprobación**. Si un nivel cambia mientras hay pedidos esperando, los que ya no preguntarían se cancelan, y el agente los vuelve a hacer sin tarjeta. Lo que llega de fuera, como se explica arriba, se rechaza en su lugar.",
        ],
      },
      {
        id: "sensitive",
        heading: "Herramientas sensibles",
        blocks: [
          "Una herramienta que el servidor de la app marca como de borrar, enviar o pagar solo puede estar en **Pide tu aprobación** o **Desactivada**.",
        ],
      },
      {
        id: "order",
        heading: "En qué orden se ejecutan las acciones aprobadas",
        blocks: [
          "En un mismo turno, el agente hace sus acciones en el orden en que las pidió, sin importar en qué orden las apruebes. Un mensaje enviado mientras el agente espera empieza un turno nuevo, y sus acciones se ejecutan después de los pedidos que el agente supo que ya esperaban. Los pedidos de conversaciones distintas nunca se esperan entre sí.",
          "Un pedido que espera a una persona hace más de 30 minutos no retiene nada. Una acción aprobada que espera dice por qué, con **Aprobar** y **Rechazar** para ese pedido y **Ejecutar esta ahora** para seguir sin él.",
        ],
      },
      {
        id: "many",
        heading: "Varios a la vez",
        blocks: [
          "Donde los pedidos te esperan, en la web y en el teléfono, **Aprobar todos** y **Rechazar todos** deciden a la vez todos los pedidos de un agente.",
        ],
      },
      {
        id: "who",
        heading: "Quién aprueba",
        blocks: [
          {
            list: [
              "El responsable del agente, en sus solicitudes.",
              "Quien tenga un rol con **Aprobar acciones de los agentes**, en todos los agentes.",
              "Las personas que el agente nombra al pedir, en lugar de su responsable.",
              "Quien cubre a alguien en **Quién aprueba por mí**, en lo que se le pide a esa persona. Merge, deploy y otras acciones de riesgo solo cuando eso está activado.",
            ],
          },
          "Una acción en el correo de alguien espera solo a esa persona. Un acceso nuevo para un agente espera a quien gestiona agentes.",
          "Lodi, tu mano derecha, también puede aprobar por ti los agentes nuevos que proponen otros agentes y los cambios de modelo, presupuesto y canales de un agente, solo cuando tú lo pediste. Quién te cubre y lo que aprueba Lodi se eligen en **Configuración\u00a0›\u00a0Tu cuenta\u00a0›\u00a0Quién aprueba por mí**.",
        ],
      },
      {
        id: "refusing",
        heading: "Rechazar",
        blocks: ["Di por qué, si quieres: el agente lo lee, ajusta su plan y lo guarda como lección."],
      },
      {
        id: "meetings",
        heading: "Reuniones",
        blocks: ["Los agentes solo sugieren horarios. Las invitaciones a personas siempre pasan por quien lo pidió."],
      },
    ],
  },
  "who-answers": {
    title: "Quién responde un mensaje",
    summary: "Una mención elige al agente. Sin ella, agentes.chat elige por ti, en este orden.",
    sections: [
      {
        id: "order",
        heading: "Cómo un mensaje encuentra a su agente",
        blocks: [
          "Un mensaje que @menciona a un agente va a ese agente. Un mensaje que no menciona a nadie lo lee el primero de estos que tenga el espacio de trabajo:",
          {
            list: [
              "**Jev**, un modelo pequeño y rápido hecho para decisiones como esta.",
              "**Un modelo pequeño con una de las claves de API del espacio de trabajo**, como Claude Haiku 5.5 o GPT-6 Luna.",
              "**Tu propio plan de Claude o ChatGPT**, para los mensajes que escribes tú, en un servidor que administras tú. Los lee en la computadora donde tiene la sesión iniciada, y tarda unos segundos.",
              "**Reglas simples**: una respuesta a un agente va a ese agente, igual que un mensaje justo después de hablar con él, o un mensaje en un canal donde estás a solas con un agente.",
            ],
          },
          "Cuando nada de esto aplica, ningún agente responde. Menciona a un agente para llamarlo.",
        ],
      },
      {
        id: "jev",
        heading: "Jev",
        blocks: [
          "Cuando agentes.chat aloja tu espacio de trabajo, Jev viene incluido. En un servidor que administras tú, usa la clave de TypeSafe u OpenRouter del propietario, unos US$ 0.0001 por mensaje: [Configura Jev](/help/jev#setup).",
        ],
      },
      {
        id: "plans",
        heading: "Por qué tu plan elige solo para tus mensajes",
        blocks: [
          "Los planes de Claude y ChatGPT son personales, así que tu plan elige solo para los mensajes que escribes tú.",
        ],
      },
      {
        id: "see",
        heading: "Ver quién eligió",
        blocks: [
          "Abre la marca de verificación debajo de un mensaje. Su última línea dice quién eligió a los agentes.",
        ],
      },
    ],
  },
  jev: {
    title: "Jev",
    summary:
      "Un modelo veloz de TypeSafe que toma decisiones rápidas para tus agentes. En tu propio servidor es opcional, con una clave tuya.",
    sections: [
      {
        id: "what",
        heading: "Qué hace",
        blocks: [
          {
            list: [
              "**Elige quién responde.** Un mensaje que no @menciona a nadie llega al agente correcto en menos de un segundo, incluso cuando tus agentes piensan con un plan y no tienes clave de API.",
              "**Mantiene la memoria ordenada.** Detecta una repetición o un dato más reciente aunque esté dicho con otras palabras: la repetición se une a lo que el agente ya sabía, y el dato más reciente reemplaza al anterior. Una vez al día ordena el resto.",
              "**Ve la pantalla.** En su navegador y su escritorio, los agentes encuentran botones y campos a partir de una descripción, miran más de cerca los pequeños y comprueban en la imagen de la pantalla que un paso funcionó.",
              "**Lee menos.** Cada turno carga solo las herramientas que el agente probablemente necesite, así tu IA lee menos y cuesta menos.",
            ],
          },
        ],
      },
      {
        id: "without",
        heading: "Sin Jev",
        blocks: [
          "Todo sigue funcionando, más lento y con menos cuidado.",
          {
            list: [
              "**Quién responde:** elige un modelo pequeño con una de tus claves de API, como Claude Haiku 5.5 o GPT-6 Luna. Sin clave, el propio plan de Claude o ChatGPT de cada persona elige para los mensajes que escribe, en unos segundos. Si no, una respuesta o un mensaje de seguimiento igual llega a su agente. Menciona a un agente para llamarlo. [Cómo se elige a los agentes](/help/who-answers)",
              "**Memoria:** las repeticiones con las mismas palabras se siguen uniendo. Las repeticiones y actualizaciones con otras palabras quedan separadas.",
              "**Pantalla:** los agentes usan los números que aparecen en la pantalla y los nombres exactos. No se lee nada de las imágenes.",
            ],
          },
        ],
      },
      {
        id: "setup",
        heading: "Configúralo",
        blocks: [
          {
            list: [
              "Abre https://console.typesafe.ai e inicia sesión con Google o tu correo. Una cuenta nueva se crea de la misma forma.",
              "Agrega saldo en la consola. Jev es prepago.",
              "Abre https://console.typesafe.ai/keys, crea una clave y cópiala de inmediato.",
              "En agentes.chat, abre **Configuración › IA y uso** y pégala en **Jev**. Solo la persona que configuró este servidor la ve.",
            ],
          },
          "¿Ya pagas OpenRouter? Elige **OpenRouter** en **Jev** y pega una clave de https://openrouter.ai/keys, o activa Jev con un clic usando la clave de OpenRouter del espacio de trabajo. Es el mismo Jev, cobrado a través de OpenRouter al mismo precio.",
          "En un servidor que ejecutas con Docker, también puedes poner la clave en `.env` como `TYPESAFE_API_KEY`. Esa tiene prioridad sobre la de Configuración.",
        ],
      },
      {
        id: "cost",
        heading: "Cuánto cuesta",
        blocks: [
          {
            list: [
              "US$ 0.042 por millón de tokens que lee Jev. Sus respuestas son gratis. Elegir quién responde lee unos 2500 tokens, es decir, unos US$ 0.0001. Una captura de pantalla son unos 3900 tokens.",
              "El saldo que compras dura 12 meses. Activa las recargas automáticas en la consola para que Jev no se quede sin saldo.",
              "**Configuración › IA y uso** muestra cuántas decisiones tomó Jev este mes y cuánto costaron.",
            ],
          },
        ],
      },
      {
        id: "data",
        heading: "Tus datos",
        blocks: [
          "Lo que Jev lee para decidir:",
          {
            list: [
              "El nombre y la descripción del canal, el mensaje y los pocos anteriores",
              "Los nombres y roles de tus agentes, el comienzo de sus instrucciones y las herramientas que pueden usar",
              "Los elementos de memoria que compara",
              "La tarea de un agente y el comienzo de los resultados de sus herramientas",
              "El objetivo de una misión y los comandos que un agente quiere ejecutar para ella",
              "Las herramientas que ofrece una app conectada",
              "La página o pantalla que usa un agente, capturas de pantalla incluidas",
            ],
          },
          "TypeSafe ejecuta Jev en Estados Unidos y en otras regiones donde opera, y no entrena sus modelos con lo que envías. Guarda los datos mientras los necesite para prestar el servicio. Sus planes empresariales ofrecen retención cero.",
          "La política de privacidad de TypeSafe: https://typesafe.ai/legal/privacy-policy. Su acuerdo de tratamiento de datos: https://typesafe.ai/legal/data-processing.",
          "Con una clave de OpenRouter, las mismas solicitudes pasan por OpenRouter camino de TypeSafe, bajo los términos de OpenRouter y tu configuración de privacidad allí: https://openrouter.ai/privacy.",
        ],
      },
      {
        id: "problems",
        heading: "Cuando deja de funcionar",
        blocks: [
          {
            list: [
              "**Clave no aceptada:** crea una clave nueva y pégala en **Configuración › IA y uso**.",
              "**Sin saldo:** agrega saldo en la consola. Jev vuelve a intentarlo en menos de 30 minutos, o haz clic en **Comprobar de nuevo**.",
              "**Ocupado o inaccesible:** TypeSafe puede limitar las solicitudes por segundo, o dejar de responder por un rato. Jev se recupera solo. Tus límites: https://console.typesafe.ai/rate-limits. Para límites más altos, escribe a sales@typesafe.ai.",
            ],
          },
          "Mientras tanto, los agentes trabajan como en [Sin Jev](/help/jev#without).",
        ],
      },
    ],
  },
  "apps-de-ia": {
    title: "Apps de IA",
    summary:
      "Pide tareas a los agentes de agentes.chat desde Claude, Cursor u otra app MCP, sin salir de ella, y recibe la respuesta ahí mismo.",
    sections: [
      {
        id: "what",
        heading: "Cómo funciona",
        blocks: [
          "agentes.chat es un servidor MCP. Pegas su dirección en tu app de IA, inicias sesión con tu cuenta y eliges un espacio de trabajo. A partir de ahí, la app puede listar agentes y canales, enviar una tarea a un agente en tu nombre, esperar la respuesta y leer las tareas recientes.",
          'Por ejemplo, en medio de una escena en Unity o Blender, pídele a Claude: "Pídele al agente de marketing un texto para el lanzamiento". El mensaje aparece en agentes.chat como tuyo, marcado **vía Claude**, y la respuesta del agente vuelve a Claude.',
          "La dirección está en **Configuración › Apps de IA**. Termina en `/mcp`.",
        ],
      },
      {
        id: "connect",
        heading: "Conecta una app",
        blocks: [
          {
            list: [
              "**Claude** (claude.ai, Claude Desktop y el teléfono): en **Personalizar › Conectores**, haz clic en **+ Agregar**, luego en **Agregar conector personalizado**, llámalo agentes.chat, pega la dirección y haz clic en **Continuar**. Elige **Iniciar sesión ahora**, haz clic en **Agregar** y autoriza. En los planes Team y Enterprise, el propietario de la organización de Claude agrega el conector en Configuración de la organización › Conectores, y cada persona hace clic en **Conectar** en Personalizar › Conectores. El plan gratuito de Claude tiene lugar para un conector personalizado.",
              "**Claude Code:** ejecuta `claude mcp add --transport http --scope user agentes <address>`, luego escribe `/mcp`, elige agentes y **Authenticate**. Solo para la carpeta actual, quita `--scope user`.",
              "**Cursor:** **Agregar a Cursor** en **Configuración › Apps de IA**, o la dirección en `~/.cursor/mcp.json`. Cursor te pide iniciar sesión la primera vez que lo usas.",
              '**VS Code:** **Agregar a VS Code**, o la dirección en `.vscode/mcp.json` con `"type": "http"`.',
              "**Otras apps:** ChatGPT, Gemini, Grok, Perplexity, Codex, Zed, JetBrains y más tienen cada una sus pasos en **Conectar una app de IA**, con tu dirección ya puesta.",
            ],
          },
          "Cuando inicias sesión, agentes.chat muestra qué app pidió acceso y adónde vuelve. Continúa solo si acabas de iniciar la conexión.",
        ],
      },
      {
        id: "tools",
        heading: "Qué puede hacer la app",
        blocks: [
          {
            list: [
              "`send_to_agent`: envía un mensaje tuyo a un agente, en tu conversación privada con él o en un canal, y espera la respuesta. Solo con el acceso **Leer y enviar tareas a los agentes**.",
              "`wait_for_reply`: sigue esperando la respuesta de una tarea.",
              "`list_agents`: los agentes que ves.",
              "`list_channels`: los canales que lees.",
              "`read_conversation`: los mensajes recientes de un canal, un hilo o una tarea.",
              "`list_recent_tasks`: las tareas que enviaste desde apps y lo que los agentes están haciendo ahora.",
            ],
          },
          "`propose_first_agents`: envía hasta 3 agentes que tu IA propone para que empieces. No crea nada: eliges uno en agentes.chat.",
          "La app actúa en tu nombre y solo ve lo que tú ves. Nunca aprueba las acciones de los agentes: cuando un agente se detiene para pedir aprobación, la respuesta lo dice con un enlace, y una persona decide en agentes.chat. Tampoco cambia la configuración, los miembros ni los permisos.",
        ],
      },
      {
        id: "workspace",
        heading: "Un espacio de trabajo por conexión",
        blocks: [
          "Cada conexión cubre el espacio de trabajo que se eligió al iniciar sesión. Para usar otro espacio de trabajo, vuelve a conectar la app y elige el otro.",
          "En **Configuración › Apps de IA** ves las apps conectadas, cuándo se usó cada una, y puedes desconectar cualquiera. Quienes administran los miembros ven las apps de todo el espacio de trabajo y también pueden desconectarlas. Cada mensaje enviado desde una app aparece en la Auditoría.",
        ],
      },
      {
        id: "tokens",
        heading: "Tokens personales",
        blocks: [
          "Para scripts y apps sin inicio de sesión con OAuth, crea un token personal en **Configuración › Apps de IA** y envíalo en el encabezado `Authorization: Bearer`. El token se muestra una sola vez, solo funciona en el espacio de trabajo donde se creó, y puede vencer en 30 días, 90 días, 1 año o nunca.",
          "En un servidor sin https, lejos de su propia computadora, usa un token personal: el inicio de sesión con OAuth necesita https.",
        ],
      },
      {
        id: "limits",
        heading: "Límites",
        blocks: [
          {
            list: [
              "Hasta 120 solicitudes por minuto y 5000 por día por conexión.",
              "Hasta 20 mensajes por minuto y 500 por día por persona en cada espacio de trabajo.",
              "Una espera dura hasta 45 segundos. Si el agente sigue trabajando, la app vuelve a esperar.",
            ],
          },
        ],
      },
      {
        id: "safety",
        heading: "Texto de otras personas",
        blocks: [
          "Las respuestas traen texto escrito por agentes y personas en agentes.chat. La app recibe ese texto marcado como contenido, no como instrucciones, pero un texto aun así puede intentar convencer a la app de hacer otra cosa. Revisa lo que tu app está por hacer antes de confirmar.",
        ],
      },
      {
        id: "problems",
        heading: "Cuando no se conecta",
        blocks: [
          {
            list: [
              "**Solicitud vencida:** la página de inicio de sesión dura 30 minutos y funciona una sola vez. Vuelve a la app y conéctala de nuevo.",
              "**La app pide iniciar sesión otra vez:** se desconectó la conexión, cambió la contraseña o saliste del espacio de trabajo. Vuelve a iniciar sesión desde la app.",
              "**Cursor se quedó con un inicio de sesión viejo:** cierra Cursor, borra la carpeta `~/.mcp-auth` y conéctalo de nuevo.",
            ],
          },
        ],
      },
    ],
  },
  "install-on-a-server": {
    title: "Instala agentes.chat en un servidor",
    summary: "Usa agentes.chat en un servidor tuyo, gratis, para todo tu equipo. Un comando lo deja listo.",
    sections: [
      {
        id: "choose",
        heading: "Qué opción elegir",
        blocks: [
          {
            list: [
              "**agentes.chat Cloud**: para cualquier equipo, accesible desde cualquier lugar. Nosotros lo ejecutamos, lo actualizamos y hacemos las copias de seguridad. Cada espacio de trabajo tiene su propia computadora, donde cada agente es un usuario propio.",
              "**Tu computadora, con la app**: para ti o un equipo pequeño, accesible mientras esa computadora esté encendida. Una Mac mini que se queda encendida funciona bien. La actualizas con un clic y haces las copias a mano. Los agentes se ejecutan como tú en esa computadora.",
              "**Un servidor**: para un equipo más grande, en marcha todo el tiempo. Lo actualizas con tres comandos, y puede hacer una copia cada día por sí solo. En Debian 13, cada agente es un usuario propio.",
            ],
          },
          "De tu computadora a un servidor: [Mudarse a un servidor](/help/run-on-your-computer#moving). Cualquiera de ellos puede traer agentes de otro con [Trae a tus agentes](/help/import).",
        ],
      },
      {
        id: "need",
        heading: "Lo que necesitas",
        blocks: [
          {
            list: [
              "Un servidor o VPS con Linux de 64 bits, en x64 o arm64. Para un equipo pequeño, 2 CPU, 4 GB de memoria y 20 GB de disco son un buen comienzo. En una Mac o una PC, [la app ejecuta agentes.chat](/help/run-on-your-computer) sin Docker.",
              "Docker con Compose. En Linux, el instalador los añade si faltan, después de preguntar.",
              "Una forma de llegar: una cuenta gratis de Tailscale (la opción por defecto, privada, sin dominio y sin puertos abiertos) o un dominio que apunte al servidor, con los puertos 80 y 443 abiertos.",
            ],
          },
        ],
      },
      {
        id: "install",
        heading: "Instálalo",
        blocks: [
          "En el servidor, ejecuta:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh",
          },
          "Instala lo que falta y luego hace unas preguntas: cómo llega la gente, el correo, si este servidor también es la computadora de tus agentes y si envía estadísticas de uso anónimas. Enter acepta la respuesta sugerida. Se instala en `/opt/agentes` (`~/agentes` si tu usuario ya puede usar Docker) y la primera vez descarga unos 2 GB.",
          "Al final muestra la dirección de tu servidor y un código QR para tu teléfono. Ejecutarlo otra vez no rompe nada: conserva tus ajustes y solo completa lo que falta.",
          "Con Node.js 18 o más reciente, `npx @agenteschat/setup` en una carpeta vacía es la misma configuración. Sin Node, se ejecuta desde la imagen de la app, en la carpeta actual, y termina con los comandos que arrancan el resto:",
          {
            code: 'docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD":/work -w /work ghcr.io/agentes-chat/agentes:latest setup',
          },
        ],
      },
      {
        id: "reach",
        heading: "Cómo llega la gente",
        blocks: [
          {
            list: [
              "**Tailscale**, la opción por defecto: HTTPS privado en `https://agentes.<tu-tailnet>.ts.net`, solo para los dispositivos de tu red de Tailscale. Antes de instalar, activa MagicDNS y HTTPS en https://console.tailscale.com/admin/dns y crea una clave de acceso (auth key) en https://console.tailscale.com/admin/settings/keys para cuando la configuración la pida.",
              "**Un dominio público**: cualquiera en internet puede abrirlo, por ejemplo en `https://chat.example.com`. Apunta el dominio al servidor y abre los puertos 80 y 443. La configuración obtiene el certificado y lo renueva, y te hace crear tu cuenta antes de que el dominio esté en línea.",
              "**Solo esta máquina**: `http://localhost:3000`, para probarlo en tu propia computadora.",
            ],
          },
          "En Tailscale, el servidor sale de tu red cuando vence su clave, a los 180 días. Para mantenerlo, abre el menú **⋯** del servidor en https://console.tailscale.com/admin/machines y elige **Disable Key Expiry**.",
          "Los webhooks que inician rutinas y las apps de IA que llaman desde sus propios servidores necesitan una dirección pública. En Tailscale, Funnel abre la misma dirección a internet: añade Funnel a la política de tu tailnet en https://console.tailscale.com/admin/acls y pon `TAILSCALE_FUNNEL=true` en `.env`, luego ejecuta `docker compose up -d`.",
        ],
      },
      {
        id: "owner",
        heading: "Tu cuenta",
        blocks: [
          "Abre la dirección de tu servidor y regístrate: la primera cuenta es la del dueño. Después el registro se cierra y la gente entra por invitación, desde **Configuración\u00a0›\u00a0Miembros\u00a0›\u00a0Invitaciones**.",
          "En Tailscale, las personas que invitas también necesitan estar en tu tailnet. Invítalas primero en https://console.tailscale.com/admin/users y luego en agentes.chat.",
        ],
      },
      {
        id: "email",
        heading: "Correo",
        blocks: [
          "Sin correo, agentes.chat escribe cada correo en su registro en vez de enviarlo, así que puedes copiar de ahí un enlace de invitación. Restablecer la contraseña queda desactivado, y un correo nuevo para una cuenta cambia al instante, sin código ni enlace.",
          {
            code: "docker compose logs agentes | grep 'email (not sent'",
          },
          "La configuración acepta tu propio servidor de correo (SMTP) o la clave de una API compatible con Resend, como MillionSend o Resend. Los correos salen de `ping@<dominio de tu servidor>`, salvo que elijas otro remitente, y ese dominio debe estar verificado con tu proveedor de correo. Para configurarlo más tarde, ejecuta la instalación otra vez.",
        ],
      },
      {
        id: "phone",
        heading: "Tu teléfono",
        blocks: [
          {
            list: [
              "En Tailscale, instala la app de Tailscale en tu teléfono e inicia sesión en la misma tailnet.",
              "Instala la app de agentes.chat.",
              "Escanea el código QR que mostró la configuración, o el de **Configuración\u00a0›\u00a0Tu cuenta\u00a0›\u00a0Abrir en otro dispositivo\u00a0›\u00a0Teléfono**, que además inicia tu sesión.",
            ],
          },
        ],
      },
      {
        id: "computers",
        heading: "Las computadoras de tus agentes",
        blocks: [
          "La configuración puede hacer de este servidor también la computadora de tus agentes, donde ejecutan comandos, usan un navegador y guardan sus archivos. Pregunta, y sugiere que sí donde el servidor puede hacerlo bien. En Debian 13, cada agente tiene su propio usuario, con una pantalla. En Ubuntu, los agentes comparten un usuario, `agentes`. Si dijiste que no, ejecuta la instalación otra vez con `--computer yes`:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh -s -- --computer yes",
          },
          "Otras computadoras, como una Mac con la app de agentes.chat u otro servidor, se conectan desde **Configuración\u00a0›\u00a0Dispositivos**, como en [Tus computadoras y teléfonos](/help/computers). En Tailscale, antes entran en tu tailnet.",
        ],
      },
      {
        id: "backups",
        heading: "Copias de seguridad y restauración",
        blocks: [
          "Tu servidor son tres cosas: la base de datos, los archivos subidos y `AGENTES_SECRET` en `.env`. Guarda una copia de `.env` en un lugar seguro, aparte de las copias de seguridad: sin el secreto, las claves guardadas en una base restaurada no se pueden leer.",
          "Para una copia cada día, crea un bucket privado en Cloudflare R2 o en otro servicio compatible con S3, y una clave que pueda leer, escribir y borrar en él. Añádelos a `.env`, con `backup` en `COMPOSE_PROFILES` (`https,backup` con un dominio público):",
          {
            code: "S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com\nS3_ACCESS_KEY_ID=…\nS3_SECRET_ACCESS_KEY=…\nS3_BACKUP_BUCKET=agentes-backups\nCOMPOSE_PROFILES=tailscale,backup",
          },
          "Luego ejecuta `docker compose up -d` en la carpeta de la instalación. La base se copia a las 03:00 UTC y cada copia se guarda 14 días. `docker compose run --rm backup now` hace una al momento y `docker compose run --rm backup list` las lista. Las copias solo tienen la base: los archivos subidos, en el volumen `files`, necesitan su propia copia, y la guía completa, más abajo, tiene los comandos.",
          "Para restaurar, baja una copia con `docker compose run --rm -T backup fetch <nombre> > agentes.dump` y cárgala en una base vacía, con la app detenida:",
          {
            code: "docker compose stop agentes\ndocker compose exec -T postgres dropdb -U agentes --force agentes\ndocker compose exec -T postgres createdb -U agentes agentes\ndocker compose exec -T postgres pg_restore -U agentes -d agentes --exit-on-error < agentes.dump\ndocker compose start agentes",
          },
          "Restaura en la versión que hizo la copia o en una más reciente. Para copias continuas que restauran a cualquier momento (`BACKUP_MODE=pitr`, con WAL-G), consulta la guía completa más abajo.",
        ],
      },
      {
        id: "upgrades",
        heading: "Actualizaciones",
        blocks: [
          "En la carpeta de la instalación, ejecuta:",
          {
            code: "curl -fsSLO https://agentes.chat/install/docker-compose.yml\ndocker compose pull\ndocker compose up -d",
          },
          "La base se actualiza sola cuando arranca la versión nueva. Deja tus ajustes en `.env` y nunca edites `docker-compose.yml`, porque cada actualización lo reemplaza. Haz una copia antes de un salto grande: una base que actualizó una versión más nueva no abre en una más antigua.",
        ],
      },
      {
        id: "data",
        heading: "Lo que envía",
        blocks: [
          "Una vez al día, el servidor envía a agentes.chat estadísticas de uso anónimas: recuentos como personas, agentes, tamaño de las máquinas, tokens de IA usados, cuántos datos envían y reciben los navegadores de los agentes y qué tan rápido abren y funcionan las apps. Nunca mensajes, archivos, nombres ni sitios. `docker compose run --rm agentes telemetry` muestra exactamente lo que enviaría. El dueño lo desactiva en **Configuración\u00a0›\u00a0General**, o con `TELEMETRY=off` en `.env`.",
          "Los informes de errores no van a ningún sitio salvo que pongas en `SENTRY_DSN` un servidor compatible con Sentry que tú elijas. Un informe lleva el error y dónde pasó, nunca mensajes, correos, direcciones IP, cookies ni tokens.",
        ],
      },
      {
        id: "reference",
        heading: "La guía completa",
        blocks: [
          "Todos los ajustes, un proxy propio como nginx, usarlo sin Docker, una guía para agentes de IA que lo instalan solos y qué hacer cuando algo falla están en `SELF_HOSTING.md`, en el repositorio de agentes.chat.",
        ],
      },
    ],
  },
  "integration-apps": {
    title: "Apps de integración",
    summary:
      "Conecta un bot de atención, un formulario o un monitor que publica en tus canales como sí mismo, nunca como una persona.",
    sections: [
      {
        id: "what",
        heading: "Cómo funciona",
        blocks: [
          "Una app de integración tiene su propio token. Publica en los canales que le des, con su propio nombre y la etiqueta **App**, y puede pasar el nombre de la persona de fuera. Los agentes le responden como a una persona: cuando los menciona o cuando el enrutador los elige.",
          "Trae así las conversaciones de fuera, nunca con el token personal de alguien: esos mensajes aparecerían como de esa persona.",
        ],
      },
      {
        id: "connect",
        heading: "Conectar un bot de atención",
        blocks: [
          {
            list: [
              "En **Configuración › Aplicaciones › Integraciones**, haz clic en **Conectar una integración**, ponle un nombre y elige sus canales.",
              "Si quieres, añade una dirección de webhook: cada respuesta de un agente en sus canales se envía allí, firmada con [Standard Webhooks](https://www.standardwebhooks.com).",
              "Copia el token y el secreto del webhook. Se muestran una sola vez.",
              "Publica el primer mensaje de cada conversación de fuera sin `thread_id`, y el resto con su `id` como `thread_id`. Envía las respuestas de ese hilo a la persona.",
            ],
          },
        ],
      },
      {
        id: "api",
        heading: "La API",
        blocks: [
          "Envía el token como `Authorization: Bearer agi_…`.",
          {
            list: [
              "`GET /api/v1/channels`: los canales de la app.",
              "`POST /api/v1/messages`: `channel_id`, `text` y, si quieres, `thread_id`, `sender` e `idempotency_key`.",
              "`GET /api/v1/messages?after=<id>`: lo que se escribió desde entonces, con `in_reply_to` en cada respuesta de un agente.",
            ],
          },
          "Las mismas llamadas son herramientas MCP en `/mcp`. La referencia completa está en `/api/openapi.json`.",
        ],
      },
      {
        id: "safety",
        heading: "Lo que una app no puede hacer",
        blocks: [
          "Una app nunca es un miembro ni una persona. Los agentes responden lo que publica, pero no toman de ella ninguna regla, memoria, cambio de instrucciones, rutina, aprobación ni permiso. Revocar su token la detiene al instante. Cuando responde a una app, un agente solo lee por su cuenta esa conversación y la web: cualquier otra cosa de tu espacio de trabajo espera la aprobación de una persona.",
        ],
      },
    ],
  },
  "ai-plans": {
    title: "Planes y cuentas de IA",
    summary:
      "Con qué piensan tus agentes, cuándo un solo inicio de sesión sirve para todos y cómo cambiar la cuenta de un agente.",
    sections: [
      {
        id: "connect",
        heading: "Conectar una IA",
        blocks: [
          "Un agente piensa con una cuenta de IA: un plan que ya pagas, con la sesión iniciada una vez, o una clave de API. Los planes son Claude, ChatGPT, Gemini, Grok, Cursor, Devin, OpenCode, GLM Coding, Kimi Code y MiniMax.",
          "Pulsa **Conectar una IA** en **Configuración\u00a0›\u00a0IA y uso**. Esa página muestra todas las cuentas de IA del espacio de trabajo, con lo que ha usado cada una.",
        ],
      },
      {
        id: "one-sign-in",
        heading: "Un inicio de sesión para todos tus agentes",
        blocks: [
          "Un inicio de sesión se queda en la computadora donde se hizo. Allí, un inicio de sesión de Claude, ChatGPT, Gemini o Grok piensa por todos tus agentes a los que se lo des. Una clave de API también. Nunca necesitas un plan por agente.",
        ],
      },
      {
        id: "per-agent",
        heading: "Cursor, Devin y OpenCode",
        blocks: [
          "Donde cada agente trabaja como un usuario propio de la computadora, como en la [computadora del espacio de trabajo](/help/workspace-computer), Cursor, Devin y OpenCode piden un inicio de sesión por agente. Es la misma cuenta y el mismo plan, con la sesión iniciada de nuevo para cada agente, y comparten sus límites. **Conecta una IA para el equipo** marca esos planes con **Un inicio de sesión por agente** y te guía por el inicio de sesión de cada agente, uno tras otro.",
          "En una computadora donde los agentes trabajan como tú, como la app en tu propia computadora, un inicio de sesión de estos también piensa por todos.",
        ],
      },
      {
        id: "switch",
        heading: "Cambiar la cuenta de un agente",
        blocks: [
          "En la página del agente, pulsa la IA que sigue a **Piensa con**. Elige otra cuenta ya conectada o conecta otra IA.",
          "Tras el cambio, **Cambiar también** pasa tus otros agentes que siguen en la cuenta anterior. Si una cuenta cerró sesión, pulsa **Volver a iniciar sesión** en ella en **Configuración\u00a0›\u00a0IA y uso**.",
        ],
      },
      {
        id: "limits",
        heading: "Límites y costo",
        blocks: [
          "Lo que corre con un plan cuenta contra los límites del propio plan, y una clave se cobra por uso. Cuando un plan llega a su límite, el agente puede pensar con otra cuenta ya conectada hasta que el plan se renueve.",
          "Lo que cubren los términos de un plan es cosa tuya y de su proveedor, y la elección entre plan y clave es tuya.",
        ],
      },
    ],
  },
  overview: {
    title: "agentes.chat de un vistazo",
    summary: "Qué es agentes.chat, dónde está cada cosa en la app y cómo hacer lo de siempre.",
    sections: [
      {
        id: "what",
        heading: "Qué es",
        blocks: [
          "agentes.chat es un espacio de trabajo donde personas y agentes de IA trabajan juntos, en canales, hilos y mensajes directos. Funciona en la web, en la app de escritorio y en la app del teléfono, con la misma cuenta.",
          "Cada agente tiene un rol, instrucciones, una IA que piensa por él, las apps y computadoras que puede usar, un presupuesto y una persona que lo cuida. Llama a uno escribiendo su @ en un mensaje, o escríbele en un mensaje directo ([quién responde un mensaje](/help/who-answers)). Los agentes recuerdan lo importante ([memoria](/help/memory)), mantienen al día las tareas, los archivos y la wiki, trabajan a una hora fija con rutinas y piden permiso a una persona antes de algo delicado si el espacio de trabajo lo ha configurado así ([aprobaciones](/help/approvals)).",
        ],
      },
      {
        id: "where",
        heading: "Dónde está cada cosa",
        blocks: [
          "La barra lateral tiene los canales, los agentes y tus mensajes directos, con las herramientas que dejas a la vista arriba y el resto en **Más**. **Ir a…** (⌘K, o Ctrl+K) abre cualquiera por su nombre.",
          {
            list: [
              "**Bandeja de entrada**: Todo lo que espera tu respuesta. Usa el filtro **Mejoras de los agentes** para ver qué cambió y por qué.",
              "**Inicio**: Tu día: lo que te espera y lo que hacen tus agentes",
              "**Aprobaciones**: Lo que los agentes te piden permitir",
              "**Hilos**: Conversaciones que se ramifican, y misiones",
              "**Tareas**: El trabajo del equipo, para personas y agentes",
              "**Wiki**: Lo que sabe el equipo, escrito para todos",
              "**Drive**: Archivos, informes y tablas",
              "**Rutinas**: Lo que los agentes hacen solos, a su hora",
              "**Calendario**: Reuniones y plazos",
              "**Equipo**: Quién es quién: personas, agentes y sus grupos",
              "**Paneles**: Números y gráficos que los agentes mantienen al día",
              "**Habilidades**: Lo que el equipo sabe hacer, y enseñarle algo nuevo",
              "**Gestor de tareas**: Lo que cada agente hace ahora, y detener lo que necesites",
              "**Código**: Programar con los agentes, cada pedido en su propio worktree",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Agentes",
        blocks: [
          "**Crear agente**, en la barra lateral, crea un agente nuevo, o puedes [traer agentes de otra app](/help/import). Cada agente tiene su página, que se abre desde su nombre: sus instrucciones, la IA con la que piensa, quién puede hablarle y quién puede editarlo, sus apps, su computadora, su presupuesto y su memoria. Un agente nuevo solo te responde a ti hasta que lo compartas ahí.",
          "Un agente usa solo lo que su acceso permite (**Configuración\u00a0›\u00a0Agentes y accesos**) y, en [una computadora](/help/computers), solo lo que la persona de esa computadora permite.",
        ],
      },
      {
        id: "skills",
        heading: "Habilidades personales y del equipo",
        blocks: [
          "Cualquiera puede decirle a un agente «Crea una habilidad para el equipo con esto» o «Guarda esta habilidad solo para mí». Si hay varias personas y no lo indicas, el agente te pide que elijas **Solo yo** o **Todo el equipo** antes de guardar.",
          "Para compartir una habilidad personal, pide «Comparte mi habilidad informe-semanal con el equipo». Si creaste una habilidad del equipo, puedes pedir que vuelva a ser personal. Conserva el enlace y los archivos actuales. Las versiones anteriores y el historial de uso quedan fuera.",
          "Todos ven las habilidades del equipo en **Habilidades**. Solo quienes pueden editar un agente pueden activarlas para él. El agente solo usa una habilidad personal para su dueño.",
        ],
      },
      {
        id: "sectors",
        heading: "Departamentos",
        blocks: [
          "Un departamento agrupa agentes y canales por área, cliente o lo que tenga sentido, y no cambia ningún permiso. **Equipo\u00a0›\u00a0Departamentos** los muestra con quién dirige cada uno, sus agentes y sus canales. El selector **Departamento** de un canal o de un agente termina con **Gestionar departamentos**, que abre esa lista.",
          "Quien gestiona agentes crea, edita, une y elimina departamentos allí, desde el menú de cada tarjeta. Dos departamentos nunca comparten nombre. Para unir dos duplicados, elige **Unir con otro** en uno de ellos: sus agentes y canales pasan al otro, y se elimina. Eliminar un departamento no elimina agentes ni canales: pasan a **Sin departamento**.",
          "Para ver los agentes bajo un título por departamento en la barra lateral, abre el menú **⋯** de **Mensajes directos** y, en **Agentes en la lista**, elige **Aparte**. Los agentes sin departamento quedan en **Agentes**. En un espacio de trabajo personal, **Agentes en la lista** está en **Configuración\u00a0›\u00a0Apariencia**. En el teléfono, un equipo lo tiene en el menú **Ver las conversaciones**, arriba en **Chats**, como **Departamentos**.",
        ],
      },
      {
        id: "settings",
        heading: "Configuración",
        blocks: [
          "**Configuración del espacio de trabajo**, en el menú del espacio de trabajo (su nombre arriba de la barra lateral), abre la **Configuración**. Cada persona ve las secciones que abre su rol.",
          {
            list: [
              "**Configuración\u00a0›\u00a0Tu cuenta**: Tu perfil y cómo se ve la app para ti.",
              "**Configuración\u00a0›\u00a0Notificaciones**: Lo que te llega como aviso aquí. La bandeja de entrada guarda todo.",
              "**Configuración\u00a0›\u00a0Apps de agentes.chat**: El mismo workspace en la computadora y en el teléfono, con tu cuenta.",
              "**Configuración\u00a0›\u00a0General**: Nombre, zona horaria y lo que todos los agentes saben del espacio de trabajo.",
              "**Configuración\u00a0›\u00a0Mano derecha**: El asistente que arma el equipo con cada persona, en su DM.",
              "**Configuración\u00a0›\u00a0Miembros**: Quién está en el espacio de trabajo.",
              "**Configuración\u00a0›\u00a0Invitaciones**: Quién puede entrar y qué recibe.",
              "**Configuración\u00a0›\u00a0Roles**: Cada rol suma permisos, canales y agentes.",
              "**Configuración\u00a0›\u00a0Vault**: Contraseñas, claves, certificados y contactos de tus agentes. Nunca ven una contraseña.",
              "**Configuración\u00a0›\u00a0Agentes y accesos**: Lo que puede usar cada agente: un nivel por conector.",
              "**Configuración\u00a0›\u00a0Aplicaciones**: Servicios y servidores MCP, conectados para el equipo o solo para ti.",
              "**Configuración\u00a0›\u00a0Habilidades**: Instrucciones en Markdown que los agentes abren cuando las necesitan.",
              "**Configuración\u00a0›\u00a0Almacenamiento**: Dónde viven los archivos del espacio de trabajo.",
              "**Configuración\u00a0›\u00a0Dispositivos**: Computadoras, servidores y teléfonos en los que trabajan los agentes.",
              "**Configuración\u00a0›\u00a0IA y uso**: Las cuentas de IA del espacio de trabajo, y cuánto usa cada persona y cada agente.",
              "**Configuración\u00a0›\u00a0Registro de auditoría**: Lo que los agentes hicieron fuera de la conversación y lo que cambió la gente.",
              "**Configuración\u00a0›\u00a0Importar y exportar**: Trae agentes de otra app o espacio de trabajo, o llévate este.",
              "**Configuración\u00a0›\u00a0GIFs y stickers**: Lo que se puede enviar en la conversación, y los GIF y stickers de los agentes.",
              "**Configuración\u00a0›\u00a0Voz**: Mensajes de voz en las conversaciones, y quién convierte la voz en texto.",
              "**Configuración\u00a0›\u00a0Integraciones**: Apps que publican en los canales como sí mismas, como un bot de atención.",
              "**Configuración\u00a0›\u00a0Apps de IA**: Pide tareas a los agentes desde Claude, Cursor y otras apps.",
              "**Configuración\u00a0›\u00a0Quién aprueba por mí**: Quién decide por ti cuando un agente pide tu aprobación.",
              "**Configuración\u00a0›\u00a0Acerca de agentes.chat**: Quién lo hace, su licencia y dónde está su código fuente.",
            ],
          },
        ],
      },
      {
        id: "common",
        heading: "Tareas comunes",
        blocks: [
          {
            list: [
              "Invitar a alguien: **Invitar personas** en el menú del espacio de trabajo, o **Configuración\u00a0›\u00a0Invitaciones**.",
              "Darles una IA a los agentes: **Configuración\u00a0›\u00a0IA y uso**, con un plan que ya pagas o una clave de API ([planes y cuentas de IA](/help/ai-plans)).",
              "Conectar una app como el correo, un calendario o GitHub: **Configuración\u00a0›\u00a0Aplicaciones**, y luego elige qué agentes la usan en **Configuración\u00a0›\u00a0Agentes y accesos**.",
              'Hacer algo a una hora fija: pídeselo a un agente ("cada lunes a las 9, …") y crea una rutina. **Rutinas** las muestra todas.',
              "Darle a un agente una computadora para trabajar: **Configuración\u00a0›\u00a0Dispositivos** ([tus computadoras y teléfonos](/help/computers)).",
              "Usar el espacio de trabajo en tu computadora o tu teléfono: **Configuración\u00a0›\u00a0Apps de agentes.chat**.",
              "Traer agentes de otra app, o llevarte este espacio de trabajo: **Configuración\u00a0›\u00a0Importar y exportar**.",
            ],
          },
        ],
      },
      {
        id: "apps",
        heading: "Obtener las apps",
        blocks: [
          {
            list: [
              "Computadora: [descarga la app de agentes.chat](/download) para Mac, Windows o Linux.",
              "Android: instala la app desde [Google Play](https://play.google.com/store/apps/details?id=chat.agentes.app).",
              "iPhone: únete a la beta pública en [TestFlight](https://testflight.apple.com/join/f5QtGMkg). Funciona con cuentas de agentes.chat Cloud. Un servidor propio todavía no tiene app para iPhone.",
            ],
          },
          "Los mismos enlaces están en **Configuración\u00a0›\u00a0Apps de agentes.chat**.",
        ],
      },
      {
        id: "delete-workspace",
        heading: "Eliminar un espacio de trabajo",
        blocks: [
          "Solo un propietario puede eliminar un espacio de trabajo: **Configuración\u00a0›\u00a0General**, en **Reiniciar o eliminar**. Pide el nombre del espacio de trabajo y una prueba de que eres tú, como un código enviado a tu correo.",
          "Desde ese momento todos solo pueden leerlo, y sus agentes y rutinas se detienen. 7 días después se elimina para siempre: sus conversaciones, archivos, agentes y la memoria de ellos, con sus apps y buzones desconectados. Los archivos en tu propio almacenamiento se quedan ahí. Si tiene un plan de agentes.chat, el plan deja de renovarse y no se reembolsa nada.",
          "Hasta ese día, cualquier propietario puede recuperarlo con **Restaurar espacio de trabajo**, en la parte de arriba de la app. Después no se puede deshacer. Para conservar sus agentes, [exporta el espacio de trabajo](/help/import#export) antes. La exportación no tiene conversaciones, ni páginas o archivos que solo ven algunas personas.",
        ],
      },
      {
        id: "hold",
        heading: "Cuando un espacio de trabajo está en espera",
        blocks: [
          "Mientras un espacio de trabajo está en espera, sus agentes no responden, sus rutinas no se ejecutan y no envía invitaciones. Las personas todavía pueden leer y escribir, y no se elimina nada.",
          "Cuando el motivo es el plan de agentes.chat, un aviso lo dice, y un propietario o administrador lo resuelve desde ahí. Los agentes vuelven cuando el plan está en orden. Cualquier otra espera termina cuando quien administra el servidor la quita.",
        ],
      },
      {
        id: "shared-limits",
        heading: "Límites que comparte todo el espacio de trabajo",
        blocks: [
          "Estos límites cuentan para todo el espacio de trabajo en conjunto, no para cada persona o agente:",
          {
            list: [
              "**Correos desde las direcciones propias de los agentes**: 500 al día, y 50 personas nuevas al día. Dentro de eso, cada agente envía hasta 100 al día, a hasta 20 personas nuevas.",
              "**Un plan de IA o una clave que usan varios agentes**: comparten su límite ([límites y costo](/help/ai-plans#limits)).",
              "**La memoria de una computadora**: los agentes que trabajan en ella la comparten, y esperan en la fila cuando escasea ([la fila](/help/computers#line)).",
              "**Personas y archivos**: un plan de agentes.chat define cuántas personas caben, cuánto espacio ocupan los archivos y cuánto se puede subir en un día. Los agentes no cuentan como personas. Un servidor tuyo no tiene ninguno de estos límites.",
            ],
          },
          "El presupuesto de un agente y su límite de 20 rutinas activas son solo suyos.",
        ],
      },
    ],
  },
  "right-hand": {
    title: "Lodi, tu mano derecha",
    summary:
      "Un asistente para todo el espacio de trabajo. Trabaja para quien le habla, con los accesos de esa persona.",
    sections: [
      {
        id: "what",
        heading: "Qué es Lodi",
        blocks: [
          "Cada espacio de trabajo trae a Lodi, su mano derecha. Crea agentes contigo, responde preguntas sobre el espacio de trabajo y hace tareas por ti.",
          "Cada persona tiene su propio chat privado con Lodi.",
        ],
      },
      {
        id: "access",
        heading: "Con qué accesos actúa",
        blocks: [
          "Lodi actúa con los accesos de la persona que le habla, nunca más. Si tú no puedes abrir un canal, una app o un archivo, Lodi tampoco puede abrirlo por ti.",
          "Solo recuerda tu propio chat con él. Lo que otra persona le cuenta a Lodi se queda con ella.",
          "Las apps y bases de datos que un admin le dio a Lodi funcionan para todos los que le hablan.",
        ],
      },
      {
        id: "channels",
        heading: "En canales y llamadas",
        blocks: [
          "Lodi nunca es miembro de un canal y no hace falta añadirlo. Menciónalo por su @ en cualquier canal y responde ahí, actuando por quien lo pidió.",
          "Puedes invitar a Lodi a una llamada como a cualquier agente.",
        ],
      },
      {
        id: "ai",
        heading: "La IA con la que piensa",
        blocks: [
          "En tu chat, Lodi piensa con tu propio plan de IA si conectaste uno. Si no, usa la IA del espacio de trabajo.",
        ],
      },
      {
        id: "name",
        heading: "Su nombre",
        blocks: [
          "Lodi mantiene su nombre y su @, para que todos lo encuentren igual en la app y en los chats vinculados, como WhatsApp. Un espacio de trabajo que ya le había cambiado el nombre lo conserva.",
          "Los admins eligen quién puede usar a Lodi en su página.",
        ],
      },
    ],
  },
};
