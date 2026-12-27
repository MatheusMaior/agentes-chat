import { atHost, sentences } from "./en";
import type { EmailWords } from "./index";

/**
 * The emails in id: whatever is here replaces English, word group by word group (`deepMerge`). Indonesian has a
 * single plural form, so a count's words differ only where one reads differently (`n === 1`).
 */
export const words: EmailWords = {
  sentBy: (host) => (host ? atHost("Dikirim oleh server agentes.chat", "di", host) : "Dikirim oleh agentes.chat."),
  fallback: "Tombolnya tidak berfungsi? Salin alamat ini ke browser kamu:",
  help: {
    replyOrApp: ["Ada pertanyaan? Balas email ini atau gunakan ", { b: "Hubungi kami" }, " di aplikasi."],
    app: ["Ada pertanyaan? Gunakan ", { b: "Hubungi kami" }, " di aplikasi."],
    write: (email) => ["Ada pertanyaan? Tulis ke ", { mail: email }, "."],
  },
  role: { owner: "pemilik", member: "anggota" },
  anAgent: "Seorang agen",
  someone: "Seseorang",
  verify: {
    subject: "Konfirmasi email kamu untuk agentes.chat",
    preheader: "Satu klik untuk mengonfirmasi alamat ini. Tautannya berlaku satu jam.",
    headline: "Konfirmasi email kamu",
    body: "Tinggal satu langkah: konfirmasi bahwa alamat ini milikmu.",
    button: "Konfirmasi email",
    small: "Tautannya berlaku satu jam. Kalau bukan kamu, abaikan email ini.",
    why: (host) =>
      host
        ? atHost("Kamu menerima email ini karena alamat ini dipakai untuk mendaftar", "di", host)
        : "Kamu menerima email ini karena alamat ini dipakai untuk mendaftar di agentes.chat.",
  },
  reset: {
    subject: "Atur ulang kata sandi agentes.chat kamu",
    preheader: "Pilih kata sandi baru. Tautannya berlaku satu jam.",
    headline: "Pilih kata sandi baru",
    body: "Kami menerima permintaan untuk mengatur ulang kata sandi alamat ini.",
    button: "Pilih kata sandi baru",
    small: "Tautannya berlaku satu jam. Kalau bukan kamu, abaikan email ini.",
    why: (host) =>
      host
        ? atHost("Kamu menerima email ini karena seseorang meminta pengaturan ulang kata sandi alamat ini", "di", host)
        : "Kamu menerima email ini karena seseorang meminta pengaturan ulang kata sandi alamat ini di agentes.chat.",
  },
  invitation: {
    subject: "Kamu diundang ke ruang kerja di agentes.chat",
    preheader: "Terima dalam 7 hari, dengan alamat email ini.",
    headline: "Kamu diundang ke ruang kerja",
    body: (inviter, email, org, role) =>
      inviter
        ? [{ b: inviter }, `${email ? ` (${email})` : ""} mengundangmu bergabung ke `, { b: org }, ` sebagai ${role}.`]
        : [{ b: org }, ` mengundangmu bergabung sebagai ${role}.`],
    starts: (channels, agents) =>
      sentences(
        channels && ["Kamu langsung masuk ke ", ...channels, "."],
        agents && ["Kamu akan bekerja bersama ", ...agents, "."],
      ),
    more: (n) => `${n} lainnya`,
    arrive:
      "Saat kamu bergabung, AI-mu menemukan tugas yang paling banyak menyita waktumu dan mengusulkan agen untuk mengerjakannya.",
    noteFrom: (inviter, note) => [{ b: inviter ? `${inviter}: ` : "Pesannya: " }, `“${note}”`],
    button: "Terima undangan",
    small: "Undangan berlaku 7 hari. Terima dengan alamat email ini.",
    why: (org) => `Kamu menerima email ini karena seseorang di ${org} mengundang alamat ini.`,
    personal: {
      body: (inviter, email) =>
        inviter
          ? [{ b: inviter }, `${email ? ` (${email})` : ""} mengundangmu ke ruang kerja pribadinya di agentes.chat.`]
          : "Kamu diundang ke ruang kerja pribadi di agentes.chat.",
      why: () => "Kamu menerima email ini karena seseorang mengundang alamat ini ke ruang kerja pribadinya.",
    },
  },
  inviteRequest: {
    subject: "Seseorang meminta undangan baru",
    preheader: "Undangannya sudah kedaluwarsa. Kamu bisa mengirim yang baru.",
    headline: "Seseorang meminta undangan baru",
    body: (email, org) =>
      email
        ? [{ b: email }, " membuka undangan kedaluwarsa ke ", { b: org }, " dan meminta yang baru."]
        : ["Seseorang dengan tautan undangan kedaluwarsa ke ", { b: org }, " meminta yang baru."],
    next: "Kalau kamu memang menunggunya, kirim undangan baru.",
    button: "Kirim undangan baru",
    why: (org) => `Kamu menerima email ini karena kamu membuat undangan ini, atau mengelola anggota ${org}.`,
    personal: {
      body: (email) =>
        email
          ? [{ b: email }, " membuka undangan kedaluwarsa ke ruang kerjamu dan meminta yang baru."]
          : "Seseorang dengan tautan undangan kedaluwarsa ke ruang kerjamu meminta yang baru.",
      why: () =>
        "Kamu menerima email ini karena kamu membuat undangan ini, atau mengurus siapa saja yang ada di ruang kerjamu.",
    },
  },
  calendar: {
    subject: "Kamu diundang ke sebuah acara",
    preheader: (when) => `${when}. Lihat di kalender.`,
    headline: "Kamu diundang ke sebuah acara",
    facts: { event: "Acara", when: "Waktu", org: "Ruang kerja", by: "Diundang oleh" },
    someone: "Seseorang",
    button: "Lihat acaranya",
    why: (org) => `Kamu menerima email ini karena seseorang di ${org} mengundangmu ke sebuah acara.`,
    personal: {
      why: () => "Kamu menerima email ini karena seseorang di ruang kerjamu mengundangmu ke sebuah acara.",
    },
  },
  waitlist: {
    subject: "Konfirmasi tempatmu di daftar tunggu agentes.chat",
    preheader: "Satu klik dan tempatmu aman.",
    headline: "Konfirmasi tempatmu di daftar",
    body: (email) =>
      email
        ? ["Kami menerima permintaan untuk memasukkan ", { b: email }, " ke daftar tunggu agentes.chat."]
        : "Kami menerima permintaan untuk memasukkan alamat ini ke daftar tunggu agentes.chat.",
    button: "Konfirmasi emailku",
    small: "Tautannya berlaku 48 jam. Kalau bukan kamu, abaikan email ini.",
    why: "Kamu menerima email ini karena alamat ini didaftarkan ke daftar tunggu agentes.chat.",
  },
  partnerWaitlist: {
    subject: "Pendaftaran Program Mitra sudah kami terima",
    preheader: "Kami akan mengabarimu saat angkatan pertama dibuka.",
    headline: "Pendaftaranmu sudah kami terima",
    body: "Kamu ada di daftar tunggu Program Mitra agentes.chat. Angkatan pertama belum dibuka dan belum ada tanggalnya.",
    next: "Kami akan melihat profilmu. Saat angkatan pertama dibuka, kami mengabarimu di alamat ini dan lewat WhatsApp.",
    why: "Kamu menerima email ini karena alamat ini diisi dalam pendaftaran Program Mitra agentes.chat. Kalau bukan kamu, abaikan email ini.",
  },
  earlyAccess: {
    subject: "Undanganmu ke agentes.chat sudah tiba",
    preheader: (days) => `Buat akunmu dalam ${days} hari, dengan alamat email ini.`,
    headline: "Aksesmu sudah siap",
    body: (email) => [{ b: email }, " sekarang bisa membuat akun dan ruang kerja di agentes.chat."],
    button: "Buat akunku",
    small: (days) => `Tautannya berlaku ${days} hari, hanya untuk alamat ini.`,
    why: "Kamu menerima email ini karena alamat ini ada di daftar tunggu agentes.chat, atau diundang ke agentes.chat.",
  },
  earlyAccessAllowed: {
    subject: "Sekarang kamu bisa membuat ruang kerjamu sendiri",
    preheader: "Masuk dengan akun yang sudah kamu punya, lalu siapkan ruang kerjamu.",
    headline: "Buat ruang kerjamu sendiri",
    body: (email) => ["Dengan akun ", { b: email }, ", sekarang kamu bisa membuat ruang kerjamu sendiri."],
    button: "Buat ruang kerjaku",
    why: "Kamu menerima email ini karena akun ini mendapat akses awal ke agentes.chat.",
  },
  budget: {
    subject: {
      warning: "Seorang agen sudah melewati 80% anggaran bulanannya",
      exhausted: "Seorang agen berhenti: anggaran bulanan habis",
    },
    preheader: {
      warning: "Di 100% agen ini berhenti sampai bulan berganti atau batasnya dinaikkan.",
      exhausted: "Agen ini tidak akan menjawab sampai bulan berganti atau batasnya dinaikkan.",
    },
    headline: { warning: "Seorang agen melewati 80% anggarannya", exhausted: "Seorang agen mencapai anggarannya" },
    used: (pct, org) => `Sudah memakai ${pct} anggaran bulan ini · ${org}`,
    warning: "Di 100% agen ini berhenti dan memberi tahu di kanal. Admin bisa mengubah batasnya di halaman agen.",
    exhausted: "Agen ini tidak akan menjawab sampai bulan berganti, atau sampai admin menaikkan batasnya.",
    button: "Lihat anggaran",
    why: (org) => `Kamu menerima email ini karena kamu pemilik agen ini, atau admin di ${org}.`,
    personal: {
      warning: "Di 100% agen ini berhenti dan memberi tahumu. Kamu bisa mengubah batasnya di halaman agen.",
      exhausted:
        "Agen ini tidak akan menjawab sampai bulan berganti, atau sampai kamu menaikkan batasnya di halaman agen.",
      why: () => "Kamu menerima email ini karena agen ini milikmu.",
    },
  },
  diskFull: {
    subject: { warning: "Disk sebuah komputer sudah 85% penuh", last: "Disk sebuah komputer hampir penuh" },
    preheader: "Minta agen menghapus yang sudah tidak dipakai siapa pun.",
    used: (used, size, computer, org) =>
      `${used} dari ${size} terpakai di ${computer} (${org}). Kalau penuh, agen tidak bisa menyimpan apa pun.`,
    fills: "Minta agen menghapus cache dan file yang tidak dipakai siapa pun.",
    bigger: (gb) => `Paket lain punya penyimpanan ${gb}.`,
    button: "Lihat yang memakai ruang",
    why: (org) => `Anda menerima email ini karena Anda pemilik atau admin ${org}.`,
  },
  digest: {
    subject: (n) => (n === 1 ? "Ada permintaan yang menunggu persetujuanmu" : `${n} permintaan menunggu persetujuanmu`),
    preheader: "Permintaan kedaluwarsa setelah 24 jam, dan tidak ada yang berjalan tanpa keputusan.",
    headline: (n) => (n === 1 ? "Ada permintaan yang menunggumu" : `${n} permintaan menunggumu`),
    body: (n, org) => [
      "Di ",
      { b: org },
      n === 1
        ? ", seorang agen meminta izin melakukan sesuatu yang hanya bisa disetujui orang."
        : ", beberapa agen meminta izin melakukan hal yang hanya bisa disetujui orang.",
    ],
    age: (h) => `${h} jam lalu`,
    more: (k) => `Dan ${k} lagi.`,
    button: (n) => (n === 1 ? "Tinjau permintaannya" : "Buka persetujuan"),
    why: (org) => `Kamu menerima email ini karena kamu bisa menyetujui permintaan ini di ${org}.`,
    personal: {
      body: () => "Agenmu meminta izin melakukan sesuatu yang perlu persetujuanmu.",
      why: (_org) => `Kamu menerima email ini karena kamu bisa menyetujui permintaan ini.`,
    },
  },
  ready: {
    subject: "Komputer agen-agenmu sudah siap",
    preheader: {
      ai: "Berikutnya: hubungkan AI, supaya agen-agenmu bisa berpikir.",
      task: "Berikutnya: beri agen-agenmu tugas pertama.",
      create: "Berikutnya: buat agen pertamamu.",
    },
    headline: "Komputer agen-agenmu sudah siap",
    computer: "Komputer agen-agenmu",
    body: (org) => ["Komputer ", { b: org }, " sudah menyala dan siap, dengan pengguna tersendiri untuk tiap agen."],
    next: "Langkah berikutnya",
    steps: {
      ai: [
        "Hubungkan AI.",
        "Masuk dengan paket Claude atau ChatGPT kamu, paket coding AI lain, atau kunci API. Agen-agenmu berpikir dengannya.",
      ],
      task: ["Beri tugas pertama.", "Di #general, panggil agen dengan @ lalu sebutkan apa yang kamu butuhkan."],
      watch: ["Lihat mereka bekerja.", "Di halaman agen, tekan Buka untuk melihat komputernya secara langsung."],
      create: ["Buat agen.", "Agen ini bekerja di komputer ini sejak awal."],
    },
    button: { ai: "Hubungkan AI", task: "Beri tugas pertama", create: "Buat agen" },
    why: (org) => `Kamu menerima email ini karena kamu pemilik ${org} di agentes.chat.`,
    personal: {
      body: () => "Komputer agen-agenmu sudah menyala dan siap, dengan pengguna tersendiri untuk tiap agen.",
      steps: {
        task: ["Beri tugas pertama.", "Buka percakapan dengan salah satu agenmu dan sebutkan apa yang kamu butuhkan."],
      },
      why: () => "Kamu menerima email ini karena ruang kerja ini di agentes.chat adalah milikmu.",
    },
  },
  joinRequest: {
    subject: "Seseorang minta bergabung ke ruang kerjamu",
    preheader: "Setujui atau tolak. Tidak ada yang terjadi sampai kamu menjawab.",
    headline: "Ada permintaan bergabung yang menunggu",
    body: (org) => ["Orang ini membuka tautan undangan ", { b: org }, " dan minta bergabung."],
    outside: (by) => [
      "Orang ini bekerja untuk ",
      { b: by },
      " dan minta bergabung sebagai kolaborator eksternal. Mereka tidak memakai kursi di paketmu.",
    ],
    note: "Setujui hanya orang yang kamu kenal.",
    approve: "Setujui",
    deny: "Tolak",
    why: (org) => `Kamu menerima email ini karena kamu pemilik atau admin di ${org}.`,
    personal: {
      body: () => "Orang ini membuka tautan undangan ruang kerjamu dan minta bergabung.",
      why: () => "Kamu menerima email ini karena kamu mengurus siapa yang bergabung ke ruang kerjamu.",
    },
  },
  joinAnswer: {
    someone: "Seseorang",
    joined: {
      subject: "Permintaanmu untuk bergabung disetujui",
      preheader: "Kamu sudah masuk. Buka ruang kerjanya untuk mulai.",
      headline: "Kamu sudah masuk",
      body: (who, org, role) => [`${who} menyetujui permintaanmu. Kamu bergabung ke `, { b: org }, ` sebagai ${role}.`],
      button: "Buka ruang kerja",
    },
    invited: {
      subject: "Permintaanmu untuk bergabung disetujui",
      preheader: "Tinggal satu langkah: terima undangannya dalam 7 hari.",
      headline: "Disetujui: tinggal satu langkah",
      body: (who, org) => [`${who} menyetujui permintaanmu untuk bergabung ke `, { b: org }, "."],
      next: "Terima undangannya dengan alamat email ini dalam 7 hari.",
      button: "Terima undangan",
    },
    denied: {
      subject: "Permintaanmu untuk bergabung tidak disetujui",
      preheader: "Seseorang di ruang kerja itu sudah melihatnya dan tidak menyetujuinya.",
      headline: "Permintaanmu tidak disetujui",
      body: (org) => ["Seseorang di ", { b: org }, " sudah melihat permintaanmu dan tidak menyetujuinya."],
      reason: (reason) => [{ b: "Pesannya: " }, `“${reason}”`],
      small: "Kalau menurutmu ini keliru, minta seseorang di sana mengundangmu lewat email.",
    },
    why: (org) => `Kamu menerima email ini karena alamat ini minta bergabung ke ${org} di agentes.chat.`,
    personal: {
      joined: { body: (who) => `${who} menyetujui permintaanmu. Sekarang kamu sudah ada di ruang kerjanya.` },
      invited: { body: (who) => `${who} menyetujui permintaanmu untuk bergabung ke ruang kerjanya.` },
      denied: {
        preheader: "Orang itu sudah melihatnya dan tidak menyetujuinya.",
        body: () => "Orang yang kamu mintai sudah melihat permintaanmu dan tidak menyetujuinya.",
        small: "Kalau menurutmu ini keliru, minta dia mengundangmu lewat email.",
      },
      why: () => "Kamu menerima email ini karena alamat ini minta bergabung ke ruang kerja pribadi di agentes.chat.",
    },
  },
  joinCode: {
    subject: (code) => `${code} adalah kode agentes.chat kamu`,
    preheader: "Ketik di halaman itu untuk minta bergabung. Kodenya berlaku 10 menit.",
    headline: "Minta bergabung",
    body: (org) => ["Ketik kode ini di halaman itu untuk minta bergabung ke ", { b: org }, "."],
    small: ["Berlaku 10 menit. Kalau bukan kamu, ", { nobr: "abaikan email ini." }],
    why: (org) =>
      `Kamu menerima email ini karena seseorang mengetik alamat ini untuk minta bergabung ke ${org} di agentes.chat.`,
    personal: {
      body: () => "Ketik kode ini di halaman itu untuk minta bergabung ke ruang kerja ini.",
      why: () =>
        "Kamu menerima email ini karena seseorang mengetik alamat ini untuk minta bergabung ke ruang kerja pribadi di agentes.chat.",
    },
  },
  deletionCode: {
    subjectWorkspace: (code) => `${code} adalah kodemu untuk menghapus ruang kerja`,
    subjectAccount: (code) => `${code} adalah kodemu untuk menghapus seluruh akunmu`,
    subjectReset: (code) => `${code} adalah kodemu untuk mengatur ulang ruang kerja`,
    reset: (org) => [
      "Ketik kode ini untuk mengatur ulang ruang kerja ",
      { b: org },
      ". Agen, percakapan, file, dan memorinya langsung dihapus permanen, dan ruang kerja ini mulai lagi seperti baru.",
    ],
    whyReset: (org) => `Kamu menerima email ini karena akunmu meminta pengaturan ulang ${org} di agentes.chat.`,
    preheader: "Ketik di agentes.chat untuk mengonfirmasi. Kodenya berlaku 10 menit.",
    headline: { account: "Hapus akunmu", workspace: "Hapus ruang kerja", reset: "Atur ulang ruang kerja" },
    workspace: (org) => [
      "Ketik kode ini untuk menghapus ruang kerja ",
      { b: org },
      ". Ruang kerja ini langsung jadi hanya-baca untuk semua orang dan dihapus permanen 7 hari kemudian.",
    ],
    account: (email) => [
      "Ketik kode ini untuk menghapus seluruh akun ",
      { b: email },
      ", bukan hanya satu ruang kerja. Akun ini langsung keluar di semua perangkat dan dihapus permanen 7 hari kemudian, dan ruang kerja yang hanya berisi kamu ikut ditutup.",
    ],
    whyWorkspace: (org) => `Kamu menerima email ini karena akunmu meminta penghapusan ${org} di agentes.chat.`,
    whyAccount: "Kamu menerima email ini karena akunmu meminta untuk dihapus dari agentes.chat.",
    personal: {
      workspace: (org) => [
        "Ketik kode ini untuk menghapus ruang kerjamu ",
        { b: org },
        ". Ruang kerja ini langsung jadi hanya-baca dan dihapus permanen 7 hari kemudian.",
      ],
    },
  },
  signInCode: {
    subject: (code) => `${code} adalah kode untuk masuk ke agentes.chat`,
    preheader: "Ketik di halaman masuk. Berlaku 10 menit.",
    headline: "Kode masukmu",
    body: (email) => ["Ketik kode ini di halaman masuk untuk masuk ke akun ", { b: email }, "."],
    support: (address) => [
      "Berlaku 10 menit. Kalau bukan kamu, jangan berikan ke siapa pun dan kirim email ke ",
      { mail: address },
      ".",
    ],
    noSupport: "Berlaku 10 menit. Kalau bukan kamu, jangan berikan ke siapa pun dan beri tahu pengelola server ini.",
    why: "Kamu menerima email ini karena seseorang meminta kode untuk masuk ke akun agentes.chat milikmu.",
  },
  emailChange: {
    code: {
      subject: (code) => `${code} adalah kodemu untuk mengganti emailmu`,
      preheader: "Ketik di agentes.chat untuk mengonfirmasi. Kodenya berlaku 10 menit.",
      headline: "Ganti emailmu",
      body: (email, newEmail) => [
        "Ketik kode ini untuk mengganti email akun ",
        { b: email },
        " menjadi ",
        { b: newEmail },
        ".",
      ],
      why: "Kamu menerima email ini karena akunmu meminta untuk mengganti email di agentes.chat.",
    },
    link: {
      subject: "Konfirmasi email barumu untuk agentes.chat",
      preheader: "Sekali klik, mulai sekarang kamu masuk dengan alamat ini. Tautannya berlaku satu jam.",
      headline: "Konfirmasi email barumu",
      body: "Tinggal satu langkah: konfirmasi bahwa alamat ini milikmu. Setelah itu akunmu masuk dengan alamat ini.",
      button: "Konfirmasi email baru",
      small: "Tautannya berlaku satu jam. Kalau bukan kamu, abaikan email ini.",
      why: "Kamu menerima email ini karena seseorang meminta alamat ini dipakai untuk akun agentes.chat.",
    },
    changed: {
      subject: "Email akun agentes.chat kamu sudah berubah",
      preheader: "Kalau bukan kamu, alamat ini bisa dikembalikan selama 7 hari.",
      headline: "Emailmu sudah berubah",
      body: (email, newEmail) => ["Akun ", { b: email }, " sekarang masuk dengan ", { b: newEmail }, "."],
      notYou: "Bukan kamu? Tekan tombolnya dalam 7 hari.",
      button: "Ini bukan saya",
      why: "Kamu menerima email ini karena alamat ini adalah email sebuah akun agentes.chat.",
    },
  },
  deleting: {
    subject: (day) => `Ruang kerja yang kamu ikuti akan dihapus pada ${day}`,
    preheader: "Sekarang hanya bisa dibaca. Pemilik masih bisa memulihkannya sampai saat itu.",
    headline: "Sebuah ruang kerja sedang dihapus",
    body: (by, org, day, time) => [
      { b: by },
      " menghapus ruang kerja ",
      { b: org },
      `. Sekarang hanya bisa dibaca dan akan hilang permanen pada ${day} pukul ${time}.`,
    ],
    button: "Pulihkan ruang kerja",
    member: "Kalau ini keliru, minta pemilik untuk memulihkannya.",
    why: (org) => `Kamu menerima email ini karena kamu ada di ${org} di agentes.chat.`,
    personal: {
      member: "Kalau ini keliru, minta orang yang menghapusnya untuk memulihkannya.",
      why: () => "Kamu menerima email ini karena kamu ada di ruang kerja ini di agentes.chat.",
    },
  },
  restored: {
    subject: "Ruang kerja yang kamu ikuti sudah kembali",
    preheader: "Pemilik memulihkannya. Ruang kerja ini bisa dipakai lagi.",
    headline: "Ruang kerjanya sudah kembali",
    body: (by, org) => [{ b: by }, " memulihkan ", { b: org }, "."],
    button: "Buka ruang kerja",
    why: (org) => `Kamu menerima email ini karena kamu ada di ${org} di agentes.chat.`,
    personal: {
      why: () => "Kamu menerima email ini karena kamu ada di ruang kerja ini di agentes.chat.",
    },
  },
  appConnected: {
    subject: "Sebuah aplikasi terhubung ke akun agentes.chat kamu",
    preheader: "Aplikasi ini bisa membaca dan mengirim tugas ke agen atas namamu di satu ruang kerja.",
    headline: "Sebuah aplikasi terhubung",
    body: (app, org) => [{ b: app }, " sekarang punya akses ke akunmu di ", { b: org }, "."],
    note: "Bukan kamu yang menghubungkannya? Putuskan sekarang dan ganti kata sandimu.",
    button: "Lihat aplikasi yang terhubung",
    why: (org) => `Kamu menerima email ini karena sebuah aplikasi terhubung ke akunmu di ${org} di agentes.chat.`,
    personal: {
      body: (app) => [{ b: app }, " sekarang punya akses ke akunmu di ruang kerja pribadimu."],
      why: () =>
        "Kamu menerima email ini karena sebuah aplikasi terhubung ke akunmu di ruang kerja pribadimu di agentes.chat.",
    },
  },
  accountDeleting: {
    subject: (day) => `Akun agentes.chat kamu akan dihapus pada ${day}`,
    preheader: "Kamu punya 7 hari untuk berubah pikiran.",
    headline: "Akunmu sedang dihapus",
    body: (email, day, time) => [
      "Kami akan menghapus akun ",
      { b: email },
      ` pada ${day} pukul ${time}. Akun ini sudah keluar di semua perangkat, dan tidak ada yang bisa menghubungimu di sini sampai kamu kembali.`,
    ],
    closes: (_count, names) => [
      "Ruang kerja yang hanya berisi kamu sudah ditutup dan hilang pada tanggal yang sama: ",
      ...names,
      ".",
    ],
    undo: "Berubah pikiran? Masuk sebelum tanggal itu dan tekan Pulihkan.",
    button: "Masuk untuk memulihkan",
    why: "Kamu menerima email ini karena alamat ini punya akun di agentes.chat.",
  },
  accountDeleted: {
    subject: "Akun agentes.chat kamu sudah dihapus",
    preheader: "Akun ini sudah keluar di semua perangkat dan tidak bisa masuk lagi.",
    headline: "Akunmu sudah dihapus",
    body: (email) => ["Kami sudah menghapus akun ", { b: email }, "."],
    closes: (_count, day, names) => [
      `Ruang kerja yang hanya berisi kamu sudah ditutup dan akan dihapus permanen pada ${day}: `,
      ...names,
      ".",
    ],
    support: (address) => ["Kalau ini bukan kamu, kirim email ke ", { mail: address }, "."],
    noSupport: "Kalau ini bukan kamu, beri tahu pengelola server ini.",
    why: "Kamu menerima email ini karena alamat ini punya akun di agentes.chat.",
  },
  autonomy: {
    subject: (day, stalls, noise) => `Agen pada ${day}: ${stalls} macet, ${noise} proses sia-sia`,
    preheader: "Di mana agen berhenti dan di mana mereka bertindak sia-sia, dibandingkan 7 hari sebelumnya.",
    headline: (day) => `Macet dan sia-sia pada ${day}`,
    body: "Semua ruang kerja aktif di server ini, selama satu hari UTC. Hanya nama dan angka.",
    stalls: "Macet",
    noise: "Sia-sia",
    metric: {
      mentionNoRun: "Sebutan yang tidak membangunkan siapa pun",
      readOnly: "Proses yang hanya bisa membaca",
      promiseUnkept: "Selesai dengan pekerjaan tertunda",
      promiseIgnored: "Masih tertunda setelah diingatkan",
      handoffUnanswered: "Serah terima tak dijawab dalam 30 menit",
      limitStops: "Dihentikan oleh batas",
      personUnanswered: "Orang tak dijawab dalam 10 menit",
      taskStartFailed: "Tugas yang gagal di awal",
      noiseRuns: "Proses sia-sia",
      quietRuns: "Selesai tanpa sepatah kata",
      ackReplies: "Membalas terima kasih atau oke",
      idleWakes: "Dibangunkan tanpa ada kerjaan",
      noiseTokens: "Token yang dipakai",
      noiseCostNanoUsd: "Biayanya",
    },
    average: (average) => `rata-rata 7 hari ${average}`,
    topStalls: "Paling banyak macet",
    topNoise: "Paling banyak proses sia-sia, dengan biayanya",
    table: (command) => ["Tabel lengkapnya: ", command],
    why: "Kamu menerima email ini karena alamat ini ada di OPS_REPORT_EMAIL di server ini.",
  },
  accountOpened: {
    subject: (plan) => `Lebih banyak orang bisa memakai akun ${plan} kamu`,
    preheader: (plan) => `Apa yang mereka lakukan dengannya memakai paket ${plan} kamu dan batasnya.`,
    headline: "Seseorang mengubah siapa yang bisa memakai akun AI kamu",
    body: (by, account, plan) => [
      { b: by },
      ` mengubah siapa yang bisa memakai akun ${plan} kamu `,
      { b: account },
      `. Apa yang mereka lakukan dengannya memakai paketmu dan batasnya.`,
    ],
    setting: "Izin",
    use: "Pakai di agen",
    reply: "Layani semua orang",
    was: "Sebelumnya",
    now: "Sekarang",
    everyone: "Semua orang di workspace",
    admins: "Kamu dan administrator",
    onlyYou: "Hanya kamu",
    agentOwner: "Hanya pemilik agen",
    button: "Buka akun AI",
    why: (org) =>
      `Kamu menerima email ini karena kamu menghubungkan akun AI ini di ${org} dan orang lain mengubah siapa yang bisa memakainya.`,
    personal: {
      why: () =>
        "Kamu menerima email ini karena kamu menghubungkan akun AI ini dan orang lain mengubah siapa yang bisa memakainya.",
    },
  },
  planOpened: {
    subject: (plan) => `Lebih banyak orang bisa bicara dengan agenmu lewat paket ${plan} kamu`,
    preheader: (plan) => `Percakapan mereka memakai paket ${plan} kamu dan batasnya.`,
    headline: "Lebih banyak orang bisa bicara dengan agenmu",
    body: (by, agent, plan) => [
      { b: by },
      " membuat lebih banyak orang bisa bicara dengan ",
      { b: agent },
      `. Percakapan mereka memakai paket ${plan} kamu dan batasnya.`,
    ],
    was: "Sebelumnya",
    now: "Sekarang",
    everyone: "Semua orang di workspace",
    onlyYou: "Hanya kamu",
    you: "Kamu",
    button: "Lihat siapa yang bisa bicara",
    why: (org) =>
      `Kamu menerima email ini karena agenmu di ${org} berpikir dengan paketmu dan orang lain mengubah siapa yang bisa bicara dengannya.`,
    personal: {
      why: () =>
        "Kamu menerima email ini karena agenmu berpikir dengan paketmu dan orang lain mengubah siapa yang bisa bicara dengannya.",
    },
  },
  planWaiting: {
    subject: "Timmu sedang menunggu",
    preheader: "Ruang kerjamu sudah siap. Perlu paket agentes.chat untuk mulai.",
    headline: "Timmu sedang menunggu",
    body: (agents, channels, routines) => {
      const a = `${agents} agen`;
      const c = `${channels} kanal`;
      const r = `${routines} rutinitas`;
      return routines > 0
        ? `${a}, ${c}, dan ${r} sudah siap. Perlu paket agentes.chat untuk mulai.`
        : `${a} dan ${c} sudah siap. Perlu paket agentes.chat untuk mulai.`;
    },
    button: "Lihat paket agentes.chat",
    why: (org) => `Kamu menerima email ini karena kamu mengelola ${org} di agentes.chat.`,
    personal: {
      subject: "Agen-agenmu sedang menunggu",
      headline: "Agen-agenmu sedang menunggu",
      body: (agents, _channels, routines) => {
        const a = `${agents} agen`;
        const r = `${routines} rutinitas`;
        return `Siap jalan: ${routines > 0 ? `${a} dan ${r}` : a}. Tinggal perlu paket agentes.chat.`;
      },
      why: () => "Kamu menerima email ini karena ruang kerja ini di agentes.chat adalah milikmu.",
    },
    picked: {
      first: {
        subject: "Agen pertamamu sudah siap dan menunggumu",
        preheader: "AI-mu sudah menemukan titik awalnya. Tinggal merekrut.",
        headline: "Agen pertamamu sudah siap",
        body: (ai, agent, _feminine, role, today) => [
          ai ? `${ai} sudah menemukan titik awalnya: ` : "AI-mu sudah menemukan titik awalnya: ",
          { b: agent },
          ...(role ? [` (${role})`] : []),
          ...(today > 0 ? [`, dengan ${today} hasil kerja siap untuk hari ini`] : []),
          ". Tinggal merekrut.",
        ],
        button: "Rekrut tim",
        personal: { subject: "Agen pertamamu sudah siap dan menunggumu", button: "Rekrut agen-agenmu" },
      },
      later: {
        subject: (today) =>
          today > 1
            ? `${today} hasil kerja pertama belum dimulai`
            : today === 1
              ? "Hasil kerja pertama belum dimulai"
              : "Agen pertamamu belum mulai bekerja",
        preheader: "Rekrut hari ini, kerjanya mulai hari ini.",
        headline: (today) =>
          today > 1
            ? `${today} hasil kerja pertama belum dimulai`
            : today === 1
              ? "Hasil kerja pertama belum dimulai"
              : "Agen pertamamu belum mulai bekerja",
        body: (agent, _feminine, today, org) =>
          today > 0
            ? ["Yang dikerjakan ", { b: agent }, " di hari pertama di ", { b: org }, ":"]
            : [{ b: agent }, " masih menunggu paket ", { b: org }, " untuk mulai."],
        button: "Rekrut tim",
        personal: {
          body: (agent, _feminine, today) =>
            today > 0
              ? ["Yang dikerjakan ", { b: agent }, " di hari pertama:"]
              : [{ b: agent }, " masih menunggu paketmu untuk mulai."],
          button: "Rekrut agen-agenmu",
        },
      },
    },
  },
  githubLinked: {
    subject: "Sebuah akun GitHub ditautkan ke akun agentes.chat kamu",
    preheader: "Kalau bukan kamu, kamu bisa melepas tautannya selama 7 hari.",
    headline: "Sebuah akun GitHub ditautkan",
    body: (login, day, time) => [
      "Akun GitHub ",
      { b: login },
      ` ditautkan ke akunmu pada ${day} pukul ${time}. Komentarnya di GitHub sekarang membangunkan agen atas namamu.`,
    ],
    notYou:
      "Bukan kamu? Tekan tombolnya dalam 7 hari. Tautan akun GitHub itu dilepas dan semua sesi akunmu dikeluarkan.",
    button: "Ini bukan saya",
    why: "Kamu menerima email ini karena sebuah akun GitHub ditautkan ke akun agentes.chat kamu.",
  },
  googleLinked: {
    subject: "Sebuah akun Google ditautkan ke akun agentes.chat kamu",
    headline: "Sebuah akun Google ditautkan",
    body: (login, day, time) => [
      "Akun Google ",
      { b: login },
      ` dihubungkan ke akunmu pada ${day} pukul ${time}. Sekarang Lodi mengenalimu dengan akun itu di Google Meet. Akun itu tidak bisa dipakai untuk masuk ke akunmu.`,
    ],
    notYou:
      "Bukan kamu? Tekan tombolnya dalam 7 hari. Tautan akun Google itu dilepas dan semua sesi akunmu dikeluarkan.",
    why: "Kamu menerima email ini karena sebuah akun Google ditautkan ke akun agentes.chat kamu.",
  },
  surface: {
    linked: {
      subject: (surface) => `${surface} ditautkan ke akun agentes.chat kamu`,
      preheader: "Asistenmu sekarang menjawabmu di sana. Kalau bukan kamu, putuskan tautannya.",
      headline: (surface) => `${surface} ditautkan`,
      body: (surface, display, org) => [
        { b: display },
        ` di ${surface} sekarang bicara dengan asistenmu di `,
        { b: org },
        ".",
      ],
      notYou: "Bukan kamu? Putuskan tautannya. Pesan dari sana langsung berhenti masuk ke akunmu.",
      button: "Putuskan tautan",
      why: (surface) => `Kamu menerima email ini karena ${surface} ditautkan ke akun agentes.chat kamu.`,
      picture: "Asistenmu, kini juga di ponselmu",
    },
    unlinked: {
      subject: (surface) => `Tautan ${surface} ke akun agentes.chat kamu diputus`,
      preheader: "Identitasnya berubah. Kalau itu kamu, tautkan lagi.",
      headline: (surface) => `Tautan ${surface} diputus`,
      body: (surface, display) => [{ b: display }, ` di ${surface} diputus tautannya karena identitasnya berubah.`],
      next: "Kalau itu kamu, tautkan lagi.",
      button: "Tautkan lagi",
      why: (surface) => `Kamu menerima email ini karena ${surface} pernah ditautkan ke akun agentes.chat kamu.`,
      picture: "Asistenmu, tidak lagi di ponselmu",
    },
    request: {
      subject: (surface) => `Seseorang meminta menautkan ${surface} ke akun agentes.chat kamu`,
      preheader: "Konfirmasi di aplikasi hanya kalau kamu sendiri yang baru saja memintanya.",
      headline: (surface) => `Tautkan ${surface} ke akunmu?`,
      body: (surface, display) => [{ b: display }, ` di ${surface} meminta bicara dengan asistenmu atas namamu.`],
      onlyYou: (surface) =>
        `Konfirmasi hanya kalau ini kamu dan kamu sedang membuka ${surface} sekarang. Chat di sana menampilkan dua angka. Ketik angka itu di aplikasi untuk menautkannya.`,
      button: "Buka aplikasi untuk konfirmasi",
      small: "Permintaan ini berlaku 10 menit, dengan satu kali percobaan. Kalau bukan kamu, abaikan email ini.",
      why: (surface) =>
        `Kamu menerima email ini karena seseorang di ${surface} meminta menautkan akun agentes.chat kamu.`,
    },
    shared: {
      subject: (surface) => `Akun lain ditautkan ke ${surface} kamu`,
      preheader: "Tautanmu tetap berfungsi seperti biasa. Kalau bukan kamu, putuskan tautanmu.",
      headline: (surface) => `Akun lain di ${surface} kamu`,
      body: (surface, display) => [
        { b: display },
        ` di ${surface} bicara dengan asistenmu, dan baru saja ditautkan ke akun agentes.chat lain juga. Siapa pun yang menulis dari sana memilih akun mana yang diajak bicara.`,
      ],
      notYou: "Bukan kamu? Putuskan tautanmu. Pesan dari sana langsung berhenti masuk ke akunmu.",
      button: "Putuskan tautanku",
      why: (surface) => `Kamu menerima email ini karena ${surface} ditautkan ke akun agentes.chat kamu.`,
    },
    code: {
      headline: "Buat akunmu",
      preheader: "Ketik di chat untuk membuat akunmu. Berlaku 10 menit.",
      body: (surface, display) => [
        { b: display },
        ` di ${surface} meminta membuat akun agentes.chat dengan alamat ini. Kalau itu kamu, ketik kode ini di chat sana.`,
      ],
      small: "Berlaku 10 menit. Jangan berikan ke siapa pun. Kalau bukan kamu, abaikan email ini.",
      why: (surface) =>
        `Kamu menerima email ini karena seseorang di ${surface} mengetik alamat ini untuk membuat akun agentes.chat.`,
    },
    codeAccount: {
      headline: "Tautkan akunmu",
      preheader: "Ketik di chat untuk menautkan akunmu. Berlaku 10 menit.",
      body: (surface, display) => [
        { b: display },
        ` di ${surface} meminta bicara dengan asistenmu atas namamu. Kalau itu kamu, ketik kode ini di chat sana.`,
      ],
      small: "Berlaku 10 menit. Jangan berikan ke siapa pun. Kalau bukan kamu, abaikan email ini.",
      why: (surface) =>
        `Kamu menerima email ini karena seseorang di ${surface} meminta menautkan akun agentes.chat kamu.`,
    },
    unavailable: {
      subject: (surface) => `Asistenmu belum bisa bicara denganmu di ${surface}`,
      preheader: "Tidak ada yang ditautkan. Admin ruang kerjamu bisa mengubahnya.",
      headline: (surface) => `${surface} tidak ditautkan`,
      body: (surface, display) => [
        { b: display },
        ` di ${surface} meminta bicara dengan asistenmu atas namamu. Di ruang kerjamu, asisten belum dibuka untukmu, jadi tidak ada yang ditautkan.`,
      ],
      askAdmin:
        "Untuk memakainya, minta admin ruang kerjamu agar asisten boleh bicara denganmu. Lalu minta lagi dari chat.",
      button: "Buka agentes.chat",
      small: "Kalau bukan kamu, abaikan email ini.",
      why: (surface) =>
        `Kamu menerima email ini karena seseorang di ${surface} meminta menautkan akun agentes.chat kamu.`,
      picture: "Asistenmu, belum ada di ponselmu",
    },
  },
  supportReply: {
    subject: "Jawaban untuk permintaan bantuanmu",
    preheader: "Tentang bantuan yang kamu minta di agentes.chat.",
    headline: "Jawaban untuk permintaan bantuanmu",
    answers: {
      received: "Kami sudah menerima permintaanmu dan sedang memeriksanya.",
      need_more:
        "Kami perlu tahu lebih banyak untuk membantu: apa yang sedang kamu lakukan, apa yang kamu harapkan, dan apa yang terjadi.",
      resolved: "Yang kamu laporkan sudah diperbaiki.",
      handed_over: "Sekarang permintaanmu ditangani seseorang, dan dia akan membalasmu.",
    },
    from: (host, ai) =>
      host
        ? atHost(
            ai
              ? "Jawaban ini ditulis oleh asisten AI untuk pengelola server agentes.chat"
              : "Dijawab oleh pengelola server agentes.chat",
            "di",
            host,
          )
        : ai
          ? "Jawaban ini ditulis oleh asisten AI agentes.chat."
          : "Dijawab oleh agentes.chat.",
    reply: (address) => ["Untuk membalas, kirim email ke ", { mail: address }, "."],
    why: "Kamu menerima email ini karena kamu meminta bantuan di agentes.chat.",
  },
};
