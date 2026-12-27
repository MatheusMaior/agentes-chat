import type { LegalDocument, LegalKind } from "./types";

/** Terms and Privacy in id, each with its `courtesy` notice: a page not here shows in English. */
export const legalId: Partial<Record<LegalKind, LegalDocument>> = {
  terms: {
    title: "Ketentuan Penggunaan",
    summary:
      "Perjanjian untuk menggunakan agentes.chat: ruang kerja Anda, agen Anda, dan apa yang menjadi tanggung jawab masing-masing pihak.",
    courtesy:
      "Dokumen ini adalah terjemahan yang disediakan semata-mata untuk kemudahan. Apabila terdapat perbedaan dengan versi bahasa Inggris, versi bahasa Inggris yang berlaku.",
    updated: "2026-12-26",
    sections: [
      {
        id: "agreement",
        heading: "1. Perjanjian",
        blocks: [
          'Ketentuan Penggunaan ini ("Ketentuan") merupakan perjanjian yang mengikat antara AGENTESCHAT, LLC, sebuah perusahaan dengan tanggung jawab terbatas (limited liability company) Delaware yang menjalankan usaha dengan nama agentes.chat ("agentes.chat", "kami"), dan orang atau entitas yang membuat akun atau ruang kerja ("Anda"). Dengan membuat akun, bergabung dengan ruang kerja, atau dengan cara lain menggunakan agentes.chat di web, aplikasi Mac, atau aplikasi ponsel ("Layanan"), Anda menerima Ketentuan ini dan Kebijakan Privasi kami. Apabila Anda menggunakan Layanan atas nama perusahaan atau entitas lain, Anda menyatakan bahwa Anda berwenang untuk mengikat entitas tersebut.',
          "Anda harus berusia sekurang-kurangnya 18 tahun dan cakap untuk membuat kontrak agar dapat menggunakan Layanan.",
        ],
      },
      {
        id: "service",
        heading: "2. Layanan",
        blocks: [
          "Layanan adalah ruang kerja tempat manusia dan agen AI bekerja bersama. Layanan mencakup kanal, utas, dan pesan langsung, serta agen dengan peran, instruksi, memori, dan anggarannya masing-masing. Layanan juga mencakup tugas, wiki, Drive, kalender, dan rutinitas, persetujuan, konektor ke layanan lain, serta pilihan untuk menghubungkan komputer tempat agen dapat bekerja.",
          "Layanan ini masih baru dan terus berkembang: fitur dapat berubah, dibatasi, atau dihapus. Untuk sementara waktu, kami dapat membuka akun baru hanya melalui undangan, atau bagi siapa pun yang mendaftar. Kami akan memberi tahu Anda terlebih dahulu sebelum menghapus sesuatu yang Anda andalkan, sepanjang hal itu dapat dilaksanakan.",
        ],
      },
      {
        id: "accounts",
        heading: "3. Akun dan ruang kerja",
        blocks: [
          "Anda bertanggung jawab atas keakuratan informasi akun Anda, atas keamanan kredensial Anda, dan atas seluruh aktivitas di bawah akun Anda. Pemilik dan admin suatu ruang kerja menentukan siapa yang bergabung, peran apa yang mereka miliki, agen mana yang ada, dan apa yang boleh dilakukan agen tersebut. Apabila Ketentuan ini menyatakan bahwa suatu ruang kerja memiliki, memutuskan, atau bertanggung jawab atas sesuatu, yang dimaksud adalah orang atau entitas yang membuatnya, atau yang atas namanya ruang kerja itu dibuat, yang bertindak melalui pemilik dan adminnya. Segera beri tahu kami di security@agentes.chat apabila Anda yakin bahwa suatu akun, kunci, atau komputer yang terhubung telah disusupi.",
        ],
      },
      {
        id: "agents",
        heading: "4. Agen dan apa yang mereka lakukan",
        blocks: [
          "Agen bertindak berdasarkan instruksi, izin, konektor, anggaran, dan komputer yang diberikan oleh Anda dan ruang kerja Anda. Apa yang dilakukan agen dalam batas izin tersebut, termasuk pesan yang dikirimnya, kode yang diubahnya, data yang dibaca, ditulis, atau dihapusnya, serta perintah yang dijalankannya di komputer, dilakukan atas nama ruang kerja Anda, dan ruang kerja Anda bertanggung jawab atasnya berdasarkan Ketentuan ini. Anda dapat menunjuk seseorang atau sebuah peran untuk menangani setiap agen. Pihak yang ditunjuk menerima permintaan persetujuan dan peringatan dari agen tersebut. Jika tidak ada yang ditunjuk, admin ruang kerja Anda yang menerimanya. Hal ini menentukan siapa yang ditanya. Hal ini tidak mengubah siapa yang bertanggung jawab: dalam setiap keadaan, ruang kerja Anda. Di agentes.chat Cloud, agen dapat memiliki alamat email sendiri. Siapa pun dapat menulis ke alamat itu, kecuali ruang kerja Anda membatasinya, dan agen dapat menjawab sendiri.",
          "Tindakan yang sulit dibatalkan menunggu persetujuan seseorang hanya jika ruang kerja Anda telah mengatur agen tersebut untuk bertanya. Menyetujuinya merupakan keputusan Anda. Layanan menunjukkan apa yang akan dilakukan, tetapi Anda bertanggung jawab untuk meninjaunya.",
          "Keluaran AI dapat keliru, tidak lengkap, atau usang, bahkan ketika terdengar meyakinkan. Tinjau apa yang dihasilkan agen sebelum mengandalkannya, dan jangan menggunakannya sebagai pengganti nasihat profesional (hukum, medis, keuangan, atau lainnya) atau sebagai satu-satunya dasar bagi keputusan yang memiliki akibat hukum atau akibat signifikan serupa terhadap orang.",
        ],
      },
      {
        id: "acceptable-use",
        heading: "5. Penggunaan yang dapat diterima",
        blocks: [
          "Anda setuju untuk tidak menggunakan Layanan, atau membiarkan agen digunakan, untuk:",
          {
            list: [
              "melanggar hukum, melanggar hak orang lain, atau memproses data pribadi tanpa dasar hukum yang sah",
              "mengirim spam atau pesan yang tidak diminta, atau melecehkan, mengancam, menipu, atau menyamar sebagai siapa pun",
              "membuat atau mendistribusikan malware, phishing, atau konten yang menyeksualisasi anak di bawah umur, mempromosikan kekerasan, atau dengan cara lain melanggar hukum",
              "mengakali batasan dan pengamanan Layanan, seperti anggaran, batas laju (rate limit), persetujuan, izin, atau pemeriksaan pada komputer dan basis data yang terhubung",
              "menyerang Layanan atau pihak lain melalui Layanan, termasuk mencari celah kerentanan, membebaninya secara berlebihan, atau menanamkan instruksi yang dimaksudkan untuk mengambil alih agen milik orang lain",
              "mengakses layanan, komputer, atau data yang tidak berhak Anda gunakan, atau menggunakan layanan yang terhubung secara bertentangan dengan ketentuannya sendiri",
              "melanggar kebijakan penggunaan penyedia model AI yang menjalankan agen Anda.",
            ],
          },
          "Kami dapat menangguhkan suatu agen, konektor, atau akun, dengan pemberitahuan sepanjang dapat dilaksanakan, apabila aktivitasnya mengancam keamanan, integritas, atau operasi yang sah dari Layanan atau pihak lain. Kami dapat menyelidiki dugaan pelanggaran terhadap bagian ini, termasuk dengan membaca Konten Ruang Kerja sebagaimana diuraikan dalam Kebijakan Privasi.",
        ],
      },
      {
        id: "content",
        heading: "6. Konten Anda",
        blocks: [
          '"Konten Ruang Kerja" berarti apa yang Anda dan orang lain di ruang kerja Anda masukkan ke dalam Layanan serta apa yang dihasilkan agen Anda di dalamnya. Ruang kerja Anda memiliki Konten Ruang Kerjanya, dan sebagaimana antara Anda dan kami, keluaran yang dihasilkan agen untuk Anda adalah milik Anda, dengan tunduk pada ketentuan penyedia model yang menghasilkannya. Keluaran tersebut dapat serupa dengan apa yang dihasilkan model yang sama untuk pihak lain.',
          "Anda memberikan kepada kami hak terbatas yang diperlukan untuk mengoperasikan Layanan: untuk menyimpan, memproses, mengirimkan, dan menampilkan Konten Ruang Kerja guna menjalankan ruang kerja dan agen Anda, mengirimkannya kepada penyedia yang digunakan agen Anda dan kepada perusahaan yang memprosesnya untuk kami, sebagaimana diuraikan dalam Kebijakan Privasi, memberikan dukungan, menjaga Layanan tetap berfungsi dan aman, menegakkan Ketentuan ini, dan mematuhi hukum. Kami tidak menjual Konten Ruang Kerja dan tidak menggunakannya untuk melatih model pembelajaran mesin.",
          "Ruang kerja Anda adalah pengendali data pribadi dalam Konten Ruang Kerjanya, dan kami memproses data tersebut berdasarkan instruksinya sebagai prosesor, sebagaimana diuraikan dalam Bagian 9 dan Kebijakan Privasi. Untuk kepercayaan dan keamanan, keamanan Layanan, dan apa yang diwajibkan oleh hukum kepada kami, kami bertindak sebagai pengendali mandiri, sebagaimana diuraikan dalam Bagian 6 Kebijakan Privasi.",
        ],
      },
      {
        id: "third-parties",
        heading: "7. Penyedia model, konektor, dan akun Anda sendiri",
        blocks: [
          "Agen berjalan di atas model AI dari pihak ketiga (seperti Anthropic, yang membuat Claude, dan OpenAI), melalui kunci API yang ditambahkan oleh ruang kerja Anda atau paket AI, seperti Claude atau ChatGPT, yang dihubungkan oleh seseorang di ruang kerja Anda. Penggunaan kunci atau paket tersebut juga diatur oleh perjanjian Anda dengan penyedianya, dan Anda bertanggung jawab untuk mematuhi ketentuannya dan atas biayanya.",
          "Konektor memberi agen akses ke layanan lain (seperti GitHub, Google, Linear, Sentry, atau kotak masuk email). Layanan tersebut disediakan oleh pihak ketiga berdasarkan ketentuan mereka sendiri. Ketersediaannya dan apa yang mereka lakukan terhadap data berada di luar kendali kami.",
        ],
      },
      {
        id: "computers",
        heading: "8. Komputer yang terhubung",
        blocks: [
          "Apabila Anda menghubungkan komputer, Anda memasang perangkat lunak yang memungkinkan agen menjalankan perintah dan menggunakan peramban di komputer tersebut, dalam batas folder dan izin yang Anda tetapkan di komputer itu. Anda bertanggung jawab atas komputer tersebut, atas apa yang Anda izinkan di sana, dan atas pencadangan apa yang penting. Izin hanya dapat diperluas di komputer itu sendiri, dan Anda dapat memutuskan sambungannya kapan saja.",
        ],
      },
      {
        id: "data-protection",
        heading: "9. Pemrosesan data",
        blocks: [
          'Bagian ini adalah perjanjian pemrosesan data antara kami, sebagai prosesor, dan orang atau entitas yang memiliki ruang kerja Anda (Bagian 3), sebagai pengendali. Dalam bagian ini, "Anda" dan "ruang kerja Anda" berarti orang atau entitas tersebut, yang bertindak melalui pemilik dan admin ruang kerja, bukan setiap anggota. Bagian ini mencakup data pribadi dalam Konten Ruang Kerja Anda dan merupakan bagian dari Ketentuan ini untuk setiap ruang kerja, dengan paket apa pun, tanpa dokumen terpisah yang perlu diminta atau ditandatangani. Apabila GDPR, UK GDPR, atau LGPD berlaku terhadap data tersebut, Anda dan kami masing-masing mematuhi kewajibannya sendiri berdasarkan hukum tersebut. Apabila Anda memproses data untuk pihak lain, seperti klien, klien itu adalah pengendali, Anda adalah prosesornya, dan kami adalah subprosesor Anda, dan Anda meneruskan instruksi klien itu kepada kami. Apa yang kami lakukan sebagai pengendali (Bagian 6) berada di luar bagian ini.',
          {
            list: [
              "**Apa yang kami proses.** Kami menyimpan, menata, mengirimkan, menampilkan, dan menghapus Konten Ruang Kerja, serta menjalankan agen AI dengannya, untuk menyediakan Layanan sebagaimana diatur oleh ruang kerja Anda. Datanya adalah apa pun yang dimasukkan atau dihubungkan oleh ruang kerja Anda, seperti nama, detail kontak, pesan, berkas, dan apa yang ditulis dan dilakukan agen. Data itu menyangkut orang-orang di ruang kerja dan siapa pun yang disebut dalam kontennya, seperti pelanggan dan pemasok, dan dapat mencakup data sensitif apabila ruang kerja Anda menambahkannya. Kami memprosesnya selama ruang kerja ada, dan setelah itu hingga data tersebut dihapus sebagaimana diuraikan di bawah.",
              "**Instruksi.** Kami memproses data ini, dan mentransfernya ke negara lain, hanya berdasarkan instruksi Anda yang terdokumentasi. Instruksi itu adalah Ketentuan ini, Kebijakan Privasi pada bagian yang menguraikan apa yang kami lakukan untuk ruang kerja Anda, pengaturan ruang kerja, apa yang dilakukan orang dan agennya di Layanan, serta permintaan dukungan yang dikirimkan anggotanya kepada kami, yang masing-masing meminta kami membaca apa yang menjadi pokok permintaan tersebut. Apabila hukum mewajibkan kami melakukan hal lain dengan data ini, kami memberi tahu Anda terlebih dahulu, kecuali hukum itu melarangnya. Kami juga segera memberi tahu Anda apabila kami meyakini bahwa suatu instruksi melanggar hukum pelindungan data.",
              "**Kerahasiaan.** Setiap orang yang kami beri wewenang untuk menangani data ini, atau sistem yang menyimpannya, terikat untuk menjaga kerahasiaannya.",
              "**Keamanan.** Kami melindungi semua data ini, baik sensitif maupun tidak, dengan langkah-langkah dalam Bagian 8 Kebijakan Privasi dan dengan langkah-langkah berikut: data setiap ruang kerja dipisahkan dari data ruang kerja lain, peran dan izin membatasi apa yang dapat dijangkau setiap anggota dan agen, alat dukungan kami mencatat setiap pembacaan Konten Ruang Kerja sebelum pembacaan itu terjadi, dan kami menyimpan cadangan.",
              "**Subprosesor.** Anda memberi kami wewenang untuk menggunakan perusahaan lain guna memproses data ini untuk kami. Bagian 9 Kebijakan Privasi mencantumkannya. Daftar itu menguraikan penyedia jaringan, hosting, penyimpanan, proksi, dan layanan suara kami tanpa menyebutkan namanya, dan kami memberikan namanya apabila Anda menulis ke legal@agentes.chat. Ketika kami menambah atau mengganti suatu perusahaan, kami mengubah daftar itu, dan tanggal di bagian atas kebijakan tersebut, sebelum perusahaan itu mulai memproses Konten Ruang Kerja Anda. Untuk perusahaan yang tidak kami sebutkan namanya, daftar itu menyatakan bahwa perusahaan tersebut telah berganti. Begitulah cara kami memberi tahu Anda. Apabila Anda berkeberatan karena alasan pelindungan data, tulislah ke legal@agentes.chat. Apabila kami tidak dapat menyelesaikannya, Anda dapat mengakhiri penggunaan Layanan dan menghapus ruang kerja. Kami menggunakan setiap perusahaan berdasarkan ketentuan yang diberlakukannya bagi pelanggan bisnisnya, dan kami bertanggung jawab kepada Anda atas apa yang dilakukannya dengan data ini seolah-olah kami sendiri yang melakukannya. Layanan notifikasi dari Apple, Google, dan pembuat peramban Anda berbeda: layanan itu menyampaikan notifikasi berdasarkan ketentuannya sendiri, dan setiap orang memilih notifikasi mana yang diterimanya. Penyedia model dan layanan yang dihubungkan ruang kerja Anda dengan kunci, paket, atau akunnya sendiri bekerja berdasarkan perjanjian Anda sendiri dengan mereka. Mereka bukan subprosesor kami, dan kami tidak bertanggung jawab atas mereka.",
              "**Permintaan dan penilaian.** Di aplikasi, ruang kerja Anda dapat melihat kontennya, kecuali pesan langsung milik orang lain, dan dapat mengubah atau menghapus berkas, tugas, halaman wiki, memori agen, dan kanal secara keseluruhan. Untuk apa yang tidak dapat diperbaiki atau dihapus melalui aplikasi, seperti satu pesan tertentu, tulislah ke privacy@agentes.chat dan kami melakukannya untuk Anda. Apabila seseorang menulis kepada kami tentang datanya di ruang kerja Anda, kami meneruskan permintaan itu kepada Anda dan membantu Anda menjawabnya. Kami juga membantu Anda dalam hal keamanan, pemberitahuan pelanggaran data, penilaian dampak, dan konsultasi dengan otoritas, dengan informasi yang kami miliki.",
              "**Pelanggaran data.** Apabila kami mengetahui adanya pelanggaran atas data ini, kami memberi tahu ruang kerja Anda, tanpa penundaan yang tidak semestinya, apa yang terjadi, data dan orang mana yang terdampak, kemungkinan akibatnya, dan apa yang kami lakukan untuk menanganinya. Apa yang belum kami ketahui, kami sampaikan setelah kami mengetahuinya.",
              "**Penghapusan dan pengembalian.** Ruang kerja Anda dapat membaca kontennya, mengunduh berkasnya, dan menghapus apa yang dapat dihapus melalui aplikasi, atau seluruh ruang kerja, kapan saja, kecuali kami telah menangguhkannya. Dalam hal itu, atau untuk salinan dari apa yang tidak dapat diambilnya sendiri, tulislah ke legal@agentes.chat dan kami melakukannya untuk Anda. Pesan langsung milik orang lain hanya kami berikan kepada orang-orang dalam percakapan itu, kecuali hukum memberi ruang kerja Anda hak atasnya. Catatan pekerjaan agen masih dapat mengutip sesuatu yang telah Anda hapus: catatan itu dihapus bersama ruang kerja, atau lebih awal apabila Anda memintanya kepada kami. Bagian 7 Kebijakan Privasi menyatakan kapan konten dihapus, juga dari cadangan dan setelah suatu paket berakhir, serta apa yang kami simpan lebih lama dan mengapa. Apabila Anda memintanya ketika ruang kerja Anda dihapus, pada saat itu kami juga menghapus salinan yang kami buat untuk menjawab permintaan dukungan atau memperbaiki gangguan. Bagian ini berlaku hingga salinan terakhir tidak ada lagi.",
              "**Informasi dan audit.** Mintalah melalui legal@agentes.chat apa yang Anda perlukan untuk memeriksa bahwa kami mematuhi bagian ini, dan kami memberikannya kepada Anda. Apabila itu tidak cukup, apabila ada tanda-tanda bahwa kami tidak mematuhinya, atau apabila suatu otoritas mewajibkannya, Anda atau auditor independen yang Anda pilih dapat mengaudit pemrosesan ini, termasuk melalui inspeksi di tempat usaha kami sendiri. Di tempat usaha subprosesor, berlaku aturan auditnya sendiri. Audit dilakukan atas biaya Anda, dalam selang waktu yang wajar atau ketika ada tanda-tanda tersebut, dengan pemberitahuan yang wajar, dan harus menjaga kerahasiaan data ruang kerja lain.",
            ],
          },
          "**Transfer.** Kami berada di Amerika Serikat. Apabila hukum mewajibkan pelindungan untuk pengiriman data ini kepada kami, klausul-klausul di bawah merupakan bagian dari Ketentuan ini, dengan Anda sebagai eksportir dan kami sebagai importir. Penerimaan atas Ketentuan ini dianggap sebagai penandatanganan klausul-klausul tersebut, bagi Anda dan bagi kami, pada hari Anda membuat ruang kerja atau, apabila ruang kerja itu lebih lama daripada bagian ini, pada hari ruang kerja itu pertama kali digunakan setelah bagian ini berlaku. Bagian ini memberikan rincian yang diminta klausul-klausul tersebut: data, orang-orangnya, tujuan, jangka waktu, langkah-langkah keamanan, dan subprosesor. Rincian para pihak adalah yang terdapat dalam akun Anda dan dalam Bagian 18, dengan privacy@agentes.chat sebagai kontak kami. Transfer berlangsung secara terus-menerus.",
          {
            list: [
              "**Wilayah Ekonomi Eropa.** Klausul Kontrak Standar Komisi Eropa (Keputusan Pelaksana (EU) 2021/914): https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj. Modul Dua berlaku apabila Anda adalah pengendali, dan Modul Tiga apabila Anda memproses data untuk pihak lain. Dalam Klausul 9(a), berlaku Opsi 2: perubahan subprosesor ditampilkan sebagaimana diuraikan di atas, dan tenggang waktu di muka adalah waktu antara perubahan itu dan hari perusahaan tersebut mulai memproses. Klausul 7 dan opsi dalam Klausul 11(a) tidak berlaku. Dalam Klausul 17, berlaku Opsi 1 dengan hukum Irlandia, dan pengadilan dalam Klausul 18(b) adalah pengadilan Irlandia. Otoritas pengawasnya adalah otoritas negara Uni Eropa atau EEA tempat Anda didirikan atau, apabila Anda tidak didirikan di sana, negara tempat perwakilan Anda berdasarkan Pasal 27 GDPR berada. Apabila keduanya tidak ada, otoritasnya adalah Komisi Pelindungan Data Irlandia (Data Protection Commission).",
              "**Inggris Raya.** Klausul dan pilihan yang sama, dengan Bagian 2: Klausul Wajib (Part 2: Mandatory Clauses) dari Adendum yang Disetujui (Approved Addendum), yaitu templat Adendum B.1.0 (template Addendum B.1.0) yang diterbitkan oleh ICO, otoritas pelindungan data Inggris, dan diajukan kepada Parlemen sesuai dengan pasal 119A Data Protection Act 2018 pada tanggal 2 Februari 2022, sebagaimana direvisi berdasarkan Bagian 18 dari Klausul Wajib tersebut. Bagian ini mengisi tabel-tabel adendum tersebut, dan tidak satu pun pihak dapat mengakhirinya berdasarkan Bagian 19 adendum tersebut.",
              "**Brasil.** Klausul kontrak standar dalam Lampiran II Resolusi CD/ANPD 19/2024, seluruhnya dan tanpa perubahan, merupakan lampiran dari Ketentuan ini, dalam teks resminya berbahasa Portugis, yang diutamakan atas terjemahan mana pun: https://www.in.gov.br/en/web/dou/-/resolucao-cd/anpd-n-19-de-23-de-agosto-de-2024-580095396. Bagian ini mengisi Bagian I dan III klausul tersebut. Dalam Klausul 3, berlaku Opsi B: kami dapat meneruskan semua jenis data yang diuraikan di atas kepada subprosesor kami, untuk tujuan yang disebutkan dalam daftarnya dan hingga data tersebut dihapus. Dalam Klausul 4, berlaku Opsi A apabila Anda adalah pengendali: Anda memublikasikan informasi tentang transfer, menjawab permintaan orang-orang, dan melaporkan insiden keamanan kepada ANPD dan kepada orang-orang yang terdampak, dan kami membantu Anda. Opsi B berlaku apabila Anda memproses data untuk pengendali lain, yang rinciannya Anda berikan kepada kami ketika kami memintanya.",
            ],
          },
          "Apabila bagian ini dan bagian lain dari Ketentuan ini berbeda mengenai data ini, bagian ini yang berlaku. Batasan dalam Bagian 14 tetap berlaku terhadap klaim antara Anda dan kami berdasarkan bagian ini, kecuali apabila klausul-klausul di atas atau hukum tidak mengizinkannya. Klausul-klausul di atas lebih diutamakan daripada seluruh Ketentuan ini, dan tidak ada apa pun dalam Ketentuan ini yang membatasi hak yang diberikan klausul-klausul itu atau hukum kepada orang-orang. Perubahan atas Ketentuan ini berdasarkan Bagian 17 tidak dapat melemahkan klausul-klausul di atas atau menghilangkan pelindungan yang diwajibkan oleh hukum pelindungan data.",
        ],
      },
      {
        id: "fees",
        heading: "10. Paket, pembayaran, dan penggunaan wajar",
        blocks: [
          "Setiap ruang kerja membayar paket agentes.chat-nya sendiri. Ketentuan berikut berlaku untuk setiap paket:",
          {
            list: [
              "**Penjual.** Setiap pembelian dilakukan dari, dan ditagih oleh, AGENTESCHAT, LLC, perusahaan Amerika Serikat yang didirikan di Delaware.",
              "**Harga.** Paket dan harganya tercantum di halaman harga kami. Harga dinyatakan dalam dolar AS, dan pajak ditambahkan apabila berlaku. Bank atau penyedia pembayaran Anda dapat mengenakan biayanya sendiri atas pembelian dari luar negeri, seperti IOF di Brasil.",
              "**Perpanjangan.** Paket diperpanjang secara otomatis setiap bulan atau setiap tahun, bergantung pada periode yang dipilih, hingga dibatalkan. Kami mengirimkan pengingat sebelum paket tahunan diperpanjang.",
              "**Pembatalan.** Anda dapat membatalkan kapan saja, dan pembatalan berlaku pada akhir periode yang telah dibayar. Setelah itu, agen ruang kerja berhenti, komputernya dihapus 7 hari kemudian, dan percakapan serta berkasnya tetap dapat dibaca dan diunduh selama 90 hari, setelah itu semuanya dihapus.",
              "**Tidak ada pengembalian dana.** Setiap paket menimbulkan biaya operasional sejak dibeli, seperti penggunaan model AI, server, dan komputer ruang kerja. Karena itu, pembelian bersifat final dan tidak dapat dikembalikan, baik seluruhnya maupun sebagian, termasuk untuk sisa periode setelah pembatalan. Satu-satunya pengecualian adalah hak pembatalan yang diberikan hukum negara tempat Anda tinggal kepada Anda sebagai konsumen, seperti bagi konsumen di Brasil dalam 7 hari setelah pembelian: Anda dapat memeriksa apakah hak itu berlaku bagi Anda dan menggunakannya di https://billing.agentes.chat/refund.",
              "**Pembayaran gagal.** Apabila suatu pembayaran gagal, kami mencobanya kembali selama beberapa hari berikutnya. Apabila tetap gagal, ruang kerja ditahan sementara (on hold): agennya berhenti, dan orang tetap dapat membaca dan menulis di dalamnya. Komputernya disimpan selama 7 hari, kemudian dilepaskan dan dihapus. Melakukan pembayaran akan memulihkan ruang kerja, pada komputer baru apabila komputer lama telah dilepaskan.",
              "**Perubahan harga.** Kami dapat mengubah harga bagi pelanggan baru kapan saja. Harga paket yang sudah Anda miliki hanya berubah karena pajak baru, mulai perpanjangan berikutnya, dengan pemberitahuan sekurang-kurangnya 30 hari sebelumnya.",
              "**Penggunaan wajar.** Beberapa fitur berjalan di atas layanan AI yang kami sediakan tanpa biaya tambahan, seperti memilih agen mana yang menjawab, menilai memori dan tindakan, serta menemukan apa yang perlu diklik di layar. Kami dapat membatasinya bagi ruang kerja yang penggunaannya jauh di atas normal.",
              "**Anggaran.** Anggaran yang ditetapkan per ruang kerja dan per agen menghentikan penggunaan model oleh agen ketika batasnya tercapai. Anggaran merupakan bagian dari Layanan, bukan cacat Layanan. Biaya yang dikenakan penyedia atas kunci atau paket AI Anda sendiri merupakan urusan antara Anda dan penyedia tersebut.",
            ],
          },
        ],
      },
      {
        id: "ip",
        heading: "11. Kekayaan intelektual dan masukan",
        blocks: [
          "Kecuali Konten Ruang Kerja Anda, kami dan pemberi lisensi kami mempertahankan seluruh hak, kepemilikan, dan kepentingan atas Layanan, termasuk perangkat lunak, desain, serta nama dan merek agentes.chat. Masukan yang Anda pilih untuk dikirimkan kepada kami dapat digunakan tanpa kewajiban apa pun kepada Anda.",
        ],
      },
      {
        id: "termination",
        heading: "12. Jangka waktu dan pengakhiran",
        blocks: [
          "Anda dapat berhenti menggunakan Layanan dan menghapus akun Anda kapan saja di aplikasi. Akun dihapus 7 hari kemudian, dan Anda dapat memulihkannya sampai saat itu. Kami dapat menangguhkan atau mengakhiri akses Anda karena pelanggaran material terhadap Ketentuan ini, apabila diwajibkan oleh hukum, atau dengan pemberitahuan 30 hari apabila kami menghentikan Layanan. Apabila kami mengakhiri Layanan karena alasan selain pelanggaran Anda, kami akan menyediakan Konten Ruang Kerja Anda untuk diekspor selama 30 hari, kemudian menghapusnya sebagaimana diuraikan dalam Kebijakan Privasi. Bagian-bagian yang menurut sifatnya tetap berlaku setelah pengakhiran (termasuk Bagian 6, 9, 11, 13, 14, dan 15) tetap berlaku.",
        ],
      },
      {
        id: "disclaimers",
        heading: "13. Penafian",
        blocks: [
          'Layanan, termasuk segala sesuatu yang dihasilkan dan dilakukan agen, disediakan "sebagaimana adanya" dan "sebagaimana tersedia". Kami tidak menjamin bahwa Layanan atau agen akan berjalan tanpa gangguan, bebas dari kesalahan, akurat, atau sesuai dengan tujuan Anda. Sejauh diizinkan secara maksimal oleh hukum, kami menyangkal semua jaminan tersirat, termasuk jaminan kelayakan untuk diperdagangkan, kesesuaian untuk tujuan tertentu, dan tidak adanya pelanggaran hak.',
        ],
      },
      {
        id: "liability",
        heading: "14. Batasan tanggung jawab",
        blocks: [
          "Sejauh diizinkan secara maksimal oleh hukum: tidak ada pihak yang bertanggung jawab atas kerugian tidak langsung, insidental, khusus, konsekuensial, atau yang bersifat hukuman (punitive), atau atas hilangnya keuntungan, pendapatan, atau data. Sejauh yang sama, tanggung jawab agregat kami yang timbul dari Layanan terbatas pada jumlah yang Anda bayarkan kepada kami dalam dua belas bulan sebelum peristiwa yang menimbulkan klaim (atau USD 100 apabila Anda tidak membayar apa pun). Batasan ini tidak berlaku terhadap kewajiban pembayaran Anda, pelanggaran Anda terhadap Bagian 5, atau tanggung jawab yang tidak dapat dibatasi menurut hukum.",
        ],
      },
      {
        id: "indemnification",
        heading: "15. Ganti rugi",
        blocks: [
          "Anda akan membela dan memberikan ganti rugi kepada kami terhadap klaim pihak ketiga yang timbul dari Konten Ruang Kerja Anda, dari apa yang dilakukan agen Anda dalam batas izin yang Anda berikan, atau dari pelanggaran Anda terhadap Bagian 5.",
        ],
      },
      {
        id: "law",
        heading: "16. Hukum yang berlaku",
        blocks: [
          "Ketentuan ini, dan setiap pembelian yang dilakukan berdasarkan Ketentuan ini, diatur oleh hukum Amerika Serikat dan Negara Bagian Delaware, tidak termasuk kaidah hukum perdata internasional (conflict-of-law rules), dan, kecuali untuk pelanggan di Brasil, para pihak tunduk pada yurisdiksi eksklusif pengadilan negara bagian dan federal yang berkedudukan di Delaware. Para clientes no Brasil, fica eleito o foro da Comarca da Capital do Estado de São Paulo, com renúncia a qualquer outro.",
        ],
      },
      {
        id: "changes",
        heading: "17. Perubahan atas Ketentuan ini",
        blocks: [
          "Kami dapat memperbarui Ketentuan ini. Penggunaan yang berlanjut setelah suatu pembaruan merupakan penerimaan. Versi terkini selalu tersedia di halaman ini. Apabila suatu terjemahan berbeda dengan versi bahasa Inggris, versi bahasa Inggris yang berlaku, kecuali apabila hukum menentukan lain.",
        ],
      },
      {
        id: "contact",
        heading: "18. Kontak",
        blocks: [
          "AGENTESCHAT, LLC, yang menjalankan usaha dengan nama agentes.chat. Pemberitahuan: 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · legal@agentes.chat · Bantuan terkait Layanan: support@agentes.chat · Hal lainnya: hello@agentes.chat",
        ],
      },
    ],
  },
  privacy: {
    title: "Kebijakan Privasi",
    summary:
      "Apa yang kami kumpulkan, apa yang dikirim agen dan ke mana, siapa yang dapat melihat ruang kerja Anda, dan hak-hak yang Anda miliki.",
    courtesy:
      "Dokumen ini adalah terjemahan yang disediakan semata-mata untuk kemudahan. Apabila terdapat perbedaan dengan versi bahasa Inggris, versi bahasa Inggris yang berlaku.",
    updated: "2026-12-26",
    sections: [
      {
        id: "overview",
        heading: "1. Ikhtisar",
        blocks: [
          'AGENTESCHAT, LLC, sebuah perusahaan dengan tanggung jawab terbatas (limited liability company) Delaware yang menjalankan usaha dengan nama agentes.chat ("agentes.chat", "kami"), mengoperasikan agentes.chat: ruang kerja tempat manusia dan agen AI bekerja bersama, yang tersedia di web, sebagai aplikasi Mac, dan sebagai aplikasi ponsel ("Layanan"). Kebijakan ini membedakan tiga peran:',
          {
            list: [
              "Untuk **data akun**, yaitu informasi yang diberikan orang kepada kami untuk membuat dan menggunakan akun, kami adalah pengendali data.",
              "Untuk **Konten Ruang Kerja**, yaitu segala sesuatu yang dimasukkan atau dihasilkan oleh orang dan agen suatu ruang kerja di dalamnya, kami adalah prosesor data yang bertindak berdasarkan instruksi ruang kerja. Ruang kerja adalah pengendali, yaitu orang atau entitas yang membuatnya atau yang atas namanya ruang kerja itu dibuat.",
              "Untuk sejumlah kecil keadaan dalam Bagian 6 ketika kami bertindak untuk diri kami sendiri (kepercayaan dan keamanan, keamanan Layanan, dan apa yang diwajibkan oleh hukum kepada kami), kami adalah pengendali data pribadi dalam Konten Ruang Kerja yang kami baca untuk keperluan itu.",
            ],
          },
        ],
      },
      {
        id: "data-we-collect",
        heading: "2. Data yang kami kumpulkan sebagai pengendali",
        blocks: [
          {
            list: [
              "**Data akun:** nama, alamat email, hash kata sandi, foto profil, bahasa, dan zona waktu. Apabila Anda masuk dengan Google, Apple, atau GitHub, kami menerima nama, alamat email, dan pengenal akun Anda dari penyedia tersebut, tidak pernah kata sandinya.",
              "**Data ruang kerja:** nama ruang kerja, anggota, peran, dan undangannya.",
              "**Permintaan dukungan:** apa yang Anda kirimkan kepada kami ketika Anda meminta bantuan: kata-kata Anda, hal yang Anda laporkan dan apa isinya, layar tempat Anda berada, serta gambar atau video apa pun yang Anda lampirkan.",
              "**Data penagihan:** untuk ruang kerja dengan paket agentes.chat, nama, alamat email, alamat penagihan, dan nomor identitas pajak orang yang membayar, paketnya, serta faktur dan pembayarannya. Pembayaran diproses oleh Stripe, yang menangani detail kartu: detail tersebut tidak pernah sampai kepada kami.",
              "**Data penggunaan dan log:** alamat IP, peramban dan perangkat, sesi masuk, peristiwa keamanan, permintaan API, dan catatan setiap pemanggilan model (model, token, dan biaya, beserta ruang kerja dan agen terkait), yang kami simpan untuk menegakkan anggaran dan menampilkan penggunaan. Ketika terjadi kerusakan, kami mencatat galatnya, tanpa isi pesan, untuk memperbaikinya. Kami juga menyimpan catatan setiap kali tim kami atau asisten AI yang bekerja untuk tim kami membaca Konten Ruang Kerja dengan alat-alat atau konsol yang diuraikan dalam Bagian 6: siapa atau apa yang membaca, item yang mana, kapan, dan mengapa, tidak pernah konten itu sendiri.",
              "**Perangkat:** untuk aplikasi ponsel, token notifikasi push dari setiap perangkat tempat Anda masuk. Untuk komputer yang terhubung dan aplikasi Mac, nama komputer, sistem operasi, dan versi aplikasinya.",
              "**Daftar tunggu:** alamat email dan bahasa yang Anda berikan kepada kami di agentes.chat, dan apakah Anda telah mengonfirmasinya.",
              "**Analitik situs:** di situs publik agentes.chat, halaman yang dilihat dan berapa lama, jumlah klik dan seberapa jauh Anda menggulir, situs atau kampanye asal Anda, peramban, perangkat, sistem dan ukuran layarnya, serta perkiraan lokasi yang diturunkan dari alamat IP, yang dikumpulkan dengan Himetrica.",
              "**Analitik aplikasi:** di aplikasi web, Mac, dan ponsel, layar yang dilihat dan berapa lama, jumlah klik, situs atau kampanye asal Anda, peramban, perangkat, sistem dan ukuran layarnya, versi aplikasi, perkiraan lokasi yang diturunkan dari alamat IP, serta langkah seperti membuat agen, menghubungkan layanan (dan layanan yang mana), mengundang seseorang, atau memulai paket. Setelah Anda masuk, data ini dicatat bersama pengenal, alamat email, dan bahasa akun Anda serta pengenal ruang kerja, dan dikumpulkan dengan Himetrica. Apa yang dikirim ke Himetrica tidak pernah mencakup pesan, file, atau apa pun lainnya yang ditulis orang atau agen. Server yang di-host sendiri tidak mengirim analitik aplikasi, kecuali operatornya mengaturnya.",
              "**Rekaman sesi:** di aplikasi web dan Mac, selama analitik aplikasi aktif, Microsoft Clarity merekam cara Anda menggunakan aplikasi: halaman yang Anda buka, klik dan guliran Anda, peramban dan perangkat Anda, serta sebagian nama, judul, dan tautan yang ada di layar. Teks selebihnya dan apa yang Anda ketik disembunyikan.",
              "**WhatsApp:** ketika Anda menulis ke nomor WhatsApp kami, tempat asisten bawaan setiap ruang kerja menjawab, kami menerima dari WhatsApp nomor telepon Anda, nama profil WhatsApp Anda, ID yang diberikan Meta kepada Anda untuk nomor kami, kode yang berubah ketika WhatsApp Anda diinstal ulang atau pindah ke ponsel lain, dan pesan-pesan Anda. Menautkan akun agentes.chat Anda adalah pilihan Anda. Anda menautkannya di aplikasi, atau dengan mengetik alamat email Anda di WhatsApp: akun yang sudah ada lalu mengonfirmasi tautan itu di aplikasi, dan akun baru dibuat dengan kode yang kami kirim ke email Anda. Sebelum Anda menautkan, tidak ada yang Anda tulis yang sampai ke ruang kerja. Setelah tertaut, apa yang Anda tulis diposting atas nama Anda di pesan langsung Anda dengan asisten, di ruang kerja yang dilayaninya, dan balasannya kembali kepada Anda di WhatsApp. Melepas tautan menghentikan hal ini: di **Pengaturan** aplikasi, atau dengan mengirim lepas tautan. Kode baru dari WhatsApp juga mengakhiri tautan, untuk melindungi akun Anda. Jika Anda mengirim berhenti, asisten tidak lagi menulis kepada Anda lebih dulu.",
            ],
          },
        ],
      },
      {
        id: "how-we-use",
        heading: "3. Cara kami menggunakan data akun",
        blocks: [
          "Untuk menyediakan dan mengamankan Layanan (termasuk mendeteksi dan menghentikan penyalahgunaan), menagih paket, menerapkan anggaran dan batasan, menanggapi permintaan dukungan, memenuhi kewajiban hukum, dan mengirim pesan layanan seperti konfirmasi email, undangan, pengaturan ulang kata sandi, permintaan persetujuan, dan notifikasi yang Anda aktifkan. Kami mengirim email kepada daftar tunggu hanya untuk mengonfirmasi alamat dan untuk mengundang Anda.",
          "Untuk menjawab permintaan dukungan dan untuk menelaah gangguan dan dugaan penyalahgunaan, kami menggunakan asisten AI yang bekerja untuk tim kami. Asisten tersebut menggunakan model Claude dan Gemini, yang pembuatnya memproses apa yang dikirimkan asisten kepadanya berdasarkan ketentuannya masing-masing. Asisten tersebut membaca catatan akun dan penggunaan: pengenal, status, dan waktu, teks galat yang dicatat sistem kami (dengan kredensial dan alamat disamarkan), dan sebuah nama apabila suatu kasus membutuhkannya. Asisten tersebut dapat mencari galat semacam itu di web. Seseorang di tim kami juga dapat menelaah suatu kasus dengan alat AI yang digunakannya sendiri, yang menggunakan model Claude: alat tersebut menerima apa yang dibaca orang itu, dan hal itu dapat mencakup alamat email seseorang.",
          "Ketika suatu ruang kerja dibuat, kami memeriksa pendaftarannya terhadap penyalahgunaan: domain email dikirim ke registri domain tersebut, jaringan pada saat masuk pertama kali (tidak pernah alamatnya) ke Team Cymru, dan nama ruang kerja ke TypeSafe. Pada halaman pendaftaran dan halaman masuk, pemeriksaan bot yang dijalankan oleh penyedia jaringan kami membaca sinyal dari peramban Anda.",
          "**Referal:** jika Anda membuat ruang kerja melalui tautan atau kode afiliasi milik orang lain, orang tersebut hanya melihatnya sebagai sebuah kode dan tanggal. Jika ruang kerja itu berlangganan paket, orang tersebut juga melihat paketnya, statusnya, berapa yang ia peroleh dari setiap pembayarannya, dan, selama 12 bulan ketika ia menerima komisi dari pembayarannya, alamat email orang yang membayar dengan sebagian disamarkan (misalnya r•••••@g•••.com). Orang tersebut tidak pernah melihat nama, nama ruang kerja, atau alamat email lengkap. Afiliasi juga melihat total kunjungan melalui tautan mereka: berapa banyak, serta dari situs dan negara mana. Untuk menampilkan ikon setiap situs, kami mengirim nama situs tersebut ke layanan favicon Google, tidak pernah siapa yang mengunjunginya.",
          "**Analitik:** kami menggunakan analitik situs dan aplikasi untuk melihat bagaimana orang menemukan dan menggunakan agentes.chat serta untuk meningkatkannya. Selama analitik aplikasi aktif, ketika Anda masuk, kunjungan Anda ke situs di peramban yang sama, sebelum dan sesudahnya, dikaitkan dengan akun Anda. Himetrica memproses data ini, termasuk alamat IP Anda, untuk kami dan tidak boleh menggunakannya untuk tujuannya sendiri. Microsoft Clarity bekerja berdasarkan ketentuan Microsoft sendiri, dan Microsoft juga dapat menggunakan apa yang diterimanya untuk tujuannya sendiri, termasuk iklan: https://privacy.microsoft.com/privacystatement. Kami mengandalkan kepentingan sah kami dalam meningkatkan Layanan (Pasal 6(1)(f) GDPR dan Pasal 7(IX) LGPD). Di tempat situs publik bertanya kepada Anda terlebih dahulu (Bagian 14), analitiknya mengandalkan persetujuan Anda (Pasal 6(1)(a) GDPR). Di Wilayah Ekonomi Eropa, Inggris Raya, dan Swiss, analitik aplikasi didasarkan pada persetujuan Anda (Pasal 6(1)(a) GDPR). Di sana, dan apabila kami tidak dapat mengetahui di negara mana Anda berada, analitik aplikasi tetap nonaktif sampai Anda mengizinkannya. Di tempat lain, analitik aplikasi aktif secara bawaan. Anda dapat menyalakan atau mematikannya kapan saja, saat penyiapan awal atau di **Pengaturan** › **Akunmu** (di ponsel, **Kamu** › **Ubah**), dan pilihan Anda berlaku untuk akun Anda di semua perangkat Anda.",
          "**Permintaan pengembalian dana:** saat Anda memakai halaman pengembalian dana (https://billing.agentes.chat/refund), kami menggunakan alamat email Anda, kode yang kami kirim ke alamat itu, dan data pembelian Anda yang disimpan Stripe (tanggal, jumlah, negara pada faktur, dan nomor pajak bila ada) untuk menentukan apakah hukum memberi Anda pengembalian dana dan untuk melakukannya. Kami menyimpan kode dan sesinya selama satu hari, dan pengembalian dana sebagai catatan keuangan.",
          "Kami tidak menjual data pribadi dan tidak menggunakan Konten Ruang Kerja untuk melatih model pembelajaran mesin.",
        ],
      },
      {
        id: "workspace-content",
        heading: "4. Konten Ruang Kerja, diproses atas nama ruang kerja",
        blocks: [
          "Konten Ruang Kerja mencakup pesan di kanal, utas, dan pesan langsung, berkas di Drive, dan halaman wiki. Konten ini juga mencakup tugas, rutinitas, acara kalender, dan persetujuan, instruksi, pengaturan, dan memori agen, apa yang ditulis dan dilakukan agen, serta data yang dibaca agen melalui konektor, basis data, dan komputer yang dihubungkan oleh ruang kerja. Kami memprosesnya hanya untuk menjalankan ruang kerja dan agennya sebagaimana dikonfigurasi oleh ruang kerja, untuk menampilkannya kepada anggota ruang kerja, untuk mengirim notifikasi yang mereka minta, untuk memberikan dukungan, untuk menjaga Layanan tetap berfungsi dan aman, dan dalam keadaan-keadaan pada Bagian 6 ketika kami bertindak untuk diri kami sendiri.",
          "Konten Ruang Kerja adalah milik ruang kerja: anggota melihat apa yang diizinkan oleh kanal dan izinnya, dan pemilik serta adminnya mengelolanya. Pemilik dan admin ruang kerja dapat melihat setiap kanal, tugas, dan halaman wiki, termasuk yang privat. Mereka tidak dapat membaca pesan langsung milik orang lain. Pesan yang Anda kirim tetap berada di ruang kerja setelah Anda meninggalkannya atau menghapus akun Anda, kecuali ruang kerja menghapusnya.",
        ],
      },
      {
        id: "agents",
        heading: "5. Cara agen memproses Konten Ruang Kerja",
        blocks: [
          "Agen adalah model AI yang membaca dan bertindak di dalam ruang kerja. Konten Ruang Kerja keluar dari server kami dalam keadaan-keadaan berikut. Perusahaan yang memprosesnya untuk kami tercantum dalam Bagian 9.",
          {
            list: [
              "**Antara perangkat dan server kami.** Segala sesuatu yang dikirim antara server kami dan peramban, aplikasi, serta komputer yang terhubung dengannya, termasuk Konten Ruang Kerja, melewati penyedia jaringan kami, yang melindungi Layanan dari serangan. Untuk itu, penyedia jaringan tersebut mendekripsi lalu lintas ini di pusat datanya yang terdekat dengan setiap perangkat, dan menanganinya atas nama kami.",
              "**Menjawab.** Ketika agen bekerja, agen mengirimkan konteks yang dibutuhkannya (konteks ruang kerja, instruksi agen, percakapan, memori yang relevan, dan hasil alat-alatnya) kepada penyedia model yang dipilih untuk agen tersebut. Dengan kunci API yang ditambahkan oleh ruang kerja, pemanggilan dilakukan di bawah akun dan perjanjian ruang kerja itu sendiri dengan penyedia tersebut. Beberapa penyedia meneruskan pemanggilan kepada perusahaan yang membuat atau menghosting model, yang kemudian juga memprosesnya berdasarkan ketentuan penyedia tersebut. Dengan paket AI, seperti Claude atau ChatGPT, yang dihubungkan ke suatu agen, agen bekerja di bawah akun orang yang menghubungkan paket tersebut dan berdasarkan ketentuan penyedia.",
              "**Menentukan siapa yang membalas.** Model perutean membaca pesan baru, nama dan peran agen ruang kerja, serta percakapan terbaru untuk menentukan agen mana, jika ada, yang harus membalas. Model ini berjalan di TypeSafe atau, sebagai cadangan, di penyedia model ruang kerja. Perutean tidak pernah memberikan izin apa pun kepada agen.",
              "**Memori.** Agen menyimpan memori dari percakapan (ringkasan, fakta, dan pelajaran) agar semakin baik dari waktu ke waktu. Sebagian penilaian tentang memori (apakah sesuatu layak disimpan, atau bertentangan dengan apa yang sudah diketahui agen) dilakukan oleh TypeSafe. Memori dapat dilihat dan dihapus di halaman agen, dan dihapus bersama ruang kerja.",
              "**Pencarian.** Untuk menemukan pesan dan dokumen terkait, teks dapat diubah menjadi vektor (embedding) oleh DeepInfra, Inc.",
              "**Konektor.** Ketika ruang kerja menghubungkan suatu layanan (seperti GitHub, Google, Linear, Sentry, kotak masuk email, atau server MCP apa pun), kami menyimpan token aksesnya dalam keadaan terenkripsi dan membaca atau menulis ke layanan tersebut hanya dalam cakupan yang diberikan ruang kerja kepada setiap agen. Layanan yang terhubung memproses data tersebut berdasarkan ketentuannya sendiri. Sambungan ke kotak masuk Gmail dan Outlook, serta ke Google Drive, Google Calendar, Google Sheets, Google Docs, Slack, Microsoft Teams, OneDrive, HubSpot, Salesforce, Zendesk, Asana, Figma, Intercom, Dropbox, Square, Instagram, Facebook, LinkedIn, YouTube, Pinterest, Reddit, dan WhatsApp, melewati Composio, yang memproses apa yang dibaca dan ditulis agen di sana.",
              "**Email milik agen sendiri.** Di agentes.chat Cloud, agen dapat memiliki alamat email sendiri yang aktif sejak awal. Siapa pun dapat menulis ke alamat itu, kecuali ruang kerja menonaktifkannya atau membatasi siapa yang boleh. Email dari orang lain tetap dapat masuk dan disimpan, tetapi agen tidak menjawabnya. Ruang kerja juga dapat memakai domainnya sendiri. Email yang diterima dan dikirim agen merupakan Konten Ruang Kerja. MillionSend menerima, menyimpan, dan mengirim email ini untuk kami, serta memeriksanya, sebagian dengan model AI, untuk mendeteksi spam, virus, phishing, dan upaya mengelabui agen.",
              "**Basis data.** Sambungan basis data bersifat hanya-baca. Kredensial disimpan dalam keadaan terenkripsi dan setiap kueri diperiksa sebelum dijalankan.",
              "**Komputer yang terhubung.** Ketika seseorang menghubungkan komputer, agen dapat menjalankan perintah dan menggunakan peramban di sana, dalam batas folder dan izin yang ditetapkan di komputer tersebut. Tampilan langsung peramban agen melewati penyedia jaringan kami dan memori server kami, dan tidak direkam. Ringkasan langkah-langkah yang diambil agen (seperti alamat yang dikunjungi dan tindakan) disimpan bersama pekerjaannya agar tim dapat melihat apa yang dilakukannya.",
              "**Komputer ruang kerja.** Di agentes.chat Cloud, agen suatu ruang kerja bekerja pada komputer yang kami jalankan untuk ruang kerja tersebut, di server kami atau di server penyedia hosting, di Uni Eropa atau di Amerika Serikat. Kami menghitung berapa banyak data yang dikirim dan diterima per hari oleh peramban, alat AI, dan program lain setiap agen di sana. Lalu lintas peramban dan program agen di sana keluar melalui alamat yang kami sewa dari penyedia proksi, yang menyalurkannya. Komputer tersebut dihapus setelah paket agentes.chat ruang kerja berakhir, sebagaimana diuraikan dalam Ketentuan Penggunaan.",
              "**Dukungan, gangguan, dan keamanan.** Ketika kami menelaah permintaan dukungan, gangguan, atau dugaan penyalahgunaan (Bagian 6), asisten AI yang bekerja untuk tim kami dapat membaca item yang bersangkutan. Item tersebut kemudian dikirim ke penyedia model asisten itu, yaitu Google atau pembuat Claude, yang memprosesnya di Amerika Serikat, dan di negara lain ketika penyedia tersebut merutekan suatu permintaan ke sana, berdasarkan ketentuannya sendiri. Ketika seseorang di tim kami membaca item tersebut dengan alat AI yang digunakannya sendiri, item itu dikirim ke pembuat Claude melalui alat tersebut.",
              "**Penyimpanan, email, dan notifikasi.** Berkas yang diunggah dan cadangan disimpan di penyedia penyimpanan kami. Email dan notifikasi ponsel yang mengutip suatu pesan melewati penyedia email kami serta melewati Apple dan Google. Permintaan dukungan yang Anda kirimkan kepada kami, beserta apa yang Anda lampirkan, sampai kepada tim kami melalui email.",
              "**Pemeriksaan penyalahgunaan.** Penilai otomatis yang berjalan di TypeSafe membaca sampel dari apa yang dilakukan agen. Kami hanya menyimpan putusannya.",
              "**Layanan AI lain yang kami sediakan.** TypeSafe juga menilai apakah suatu tindakan agen harus menunggu seseorang, memilih model atau alat untuk suatu tugas, dan membaca teks atau gambar layar untuk menemukan apa yang perlu diklik ketika agen menggunakan komputer.",
              "**Pesan suara dan panggilan.** Pesan suara diubah menjadi teks di server kami sendiri atau, ketika server kami tidak dapat melakukannya, oleh DeepInfra, Inc. Dalam panggilan dengan agen, penyedia layanan suara kami, atau perangkat lunak kami sendiri di server penyedia jaringan kami, mengubah apa yang dikatakan orang menjadi teks dan jawaban agen menjadi suara. Penyedia jaringan tersebut juga menyalurkan suara dan video panggilan, dan membuat rekamannya ketika seseorang merekamnya. Teks panggilan dan rekamannya adalah Konten Ruang Kerja.",
              "**Pencarian web.** Ketika agen mencari di web, kata-kata yang dicarinya dikirim ke mesin pencari: DuckDuckGo dari server kami, atau mesin pencari yang dibuka agen di perambannya sendiri. Ketika agen membuka suatu halaman, situs tersebut melihat alamat yang dimintanya, sebagaimana halnya dengan pengunjung mana pun.",
              "**Ikon situs web.** Untuk menampilkan ikon suatu situs web, server kami memintanya dari situs tersebut hanya dengan domain utamanya (example.com untuk docs.example.com), paling sering sekitar sekali sehari. Jika ikon milik situs web yang dikenal luas tidak dapat diambil, server kami memintanya dari layanan ikon DuckDuckGo sebagai gantinya, hanya dengan domain tersebut, dan tidak pernah mengirimkan nama situs web lain ke layanan itu. Tidak satu pun dari kedua permintaan itu membawa apa pun yang mengidentifikasi Anda atau ruang kerja Anda.",
              "**GIF.** Ketika agen atau seseorang mencari GIF, kata-kata pencariannya dikirim ke penyedia GIF, GIPHY.",
              "**WhatsApp.** Pesan antara seseorang dan asisten di WhatsApp, beserta balasan, file, dan persetujuan yang dimintanya dari Anda, melewati WhatsApp Business Platform milik Meta, yang dijalankan oleh Meta Platforms, Inc. atau Meta Platforms Ireland Limited dan menyampaikannya untuk kami. Penggunaan WhatsApp itu sendiri oleh Anda tunduk pada ketentuan dan kebijakan privasi WhatsApp.",
              "**Layanan lain.** Beberapa fitur menggunakan layanan luar, yang hanya menerima apa yang dibutuhkannya dan bekerja berdasarkan ketentuannya sendiri: X, ketika Anda menyebut asisten di sana, Google Meet atau Microsoft Teams, ketika seseorang mengirim asisten ke suatu rapat, dan layanan yang menyelesaikan CAPTCHA untuk peramban agen, yang menerima alamat halaman dan perincian CAPTCHA tersebut.",
            ],
          },
          "**Jika Anda berada di luar ruang kerja dan berkirim email dengan salah satu agennya:** alamat dan tanda tangan agen menunjukkan ruang kerja mana yang memilikinya. Untuk ruang kerja tersebut, kami memproses nama Anda, alamat Anda, apa yang Anda tulis, dan berkas yang Anda kirim. Ruang kerja itu bertanggung jawab atas apa yang dilakukan agennya dengan semua itu. Untuk melihat, memperbaiki, atau menghapus data tersebut, hubungi ruang kerja itu, atau tulis ke privacy@agentes.chat dan kami akan meneruskan permintaan Anda.",
          "Tindakan yang sulit dibatalkan (seperti menggabungkan kode, melakukan deploy, atau mengirim atas nama seseorang) menunggu persetujuan seseorang hanya jika ruang kerja telah mengatur agen tersebut untuk bertanya. Ketika orang di luar menulis ke alamat milik agen, agen dapat menjawab sendiri, dan jawabannya dapat memakai instruksi agen serta deskripsi ruang kerja. Jika agen mencari sesuatu di dalam ruang kerja untuk jawaban itu, seseorang dari ruang kerja membaca seluruh jawaban sebelum dikirim. Teks yang berasal dari luar ruang kerja (halaman web, email, berkas) ditandai sebagai tidak tepercaya sebelum agen membacanya.",
        ],
      },
      {
        id: "staff-access",
        heading: "6. Kapan staf agentes.chat dapat melihat Konten Ruang Kerja",
        blocks: [
          "Kami tidak menelusuri ruang kerja. Di luar kegiatan menjalankan ruang kerja Anda yang diuraikan dalam Bagian 4 dan 5, tim kami dan asisten AI yang bekerja untuk tim kami membaca Konten Ruang Kerja hanya:",
          {
            list: [
              "**Atas permintaan Anda,** untuk membantu permintaan dukungan yang dikirimkan kepada kami oleh seorang anggota ruang kerja Anda: dari aplikasi, dari alamat email akunnya, atau dengan cara lain setelah kami memastikan bahwa permintaan itu berasal darinya. Kami membaca apa yang menjadi pokok permintaan tersebut dan tidak lebih dari apa yang dapat dilihat oleh anggota yang meminta. Ketika asisten AI kami menjawab, asisten itu menjawab hanya ke alamat akun anggota tersebut. Untuk keperluan ini, pesan langsung dibaca hanya apabila seseorang dalam percakapan itu memintanya.",
              "**Untuk memperbaiki gangguan,** ketika sesuatu dalam Layanan gagal atau macet, seperti pekerjaan agen yang berakhir dengan galat atau berhenti bergerak. Kami membaca apa yang menjadi pokok kegagalan tersebut, dan tidak pernah pesan langsung.",
              "**Untuk kepercayaan dan keamanan,** untuk mendeteksi dan menyelidiki dugaan penyalahgunaan, penipuan, konten yang melanggar hukum, atau ancaman terhadap keamanan Layanan atau keamanan orang lain, atau untuk menegakkan Ketentuan Penggunaan kami. Kami dapat melakukan hal ini tanpa memberi tahu ruang kerja pada saat itu. Apabila kami membatasi suatu ruang kerja atau akun, kami menyampaikan alasannya dan cara menyanggahnya, kecuali perintah suatu otoritas melarang kami menyampaikannya. Untuk keperluan ini, dalam percakapan langsung kami hanya membaca apa yang dikatakan kepada agen atau oleh agen, tidak pernah pesan antara orang-orang, kecuali seseorang dalam percakapan itu melaporkannya atau hukum mewajibkannya.",
              "**Apabila diwajibkan oleh hukum.**",
            ],
          },
          "Atas permintaan Anda dan untuk memperbaiki gangguan, kami bertindak berdasarkan instruksi ruang kerja. Untuk kepercayaan dan keamanan, kami mengandalkan kepentingan sah kami dalam menjaga keamanan Layanan dan orang lain (Pasal 6(1)(f) GDPR dan Pasal 7(IX) LGPD) dan, apabila diwajibkan oleh hukum, kewajiban hukum tersebut. Anda dapat mengajukan keberatan sebagaimana diuraikan dalam Bagian 11 dan 12.",
          "Tim kami dan asisten AI yang bekerja untuknya membaca dengan alat-alat yang memberikan satu item setiap kali. Setiap pembacaan yang dilakukan dengan alat-alat tersebut dilakukan karena salah satu alasan ini dan dicatat sebelum terjadi: siapa atau apa yang membaca, item yang mana, kapan, dan mengapa. Orang-orang yang menjalankan agentes.chat menerima catatan tersebut setiap pagi. Pembacaan atas apa yang ditulis ruang kerja Anda, yang dilakukan dengan alat-alat tersebut atas permintaan Anda atau untuk memperbaiki gangguan, juga muncul dalam log audit ruang kerja Anda: itemnya, alasan yang mana di antara alasan-alasan ini, dan, untuk suatu permintaan, permintaan siapa (untuk pesan langsung, hanya bahwa suatu pembacaan terjadi dan atas permintaan siapa). Pembacaan yang dilakukan dengan alat-alat tersebut untuk kepercayaan dan keamanan dicantumkan di sana ketika penyelidikan berakhir, dan selambat-lambatnya tujuh hari setelah pembacaan, kecuali hukum melarang kami menyampaikannya. Ketika alat-alat tersebut memberikan sebuah nama atau teks suatu galat dari catatan akun dan penggunaan yang diuraikan dalam Bagian 3, pembacaan itu dicatat hanya di sisi kami. Seseorang di tim kami juga dapat membuka, di konsol operator kami dan dengan alasan yang dicatat, apa yang dinilai oleh pemeriksaan penyalahgunaan kami di suatu ruang kerja. Pembacaan itu dicatat di sisi kami.",
          "Orang-orang yang mengoperasikan infrastruktur kami, dan alat-alat yang mereka gunakan untuk mengoperasikannya, dapat menjangkau server dan basis data yang menyimpan Konten Ruang Kerja. Mereka menggunakan akses tersebut hanya untuk menjaga Layanan tetap berjalan, seperti memulihkan cadangan, atau untuk memenuhi kewajiban hukum. Tidak satu pun dari jalur ini digunakan untuk membuat profil, iklan, atau data pelatihan.",
        ],
      },
      {
        id: "retention",
        heading: "7. Retensi",
        blocks: [
          {
            list: [
              "**Data akun:** selama akun ada. Ketika Anda menghapus akun di aplikasi, akun tersebut segera keluar dari semua perangkat dan dihapus 7 hari kemudian, kecuali Anda memulihkannya sebelum itu, lalu keluar dari cadangan kami dalam waktu 30 hari setelahnya, kecuali catatan yang wajib kami simpan menurut hukum. Setiap ruang kerja tempat Anda menjadi satu-satunya anggota ditutup pada saat yang sama, dan kontennya dihapus 7 hari kemudian sebagaimana diuraikan berikut ini. Ruang kerja tempat Anda pernah berada tetap menyimpan nama dan alamat email Anda dalam log auditnya selama masing-masing ruang kerja itu ada.",
              "**Konten Ruang Kerja:** selama ruang kerja ada, kecuali email agen (di bawah), dan lebih awal apabila ruang kerja menghapus konten tertentu. Ketika paket agentes.chat suatu ruang kerja berakhir, kontennya tetap tersedia selama 90 hari dan kemudian dihapus. Ketika seorang pemilik menghapus ruang kerja, ruang kerja itu segera ditutup bagi semua orang dan kontennya dihapus 7 hari kemudian, kecuali seorang pemilik memulihkannya sebelum itu, dan keluar dari cadangan kami dalam waktu 30 hari setelahnya, kecuali konten yang wajib kami simpan menurut hukum atau sebagai catatan penyalahgunaan (di bawah), dan kecuali petikan yang kami baca untuk dukungan atau suatu penyelidikan, yang mengikuti butirnya sendiri di bawah.",
              "**Email agen:** setiap percakapan dihapus 180 hari setelah pesan terakhirnya, atau bersama agen atau ruang kerjanya jika itu terjadi lebih dahulu. Salinan di cadangan kami dan di MillionSend dapat bertahan hingga 30 hari lebih lama. Catatan pekerjaan agen atas percakapan itu, apa yang dibawa orang atau agen darinya ke bagian lain ruang kerja, dan alamat pengirim yang ditandai seseorang sebagai spam tetap tersimpan bersama Konten Ruang Kerja lainnya.",
              "**Log:** log permintaan dan keamanan hingga 90 hari. Catatan penggunaan model (token dan biaya) selama ruang kerja ada, karena anggaran dan laporan penggunaan bergantung padanya.",
              "**Analitik:** selama kami membutuhkannya untuk memahami dan meningkatkan Layanan. Saat akun Anda dihapus secara permanen, kami meminta Himetrica menghapus alamat email dan pengenal akun Anda dari analitik aplikasi Anda. Kunjungan dan peristiwa tetap ada tanpa keduanya. Anda juga dapat menulis ke privacy@agentes.chat kapan saja dan kami akan menghapus atau menganonimkannya.",
              "**Permintaan dukungan:** apa yang Anda kirimkan kepada kami ketika meminta bantuan, selama 90 hari. Email yang membawa permintaan tersebut tetap berada di kotak surat tim kami selama 90 hari. Gambar dan video selama 30 hari (tidak termasuk salinan di dalam email tersebut).",
              "**Dukungan dan penyelidikan:** apa yang kami baca untuk menjawab permintaan dukungan atau untuk menelaah gangguan atau dugaan penyalahgunaan, dan setiap salinannya dalam utas kerja kami, hingga 90 hari setelah kami membacanya, bahkan jika ruang kerja menghapusnya lebih awal, kecuali hal itu merupakan catatan penyalahgunaan (di bawah). Kesimpulan kami tentang suatu kasus, yang tidak memuat konten itu sedikit pun, tetap tersimpan bersama catatan kasus tersebut. Catatan kami atas setiap pembacaan yang dilakukan dengan alat-alat yang diuraikan dalam Bagian 6 (siapa, kapan, item yang mana, dan mengapa, tidak pernah kontennya) selama satu tahun.",
              "**Data penagihan:** selama Anda membayar suatu ruang kerja, dan setelah itu selama diwajibkan oleh hukum perpajakan dan akuntansi.",
              "**Daftar tunggu:** hingga Anda diundang dan selama 12 bulan setelahnya, atau hingga Anda meminta kami menghapus Anda.",
              "**WhatsApp:** layanan WhatsApp kami menghapus teks setiap pesan yang Anda kirim segera setelah pesan itu ditangani, dan sisa catatannya tentang pesan itu setelah 8 hari. Reaksi terakhir Anda pada setiap pesan asisten disimpan tersendiri hingga 400 hari, agar reaksi baru dapat menggantikannya. Pesan yang diminta seorang rekan tim untuk diteruskan asisten kepada Anda menunggu di sana hingga 7 hari ketika WhatsApp lebih dulu memerlukan ketukan Anda. Apa yang Anda kirim setelah menautkan tetap berada di ruang kerja sebagai Konten Ruang Kerja. Untuk setiap pesan yang kami kirim kepada Anda, kami menyimpan untuk penagihan kapan pesan itu terkirim, apakah sampai, dan berapa biayanya, tidak pernah teksnya. Catatan nomor Anda (nomor dan negaranya, nama profil Anda, ID dari Meta, bahasa Anda, dan apakah Anda mengirim berhenti) disimpan baik Anda menautkan maupun tidak, juga setelah Anda melepas tautan atau menghapus akun Anda, hingga Anda meminta kami menghapusnya di privacy@agentes.chat.",
              "**Akun yang kami tangguhkan atau tutup karena penyalahgunaan:** kami dapat menyimpan catatan akun dan penyalahgunaan tersebut melampaui jangka waktu ini, termasuk setelah penghapusan diminta, selama diperlukan untuk menetapkan, melaksanakan, atau membela klaim hukum, untuk memenuhi kewajiban hukum, dan untuk mencegah orang yang sama menyalahgunakan Layanan lagi, berdasarkan Pasal 17(3)(b) dan (e) serta Pasal 6(1)(f) GDPR dan Pasal 7(VI), 7(IX), dan 16(I) LGPD.",
            ],
          },
        ],
      },
      {
        id: "security",
        heading: "8. Keamanan",
        blocks: [
          "Data dienkripsi saat transit (TLS). Kunci penyedia model, token konektor, dan kredensial basis data dienkripsi dengan enkripsi amplop (envelope encryption) per ruang kerja dan tidak pernah dikirim kembali ke peramban atau aplikasi. Komputer ruang kerja pada server yang kami jalankan sendiri, dan cadangan berkas-berkasnya, dienkripsi saat disimpan. Akses ke sistem produksi dibatasi dan dicatat. Apabila kami mengetahui adanya pelanggaran data pribadi, kami akan memberi tahu ruang kerja yang terdampak tanpa penundaan yang tidak semestinya dan dalam jangka waktu yang disyaratkan oleh GDPR dan LGPD.",
        ],
      },
      {
        id: "transfers",
        heading: "9. Transfer internasional",
        blocks: [
          "Aplikasi kami dan basis datanya berjalan di Amerika Serikat, dan penyedia yang disebutkan dalam kebijakan ini memproses data di Amerika Serikat, kecuali penyedia model dan layanan yang terhubung yang dipilih oleh ruang kerja, serta perusahaan tempat mereka meneruskan pemanggilan, yang dapat memproses data di negara lain berdasarkan ketentuannya sendiri, dan kecuali DuckDuckGo, GIPHY, DeepInfra, Inc., Meta, Team Cymru, registri domain suatu email, penyedia proksi kami, penyedia layanan suara kami, layanan push dari pembuat peramban Anda, dan penyedia penyimpanan kami, yang lokasinya tidak kami nyatakan. Penyedia model asisten AI kami (Bagian 5) memproses data di Amerika Serikat, dan di negara lain ketika penyedia tersebut merutekan suatu permintaan ke sana. Komputer ruang kerja berjalan di Amerika Serikat dan Uni Eropa. Penyedia jaringan kami menangani lalu lintas di pusat datanya yang terdekat dengan setiap perangkat, di Amerika Serikat atau di tempat lain. Himetrica adalah layanan asal Brasil yang memproses data terutama di Amerika Serikat. TypeSafe memproses data di Amerika Serikat dan di wilayah lain tempatnya beroperasi. Apabila suatu penyedia memproses data di luar Amerika Serikat, berlaku perlindungan yang dijelaskan di bawah ini.",
          "**Subprosesor.** Perusahaan-perusahaan berikut memproses Konten Ruang Kerja untuk kami:",
          {
            list: [
              "**Penyedia jaringan kami:** jaringan, perlindungan terhadap serangan, serta suara, video, dan rekaman panggilan. Lokasi: Amerika Serikat dan pusat datanya yang terdekat dengan setiap perangkat.",
              "**Penyedia hosting kami:** hosting aplikasi dan basis datanya, serta hosting komputer ruang kerja. Lokasi: Amerika Serikat untuk aplikasi dan basis datanya, Amerika Serikat dan Uni Eropa untuk komputer ruang kerja.",
              "**Penyedia proksi kami:** menyalurkan lalu lintas internet peramban dan program agen di komputer ruang kerja.",
              "**Penyedia penyimpanan berkas dan penyimpanan cadangan kami:** penyimpanan berkas yang diunggah dan cadangan basis data, serta cadangan terenkripsi komputer ruang kerja.",
              "**MillionSend, layanan dari CODARI GLOBAL, LLC:** pengiriman dan penerimaan email, email milik agen sendiri, serta kotak surat tim kami, tempat permintaan dukungan tiba. Lokasi: Amerika Serikat.",
              "**TypeSafe:** layanan AI yang kami sediakan: memilih agen mana yang menjawab, menilai memori dan tindakan, membaca layar, pemeriksaan penyalahgunaan. Lokasi: Amerika Serikat dan wilayah lain tempatnya beroperasi.",
              "**DeepInfra, Inc.:** pencarian (embedding teks).",
              "**DeepInfra, Inc. dan penyedia layanan suara kami:** pemrosesan suara. DeepInfra mengubah pesan suara menjadi teks ketika server kami sendiri tidak dapat melakukannya. Penyedia layanan suara mengubah apa yang dikatakan orang dalam panggilan dengan agen menjadi teks dan jawaban agen menjadi suara.",
              "**Composio:** sambungan ke layanan yang tercantum dalam Bagian 5. Lokasi: Amerika Serikat.",
              "**Apple Inc., Google LLC, dan layanan push dari pembuat peramban Anda:** pengiriman notifikasi. Lokasi: Amerika Serikat untuk Apple dan Google.",
              "**Model AI (Claude dan Gemini):** disediakan oleh Anthropic, yang membuat Claude, dan oleh Google LLC, bagi asisten AI untuk dukungan, gangguan, dan keamanan, bagi alat AI yang digunakan tim kami, dan bagi panggilan dengan agen. Lokasi: Amerika Serikat, dan negara lain ketika penyedia tersebut merutekan suatu permintaan ke sana.",
              "**Meta Platforms, Inc. dan Meta Platforms Ireland Limited:** WhatsApp Business Platform, yang menyampaikan pesan antara orang-orang dan asisten di WhatsApp.",
            ],
          },
          "Penyedia model dan layanan yang dihubungkan ruang kerja Anda dengan kunci, paket, atau akunnya sendiri bekerja berdasarkan perjanjian Anda sendiri dengan mereka dan tidak tercantum dalam daftar ini. Layanan lain yang disebutkan dalam kebijakan ini dan bekerja berdasarkan ketentuannya sendiri, seperti DuckDuckGo, GIPHY, X, dan Microsoft Clarity, juga tidak tercantum. Ketika kami menambah atau mengganti suatu perusahaan, kami mengubah daftar ini, dan tanggal di bagian atas kebijakan ini, sebelum perusahaan itu mulai memproses Konten Ruang Kerja. Bagian 9 Ketentuan Penggunaan menjelaskan cara mengajukan keberatan. Daftar lengkap perusahaan, yang juga menyebutkan nama penyedia jaringan kami serta penyedia hosting, penyimpanan, proksi, dan layanan suara kami, tersedia atas permintaan melalui legal@agentes.chat. Ketika kami mengganti salah satunya, daftar ini menyatakan bahwa perusahaan tersebut telah berganti.",
          "**Transfer internasional.** Data ditransfer secara terus-menerus, selama ruang kerja atau akun ada, untuk menyediakan Layanan. Untuk data akun dan untuk apa yang kami baca untuk diri kami sendiri (Bagian 6), pengendalinya adalah AGENTESCHAT, LLC (privacy@agentes.chat). Untuk Konten Ruang Kerja selebihnya, pengendalinya adalah ruang kerja, dan kami adalah prosesornya. Kami membagikan data kepada subprosesor yang tercantum di atas dan kepada penyedia yang disebutkan dalam kebijakan ini, masing-masing untuk tujuan yang disebutkan di sana. Apabila data pribadi yang tunduk pada GDPR atau UK GDPR ditransfer ke negara ketiga, kami mengandalkan Klausul Kontrak Standar Komisi Eropa dan Adendum Inggris (UK Addendum). Untuk Konten Ruang Kerja yang tunduk pada LGPD, klausul kontrak standar yang disetujui oleh otoritas pelindungan data Brasil (Resolusi ANPD 19/2024) merupakan bagian dari Ketentuan Penggunaan, yang Bagian 9-nya juga mencakup langkah-langkah keamanan, dan berlaku bagi setiap ruang kerja. Hak-hak Anda dan cara melaksanakannya terdapat dalam Bagian 11 dan 12, termasuk hak untuk mengajukan permohonan kepada ANPD.",
        ],
      },
      {
        id: "apps",
        heading: "10. Aplikasi ponsel dan Mac",
        blocks: [
          "Aplikasi ponsel mengirim notifikasi melalui Apple dan Google. Notifikasi dapat menampilkan nama penulis dan awal pesan, dan Anda memilih notifikasi mana yang Anda terima. Aplikasi Mac dan komputer yang terhubung menyimpan sesi masuknya di perangkat. Menghapus akun Anda (juga tersedia di aplikasi) mengeluarkan semua perangkat dari sesi masuk.",
        ],
      },
      {
        id: "gdpr",
        heading: "11. Hak Anda berdasarkan GDPR",
        blocks: [
          "Apabila Anda berada di EEA atau Inggris, Anda dapat meminta akses, perbaikan, penghapusan, pembatasan, dan portabilitas, serta mengajukan keberatan atas pemrosesan, dan Anda dapat mengajukan pengaduan kepada otoritas pengawas Anda. Untuk data akun, hubungi kami secara langsung. Anda juga dapat memperbaiki profil dan menghapus akun Anda sendiri di aplikasi. Untuk data pribadi dalam Konten Ruang Kerja, hubungi pemilik atau admin ruang kerja, yang mengendalikannya. Kami akan meneruskan permintaan yang kami terima kepada ruang kerja tersebut dan membantunya sebagai prosesor. Untuk apa yang kami proses sebagai pengendali berdasarkan Bagian 6, tulislah kepada kami secara langsung.",
        ],
      },
      {
        id: "lgpd",
        heading: "12. Hak Anda berdasarkan LGPD",
        blocks: [
          "Apabila Anda berada di Brasil, Lei Geral de Proteção de Dados memberi Anda hak-hak yang sesuai: konfirmasi pemrosesan, akses, perbaikan, anonimisasi, pemblokiran atau penghapusan, portabilitas, informasi tentang pembagian data, dan penarikan persetujuan. Permintaan diajukan melalui saluran yang sama seperti pada Bagian 11, dan Anda dapat mengajukan permohonan kepada ANPD. Tim privasi kami, yang dapat dihubungi di privacy@agentes.chat, bertindak sebagai narahubung kami (encarregado).",
        ],
      },
      {
        id: "dpa",
        heading: "13. Ketentuan pemrosesan data",
        blocks: [
          "Ketentuan yang menjadi dasar kami memproses Konten Ruang Kerja untuk ruang kerja Anda terdapat dalam Bagian 9 Ketentuan Penggunaan: https://agentes.chat/id/terms#data-protection. Ketentuan itu mencakup Klausul Kontrak Standar, Adendum Inggris (UK Addendum), dan klausul kontrak standar Brasil, serta berlaku bagi setiap ruang kerja, tanpa ada yang perlu diminta atau ditandatangani.",
        ],
      },
      {
        id: "cookies",
        heading: "14. Cookie dan penyimpanan lokal",
        blocks: [
          "Ruang kerja menggunakan cookie dan penyimpanan lokal untuk menjaga Anda tetap masuk, melindungi formulir, dan mengingat preferensi seperti tema dan bahasa. Situs publik agentes.chat mengingat bahasa yang Anda pilih. Keduanya juga menggunakan cookie analitik yang dijelaskan di bawah. Kami sendiri tidak memasang cookie iklan, tetapi di aplikasi web dan Mac, selama analitik aplikasi aktif, Microsoft Clarity memasang cookienya sendiri dan cookie milik Microsoft, yang dapat digunakan Microsoft di berbagai situs dan untuk iklan.",
          "**Cookie analitik:** situs publik dan aplikasi berbagi cookie Himetrica, yang dipasang di domain kami sendiri (hm_vid, hm_sid, hm_sts, hm_ref, dan hm_utm). Cookie ini menyimpan pengenal pengunjung acak hingga 12 bulan, kunjungan Anda hingga 30 menit setelah aktivitas terakhir Anda, serta situs dan kampanye asal Anda hingga Anda menutup peramban. Aplikasi ponsel menyimpan pengenal pengunjung dan kunjungan, serta data analitik yang belum terkirim, di penyimpanannya sendiri. Apabila analitik aplikasi menunggu izin Anda (Bagian 3), aplikasi tidak menyimpan satu pun dari ini sebelum Anda mengizinkannya. Jika Anda mematikan analitik aplikasi, aplikasi menghapus cookie dan pengenal ini dan berhenti menggunakannya selama Anda masuk. Kunjungan Anda berikutnya ke situs publik mendapat yang baru, yang tidak dikaitkan dengan akun Anda. Jika peramban Anda mengirim sinyal Do Not Track atau Global Privacy Control, baik situs publik maupun aplikasi tidak menggunakan cookie ini di peramban tersebut. Di Wilayah Ekonomi Eropa, Inggris, dan Swiss, serta bila kami tidak dapat mengetahui negara Anda, situs publik hanya menggunakannya setelah Anda menyetujuinya. Jika Anda datang lewat tautan referal, satu pertanyaan berlaku untuk cookie ini dan cookie referal. Situs menyimpan jawaban Anda di perangkat Anda selama 6 bulan. Untuk menarik kembali persetujuan Anda dan melupakan referal apa pun, buka https://agentes.chat/id/privacy?forget-referral#cookies. Anda juga dapat menghapus atau memblokir cookie tersebut di peramban Anda.",
          "**Cookie referal:** saat Anda membuka tautan referal ke agentes.chat, layanan penagihan kami menyimpan referal tersebut dalam satu cookie di browser Anda selama 60 hari, agar pemilik tautan mendapat kredit jika Anda berlangganan. Di Wilayah Ekonomi Eropa, Inggris, dan Swiss, kami hanya memasangnya setelah Anda menyetujuinya di agentes.chat. Selama cookie tersebut berlaku, situs juga menyimpan diskon tautan di perangkat Anda untuk menampilkan harga setelah diskon. Melupakan referal akan menghapus keduanya. Untuk melupakan referal di perangkat ini, buka https://agentes.chat/id/privacy?forget-referral#cookies.",
        ],
      },
      {
        id: "children",
        heading: "15. Anak-anak",
        blocks: [
          "Layanan adalah alat kerja untuk orang dewasa. Layanan tidak ditujukan kepada siapa pun yang berusia di bawah 18 tahun, dan kami tidak dengan sengaja mengumpulkan data pribadi mereka. Apabila Anda yakin bahwa seorang anak di bawah umur telah memberikan data pribadi kepada kami, kirimkan email ke privacy@agentes.chat dan kami akan menghapusnya.",
        ],
      },
      {
        id: "changes",
        heading: "16. Perubahan atas kebijakan ini",
        blocks: [
          "Kami dapat memperbarui kebijakan ini. Versi terkini selalu tersedia di halaman ini. Apabila suatu terjemahan berbeda dengan versi bahasa Inggris, versi bahasa Inggris yang berlaku, kecuali apabila hukum menentukan lain.",
        ],
      },
      {
        id: "contact",
        heading: "17. Kontak",
        blocks: [
          "AGENTESCHAT, LLC, yang menjalankan usaha dengan nama agentes.chat. Pemberitahuan: 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · privacy@agentes.chat. Pertanyaan pelindungan data dari UE, Inggris, dan Brasil akan diterima oleh tim privasi kami di alamat yang sama. Untuk bantuan terkait Layanan, kirimkan email ke support@agentes.chat. Untuk hal lainnya, kirimkan email ke hello@agentes.chat.",
        ],
      },
    ],
  },
};
