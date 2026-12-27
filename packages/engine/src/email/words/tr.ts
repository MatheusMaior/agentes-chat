import { plural } from "@agenteschat/i18n/format";
import { atHost, sentences } from "./en";
import type { EmailWords } from "./index";

/**
 * The emails in tr: whatever is here replaces English, word group by word group (`deepMerge`); write a count's
 * forms with `plural("tr", n, { one, few, many, other })` from `@agenteschat/i18n/format`.
 */
export const words: EmailWords = {
  sentBy: (host) =>
    host
      ? atHost("agentes.chat sunucusu tarafından gönderildi.", "Sunucu:", host)
      : "agentes.chat tarafından gönderildi.",
  fallback: "Düğme çalışmıyor mu? Bu adresi tarayıcınıza kopyalayın:",
  help: {
    replyOrApp: [
      "Sorunuz mu var? Bu e-postayı yanıtlayın ya da uygulamadaki ",
      { b: "Bize ulaşın" },
      " seçeneğini kullanın.",
    ],
    app: ["Sorunuz mu var? Uygulamadaki ", { b: "Bize ulaşın" }, " seçeneğini kullanın."],
    write: (email) => ["Sorunuz mu var? ", { mail: email }, " adresine yazın."],
  },
  role: { owner: "sahip", member: "üye" },
  anAgent: "Bir ajan",
  someone: "Biri",
  verify: {
    subject: "agentes.chat için e-postanızı onaylayın",
    preheader: "Bu adresi onaylamak için tek tık yeterli. Bağlantı bir saat geçerli.",
    headline: "E-postanızı onaylayın",
    body: "Son bir adım kaldı: bu adresin size ait olduğunu onaylayın.",
    button: "E-postayı onayla",
    small: "Bağlantı bir saat geçerli. Siz değilseniz bu e-postayı yok sayın.",
    why: (host) =>
      host
        ? ["Bu e-postayı, bu adresle ", { nobr: host }, " sunucusuna kaydolunduğu için aldınız."]
        : "Bu e-postayı, bu adresle agentes.chat'e kaydolunduğu için aldınız.",
  },
  reset: {
    subject: "agentes.chat şifrenizi sıfırlayın",
    preheader: "Yeni bir şifre belirleyin. Bağlantı bir saat geçerli.",
    headline: "Yeni bir şifre belirleyin",
    body: "Bu adresin şifresini sıfırlamak için bir istek aldık.",
    button: "Yeni şifre belirle",
    small: "Bağlantı bir saat geçerli. Siz değilseniz bu e-postayı yok sayın.",
    why: (host) =>
      host
        ? ["Bu e-postayı, biri ", { nobr: host }, " sunucusunda bu adresin şifresini sıfırlamak istediği için aldınız."]
        : "Bu e-postayı, biri agentes.chat'te bu adresin şifresini sıfırlamak istediği için aldınız.",
  },
  invitation: {
    subject: "agentes.chat'te bir çalışma alanına davet edildiniz",
    preheader: "Bu e-posta adresiyle 7 gün içinde kabul edin.",
    headline: "Bir çalışma alanına davet edildiniz",
    body: (inviter, email, org, role) =>
      inviter
        ? [
            { b: inviter },
            `${email ? ` (${email})` : ""} sizi `,
            { b: org },
            ` çalışma alanına ${role} olarak davet etti.`,
          ]
        : [{ b: org }, ` sizi ${role} olarak davet etti.`],
    starts: (channels, agents, count) =>
      sentences(
        channels && ["Doğrudan ", ...channels, ` ${count.channels === 1 ? "kanalına" : "kanallarına"} katılacaksınız.`],
        agents && [...agents, " ile birlikte çalışacaksınız."],
      ),
    more: (n) => `${n} tane daha`,
    arrive: "Katıldığınızda yapay zekanız en çok vaktinizi alan işi bulur ve onun için bir ajan önerir.",
    noteFrom: (inviter, note) => [{ b: inviter ? `${inviter}: ` : "Davet notu: " }, `“${note}”`],
    button: "Daveti kabul et",
    small: "Davet 7 gün geçerli. Bu e-posta adresiyle kabul edin.",
    why: (org) => `Bu e-postayı, ${org} çalışma alanından biri bu adresi davet ettiği için aldınız.`,
    personal: {
      body: (inviter, email) =>
        inviter
          ? [{ b: inviter }, `${email ? ` (${email})` : ""} sizi agentes.chat'teki kişisel çalışma alanına davet etti.`]
          : "agentes.chat'te kişisel bir çalışma alanına davet edildiniz.",
      why: () => "Bu e-postayı, biri bu adresi kendi kişisel çalışma alanına davet ettiği için aldınız.",
    },
  },
  inviteRequest: {
    subject: "Biri yeni bir davet istedi",
    preheader: "Davetin süresi dolmuş. Yenisini gönderebilirsiniz.",
    headline: "Biri yeni bir davet istedi",
    body: (email, org) =>
      email
        ? [{ b: email }, " süresi dolmuş bir ", { b: org }, " davetini açtı ve yenisini istedi."]
        : ["Süresi dolmuş bir ", { b: org }, " davet bağlantısı olan biri yenisini istedi."],
    next: "Bu kişiyi bekliyorsanız yeni bir davet gönderin.",
    button: "Yeni davet gönder",
    why: (org) =>
      `Bu e-postayı, bu daveti siz oluşturduğunuz ya da ${org} çalışma alanının üyelerini yönettiğiniz için aldınız.`,
    personal: {
      body: (email) =>
        email
          ? [{ b: email }, " çalışma alanınıza ait süresi dolmuş bir daveti açtı ve yenisini istedi."]
          : "Çalışma alanınıza ait süresi dolmuş bir davet bağlantısı olan biri yenisini istedi.",
      why: () =>
        "Bu e-postayı, bu daveti siz oluşturduğunuz ya da çalışma alanınızda kimlerin olacağına siz karar verdiğiniz için aldınız.",
    },
  },
  calendar: {
    subject: "Bir etkinliğe davet edildiniz",
    preheader: (when) => `${when}. Takvimde görün.`,
    headline: "Bir etkinliğe davet edildiniz",
    facts: { event: "Etkinlik", when: "Ne zaman", org: "Çalışma alanı", by: "Davet eden" },
    someone: "Biri",
    button: "Etkinliği gör",
    why: (org) => `Bu e-postayı, ${org} çalışma alanından biri sizi bir etkinliğe davet ettiği için aldınız.`,
    personal: {
      why: () => "Bu e-postayı, çalışma alanınızdan biri sizi bir etkinliğe davet ettiği için aldınız.",
    },
  },
  waitlist: {
    subject: "agentes.chat bekleme listesindeki yerinizi onaylayın",
    preheader: "Tek tıkla yeriniz ayrılır.",
    headline: "Listedeki yerinizi onaylayın",
    body: (email) =>
      email
        ? [{ b: email }, " adresini agentes.chat bekleme listesine eklemek için bir istek aldık."]
        : "Bu adresi agentes.chat bekleme listesine eklemek için bir istek aldık.",
    button: "E-postamı onayla",
    small: "Bağlantı 48 saat geçerli. Siz değilseniz bu e-postayı yok sayın.",
    why: "Bu e-postayı, bu adres agentes.chat bekleme listesine yazıldığı için aldınız.",
  },
  partnerWaitlist: {
    subject: "İş Ortaklığı Programı başvurunuzu aldık",
    preheader: "İlk dönem açıldığında size haber vereceğiz.",
    headline: "Başvurunuzu aldık",
    body: "agentes.chat İş Ortaklığı Programı bekleme listesindesiniz. İlk dönem henüz açılmadı ve belli bir tarihi yok.",
    next: "Profilinizi inceleyeceğiz. İlk dönem açıldığında size bu adrese yazarak ve WhatsApp ile haber vereceğiz.",
    why: "Bu e-postayı, bu adres bir agentes.chat İş Ortaklığı Programı başvurusuna yazıldığı için aldınız. Siz değilseniz bu e-postayı yok sayın.",
  },
  earlyAccess: {
    subject: "agentes.chat davetiniz geldi",
    preheader: (days) => `Bu e-posta adresiyle ${days} gün içinde hesabınızı oluşturun.`,
    headline: "Erişiminiz hazır",
    body: (email) => [{ b: email }, " artık agentes.chat'te bir hesap ve bir çalışma alanı oluşturabilir."],
    button: "Hesabımı oluştur",
    small: (days) => `Bağlantı ${days} gün boyunca ve yalnızca bu adres için geçerli.`,
    why: "Bu e-postayı, bu adres agentes.chat bekleme listesinde olduğu ya da agentes.chat'e davet edildiği için aldınız.",
  },
  earlyAccessAllowed: {
    subject: "Artık kendi çalışma alanınızı oluşturabilirsiniz",
    preheader: "Mevcut hesabınızla giriş yapın ve kurulumu yapın.",
    headline: "Kendi çalışma alanınızı oluşturun",
    body: (email) => ["Artık ", { b: email }, " hesabınızla kendi çalışma alanınızı oluşturabilirsiniz."],
    button: "Çalışma alanımı oluştur",
    why: "Bu e-postayı, bu hesaba agentes.chat'e erken erişim verildiği için aldınız.",
  },
  budget: {
    subject: {
      warning: "Bir ajan aylık bütçesinin %80'ini aştı",
      exhausted: "Bir ajan durdu: aylık bütçeye ulaşıldı",
    },
    preheader: {
      warning: "%100'de, yeni ay başlayana ya da limit artırılana kadar durur.",
      exhausted: "Yeni ay başlayana ya da limit artırılana kadar yanıt vermeyecek.",
    },
    headline: { warning: "Bir ajan bütçesinin %80'ini aştı", exhausted: "Bir ajan bütçesine ulaştı" },
    used: (pct, org) => `Bu ayın bütçesinden kullanılan: ${pct} · ${org}`,
    warning: "%100'de durur ve bunu kanalda söyler. Bir yönetici limiti ajanın sayfasından değiştirebilir.",
    exhausted: "Yeni ay başlayana ya da bir yönetici limiti artırana kadar yanıt vermeyecek.",
    button: "Bütçeyi gör",
    why: (org) => `Bu e-postayı, bu ajanın sahibi ya da ${org} çalışma alanının yöneticisi olduğunuz için aldınız.`,
    personal: {
      warning: "%100'de durur ve size haber verir. Limiti ajanın sayfasından değiştirebilirsiniz.",
      exhausted: "Yeni ay başlayana ya da siz limiti ajanın sayfasından artırana kadar yanıt vermeyecek.",
      why: () => "Bu e-postayı, bu ajan sizin olduğu için aldınız.",
    },
  },
  diskFull: {
    subject: { warning: "Bir bilgisayarın diski %85 dolu", last: "Bir bilgisayarın diski neredeyse dolu" },
    preheader: "Kimsenin artık kullanmadığı şeyleri silmesini bir ajandan isteyin.",
    used: (used, size, computer, org) =>
      `${computer} (${org}) üzerinde ${size} alanın ${used} kadarı kullanımda. Dolduğunda ajanlar hiçbir şey kaydedemez.`,
    fills: "Bir ajandan önbellekleri ve kimsenin kullanmadığı dosyaları silmesini isteyin.",
    bigger: (gb) => `Başka bir plan ${gb} depolama ile gelir.`,
    button: "Yer kaplayanları görün",
    why: (org) => `Bu e-postayı ${org} çalışma alanının sahibi veya yöneticisi olduğunuz için aldınız.`,
  },
  digest: {
    subject: (n) =>
      plural("tr", n, {
        one: "Onayınızı bekleyen bir istek var",
        other: `Onayınızı bekleyen ${n} istek var`,
      }),
    preheader: "İstekler 24 saat sonra sona erer ve karar verilmeden hiçbir şey çalışmaz.",
    headline: (n) => plural("tr", n, { one: "Sizi bekleyen bir istek var", other: `Sizi bekleyen ${n} istek var` }),
    body: (n, org) => [
      { b: org },
      plural("tr", n, {
        one: " çalışma alanında bir ajan, yalnızca bir kişinin onaylayabileceği bir şey yapmak istedi.",
        other: ` çalışma alanında ajanlar, yalnızca bir kişinin onaylayabileceği ${n} şey yapmak istedi.`,
      }),
    ],
    age: (h) => `${h} sa önce`,
    more: (k) => `Ve ${k} tane daha.`,
    button: (n) => plural("tr", n, { one: "İsteği incele", other: "Onayları aç" }),
    why: (org) => `Bu e-postayı, ${org} çalışma alanında bu istekleri onaylayabildiğiniz için aldınız.`,
    personal: {
      body: (n) =>
        plural("tr", n, {
          one: "Ajanlarınızdan biri onayınızı gerektiren bir şey yapmak istedi.",
          other: "Ajanlarınız onayınızı gerektiren şeyler yapmak istedi.",
        }),
      why: (_org) => `Bu e-postayı, bu istekleri onaylayabildiğiniz için aldınız.`,
    },
  },
  ready: {
    subject: "Ajanlarınızın bilgisayarı hazır",
    preheader: {
      ai: "Sırada: ajanlarınız düşünebilsin diye bir yapay zeka bağlayın.",
      task: "Sırada: ajanlarınıza ilk görevi verin.",
      create: "Sırada: ilk ajanınızı oluşturun.",
    },
    headline: "Ajanlarınızın bilgisayarı hazır",
    computer: "Ajanlarınızın bilgisayarı",
    body: (org) => [
      { b: org },
      " çalışma alanının bilgisayarı açık ve kurulu, her ajan için ayrı bir kullanıcısı var.",
    ],
    next: "Sonraki adımlar",
    steps: {
      ai: [
        "Bir yapay zeka bağlayın.",
        "Claude ya da ChatGPT planınızla, başka bir yapay zekanın kodlama planıyla ya da bir API anahtarıyla giriş yapın. Ajanlarınız onunla düşünür.",
      ],
      task: ["İlk görevi verin.", "#general kanalında @ ile bir ajanı çağırın ve neye ihtiyacınız olduğunu söyleyin."],
      watch: ["Çalışmalarını izleyin.", "Bir ajanın sayfasında Aç'a basın ve bilgisayarını canlı görün."],
      create: ["Bir ajan oluşturun.", "En baştan bu bilgisayarda çalışır."],
    },
    button: { ai: "Yapay zeka bağla", task: "İlk görevi ver", create: "Ajan oluştur" },
    why: (org) => `Bu e-postayı, agentes.chat'teki ${org} çalışma alanının sahibi olduğunuz için aldınız.`,
    personal: {
      body: () => "Ajanlarınızın bilgisayarı açık ve kurulu, her ajan için ayrı bir kullanıcısı var.",
      steps: {
        task: ["İlk görevi verin.", "Ajanlarınızdan biriyle bir konuşma açın ve neye ihtiyacınız olduğunu söyleyin."],
      },
      why: () => "Bu e-postayı, agentes.chat'teki bu çalışma alanı size ait olduğu için aldınız.",
    },
  },
  joinRequest: {
    subject: "Biri çalışma alanınıza katılmak istiyor",
    preheader: "Onaylayın ya da reddedin. Siz yanıt verene kadar hiçbir şey olmaz.",
    headline: "Bir katılma isteği bekliyor",
    body: (org) => ["Biri ", { b: org }, " davet bağlantısını açıp katılmak istedi."],
    outside: (by) => [
      "Bu kişi ",
      { b: by },
      " için çalışıyor ve harici çalışan olarak katılmak istiyor. Planınızda yer kaplamaz.",
    ],
    note: "Yalnızca beklediğiniz kişileri onaylayın.",
    approve: "Onayla",
    deny: "Reddet",
    why: (org) => `Bu e-postayı, ${org} çalışma alanının sahibi ya da yöneticisi olduğunuz için aldınız.`,
    personal: {
      body: () => "Biri çalışma alanınızın davet bağlantısını açıp katılmak istedi.",
      why: () => "Bu e-postayı, çalışma alanınıza kimlerin katılacağına siz karar verdiğiniz için aldınız.",
    },
  },
  joinAnswer: {
    someone: "Biri",
    joined: {
      subject: "Katılma isteğiniz onaylandı",
      preheader: "Artık içeridesiniz. Başlamak için çalışma alanını açın.",
      headline: "Artık içeridesiniz",
      body: (who, org, role) => [
        `${who} isteğinizi onayladı. `,
        { b: org },
        ` çalışma alanına ${role} olarak katıldınız.`,
      ],
      button: "Çalışma alanını aç",
    },
    invited: {
      subject: "Katılma isteğiniz onaylandı",
      preheader: "Son bir adım kaldı: daveti 7 gün içinde kabul edin.",
      headline: "Onaylandı: son bir adım kaldı",
      body: (who, org) => [`${who}, `, { b: org }, " çalışma alanına katılma isteğinizi onayladı."],
      next: "Daveti bu e-posta adresiyle 7 gün içinde kabul edin.",
      button: "Daveti kabul et",
    },
    denied: {
      subject: "Katılma isteğiniz onaylanmadı",
      preheader: "Çalışma alanından biri isteğinize baktı ve onaylamadı.",
      headline: "İsteğiniz onaylanmadı",
      body: (org) => [{ b: org }, " çalışma alanından biri isteğinize baktı ve onaylamadı."],
      reason: (reason) => [{ b: "Gerekçe: " }, `“${reason}”`],
      small: "Bir yanlışlık olduğunu düşünüyorsanız oradan birinden sizi e-postayla davet etmesini isteyin.",
    },
    why: (org) =>
      `Bu e-postayı, bu adresle agentes.chat'te ${org} çalışma alanına katılma isteği gönderildiği için aldınız.`,
    personal: {
      joined: { body: (who) => `${who} isteğinizi onayladı. Artık onun çalışma alanındasınız.` },
      invited: { body: (who) => `${who}, kendi çalışma alanına katılma isteğinizi onayladı.` },
      denied: {
        preheader: "İsteğinize baktı ve onaylamadı.",
        body: () => "İstek gönderdiğiniz kişi isteğinize baktı ve onaylamadı.",
        small: "Bir yanlışlık olduğunu düşünüyorsanız bu kişiden sizi e-postayla davet etmesini isteyin.",
      },
      why: () =>
        "Bu e-postayı, bu adresle agentes.chat'te kişisel bir çalışma alanına katılma isteği gönderildiği için aldınız.",
    },
  },
  joinCode: {
    subject: (code) => `agentes.chat kodunuz: ${code}`,
    preheader: "Katılma isteği göndermek için sayfaya yazın. 10 dakika geçerli.",
    headline: "Katılma isteği",
    body: (org) => [{ b: org }, " çalışma alanına katılma isteği göndermek için bu kodu sayfaya yazın."],
    small: ["10 dakika geçerli. Siz değilseniz ", { nobr: "bu e-postayı yok sayın." }],
    why: (org) =>
      `Bu e-postayı, biri agentes.chat'te ${org} çalışma alanına katılmak için bu adresi yazdığı için aldınız.`,
    personal: {
      body: () => "Bu çalışma alanına katılma isteği göndermek için bu kodu sayfaya yazın.",
      why: () =>
        "Bu e-postayı, biri agentes.chat'te kişisel bir çalışma alanına katılmak için bu adresi yazdığı için aldınız.",
    },
  },
  deletionCode: {
    subjectWorkspace: (code) => `Çalışma alanı silme kodunuz: ${code}`,
    subjectAccount: (code) => `Hesabınızın tamamını silme kodunuz: ${code}`,
    subjectReset: (code) => `Çalışma alanı sıfırlama kodunuz: ${code}`,
    reset: (org) => [
      { b: org },
      " çalışma alanını sıfırlamak için bu kodu yazın. Ajanları, konuşmaları, dosyaları ve belleği hemen ve kalıcı olarak silinir ve yeni bir çalışma alanı gibi baştan başlar.",
    ],
    whyReset: (org) =>
      `Bu e-postayı, hesabınızdan agentes.chat'te ${org} çalışma alanının sıfırlanması istendiği için aldınız.`,
    preheader: "Onaylamak için agentes.chat'e yazın. 10 dakika geçerli.",
    headline: { account: "Hesabınızı silin", workspace: "Çalışma alanını silin", reset: "Çalışma alanını sıfırlayın" },
    workspace: (org) => [
      { b: org },
      " çalışma alanını silmek için bu kodu yazın. Çalışma alanı herkes için hemen salt okunur olur ve 7 gün sonra kalıcı olarak silinir.",
    ],
    account: (email) => [
      { b: email },
      " hesabının tamamını silmek için bu kodu yazın, yalnızca bir çalışma alanını değil. Hesabın oturumu her yerde hemen kapanır, hesap 7 gün sonra kalıcı olarak silinir ve yalnızca sizin bulunduğunuz çalışma alanları da onunla birlikte kapanır.",
    ],
    whyWorkspace: (org) =>
      `Bu e-postayı, hesabınızdan agentes.chat'te ${org} çalışma alanının silinmesi istendiği için aldınız.`,
    whyAccount: "Bu e-postayı, hesabınızdan agentes.chat'te hesabın silinmesi istendiği için aldınız.",
    personal: {
      workspace: (org) => [
        { b: org },
        " çalışma alanınızı silmek için bu kodu yazın. Hemen salt okunur olur ve 7 gün sonra kalıcı olarak silinir.",
      ],
    },
  },
  signInCode: {
    subject: (code) => `${code}, agentes.chat'e giriş kodunuz`,
    preheader: "Giriş sayfasına yazın. 10 dakika geçerli.",
    headline: "Giriş kodunuz",
    body: (email) => ["Bu kodu giriş sayfasına yazarak ", { b: email }, " hesabına giriş yapın."],
    support: (address) => [
      "10 dakika geçerli. Siz değilseniz kimseyle paylaşmayın ve şu adrese yazın: ",
      { mail: address },
      ".",
    ],
    noSupport: "10 dakika geçerli. Siz değilseniz kimseyle paylaşmayın ve bu sunucuyu yönetenlere haber verin.",
    why: "Bu e-postayı, biri agentes.chat hesabınıza kodla giriş yapmak istediği için aldınız.",
  },
  emailChange: {
    code: {
      subject: (code) => `E-posta adresinizi değiştirme kodunuz: ${code}`,
      preheader: "Onaylamak için agentes.chat'e yazın. 10 dakika geçerli.",
      headline: "E-postanızı değiştirin",
      body: (email, newEmail) => [
        { b: email },
        " hesabının e-posta adresini ",
        { b: newEmail },
        " olarak değiştirmek için bu kodu yazın.",
      ],
      why: "Bu e-postayı, hesabınızdan agentes.chat'te e-posta adresinin değiştirilmesi istendiği için aldınız.",
    },
    link: {
      subject: "agentes.chat için yeni e-postanızı onaylayın",
      preheader: "Tek tıkla bundan sonra bu adresle giriş yaparsınız. Bağlantı bir saat geçerli.",
      headline: "Yeni e-postanızı onaylayın",
      body: "Bir adım kaldı: bu adresin size ait olduğunu onaylayın. Bundan sonra hesabınız bu adresle giriş yapar.",
      button: "Yeni e-postayı onayla",
      small: "Bağlantı bir saat geçerli. Siz değilseniz bu e-postayı yok sayın.",
      why: "Bu e-postayı, biri bu adresi bir agentes.chat hesabında kullanmak istediği için aldınız.",
    },
    changed: {
      subject: "agentes.chat hesabınızın e-posta adresi değişti",
      preheader: "Bu siz değilseniz bu adresi 7 gün içinde geri alabilirsiniz.",
      headline: "E-posta adresiniz değişti",
      body: (email, newEmail) => [{ b: email }, " hesabı artık ", { b: newEmail }, " ile giriş yapıyor."],
      notYou: "Siz değil miydiniz? 7 gün içinde düğmeye basın.",
      button: "Bu ben değildim",
      why: "Bu e-postayı, bu adres bir agentes.chat hesabının e-posta adresi olduğu için aldınız.",
    },
  },
  deleting: {
    subject: (day) => `Bulunduğunuz bir çalışma alanı ${day} tarihinde silinecek`,
    preheader: "Şu anda salt okunur. Bir sahip o zamana kadar geri yükleyebilir.",
    headline: "Bir çalışma alanı siliniyor",
    body: (by, org, day, time) => [
      { b: by },
      ", ",
      { b: org },
      ` çalışma alanını sildi. Şu anda salt okunur ve ${day} ${time} itibarıyla kalıcı olarak silinecek.`,
    ],
    button: "Çalışma alanını geri yükle",
    member: "Bir yanlışlık varsa bir sahipten geri yüklemesini isteyin.",
    why: (org) => `Bu e-postayı, agentes.chat'te ${org} çalışma alanında bulunduğunuz için aldınız.`,
    personal: {
      member: "Bir yanlışlık varsa silen kişiden geri yüklemesini isteyin.",
      why: () => "Bu e-postayı, agentes.chat'teki bu çalışma alanında bulunduğunuz için aldınız.",
    },
  },
  restored: {
    subject: "Bulunduğunuz bir çalışma alanı geri geldi",
    preheader: "Bir sahip geri yükledi. Yeniden çalışıyor.",
    headline: "Çalışma alanı geri geldi",
    body: (by, org) => [{ b: by }, ", ", { b: org }, " çalışma alanını geri yükledi."],
    button: "Çalışma alanını aç",
    why: (org) => `Bu e-postayı, agentes.chat'te ${org} çalışma alanında bulunduğunuz için aldınız.`,
    personal: {
      why: () => "Bu e-postayı, agentes.chat'teki bu çalışma alanında bulunduğunuz için aldınız.",
    },
  },
  appConnected: {
    subject: "agentes.chat hesabınıza bir uygulama bağlandı",
    preheader: "Bir çalışma alanında sizin adınıza okuyabilir ve ajanlara görev gönderebilir.",
    headline: "Bir uygulama bağlandı",
    body: (app, org) => [{ b: app }, " artık ", { b: org }, " çalışma alanındaki hesabınıza erişebiliyor."],
    note: "Siz bağlamadınız mı? Hemen bağlantısını kesin ve şifrenizi değiştirin.",
    button: "Bağlı uygulamaları gör",
    why: (org) =>
      `Bu e-postayı, agentes.chat'te ${org} çalışma alanındaki hesabınıza bir uygulama bağlandığı için aldınız.`,
    personal: {
      body: (app) => [{ b: app }, " artık kişisel çalışma alanınızdaki hesabınıza erişebiliyor."],
      why: () =>
        "Bu e-postayı, agentes.chat'teki kişisel çalışma alanınızda hesabınıza bir uygulama bağlandığı için aldınız.",
    },
  },
  accountDeleting: {
    subject: (day) => `agentes.chat hesabınız ${day} tarihinde silinecek`,
    preheader: "Fikrinizi değiştirmek için 7 gününüz var.",
    headline: "Hesabınız siliniyor",
    body: (email, day, time) => [
      { b: email },
      ` hesabını ${day} ${time} tarihinde sileceğiz. Her yerde oturumu kapatıldı ve siz dönene kadar burada kimse size ulaşamaz.`,
    ],
    closes: (count, names) => [
      plural("tr", count, {
        one: "Yalnızca sizin bulunduğunuz çalışma alanı şimdi kapandı ve aynı tarihte silinecek: ",
        other: "Yalnızca sizin bulunduğunuz çalışma alanları şimdi kapandı ve aynı tarihte silinecek: ",
      }),
      ...names,
      ".",
    ],
    undo: "Fikrinizi mi değiştirdiniz? Bu tarihten önce giriş yapın ve Geri yükle düğmesine basın.",
    button: "Giriş yap ve geri yükle",
    why: "Bu e-postayı, bu adresin agentes.chat’te bir hesabı olduğu için aldınız.",
  },
  accountDeleted: {
    subject: "agentes.chat hesabınız silindi",
    preheader: "Her yerde oturumu kapatıldı ve bir daha giriş yapılamaz.",
    headline: "Hesabınız silindi",
    body: (email) => [{ b: email }, " hesabını sildik."],
    closes: (count, day, names) => [
      plural("tr", count, {
        one: `Yalnızca sizin bulunduğunuz çalışma alanı kapatıldı ve ${day} tarihinde kalıcı olarak silinecek: `,
        other: `Yalnızca sizin bulunduğunuz ${count} çalışma alanı kapatıldı ve ${day} tarihinde kalıcı olarak silinecek: `,
      }),
      ...names,
      ".",
    ],
    support: (address) => ["Bu siz değilseniz ", { mail: address }, " adresine yazın."],
    noSupport: "Bu siz değilseniz bu sunucuyu yönetenlere haber verin.",
    why: "Bu e-postayı, bu adresin agentes.chat'te bir hesabı olduğu için aldınız.",
  },
  autonomy: {
    subject: (day, stalls, noise) => `${day} tarihinde ajanlar: ${stalls} takılma, ${noise} boşa çalışma`,
    preheader: "Ajanların nerede durduğu ve nerede boşuna harekete geçtiği, önceki 7 günle karşılaştırmalı.",
    headline: (day) => `${day} tarihindeki takılmalar ve boşa çalışmalar`,
    body: "Bu sunucudaki tüm etkin çalışma alanları, UTC gününe göre. Yalnızca adlar ve sayılar.",
    stalls: "Takılmalar",
    noise: "Boşa çalışmalar",
    metric: {
      mentionNoRun: "Kimseyi uyandırmayan bahsetmeler",
      readOnly: "Yalnızca okuyabilen çalıştırmalar",
      promiseUnkept: "Yarım iş bırakarak bitenler",
      promiseIgnored: "Hatırlatmadan sonra hâlâ yarım kalanlar",
      handoffUnanswered: "30 dakikada yanıtlanmayan devirler",
      limitStops: "Bir limit yüzünden duranlar",
      personUnanswered: "10 dakikada yanıt alamayan kişiler",
      taskStartFailed: "Başlarken başarısız olan görevler",
      noiseRuns: "Boşa çalışmalar",
      quietRuns: "Tek kelime etmeden bitenler",
      ackReplies: "Bir teşekküre ya da tamama yanıt verenler",
      idleWakes: "Yapacak işi yokken uyandırılanlar",
      noiseTokens: "Token sayıları",
      noiseCostNanoUsd: "Maliyetleri",
    },
    average: (average) => `7 günlük ortalama ${average}`,
    topStalls: "En çok takılanlar",
    topNoise: "En çok boşa çalışanlar, maliyetleriyle",
    table: (command) => ["Tablonun tamamı: ", command],
    why: "Bu e-postayı, bu adres bu sunucudaki OPS_REPORT_EMAIL içinde olduğu için aldınız.",
  },
  accountOpened: {
    subject: (plan) => `${plan} hesabını daha fazla kişi kullanabilir`,
    preheader: (plan) => `Onunla yaptıkları ${plan} planını ve limitlerini kullanır.`,
    headline: "Biri yapay zekâ hesabını kimlerin kullanabileceğini değiştirdi",
    body: (by, account, plan) => [
      { b: by },
      `, ${plan} hesabın `,
      { b: account },
      ` için kimlerin kullanabileceğini değiştirdi. Onunla yapılanlar planını ve limitlerini kullanır.`,
    ],
    setting: "İzin",
    use: "Ajanlarda kullan",
    reply: "Herkese yanıt ver",
    was: "Önce",
    now: "Şimdi",
    everyone: "Workspace'teki herkes",
    admins: "Sen ve yöneticiler",
    onlyYou: "Yalnızca sen",
    agentOwner: "Yalnızca ajanın sahibi",
    button: "Yapay zekâ hesaplarını aç",
    why: (org) =>
      `Bu e-postayı, ${org} içinde bu yapay zekâ hesabını bağladığın ve başka biri onu kimlerin kullanabileceğini değiştirdiği için aldın.`,
    personal: {
      why: () =>
        "Bu e-postayı, bu yapay zekâ hesabını bağladığın ve başka biri onu kimlerin kullanabileceğini değiştirdiği için aldın.",
    },
  },
  planOpened: {
    subject: (plan) => `${plan} planın üzerinden ajanınla daha fazla kişi konuşabilir`,
    preheader: (plan) => `Onların konuşmaları ${plan} planını ve limitlerini kullanır.`,
    headline: "Ajanınla daha fazla kişi konuşabilir",
    body: (by, agent, plan) => [
      { b: by },
      ", ",
      { b: agent },
      ` ile daha fazla kişinin konuşmasına izin verdi. Onların konuşmaları ${plan} planını ve limitlerini kullanır.`,
    ],
    was: "Önce",
    now: "Şimdi",
    everyone: "Workspace'teki herkes",
    onlyYou: "Yalnızca sen",
    you: "Sen",
    button: "Kimlerin konuşabildiğini gör",
    why: (org) =>
      `Bu e-postayı, ${org} içindeki bir ajanın senin planınla düşündüğü ve başka biri onunla kimlerin konuşabileceğini değiştirdiği için aldın.`,
    personal: {
      why: () =>
        "Bu e-postayı, ajanlarından biri senin planınla düşündüğü ve başka biri onunla kimlerin konuşabileceğini değiştirdiği için aldın.",
    },
  },
  planWaiting: {
    subject: "Ekibin bekliyor",
    preheader: "Çalışma alanın hazır. Başlamak için bir agentes.chat planı gerekiyor.",
    headline: "Ekibin bekliyor",
    body: (agents, channels, routines) => {
      const a = plural("tr", agents, { one: `1 ajan`, other: `${agents} ajan` });
      const c = plural("tr", channels, { one: `1 kanal`, other: `${channels} kanal` });
      const r = plural("tr", routines, { one: `1 rutin`, other: `${routines} rutin` });
      return routines > 0
        ? `${a}, ${c} ve ${r} hazır. Başlamak için bir agentes.chat planı gerekiyor.`
        : `${a} ve ${c} hazır. Başlamak için bir agentes.chat planı gerekiyor.`;
    },
    button: "agentes.chat planlarını gör",
    why: (org) => `Bu e-postayı agentes.chat üzerinde ${org} alanını yönettiğin için aldın.`,
    personal: {
      subject: "Ajanların bekliyor",
      headline: "Ajanların bekliyor",
      body: (agents, _channels, routines) => {
        const a = plural("tr", agents, { one: `1 ajan`, other: `${agents} ajan` });
        const r = plural("tr", routines, { one: `1 rutin`, other: `${routines} rutin` });
        return `Hazır: ${routines > 0 ? `${a} ve ${r}` : a}. Eksik olan tek şey bir agentes.chat planı.`;
      },
      why: () => "Bu e-postayı, agentes.chat'teki bu çalışma alanı sana ait olduğu için aldın.",
    },
    picked: {
      first: {
        subject: "İlk ajanın hazır ve seni bekliyor",
        preheader: "Yapay zekan nereden başlayacağını buldu. Geriye sadece işe almak kaldı.",
        headline: "İlk ajanın hazır",
        body: (ai, agent, _feminine, role, today) => [
          ai ? `${ai} nereden başlayacağını buldu: ` : "Yapay zekan nereden başlayacağını buldu: ",
          { b: agent },
          ...(role ? [` (${role})`] : []),
          ...(today > 0 ? [`, bugün için ${today} teslimat hazır`] : []),
          ". Geriye sadece işe almak kaldı.",
        ],
        button: "Ekibi işe al",
        personal: { subject: "İlk ajanın hazır ve seni bekliyor", button: "Ajanlarını işe al" },
      },
      later: {
        subject: (today) =>
          today > 1
            ? `İlk ${today} teslimat henüz başlamadı`
            : today === 1
              ? "İlk teslimat henüz başlamadı"
              : "İlk ajanın henüz başlamadı",
        preheader: "Bugün işe alırsan iş bugün başlar.",
        headline: (today) =>
          today > 1
            ? `İlk ${today} teslimat henüz başlamadı`
            : today === 1
              ? "İlk teslimat henüz başlamadı"
              : "İlk ajanın henüz başlamadı",
        body: (agent, _feminine, today, org) =>
          today > 0
            ? [{ b: agent }, ", ", { b: org }, " için ilk gün şunları teslim edecek:"]
            : [{ b: agent }, " başlamak için hâlâ ", { b: org }, " planını bekliyor."],
        button: "Ekibi işe al",
        personal: {
          body: (agent, _feminine, today) =>
            today > 0
              ? [{ b: agent }, " ilk gün şunları teslim edecek:"]
              : [{ b: agent }, " başlamak için hâlâ senin planını bekliyor."],
          button: "Ajanlarını işe al",
        },
      },
    },
  },
  githubLinked: {
    subject: "agentes.chat hesabınıza bir GitHub hesabı bağlandı",
    preheader: "Siz değilseniz 7 gün boyunca bağlantıyı kaldırabilirsiniz.",
    headline: "Bir GitHub hesabı bağlandı",
    body: (login, day, time) => [
      { b: login },
      ` GitHub hesabı ${day} ${time} tarihinde hesabınıza bağlandı. Bu hesabın GitHub'daki yorumları artık sizin adınıza ajanları uyandırıyor.`,
    ],
    notYou:
      "Siz değil miydiniz? 7 gün içinde düğmeye basın. GitHub hesabının bağlantısı kaldırılır ve hesabınızın tüm oturumları kapatılır.",
    button: "Bu ben değildim",
    why: "Bu e-postayı, agentes.chat hesabınıza bir GitHub hesabı bağlandığı için aldınız.",
  },
  googleLinked: {
    subject: "agentes.chat hesabınıza bir Google hesabı bağlandı",
    headline: "Bir Google hesabı bağlandı",
    body: (login, day, time) => [
      { b: login },
      ` Google hesabı ${day} ${time} tarihinde hesabınıza bağlandı. Lodi artık sizi Google Meet'te bu hesapla tanıyor. Bu hesapla hesabınıza giriş yapılamaz.`,
    ],
    notYou:
      "Siz değil miydiniz? 7 gün içinde düğmeye basın. Google hesabının bağlantısı kaldırılır ve hesabınızın tüm oturumları kapatılır.",
    why: "Bu e-postayı, agentes.chat hesabınıza bir Google hesabı bağlandığı için aldınız.",
  },
  surface: {
    linked: {
      subject: (surface) => `${surface} agentes.chat hesabına bağlandı`,
      preheader: "Asistanın artık sana orada yanıt veriyor. Sen değilsen bağlantıyı kaldır.",
      headline: (surface) => `${surface} bağlandı`,
      body: (surface, display, org) => [
        { b: display },
        ` (${surface}) artık `,
        { b: org },
        " içinde asistanınla konuşuyor.",
      ],
      notYou: "Sen değil misin? Bağlantıyı kaldır. Oradan gelen mesajlar hesabına hemen ulaşmaz olur.",
      button: "Bağlantıyı kaldır",
      why: (surface) => `Bu e-postayı ${surface} agentes.chat hesabına bağlandığı için aldın.`,
      picture: "Asistanın, artık telefonunda da",
    },
    unlinked: {
      subject: (surface) => `${surface} agentes.chat hesabından ayrıldı`,
      preheader: "Kimliği değişti. Sizseniz yeniden bağlayın.",
      headline: (surface) => `${surface} ayrıldı`,
      body: (surface, display) => [{ b: display }, ` (${surface}) kimliği değiştiği için ayrıldı.`],
      next: "Sizseniz yeniden bağlayın.",
      button: "Yeniden bağla",
      why: (surface) => `Bu e-postayı ${surface} agentes.chat hesabına bağlı olduğu için aldın.`,
      picture: "Asistanın, artık telefonunda değil",
    },
    request: {
      subject: (surface) => `Biri ${surface} ile agentes.chat hesabını bağlamak istedi`,
      preheader: "Uygulamada yalnızca az önce sen istediysen onayla.",
      headline: (surface) => `${surface} hesabına bağlansın mı?`,
      body: (surface, display) => [{ b: display }, ` (${surface}) senin adına asistanınla konuşmak istedi.`],
      onlyYou: (surface) =>
        `Yalnızca bu sensen ve şu anda ${surface} açıksa onayla. Oradaki sohbette iki rakam görünür. Bağlamak için bu rakamları uygulamaya yaz.`,
      button: "Onaylamak için uygulamayı aç",
      small: "İstek 10 dakika geçerlidir ve tek deneme hakkı vardır. Sen değilsen bu e-postayı yok say.",
      why: (surface) => `Bu e-postayı, biri ${surface} üzerinden agentes.chat hesabını bağlamak istediği için aldın.`,
    },
    shared: {
      subject: (surface) => `${surface} başka bir hesaba daha bağlandı`,
      preheader: "Senin bağlantın eskisi gibi çalışıyor. Sen değilsen kendi bağlantını kaldır.",
      headline: (surface) => `${surface} başka bir hesaba daha bağlandı`,
      body: (surface, display) => [
        { b: display },
        ` (${surface}) asistanınla konuşuyor ve az önce başka bir agentes.chat hesabına da bağlandı. Oradan yazan kişi hangi hesapla konuşacağını seçer.`,
      ],
      notYou: "Sen değil misin? Kendi bağlantını kaldır. Oradan gelen mesajlar hesabına hemen ulaşmaz olur.",
      button: "Bağlantımı kaldır",
      why: (surface) => `Bu e-postayı ${surface} agentes.chat hesabına bağlı olduğu için aldın.`,
    },
    code: {
      headline: "Hesabınızı oluşturun",
      preheader: "Hesabını oluşturmak için sohbete yaz. 10 dakika geçerli.",
      body: (surface, display) => [
        { b: display },
        ` (${surface}) bu adresle bir agentes.chat hesabı oluşturmak istedi. Bu sensen kodu oradaki sohbete yaz.`,
      ],
      small: "10 dakika geçerli. Kimseyle paylaşmayın. Siz değilseniz bu e-postayı yok sayın.",
      why: (surface) =>
        `Bu e-postayı, biri ${surface} üzerinden agentes.chat hesabı oluşturmak için bu adresi yazdığı için aldın.`,
    },
    codeAccount: {
      headline: "Hesabınızı bağlayın",
      preheader: "Hesabını bağlamak için sohbete yaz. 10 dakika geçerli.",
      body: (surface, display) => [
        { b: display },
        ` (${surface}) senin adına asistanınla konuşmak istedi. Bu sensen kodu oradaki sohbete yaz.`,
      ],
      small: "10 dakika geçerli. Kimseyle paylaşmayın. Siz değilseniz bu e-postayı yok sayın.",
      why: (surface) => `Bu e-postayı, biri ${surface} üzerinden agentes.chat hesabını bağlamak istediği için aldın.`,
    },
    unavailable: {
      subject: (surface) => `Asistanın henüz ${surface} üzerinden seninle konuşamıyor`,
      preheader: "Hiçbir şey bağlanmadı. Çalışma alanının bir yöneticisi bunu değiştirebilir.",
      headline: (surface) => `${surface} bağlanmadı`,
      body: (surface, display) => [
        { b: display },
        ` (${surface}) senin adına asistanınla konuşmak istedi. Çalışma alanlarında asistan sana açık değil, bu yüzden hiçbir şey bağlanmadı.`,
      ],
      askAdmin:
        "Kullanmak için çalışma alanının bir yöneticisinden asistanın seninle konuşmasına izin vermesini iste. Sonra sohbetten yeniden iste.",
      button: "agentes.chat'i aç",
      small: "Sen değilsen bu e-postayı yok say.",
      why: (surface) => `Bu e-postayı, biri ${surface} üzerinden agentes.chat hesabını bağlamak istediği için aldın.`,
      picture: "Asistanın, henüz telefonunda değil",
    },
  },
  supportReply: {
    subject: "Yardım talebinize bir yanıt",
    preheader: "agentes.chat'te istediğiniz yardım hakkında.",
    headline: "Yardım talebinize bir yanıt",
    answers: {
      received: "Talebinizi aldık ve inceliyoruz.",
      need_more:
        "Yardımcı olabilmemiz için daha fazla bilgiye ihtiyacımız var: ne yaptığınız, ne beklediğiniz ve ne olduğu.",
      resolved: "Bildirdiğiniz sorun düzeltildi.",
      handed_over: "Talebinizle artık bir kişi ilgileniyor ve size yanıt verecek.",
    },
    from: (host, ai) =>
      host
        ? atHost(
            ai
              ? "Bu yanıtı, agentes.chat sunucusunu yönetenler adına bir yapay zeka asistanı yazdı."
              : "agentes.chat sunucusunu yönetenler yanıtladı.",
            "Sunucu:",
            host,
          )
        : ai
          ? "Bu yanıtı agentes.chat'in yapay zeka asistanı yazdı."
          : "agentes.chat yanıtladı.",
    reply: (address) => ["Yanıtlamak için ", { mail: address }, " adresine yazın."],
    why: "Bu e-postayı, agentes.chat'te yardım istediğiniz için aldınız.",
  },
};
