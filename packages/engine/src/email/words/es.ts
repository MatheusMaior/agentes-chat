import { plural } from "@agenteschat/i18n/format";
import { atHost, sentences } from "./en";
import type { EmailWords } from "./index";

/**
 * The emails in es: whatever is here replaces English, word group by word group (`deepMerge`); write a count's
 * forms with `plural("es", n, { one, few, many, other })` from `@agenteschat/i18n/format`.
 */
export const words: EmailWords = {
  sentBy: (host) =>
    host ? atHost("Enviado por el servidor de agentes.chat", "en", host) : "Enviado por agentes.chat.",
  fallback: "¿El botón no funciona? Copia esta dirección en tu navegador:",
  help: {
    replyOrApp: ["¿Dudas? Responde a este correo o usa ", { b: "Contáctanos" }, " en la app."],
    app: ["¿Dudas? Usa ", { b: "Contáctanos" }, " en la app."],
    write: (email) => ["¿Dudas? Escribe a ", { mail: email }, "."],
  },
  role: { owner: "propietario", member: "miembro" },
  anAgent: "Un agente",
  someone: "Alguien",
  verify: {
    subject: "Confirma tu correo en agentes.chat",
    preheader: "Un clic para confirmar esta dirección. El enlace es válido por una hora.",
    headline: "Confirma tu correo",
    body: "Solo falta un paso: confirmar que esta dirección es tuya.",
    button: "Confirmar correo",
    small: "El enlace es válido por una hora. Si no fuiste tú, ignora este correo.",
    why: (host) =>
      host
        ? atHost("Recibiste este correo porque esta dirección se usó para registrarse", "en", host)
        : "Recibiste este correo porque esta dirección se usó para registrarse en agentes.chat.",
  },
  reset: {
    subject: "Restablece tu contraseña de agentes.chat",
    preheader: "Elige una contraseña nueva. El enlace es válido por una hora.",
    headline: "Elige una contraseña nueva",
    body: "Recibimos una solicitud para restablecer la contraseña de esta dirección.",
    button: "Elegir una contraseña nueva",
    small: "El enlace es válido por una hora. Si no fuiste tú, ignora este correo.",
    why: (host) =>
      host
        ? atHost("Recibiste este correo porque alguien pidió restablecer la contraseña de esta dirección", "en", host)
        : "Recibiste este correo porque alguien pidió restablecer la contraseña de esta dirección en agentes.chat.",
  },
  invitation: {
    subject: "Te invitaron a un espacio de trabajo en agentes.chat",
    preheader: "Acepta en un plazo de 7 días, con esta dirección de correo.",
    headline: "Te invitaron a un espacio de trabajo",
    body: (inviter, email, org, role) =>
      inviter
        ? [{ b: inviter }, `${email ? ` (${email})` : ""} te invitó a unirte a `, { b: org }, ` como ${role}.`]
        : [{ b: org }, ` te invitó a unirte como ${role}.`],
    starts: (channels, agents) =>
      sentences(
        channels && ["Entras directamente en ", ...channels, "."],
        agents && ["Vas a trabajar con ", ...agents, "."],
      ),
    more: (n) => `${n} más`,
    arrive: "Al unirte, tu IA encuentra la tarea que más tiempo te quita y propone un agente para ella.",
    noteFrom: (inviter, note) => [{ b: inviter ? `${inviter}: ` : "Su nota: " }, `“${note}”`],
    button: "Aceptar invitación",
    small: "La invitación es válida por 7 días. Acéptala con esta dirección de correo.",
    why: (org) => `Recibiste este correo porque alguien de ${org} invitó a esta dirección.`,
    personal: {
      body: (inviter, email) =>
        inviter
          ? [
              { b: inviter },
              `${email ? ` (${email})` : ""} te invitó a su espacio de trabajo personal en agentes.chat.`,
            ]
          : "Te invitaron a un espacio de trabajo personal en agentes.chat.",
      why: () => "Recibiste este correo porque alguien invitó a esta dirección a su espacio de trabajo personal.",
    },
  },
  inviteRequest: {
    subject: "Alguien pidió una invitación nueva",
    preheader: "Su invitación venció. Puedes enviar una nueva.",
    headline: "Alguien pidió una invitación nueva",
    body: (email, org) =>
      email
        ? [{ b: email }, " abrió una invitación vencida a ", { b: org }, " y pidió una nueva."]
        : ["Alguien con un enlace de invitación vencido a ", { b: org }, " pidió una invitación nueva."],
    next: "Si esperas a esa persona, envíale una invitación nueva.",
    button: "Enviar una invitación nueva",
    why: (org) => `Recibiste este correo porque creaste esta invitación o administras los miembros de ${org}.`,
    personal: {
      body: (email) =>
        email
          ? [{ b: email }, " abrió una invitación vencida a tu espacio de trabajo y pidió una nueva."]
          : "Alguien con un enlace de invitación vencido a tu espacio de trabajo pidió una invitación nueva.",
      why: () =>
        "Recibiste este correo porque creaste esta invitación o te ocupas de quién está en tu espacio de trabajo.",
    },
  },
  calendar: {
    subject: "Te invitaron a un evento",
    preheader: (when) => `${when}. Míralo en el calendario.`,
    headline: "Te invitaron a un evento",
    facts: { event: "Evento", when: "Cuándo", org: "Espacio de trabajo", by: "Te invitó" },
    someone: "Alguien",
    button: "Ver el evento",
    why: (org) => `Recibiste este correo porque alguien de ${org} te invitó a un evento.`,
    personal: {
      why: () => "Recibiste este correo porque alguien de tu espacio de trabajo te invitó a un evento.",
    },
  },
  waitlist: {
    subject: "Confirma tu lugar en la lista de espera de agentes.chat",
    preheader: "Un clic y tu lugar queda reservado.",
    headline: "Confirma tu lugar en la lista",
    body: (email) =>
      email
        ? ["Recibimos una solicitud para agregar ", { b: email }, " a la lista de espera de agentes.chat."]
        : "Recibimos una solicitud para agregar esta dirección a la lista de espera de agentes.chat.",
    button: "Confirmar mi correo",
    small: "El enlace es válido por 48 horas. Si no fuiste tú, ignora este correo.",
    why: "Recibiste este correo porque esta dirección se anotó en la lista de espera de agentes.chat.",
  },
  partnerWaitlist: {
    subject: "Recibimos tu inscripción en el Programa de Partners",
    preheader: "Te avisaremos cuando abra el primer grupo.",
    headline: "Recibimos tu inscripción",
    body: "Ya estás en la lista de espera del Programa de Partners de agentes.chat. El primer grupo aún no ha abierto y no tiene fecha.",
    next: "Revisaremos tu perfil. Cuando abra el primer grupo, te avisaremos en esta dirección y por WhatsApp.",
    why: "Recibiste este correo porque esta dirección se usó para inscribirse en el Programa de Partners de agentes.chat. Si no fuiste tú, ignora este correo.",
  },
  earlyAccess: {
    subject: "Llegó tu invitación a agentes.chat",
    preheader: (days) => `Crea tu cuenta en un plazo de ${days} días, con esta dirección de correo.`,
    headline: "Tu acceso está listo",
    body: (email) => [{ b: email }, " ya puede crear una cuenta y un espacio de trabajo en agentes.chat."],
    button: "Crear mi cuenta",
    small: (days) => `El enlace es válido por ${days} días, solo para esta dirección.`,
    why: "Recibiste este correo porque esta dirección está en la lista de espera de agentes.chat, o recibió una invitación a agentes.chat.",
  },
  earlyAccessAllowed: {
    subject: "Ya puedes crear tu propio espacio de trabajo",
    preheader: "Inicia sesión con la cuenta que ya tienes y configúralo.",
    headline: "Crea tu propio espacio de trabajo",
    body: (email) => ["Tu cuenta ", { b: email }, " ya puede crear su propio espacio de trabajo."],
    button: "Crear mi espacio de trabajo",
    why: "Recibiste este correo porque esta cuenta recibió acceso anticipado a agentes.chat.",
  },
  budget: {
    subject: {
      warning: "Un agente superó el 80 % de su presupuesto mensual",
      exhausted: "Un agente se detuvo: llegó a su presupuesto mensual",
    },
    preheader: {
      warning: "Al 100 % se detiene hasta el próximo mes o hasta que suba el límite.",
      exhausted: "No responderá hasta el próximo mes o hasta que suba el límite.",
    },
    headline: {
      warning: "Un agente superó el 80 % de su presupuesto",
      exhausted: "Un agente llegó a su presupuesto",
    },
    used: (pct, org) => `Usó ${pct} del presupuesto de este mes · ${org}`,
    warning: "Al 100 % se detiene y lo avisa en el canal. Un admin puede cambiar el límite en la página del agente.",
    exhausted: "No responderá hasta el próximo mes, o hasta que un admin suba el límite.",
    button: "Ver el presupuesto",
    why: (org) => `Recibiste este correo porque este agente es tuyo, o eres admin de ${org}.`,
    personal: {
      warning: "Al 100 % se detiene y te avisa. Puedes cambiar el límite en la página del agente.",
      exhausted: "No responderá hasta el próximo mes, o hasta que subas el límite en la página del agente.",
      why: () => "Recibiste este correo porque este agente es tuyo.",
    },
  },
  diskFull: {
    subject: {
      warning: "El disco de un ordenador está al 85 % de su capacidad",
      last: "El disco de un ordenador está casi lleno",
    },
    preheader: "Pide a un agente que borre lo que ya nadie usa.",
    used: (used, size, computer, org) =>
      `${used} de ${size} en uso en ${computer} (${org}). Cuando se llena, los agentes no pueden guardar nada.`,
    fills: "Pide a un agente que borre cachés y archivos que nadie usa.",
    bigger: (gb) => `Otro plan incluye ${gb} de almacenamiento.`,
    button: "Ver qué ocupa el espacio",
    why: (org) => `Recibiste este correo porque eres propietario o admin de ${org}.`,
  },
  digest: {
    subject: (n) =>
      plural("es", n, {
        one: "Una solicitud espera tu aprobación",
        other: `${n} solicitudes esperan tu aprobación`,
      }),
    preheader: "Las solicitudes vencen en 24 horas, y nada se ejecuta sin una decisión.",
    headline: (n) => plural("es", n, { one: "Una solicitud te espera", other: `${n} solicitudes te esperan` }),
    body: (n, org) => [
      "En ",
      { b: org },
      plural("es", n, {
        one: ", un agente pidió hacer algo que solo una persona puede aprobar.",
        other: ", los agentes pidieron hacer cosas que solo una persona puede aprobar.",
      }),
    ],
    age: (h) => `hace ${h} h`,
    more: (k) => `Y ${k} más.`,
    button: (n) => plural("es", n, { one: "Revisar la solicitud", other: "Abrir aprobaciones" }),
    why: (org) => `Recibiste este correo porque puedes aprobar estas solicitudes en ${org}.`,
    personal: {
      body: (n) =>
        plural("es", n, {
          one: "Uno de tus agentes pidió hacer algo que necesita tu aprobación.",
          other: "Tus agentes pidieron hacer cosas que necesitan tu aprobación.",
        }),
      why: (_org) => `Recibiste este correo porque puedes aprobar estas solicitudes.`,
    },
  },
  ready: {
    subject: "La computadora de tus agentes está lista",
    preheader: {
      ai: "Lo siguiente: conecta una IA, para que tus agentes puedan pensar.",
      task: "Lo siguiente: dale a tus agentes una primera tarea.",
      create: "Lo siguiente: crea tu primer agente.",
    },
    headline: "La computadora de tus agentes está lista",
    computer: "La computadora de tus agentes",
    body: (org) => [
      "La computadora de ",
      { b: org },
      " ya está encendida y configurada, con un usuario propio para cada agente.",
    ],
    next: "Próximos pasos",
    steps: {
      ai: [
        "Conecta una IA.",
        "Inicia sesión con tu plan de Claude o ChatGPT, el plan de programación de otra IA, o una clave de API. Tus agentes piensan con ella.",
      ],
      task: ["Da una primera tarea.", "En #general, llama a un agente con @ y di lo que necesitas."],
      watch: ["Míralos trabajar.", "En la página de un agente, haz clic en Abrir para ver su computadora en vivo."],
      create: ["Crea un agente.", "Trabaja en esta computadora desde el primer momento."],
    },
    button: { ai: "Conectar una IA", task: "Dar una primera tarea", create: "Crear un agente" },
    why: (org) => `Recibiste este correo porque eres propietario de ${org} en agentes.chat.`,
    personal: {
      body: () =>
        "La computadora de tus agentes ya está encendida y configurada, con un usuario propio para cada agente.",
      steps: {
        task: ["Da una primera tarea.", "Abre una conversación con uno de tus agentes y di lo que necesitas."],
      },
      why: () => "Recibiste este correo porque este espacio de trabajo en agentes.chat es tuyo.",
    },
  },
  joinRequest: {
    subject: "Alguien pide unirse a tu espacio de trabajo",
    preheader: "Apruébala o recházala. No pasa nada hasta que respondas.",
    headline: "Una solicitud para unirse te espera",
    body: (org) => ["Esta persona abrió el enlace de invitación de ", { b: org }, " y pidió unirse."],
    outside: (by) => [
      "Esta persona trabaja para ",
      { b: by },
      " y pide unirse como colaborador externo. No ocupa plaza en tu plan.",
    ],
    note: "Aprueba solo a quienes esperas.",
    approve: "Aprobar",
    deny: "Rechazar",
    why: (org) => `Recibiste este correo porque eres propietario o admin de ${org}.`,
    personal: {
      body: () => "Esta persona abrió el enlace de invitación de tu espacio de trabajo y pidió unirse.",
      why: () => "Recibiste este correo porque te ocupas de quién se une a tu espacio de trabajo.",
    },
  },
  joinAnswer: {
    someone: "Alguien",
    joined: {
      subject: "Se aprobó tu solicitud para unirte",
      preheader: "Ya estás dentro. Abre el espacio de trabajo para empezar.",
      headline: "Ya estás dentro",
      body: (who, org, role) => [`${who} aprobó tu solicitud. Te uniste a `, { b: org }, ` como ${role}.`],
      button: "Abrir el espacio de trabajo",
    },
    invited: {
      subject: "Se aprobó tu solicitud para unirte",
      preheader: "Solo falta un paso: acepta la invitación en un plazo de 7 días.",
      headline: "Aprobada: solo falta un paso",
      body: (who, org) => [`${who} aprobó tu solicitud para unirte a `, { b: org }, "."],
      next: "Acepta la invitación con esta dirección de correo en un plazo de 7 días.",
      button: "Aceptar invitación",
    },
    denied: {
      subject: "No se aprobó tu solicitud para unirte",
      preheader: "Alguien del espacio de trabajo la revisó y no la aprobó.",
      headline: "Tu solicitud no se aprobó",
      body: (org) => ["Alguien de ", { b: org }, " revisó tu solicitud y no la aprobó."],
      reason: (reason) => [{ b: "Su nota: " }, `“${reason}”`],
      small: "Si crees que es un error, pídele a alguien de ahí que te invite por correo.",
    },
    why: (org) => `Recibiste este correo porque esta dirección pidió unirse a ${org} en agentes.chat.`,
    personal: {
      joined: { body: (who) => `${who} aprobó tu solicitud. Ya estás en su espacio de trabajo.` },
      invited: { body: (who) => `${who} aprobó tu solicitud para unirte a su espacio de trabajo.` },
      denied: {
        preheader: "Esa persona la revisó y no la aprobó.",
        body: () => "La persona a quien se lo pediste revisó tu solicitud y no la aprobó.",
        small: "Si crees que es un error, pídele que te invite por correo.",
      },
      why: () =>
        "Recibiste este correo porque esta dirección pidió unirse a un espacio de trabajo personal en agentes.chat.",
    },
  },
  joinCode: {
    subject: (code) => `${code} es tu código de agentes.chat`,
    preheader: "Escríbelo en la página para pedir unirte. Es válido por 10 minutos.",
    headline: "Pedir unirte",
    body: (org) => ["Escribe este código en la página para pedir unirte a ", { b: org }, "."],
    small: ["Es válido por 10 minutos. Si no fuiste tú, ", { nobr: "ignora este correo." }],
    why: (org) =>
      `Recibiste este correo porque alguien escribió esta dirección para pedir unirse a ${org} en agentes.chat.`,
    personal: {
      body: () => "Escribe este código en la página para pedir unirte a este espacio de trabajo.",
      why: () =>
        "Recibiste este correo porque alguien escribió esta dirección para pedir unirse a un espacio de trabajo personal en agentes.chat.",
    },
  },
  deletionCode: {
    subjectWorkspace: (code) => `${code} es tu código para eliminar un espacio de trabajo`,
    subjectAccount: (code) => `${code} es tu código para eliminar toda tu cuenta`,
    subjectReset: (code) => `${code} es tu código para reiniciar un espacio de trabajo`,
    reset: (org) => [
      "Escribe este código para reiniciar el espacio de trabajo ",
      { b: org },
      ". Sus agentes, conversaciones, archivos y memoria se borran al instante y para siempre, y empieza de cero como uno nuevo.",
    ],
    whyReset: (org) => `Recibiste este correo porque tu cuenta pidió reiniciar ${org} en agentes.chat.`,
    preheader: "Escríbelo en agentes.chat para confirmar. Es válido por 10 minutos.",
    headline: {
      account: "Eliminar tu cuenta",
      workspace: "Eliminar un espacio de trabajo",
      reset: "Reiniciar un espacio de trabajo",
    },
    workspace: (org) => [
      "Escribe este código para eliminar el espacio de trabajo ",
      { b: org },
      ". Queda en solo lectura para todos al instante y se elimina para siempre 7 días después.",
    ],
    account: (email) => [
      "Escribe este código para eliminar toda la cuenta ",
      { b: email },
      ", no solo un espacio de trabajo. Se cierra la sesión en todas partes al instante y se elimina para siempre 7 días después, y los espacios de trabajo donde solo estás tú se cierran con ella.",
    ],
    whyWorkspace: (org) => `Recibiste este correo porque tu cuenta pidió eliminar ${org} en agentes.chat.`,
    whyAccount: "Recibiste este correo porque tu cuenta pidió eliminarse de agentes.chat.",
    personal: {
      workspace: (org) => [
        "Escribe este código para eliminar tu espacio de trabajo ",
        { b: org },
        ". Queda en solo lectura al instante y se elimina para siempre 7 días después.",
      ],
    },
  },
  signInCode: {
    subject: (code) => `${code} es tu código para entrar en agentes.chat`,
    preheader: "Escríbelo en la página de inicio de sesión. Vale 10 minutos.",
    headline: "Tu código para entrar",
    body: (email) => [
      "Escribe este código en la página de inicio de sesión para entrar en la cuenta ",
      { b: email },
      ".",
    ],
    support: (address) => [
      "Vale 10 minutos. Si no fuiste tú, no se lo des a nadie y escribe a ",
      { mail: address },
      ".",
    ],
    noSupport: "Vale 10 minutos. Si no fuiste tú, no se lo des a nadie y avisa a quien administra este servidor.",
    why: "Recibes este correo porque alguien pidió un código para entrar en tu cuenta de agentes.chat.",
  },
  emailChange: {
    code: {
      subject: (code) => `${code} es tu código para cambiar tu correo`,
      preheader: "Escríbelo en agentes.chat para confirmar. Es válido por 10 minutos.",
      headline: "Cambiar tu correo",
      body: (email, newEmail) => [
        "Escribe este código para cambiar el correo de la cuenta ",
        { b: email },
        " a ",
        { b: newEmail },
        ".",
      ],
      why: "Recibiste este correo porque tu cuenta pidió cambiar su correo en agentes.chat.",
    },
    link: {
      subject: "Confirma tu nuevo correo en agentes.chat",
      preheader: "Un clic para entrar con esta dirección de ahora en adelante. El enlace es válido por una hora.",
      headline: "Confirma tu nuevo correo",
      body: "Falta un paso: confirmar que esta dirección es tuya. Desde entonces, tu cuenta entra con ella.",
      button: "Confirmar nuevo correo",
      small: "El enlace es válido por una hora. Si no fuiste tú, ignora este correo.",
      why: "Recibiste este correo porque alguien pidió usar esta dirección en una cuenta de agentes.chat.",
    },
    changed: {
      subject: "Cambió el correo de tu cuenta de agentes.chat",
      preheader: "Si no fuiste tú, puedes recuperar esta dirección durante 7 días.",
      headline: "Tu correo cambió",
      body: (email, newEmail) => ["La cuenta ", { b: email }, " ahora entra con ", { b: newEmail }, "."],
      notYou: "¿No fuiste tú? Pulsa el botón antes de que pasen 7 días.",
      button: "No fui yo",
      why: "Recibiste este correo porque esta dirección era el correo de una cuenta de agentes.chat.",
    },
  },
  deleting: {
    subject: (day) => `Un espacio de trabajo del que formas parte se eliminará el ${day}`,
    preheader: "Ya está en solo lectura. Un propietario aún puede restaurarlo hasta entonces.",
    headline: "Se está eliminando un espacio de trabajo",
    body: (by, org, day, time) => [
      { b: by },
      " eliminó el espacio de trabajo ",
      { b: org },
      `. Ya está en solo lectura y se elimina para siempre el ${day} a las ${time}.`,
    ],
    button: "Restaurar el espacio de trabajo",
    member: "Si es un error, pídele a un propietario que lo restaure.",
    why: (org) => `Recibiste este correo porque formas parte de ${org} en agentes.chat.`,
    personal: {
      member: "Si es un error, pídele a quien lo eliminó que lo restaure.",
      why: () => "Recibiste este correo porque formas parte de este espacio de trabajo en agentes.chat.",
    },
  },
  restored: {
    subject: "Volvió un espacio de trabajo del que formas parte",
    preheader: "Un propietario lo restauró. Funciona de nuevo.",
    headline: "El espacio de trabajo volvió",
    body: (by, org) => [{ b: by }, " restauró ", { b: org }, "."],
    button: "Abrir el espacio de trabajo",
    why: (org) => `Recibiste este correo porque formas parte de ${org} en agentes.chat.`,
    personal: {
      why: () => "Recibiste este correo porque formas parte de este espacio de trabajo en agentes.chat.",
    },
  },
  appConnected: {
    subject: "Se conectó una app a tu cuenta de agentes.chat",
    preheader: "Puede leer y enviar tareas a los agentes en tu nombre en un espacio de trabajo.",
    headline: "Se conectó una app",
    body: (app, org) => [{ b: app }, " ahora tiene acceso a tu cuenta en ", { b: org }, "."],
    note: "¿No la conectaste tú? Desconéctala ahora y cambia tu contraseña.",
    button: "Ver apps conectadas",
    why: (org) => `Recibiste este correo porque se conectó una app a tu cuenta en ${org} en agentes.chat.`,
    personal: {
      body: (app) => [{ b: app }, " ahora tiene acceso a tu cuenta en tu espacio de trabajo personal."],
      why: () =>
        "Recibiste este correo porque se conectó una app a tu cuenta en tu espacio de trabajo personal en agentes.chat.",
    },
  },
  accountDeleting: {
    subject: (day) => `Tu cuenta de agentes.chat se eliminará el ${day}`,
    preheader: "Tienes 7 días para cambiar de opinión.",
    headline: "Tu cuenta se está eliminando",
    body: (email, day, time) => [
      "Eliminaremos la cuenta ",
      { b: email },
      ` el ${day} a las ${time}. Se cerró la sesión en todas partes y nadie puede contactarte aquí hasta que vuelvas.`,
    ],
    closes: (count, names) => [
      plural("es", count, {
        one: "El espacio de trabajo donde solo estabas tú se cerró ahora y se elimina en la misma fecha: ",
        other: "Los espacios de trabajo donde solo estabas tú se cerraron ahora y se eliminan en la misma fecha: ",
      }),
      ...names,
      ".",
    ],
    undo: "¿Cambiaste de opinión? Inicia sesión antes de esa fecha y pulsa Restaurar.",
    button: "Iniciar sesión para restaurar",
    why: "Recibiste este correo porque esta dirección tiene una cuenta en agentes.chat.",
  },
  accountDeleted: {
    subject: "Se eliminó tu cuenta de agentes.chat",
    preheader: "Se cerró la sesión en todas partes y ya no se puede volver a iniciar sesión.",
    headline: "Se eliminó tu cuenta",
    body: (email) => ["Eliminamos la cuenta ", { b: email }, "."],
    closes: (count, day, names) => [
      plural("es", count, {
        one: `El espacio de trabajo donde solo estabas tú está cerrado y se eliminará para siempre el ${day}: `,
        other: `Los espacios de trabajo donde solo estabas tú están cerrados y se eliminarán para siempre el ${day}: `,
      }),
      ...names,
      ".",
    ],
    support: (address) => ["Si no fuiste tú, escribe a ", { mail: address }, "."],
    noSupport: "Si no fuiste tú, avisa a quienes administran este servidor.",
    why: "Recibiste este correo porque esta dirección tenía una cuenta en agentes.chat.",
  },
  autonomy: {
    subject: (day, stalls, noise) => `Agentes el ${day}: ${stalls} atascos, ${noise} ejecuciones inútiles`,
    preheader: "Dónde se detuvieron los agentes y dónde actuaron para nada, frente a los 7 días anteriores.",
    headline: (day) => `Atascos y ruido el ${day}`,
    body: "Cada espacio de trabajo activo en este servidor, durante el día UTC. Solo nombres y cifras.",
    stalls: "Atascos",
    noise: "Ruido",
    metric: {
      mentionNoRun: "Menciones que no despertaron a nadie",
      readOnly: "Ejecuciones que solo podían leer",
      promiseUnkept: "Terminaron con trabajo pendiente",
      promiseIgnored: "Aún pendiente tras el recordatorio",
      handoffUnanswered: "Traspasos sin respuesta en 30 min",
      limitStops: "Detenidas por un límite",
      personUnanswered: "Personas sin respuesta en 10 min",
      taskStartFailed: "Tareas que fallaron al empezar",
      noiseRuns: "Ejecuciones para nada",
      quietRuns: "Terminaron sin decir nada",
      ackReplies: "Respondieron a un gracias o un ok",
      idleWakes: "Despertados sin nada que hacer",
      noiseTokens: "Sus tokens",
      noiseCostNanoUsd: "Su costo",
    },
    average: (average) => `promedio de 7 días ${average}`,
    topStalls: "Más atascos",
    topNoise: "Más ejecuciones para nada, con su costo",
    table: (command) => ["La tabla completa: ", command],
    why: "Recibiste este correo porque esta dirección está en OPS_REPORT_EMAIL en este servidor.",
  },
  accountOpened: {
    subject: (plan) => `Más personas pueden usar tu cuenta de ${plan}`,
    preheader: (plan) => `Lo que hagan con ella usa tu plan de ${plan} y sus límites.`,
    headline: "Alguien cambió quién puede usar tu cuenta de IA",
    body: (by, account, plan) => [
      { b: by },
      ` cambió quién puede usar tu cuenta de ${plan} `,
      { b: account },
      `. Lo que hagan con ella usa tu plan y sus límites.`,
    ],
    setting: "Permiso",
    use: "Usar en agentes",
    reply: "Atender a todos",
    was: "Antes",
    now: "Ahora",
    everyone: "Todos en el workspace",
    admins: "Tú y los administradores",
    onlyYou: "Solo tú",
    agentOwner: "Solo el dueño del agente",
    button: "Abrir cuentas de IA",
    why: (org) =>
      `Recibiste este correo porque conectaste esta cuenta de IA en ${org} y otra persona cambió quién puede usarla.`,
    personal: {
      why: () => "Recibiste este correo porque conectaste esta cuenta de IA y otra persona cambió quién puede usarla.",
    },
  },
  planOpened: {
    subject: (plan) => `Más personas pueden hablar con tu agente con tu plan de ${plan}`,
    preheader: (plan) => `Sus conversaciones usan tu plan de ${plan} y sus límites.`,
    headline: "Más personas pueden hablar con tu agente",
    body: (by, agent, plan) => [
      { b: by },
      " dejó que más personas hablen con ",
      { b: agent },
      `. Sus conversaciones usan tu plan de ${plan} y sus límites.`,
    ],
    was: "Antes",
    now: "Ahora",
    everyone: "Todos en el workspace",
    onlyYou: "Solo tú",
    you: "Tú",
    button: "Ver quién puede hablar",
    why: (org) =>
      `Recibiste este correo porque un agente tuyo en ${org} piensa con tu plan y otra persona cambió quién puede hablar con él.`,
    personal: {
      why: () =>
        "Recibiste este correo porque un agente tuyo piensa con tu plan y otra persona cambió quién puede hablar con él.",
    },
  },
  planWaiting: {
    subject: "Tu equipo está esperando",
    preheader: "Tu espacio de trabajo está listo. Falta un plan de agentes.chat para empezar.",
    headline: "Tu equipo está esperando",
    body: (agents, channels, routines) => {
      const a = plural("es", agents, { one: `1 agente`, other: `${agents} agentes` });
      const c = plural("es", channels, { one: `1 canal`, other: `${channels} canales` });
      const r = plural("es", routines, { one: `1 rutina`, other: `${routines} rutinas` });
      return routines > 0
        ? `${a}, ${c} y ${r} están listos. Falta un plan de agentes.chat para que empiecen.`
        : `${a} y ${c} están listos. Falta un plan de agentes.chat para que empiecen.`;
    },
    button: "Ver planes de agentes.chat",
    why: (org) => `Recibiste este correo porque administras ${org} en agentes.chat.`,
    personal: {
      subject: "Tus agentes están esperando",
      headline: "Tus agentes están esperando",
      body: (agents, _channels, routines) => {
        const a = plural("es", agents, { one: `1 agente`, other: `${agents} agentes` });
        const r = plural("es", routines, { one: `1 rutina`, other: `${routines} rutinas` });
        return `Todo listo: ${routines > 0 ? `${a} y ${r}` : a}. Solo falta un plan de agentes.chat.`;
      },
      why: () => "Recibiste este correo porque este espacio de trabajo en agentes.chat es tuyo.",
    },
    picked: {
      first: {
        subject: "Tu primer agente está listo y te está esperando",
        preheader: "Tu IA encontró por dónde empezar. Solo falta contratar.",
        headline: "Tu primer agente está listo",
        body: (ai, agent, _feminine, role, today) => [
          ai ? `Tu ${ai} encontró por dónde empezar: ` : "Tu IA encontró por dónde empezar: ",
          { b: agent },
          ...(role ? [`, para ${role}`] : []),
          ...(today > 0
            ? [
                plural("es", today, {
                  one: ", con 1 entrega lista para hoy",
                  other: `, con ${today} entregas listas para hoy`,
                }),
              ]
            : []),
          ". Solo falta contratar.",
        ],
        button: "Contratar al equipo",
        personal: { subject: "Tu primer agente está listo y te está esperando", button: "Contratar a tus agentes" },
      },
      later: {
        subject: (today) =>
          today > 1
            ? `Las primeras ${today} entregas aún no empezaron`
            : today === 1
              ? "La primera entrega aún no empezó"
              : "Tu primer agente aún no empezó",
        preheader: "Si contratas hoy, el trabajo empieza hoy.",
        headline: (today) =>
          today > 1
            ? `Las primeras ${today} entregas aún no empezaron`
            : today === 1
              ? "La primera entrega aún no empezó"
              : "Tu primer agente aún no empezó",
        body: (agent, _feminine, today, org) =>
          today > 0
            ? ["Lo que ", { b: agent }, " entrega el primer día en ", { b: org }, ":"]
            : [{ b: agent }, " sigue esperando el plan de ", { b: org }, " para empezar."],
        button: "Contratar al equipo",
        personal: {
          body: (agent, _feminine, today) =>
            today > 0
              ? ["Lo que ", { b: agent }, " entrega el primer día:"]
              : [{ b: agent }, " sigue esperando tu plan para empezar."],
          button: "Contratar a tus agentes",
        },
      },
    },
  },
  githubLinked: {
    subject: "Se vinculó una cuenta de GitHub a tu cuenta de agentes.chat",
    preheader: "Si no fuiste tú, puedes desvincularla durante 7 días.",
    headline: "Se vinculó una cuenta de GitHub",
    body: (login, day, time) => [
      "La cuenta de GitHub ",
      { b: login },
      ` se vinculó a tu cuenta el ${day} a las ${time}. Sus comentarios en GitHub ahora despiertan agentes como si fueran tuyos.`,
    ],
    notYou:
      "¿No fuiste tú? Pulsa el botón en un plazo de 7 días. La cuenta de GitHub se desvincula y se cierran todas las sesiones de tu cuenta.",
    button: "No fui yo",
    why: "Recibiste este correo porque se vinculó una cuenta de GitHub a tu cuenta de agentes.chat.",
  },
  googleLinked: {
    subject: "Se vinculó una cuenta de Google a tu cuenta de agentes.chat",
    headline: "Se vinculó una cuenta de Google",
    body: (login, day, time) => [
      "La cuenta de Google ",
      { b: login },
      ` se conectó a tu cuenta el ${day} a las ${time}. Ahora Lodi te reconoce por ella en Google Meet. No sirve para entrar en tu cuenta.`,
    ],
    notYou:
      "¿No fuiste tú? Pulsa el botón en un plazo de 7 días. La cuenta de Google se desvincula y se cierran todas las sesiones de tu cuenta.",
    why: "Recibiste este correo porque se vinculó una cuenta de Google a tu cuenta de agentes.chat.",
  },
  surface: {
    linked: {
      subject: (surface) => `${surface} se vinculó a tu cuenta de agentes.chat`,
      preheader: "Tu asistente te responde allí ahora. Si no fuiste tú, desvincúlalo.",
      headline: (surface) => `${surface} se vinculó`,
      body: (surface, display, org) => [
        { b: display },
        ` en ${surface} ahora habla con tu asistente en `,
        { b: org },
        ".",
      ],
      notYou: "¿No fuiste tú? Desvincúlalo. Los mensajes de allí dejan de llegar a tu cuenta al instante.",
      button: "Desvincular",
      why: (surface) => `Recibiste este correo porque ${surface} se vinculó a tu cuenta de agentes.chat.`,
      picture: "Tu asistente, ahora también en tu teléfono",
    },
    unlinked: {
      subject: (surface) => `${surface} se desvinculó de tu cuenta de agentes.chat`,
      preheader: "Su identidad cambió. Si fuiste tú, vincúlalo de nuevo.",
      headline: (surface) => `${surface} se desvinculó`,
      body: (surface, display) => [{ b: display }, ` en ${surface} se desvinculó porque su identidad cambió.`],
      next: "Si fuiste tú, vincúlalo de nuevo.",
      button: "Vincular de nuevo",
      why: (surface) => `Recibiste este correo porque ${surface} estaba vinculado a tu cuenta de agentes.chat.`,
      picture: "Tu asistente, ya no en tu teléfono",
    },
    request: {
      subject: (surface) => `Alguien pidió vincular ${surface} a tu cuenta de agentes.chat`,
      preheader: "Confírmalo en la app solo si lo pediste tú hace un momento.",
      headline: (surface) => `¿Vincular ${surface} a tu cuenta?`,
      body: (surface, display) => [{ b: display }, ` en ${surface} pidió hablar con tu asistente en tu nombre.`],
      onlyYou: (surface) =>
        `Confirma solo si eres tú y estás en ${surface} ahora mismo. El chat de allí muestra dos dígitos. Escríbelos en la app para vincularlo.`,
      button: "Abrir la app para confirmar",
      small: "La solicitud vale 10 minutos, con un solo intento. Si no fuiste tú, ignora este correo.",
      why: (surface) => `Recibiste este correo porque alguien en ${surface} pidió vincular tu cuenta de agentes.chat.`,
    },
    shared: {
      subject: (surface) => `Otra cuenta se vinculó a tu ${surface}`,
      preheader: "Tu vínculo sigue como antes. Si no fuiste tú, desvincula el tuyo.",
      headline: (surface) => `Otra cuenta en tu ${surface}`,
      body: (surface, display) => [
        { b: display },
        ` en ${surface} habla con tu asistente y acaba de vincularse también a otra cuenta de agentes.chat. Quien escribe desde allí elige con qué cuenta habla.`,
      ],
      notYou: "¿No fuiste tú? Desvincula el tuyo. Los mensajes de allí dejan de llegar a tu cuenta al instante.",
      button: "Desvincular el mío",
      why: (surface) => `Recibiste este correo porque ${surface} está vinculado a tu cuenta de agentes.chat.`,
    },
    code: {
      headline: "Crear tu cuenta",
      preheader: "Escríbelo en el chat para crear tu cuenta. Es válido por 10 minutos.",
      body: (surface, display) => [
        { b: display },
        ` en ${surface} pidió crear una cuenta de agentes.chat con esta dirección. Si eres tú, escribe este código en el chat de allí.`,
      ],
      small: "Es válido por 10 minutos. No se lo des a nadie. Si no fuiste tú, ignora este correo.",
      why: (surface) =>
        `Recibiste este correo porque alguien en ${surface} escribió esta dirección para crear una cuenta de agentes.chat.`,
    },
    codeAccount: {
      headline: "Vincular tu cuenta",
      preheader: "Escríbelo en el chat para vincular tu cuenta. Es válido por 10 minutos.",
      body: (surface, display) => [
        { b: display },
        ` en ${surface} pidió hablar con tu asistente en tu nombre. Si eres tú, escribe este código en el chat de allí.`,
      ],
      small: "Es válido por 10 minutos. No se lo des a nadie. Si no fuiste tú, ignora este correo.",
      why: (surface) => `Recibiste este correo porque alguien en ${surface} pidió vincular tu cuenta de agentes.chat.`,
    },
    unavailable: {
      subject: (surface) => `Tu asistente aún no puede hablar contigo en ${surface}`,
      preheader: "No se vinculó nada. Un admin de tu espacio de trabajo puede cambiarlo.",
      headline: (surface) => `${surface} no se vinculó`,
      body: (surface, display) => [
        { b: display },
        ` en ${surface} pidió hablar con tu asistente en tu nombre. En tus espacios de trabajo, el asistente no está abierto para ti, así que no se vinculó nada.`,
      ],
      askAdmin:
        "Para usarlo, pide a un admin de tu espacio de trabajo que deje que el asistente hable contigo. Luego pídelo otra vez desde el chat.",
      button: "Abrir agentes.chat",
      small: "Si no fuiste tú, ignora este correo.",
      why: (surface) => `Recibiste este correo porque alguien en ${surface} pidió vincular tu cuenta de agentes.chat.`,
      picture: "Tu asistente, todavía no en tu teléfono",
    },
  },
  supportReply: {
    subject: "Una respuesta a tu solicitud de ayuda",
    preheader: "Sobre la ayuda que pediste en agentes.chat.",
    headline: "Una respuesta a tu solicitud de ayuda",
    answers: {
      received: "Recibimos tu solicitud y la estamos revisando.",
      need_more: "Necesitamos saber más para ayudarte: qué estabas haciendo, qué esperabas y qué pasó.",
      resolved: "Lo que reportaste ya está corregido.",
      handed_over: "Una persona ya tiene tu solicitud y te va a responder.",
    },
    from: (host, ai) =>
      host
        ? atHost(
            ai
              ? "Un asistente de IA escribió esta respuesta para quienes administran el servidor de agentes.chat"
              : "Respondido por quienes administran el servidor de agentes.chat",
            "en",
            host,
          )
        : ai
          ? "Un asistente de IA de agentes.chat escribió esta respuesta."
          : "Respondido por agentes.chat.",
    reply: (address) => ["Para responder, escribe a ", { mail: address }, "."],
    why: "Recibiste este correo porque pediste ayuda en agentes.chat.",
  },
};
