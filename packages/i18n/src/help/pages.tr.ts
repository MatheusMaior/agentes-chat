import type { HelpSlug } from "./index";
import { packageGuide } from "./package-guide";
import type { HelpDocument } from "./types";

/** The help pages in tr: a page not here shows in English. */
export const helpTr: Partial<Record<HelpSlug, HelpDocument>> = {
  "run-on-your-computer": {
    title: "agentes.chat'i kendi bilgisayarınızda çalıştırın",
    summary:
      "agentes.chat uygulaması, agentes.chat'in kendisini de bir Mac, PC ya da Linux bilgisayarda, sizin ya da küçük bir ekip için çalıştırabilir.",
    sections: [
      {
        id: "download",
        heading: "Uygulamayı indirin",
        blocks: [
          "Mac, PC veya Linux bilgisayarınız için [agentes.chat uygulamasını indirin](/download) ve açın. **Kendi sunucunuzda** seçeneğini seçin, **Kendi sunucumla devam et**'e ve ardından **agentes.chat'i bu bilgisayar üzerinde çalıştır**'a basın.",
        ],
      },
      {
        id: "how",
        heading: "Nasıl çalışır",
        blocks: [
          "Uygulamanın içinde, kendi yerleşik veritabanıyla çalışır ve her şeyi bu bilgisayardaki tek bir klasörde, ana klasörünüzdeki `.agentes` içinde tutar. Başka hiçbir şey kurmanız gerekmez: Docker yok, kurulacak bir veritabanı yok.",
          "Uygulamayla birlikte başlar ve uygulamadan çıktığınızda durur. Çıkmadan önce uygulama sorar, çünkü uygulama yeniden açılana kadar kimse agentes.chat'i kullanamaz. Uygulamadan çıkmadan bir süre durdurmak için saatin yanındaki agentes.chat simgesine tıklayın ve kartının **⋯** menüsünden **Durdur**'u seçin.",
        ],
      },
      {
        id: "who",
        heading: "Kimin için",
        blocks: [
          "Siz ya da küçük bir ekip. Açık kalan bir Mac mini, yedek bir PC ya da dizüstü bilgisayar iyi bir yuva olur: onu [Açık tutun](#keep-on) bölümündeki gibi ayarlayın. Bir Mac'te ya da PC'de agentes.chat'i Docker olmadan çalıştırmanın yolu uygulamadır.",
          "Daha büyük bir ekip için [Hangi kurulumu seçmeli](/help/install-on-a-server#choose) sayfasına bakın. Verilerinizi sonra bir sunucuya taşıyabilirsiniz.",
        ],
      },
      {
        id: "keep-on",
        heading: "Açık tutun",
        blocks: [
          "Başkalarının da kullandığı bir bilgisayarda bunu bir kez ayarlayın. **Ayarlar › Bu bilgisayar › Genel bakış** içindeki **Her zaman hazır**, hâlâ eksik olanı, her birini düzelten tek düğmeyle birlikte gösterir:",
          {
            list: [
              "**Oturum açılınca başlat** kurulumdan sonra kendiliğinden açılır.",
              "Mac'te **Sistem Ayarları\u00a0›\u00a0Kullanıcılar ve Gruplar** içinde **Otomatik oturum açma** seçeneğini açın, böylece uygulama yeniden başlatmadan sonra açılır. FileVault otomatik oturum açmayı kapatır.",
              "Mac'te **Sistem Ayarları\u00a0›\u00a0Enerji** içinde **Elektrik kesintisinden sonra otomatik olarak başlat** seçeneğini açın.",
              "Sunucu çalışırken ve **Telefonunuzdan ve ekip arkadaşlarınızdan erişin** açıkken Mac uyku moduna geçmez. Windows ve Linux'ta uykuyu sistemin güç ayarlarından kapatın.",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Ajanlarınız da burada çalışır",
        blocks: [
          "Ajanlarınız da bu bilgisayarda, kendi klasörlerinde, bir tarayıcıyla ve burada kuruluysa Claude Code ya da Codex ile çalışır.",
          "Buradaki ajanlar sizin adınıza çalışır. **Komutlar** varsayılan olarak açıktır. Açıkken bu bilgisayarı kullanan her çalışma alanının ajanları, sunucunun verileri dahil, bu bilgisayardaki her şeye ulaşabilir. Onları **Ayarlar › Bu bilgisayar › Klasörler ve araçlar** içinde kapatabilirsiniz. [Ajanlar nelere ulaşabilir](/help/computers#reach) bölümüne bakın.",
        ],
      },
      {
        id: "another-workspace",
        heading: "Başka bir çalışma alanına da açın",
        blocks: [
          "Burada çalıştırdığınız sunucunun çalışma alanları bu bilgisayarı kendiliğinden kullanır. Başka bir yerdeki bir çalışma alanının da, örneğin agentes.chat Cloud'daki birinin, kullanmasını istiyorsanız **Ayarlar › Bu bilgisayar › Genel bakış** içindeki **Bu bilgisayarı kimler kullanıyor** bölümünün en altında bulunan **Çalışma alanı ekle** düğmesine ya da **Ayarlar › Bu bilgisayar › Uygulama ayarları** içindeki **Sunucu ekle** düğmesine basın. O çalışma alanında oturum açın ve uygulama sorduğunda **İzin ver** düğmesine basın.",
          "Her çalışma alanının burada kendi ajanları ve klasörleri olur. **Komutlar** onun için de varsayılan olarak açıktır. Onları uygulamanın sorusunda **İzin ver**'e basmadan önce ya da daha sonra **Ayarlar › Bu bilgisayar › Klasörler ve araçlar** içinde kapatın. Orada her çalışma alanının kendi anahtarı vardır ve uygulama birini yeniden açmadan önce sorar.",
        ],
      },
      {
        id: "reach",
        heading: "Telefonunuzdan ve ekibinizden erişim",
        blocks: [
          "**Telefonunuzdan ve ekip arkadaşlarınızdan erişin**, agentes.chat'i cihazlarınız için özel bir ağ olan Tailscale'e koyar: telefonunuz ve davet ettiğiniz kişiler bu ağa katılır, başka hiç kimse agentes.chat'e ulaşamaz. Tailscale ücretsizdir: https://tailscale.com/download. Bu seçenek kapalıyken agentes.chat yalnızca bu bilgisayarda çalışır.",
          "Bu bilgisayar Tailscale'in 443 portunda zaten başka bir şey paylaşıyorsa agentes.chat 8443 portunu kullanır ve adresi `:8443` ile biter.",
        ],
      },
      {
        id: "password",
        heading: "Diğer cihazlardan giriş",
        blocks: [
          "Sahibin başta bir şifresi yoktur: uygulama bu bilgisayarda sizin yerinize oturum açar. Başka bir bilgisayardaki tarayıcıdan giriş yapmak için **Ayarlar\u00a0›\u00a0Hesabınız** bölümünden bir şifre ekleyin. Eklemediğiniz sürece **Ayarlar › Bu bilgisayar › Bu bilgisayar üzerindeki sunucu** bunu hatırlatır ve **Parola ekle** o sayfayı açar. Telefon uygulaması, **Ayarlar › Bu bilgisayar › Bu bilgisayar üzerindeki sunucu** içindeki **Telefonunuzda** altında bulunan QR kodunu tarayarak bağlanır. Bunun için **Telefonunuzdan ve ekip arkadaşlarınızdan erişin** açık olmalıdır.",
          "Sahip, **Ayarlar\u00a0›\u00a0Hesabınız** bölümünden hesabını sildiğinde hesap 7 gün sonra tamamen silinir ve yalnızca onun bulunduğu çalışma alanları da onunla gider. O zamana kadar oturum açıp **Hesabı geri yükle** düğmesine basarak hesabı geri getirebilirsiniz. Hesap silindikten sonra hiç hesap kalmadıysa uygulama yeni bir sahip oluşturmak için karşılama penceresini açar. Başkalarının hâlâ hesabı varsa her biri kendi e-postasıyla giriş yapar.",
        ],
      },
      {
        id: "updates",
        heading: "Güncellemeler",
        blocks: [
          "Uygulama güncellemeleri kendisi arar. **Ayarlar › Bu bilgisayar › Uygulama ayarları** içinde **Güncellemeleri gece kendiliğinden yükle** açıksa, uygulama açık olduğu sürece onları 3:00 ile 5:00 arasında yükler. Sunucu burada çalışıyorsa bu baştan açıktır. Değilse **Güncelle ve yeniden aç** düğmesine basın. Sunucu ve tüm ajanlar onunla birlikte yeniden başlar. Önce veritabanı kopyalanır ve yeni sürüm 3 dakika içinde yanıt vermezse uygulama kendiliğinden önceki sürüme ve onun verilerine geri döner.",
        ],
      },
      {
        id: "backups",
        heading: "Yedekler",
        blocks: [
          "**Ayarlar › Bu bilgisayar › Bu bilgisayar üzerindeki sunucu** içindeki **Yedekler** bölümünde **Her gece yedekle** açıksa (uygulama 0.8.1 ve sonrası), uygulama her gece saat 3:00'te veritabanını, dosyaları ve `.env` dosyasını ana klasörünüzdeki `.agentes/backups` içine kaydeder. O saatte uykuda olan bir bilgisayar uyandığında yedekler. **Şimdi yedekle** aynısını hemen yapar. Her yedekleme sunucuyu kısa bir süre durdurur ve en yeni iki yedek kalır.",
          "**Şuraya kopyala**, her yeni yedeği seçtiğiniz bir klasöre de koyar, örneğin bir USB belleğe ya da iCloud Drive'a, ve orada da en yeni iki yedek kalır. İçlerinde anahtarlarınız var: onları gizli tutun. **Geri yükle** agentes.chat'i bir yedeğe döndürür: mesajlar, dosyalar ve ayarlar. Bir dakikalığına durur ve önceden orada olanlar yedek klasöründe kalır.",
        ],
      },
      {
        id: "uninstall",
        heading: "Baştan başlamak veya kaldırmak",
        blocks: [
          "agentes.chat'in bu bilgisayarda tuttuğu her şey uygulamanın içinde değil, ana klasörünüzdeki klasörlerdedir. Bu yüzden uygulamayı Çöp Sepeti'ne taşımak bunların hiçbirini silmez ve çalışıyorsa agentes.chat'i durdurmaz.",
          "Baştan başlamak için **Ayarlar › Bu bilgisayar › Bu bilgisayar üzerindeki sunucu** içindeki **Sil ve baştan başla** düğmesine basın. Buradaki agentes.chat durur ve içindeki her şey ana klasörünüzde `agentes.chat erased` ve günün tarihiyle adlandırılan yeni bir klasöre taşınır, siz silene kadar orada kalır. Ajanlarının bu bilgisayarda tuttukları, örneğin tarayıcıları ve oturumları, `.agentes-runner` içinden silinir. Çalışma alanları, onları kullanan herkes için kaybolur. Sonra uygulama kurulumunu açar ve onu yeni bir sahip hesabıyla yeniden kurarsınız. Ajanların ana klasörünüzdeki `agentes` içinde bulunan dosyaları oldukları yerde kalır.",
          "Sonradan geri getirmek için uygulamadan çıkın, varsa daha yeni bir `.agentes` klasörünü kenara alın, `agentes.chat erased` klasörünün adını `.agentes` olarak değiştirin, sonra uygulamayı açıp onu bu bilgisayarda yeniden kurun. Çalışma alanları ve sahibiyle, bıraktığınız gibi açılır. Ajanlarının bu bilgisayarda tuttukları geri gelmez, bu yüzden yeniden oturum açmaları gerekir.",
          "agentes.chat'i bu bilgisayardan tamamen kaldırmak için:",
          {
            list: [
              "**Ayarlar › Bu bilgisayar › Uygulama ayarları** içinde **Oturum açılınca başlat** seçeneğini kapatın.",
              "Uygulamadan çıkın. Penceresini kapatmak yetmez. Mac'te Dock'taki simgesine tıklayın, sonra ekranın üstündeki agentes.chat menüsünden **agentes.chat'ten çık** seçeneğini seçin ya da ⌘Q tuşlarına basın. Windows ve Linux'ta saatin yanındaki agentes.chat simgesine tıklayın ve **agentes.chat'ten çık** seçeneğini seçin. **agentes.chat'ten çıkılsın mı?** diye sorarsa **Çık** düğmesine basın.",
              "Uygulamayı silin. Mac'te Çöp Sepeti'ne taşıyın. Windows ve Linux'ta diğer uygulamalar gibi kaldırın.",
              "Ana klasörünüzdeki şu klasörleri silin. Verileriniz bunlardadır ve silindikten sonra geri gelmez, bu yüzden ileride isteyebilirseniz önce başka bir yerde yedek alın: `.agentes` (mesajlar, dosyalar, hesaplar, ayarlar ve yedekler), her `agentes.chat erased` klasörü, `.agentes-runner` (ajanların bu bilgisayarda tuttukları, örneğin tarayıcıları ve oturumları) ve `agentes` (ajanların dosyaları). Adı nokta ile başlayan klasörler gizlidir. Mac'te ana klasörünüzü Finder'da açın ve göstermek için ⇧⌘. (Shift, Command ve nokta tuşu) tuşlarına basın.",
              "Uygulamanın kendi klasörlerini silin. Bunlarda yalnızca ayarları, penceresinin oturumları ve günlükleri bulunur. Mac'te: `~/Library` içindeki Application Support, Caches, HTTPStorages, Logs, Preferences ve WebKit klasörlerinde adı `chat.agentes.desktop` ile başlayan her şey ve `~/Library/LaunchAgents` içindeki `agentes.chat.plist`. Windows'ta: `%APPDATA%\\chat.agentes.desktop` ve `%LOCALAPPDATA%\\chat.agentes.desktop`. Linux'ta: `~/.config/chat.agentes.desktop` ve `~/.local/share/chat.agentes.desktop`. Mac'te bu klasörlerden birini açmak için Finder'da ⇧⌘G tuşlarına basıp yolunu yazın, örneğin `~/Library/Caches`.",
            ],
          },
        ],
      },
      {
        id: "ai-programs",
        heading: "Claude Code ve Codex",
        blocks: [
          "Uygulama Claude Code ve Codex'i oturum açma kabuğunuzun `PATH` değişkeniyle ve `~/.local/bin`, `/opt/homebrew/bin` ve `/usr/local/bin` gibi alışılmış klasörlerde arar. **Ayarlar › Bu bilgisayar › Klasörler ve araçlar** **Bulunamadı** diyorsa, onu kuran satırı da gösterir. O satırı Terminal'de çalıştırın, sonra **Tekrar kontrol et** düğmesine basın.",
        ],
      },
      {
        id: "moving",
        heading: "Bir sunucuya taşıma",
        blocks: [
          {
            list: ["Uygulamadan çıkın, sonra veritabanının dökümünü uygulamanın kendi sunucu kopyasıyla alın. Mac'te:"],
          },
          {
            code: "BUN_BE_BUN=1 /Applications/agentes.chat.app/Contents/MacOS/agentes-runner \\\n  ~/.agentes/app/current/server/native.js db dump --data ~/.agentes --out agentes.sql",
          },
          {
            list: [
              "[agentes.chat'i bir sunucuya kurun](/help/install-on-a-server), ama henüz başlatmayın. Onun `.env` dosyasına `~/.agentes/.env` içindeki `AGENTES_SECRET` değerini yazın, sonra yalnızca veritabanını başlatın: `docker compose up -d postgres`.",
              "Dökümü yükleyin: `docker compose exec -T postgres psql -U agentes -d agentes -v ON_ERROR_STOP=1 < agentes.sql`.",
              "`docker compose up -d` ile başlatın, `~/.agentes/files` klasörünü tam kılavuzda gösterildiği gibi içine kopyalayın ve eskisi gibi giriş yapın.",
            ],
          },
        ],
      },
    ],
  },
  computers: {
    title: "Bilgisayarlarınız ve telefonlarınız",
    summary:
      "Bir Mac, PC, Linux bilgisayar, sunucu ya da telefon getirin, ajanlarınız onun üzerinde çalışsın. Hem agentes.chat Cloud'da hem kendi sunucunuzda.",
    sections: [
      {
        id: "app",
        heading: "agentes.chat uygulamasından",
        blocks: [
          "Uygulamayı bilgisayara kurun, açın ve çalışma alanınızda oturum açın. Uygulama **<workspace> ajanları bu Mac cihazını kullanabilsin mi?** diye sorar (Windows'ta bu PC, Linux'ta bu bilgisayar). Kimlerin kullanabileceğini seçin ve **İzin ver** düğmesine basın. Hepsi bu.",
          "Zaten oturum açtınız mı? **Ayarlar › Bu bilgisayar › Genel bakış** bölümünü açın ve **Bu bilgisayarı kimler kullanıyor** altındaki çalışma alanı satırında **İzin ver** düğmesine basın. Orada yok mu? O listenin en altındaki **Çalışma alanı ekle** düğmesine basın ve oturum açın.",
        ],
      },
      {
        id: "web",
        heading: "Web sitesinden",
        blocks: [
          "**Ayarlar\u00a0›\u00a0Cihazlar** bölümünde **Cihaz bağla** düğmesine basın:",
          {
            list: [
              "**Bu Mac** ya da **Bu PC**: uygulamayı açar, uygulama önce size sorar.",
              "**Başka bir bilgisayar**: uygulamayı oraya kurun, kendi hesabınızla oturum açın ve **İzin ver** düğmesine basın. Bilgisayar burada kendiliğinden görünür.",
              "**Bir sunucu ya da VPS**: terminalinde tek bir satır çalıştırın, sonra katılmasına izin verin. Satır yalnızca bir kez ve 10 dakika boyunca çalışır.",
            ],
          },
          "Uygulama tek tıkla yalnızca https kullanan bir adrese bağlanır, örneğin `.ts.net` ile biten bir Tailscale adresine. Düz bir http adresinde terminal satırını kullanın.",
        ],
      },
      {
        id: "phones",
        heading: "Telefonlar",
        blocks: [
          "Bir Android telefon, zaten bağlı herhangi bir bilgisayar üzerinden bağlanır: kabloyla ya da Mayıs 2026 güvenlik güncellemesi yüklü Android 14 ve sonrasında Wi-Fi ile. Bir iPhone, uygulama ve Xcode kurulu bir Mac üzerinden bağlanır, gerisini uygulama hazırlar. İkisi de **Cihaz bağla** ile başlar.",
        ],
      },
      {
        id: "who",
        heading: "Kimler kullanabilir",
        blocks: [
          "Yeni bir cihaz yalnızca sizindir: **Yalnızca ben**, siz ve sizin için çalışan ajanlar demektir. İzin verirken ya da daha sonra **Ayarlar\u00a0›\u00a0Cihazlar** içindeki sayfasından onu çalışma alanındaki herkese ya da bazı kişilere ve rollere açın.",
        ],
      },
      {
        id: "open",
        heading: "Uygulama açıkken",
        blocks: [
          "Ajanlar bir bilgisayarda yalnızca uygulama orada çalışırken ve bilgisayar uyanıkken çalışır. Uygulama sorduğunda **Hazır tut: oturum açılınca agentes.chat'i başlat** işaretli kalsın. Kapalı ya da uykudaki bir bilgisayar **Çevrimdışı** görünür ve ajanlar onun geri gelmesini bekler.",
        ],
      },
      {
        id: "pausing",
        heading: "Duraklatma ve bağlantıyı kesme",
        blocks: [
          "Bilgisayarda, saatin yanındaki agentes.chat simgesi tüm çalışma alanlarının ya da yalnızca birinin ajanlarını duraklatır. **Ayarlar › Bu bilgisayar › Genel bakış** içinde her çalışma alanının anahtarı yalnızca onu duraklatır, **⋯** menüsündeki **Ayrıl** ise bağlantısını keser. Duraklatılmışken yeni hiçbir şey başlamaz ve çalışmakta olanlar tamamlanır. Bağlantıyı kesmek ajanların klasörlerini diskte bırakır.",
          "Web sitesinden, cihazın sayfasındaki **Kaldır** onun bağlantısını keser.",
        ],
      },
      {
        id: "organizations",
        heading: "Birden çok çalışma alanı, tek bilgisayar",
        blocks: [
          "Aynı uygulamada her çalışma alanında oturum açın ve her biri için **İzin ver** düğmesine basın. agentes.chat Cloud'daki ve kendi sunucularınızdaki çalışma alanları aynı bilgisayarı paylaşabilir (uygulama 0.6.1 ve sonrası). Her birinin orada kendi ajanları ve klasörleri olur ve birinin bağlantısını kesmek diğerlerini etkilemez.",
          "Uygulamanın bu bilgisayarda çalıştırdığı bir sunucu zaten bağlıdır ve hiçbir şey gerektirmez. Bu bilgisayarı başka bir yerdeki bir çalışma alanına da açmak için [Başka bir çalışma alanına da açın](/help/run-on-your-computer#another-workspace) bölümüne bakın.",
          "Uygulamayı bir dizüstünde yalnızca çalışma alanınıza açılan bir pencere olarak mı kullanıyorsunuz? Ajanların dizüstünü kullanması için izin istediğinde **Şimdi değil** derseniz uygulama sade bir pencere olarak kalır.",
          "Terminal satırıyla bağlanan bir sunucu tek bir çalışma alanı için çalışır. Onu başka bir çalışma alanından bağlamak sunucuyu o alana taşır ve ilki artık ona ulaşamaz. Bir bilgisayarda birden çok çalışma alanı için uygulamayı kullanın.",
        ],
      },
      {
        id: "line",
        heading: "Ajanlar sırada beklediğinde",
        blocks: [
          "Bir ajanın her işi bilgisayarın belleğini kullanır. Boş bellek azaldığında sıradaki iş, bir başkası bitene kadar sırada bekler. Önce insanlar gelir. CPU sayısı bunu değiştirmez.",
          "4 GB belleği olan bir bilgisayar aynı anda iki ya da üç iş çalıştırır, 8 GB olan yaklaşık dokuz, 16 GB olan yaklaşık 22, 32 GB olan yaklaşık 48. Bir Mac ya da PC en fazla sekiz iş çalıştırır. Ajanların açık bıraktığı tarayıcılar ve masaüstleri de bellek kullanır. Daha kısa bir sıra için daha fazla belleği olan bir bilgisayar kullanın ya da bir tane daha bağlayıp ajanları aralarında paylaştırın. Bir bilgisayarı paylaşan çalışma alanları belleğini de paylaşır.",
        ],
      },
      {
        id: "folders",
        heading: "Klasörler",
        blocks: [
          "Her ajanın `~/agentes/<workspace>` içinde her zaman kendi klasörü vardır. Başka klasörlere izin bilgisayarın kendisinden verilir, asla web sitesinden verilmez: uygulamada **Ayarlar › Bu bilgisayar › Klasörler ve araçlar** bölümünden, bir sunucudaysa `agentes-runner folders allow` ile. Her çalışma alanı kendi klasörlerine izin verir: birine verdiğiniz izin yalnızca onun ajanları için geçerlidir. Bir klasörü kaldırmak hiçbir şeyi silmez. Yalnızca erişimi kaldırır.",
        ],
      },
      {
        id: "reach",
        heading: "Ajanlar nelere ulaşabilir",
        blocks: [
          "Ajanlar sizin adınıza, bilgisayarın kullanıcısı olarak çalışır. Dosya araçları kendi klasörlerinde kalır, ama bir komut sizin okuyabildiğiniz her şeyi okuyabilir:",
          {
            list: [
              "dosyalarınız ve oturumlarınız",
              "diğer ajanların klasörleri, başka çalışma alanlarınınkiler dahil, ve tarayıcılarının sakladığı oturumlar",
              "bu bilgisayarı bağlayan jeton",
              "agentes.chat'i de çalıştıran bir bilgisayarda, onun `.agentes` içindeki veritabanı ve anahtarları",
            ],
          },
          "agentes.chat anahtarların, token'ların ve oturum bilgilerinin adını geçiren komutları reddeder, ama bu bir kuraldır, duvar değil. **Komutlar** varsayılan olarak açıktır. Onları uygulamanın sorusunda **İzin ver**'e basmadan önce ya da daha sonra **Ayarlar › Bu bilgisayar › Klasörler ve araçlar** içinde kapatın. Orada her çalışma alanının kendi anahtarı vardır (uygulama 0.8.1 ve sonrası) ve uygulama birini yeniden açmadan önce sorar. Claude Code ve Codex, Komutlar kapalıyken bile kendi komutlarını ajanın klasöründe, kendi kurallarıyla çalıştırır.",
          "Gerçek bir duvar için bir Linux sunucu kullanın. Debian 13'te `--system` ile kurulduğunda her ajan ayrı bir kullanıcıdır. Ubuntu'da ajanlar tek bir kullanıcıyı, `agentes` kullanıcısını paylaşır: birbirlerinin klasörlerini görürler, sizinkileri ya da sunucununkileri görmezler. Ya da ajanlara kendilerine ait bir bilgisayar verin.",
        ],
      },
    ],
  },
  "workspace-computer": {
    title: "Çalışma alanının bilgisayarı",
    summary: "Her çalışma alanına, ajanlarının çalıştığı, hep açık kendi bilgisayarı verilir.",
    sections: [
      {
        id: "what",
        heading: "Nedir",
        blocks: [
          "Yalnızca bu çalışma alanına ait, hep açık bir bilgisayar. Her ajanın üzerinde kendi klasörü, ekranı, tarayıcısı ve dosyaları olan ayrı bir kullanıcısı vardır. Bir ajanın sayfasından onun çalışmasını izleyebilir, gerektiğinde kontrolü alabilirsiniz.",
        ],
      },
      {
        id: "own",
        heading: "Kendi bilgisayarlarınız ve telefonlarınız",
        blocks: [
          "Ajanlar getirdiğiniz bilgisayarlarda ve telefonlarda da çalışabilir: agentes.chat uygulamalı bir Mac ya da PC, bir sunucu, bir Android telefon ya da bir iPhone. [Getirdiğiniz bilgisayarlar ve telefonlar](/help/computers) sayfasına bakın.",
        ],
      },
      {
        id: "plans",
        heading: "Yapay zeka planlarınız",
        blocks: [
          "Ajanlarınız, bu bilgisayarda giriş yapılmış Claude, ChatGPT, GLM ya da Kimi gibi kendi yapay zeka planınızla düşünebilir: API anahtarı gerekmez. Hesap bu bilgisayarda kalır ve agentes.chat şifreyi ya da erişimi asla görmez.",
          "Google'ın AI Pro ve Ultra planları burada çalışmaz: Google'ın koşulları başka ürünlerde kullanılmalarına izin vermez. Bir Gemini API anahtarı ise çalışır.",
        ],
      },
      {
        id: "size",
        heading: "Boyutu",
        blocks: ["İşlemcileri, belleği ve diski **Ayarlar\u00a0›\u00a0Cihazlar** bölümünde görünür."],
      },
      {
        id: "trouble",
        heading: "Yanıt vermeyi bırakırsa",
        blocks: [
          "Genellikle birkaç dakika içinde geri gelir ve biz ilgileniyoruz: sizin yapmanız gereken bir şey yok.",
        ],
      },
    ],
  },
  "agent-packages": packageGuide({
    title: "Bir .agentes dosyası oluşturun",
    summary: "Ekibinizi tek bir dosyada hazırlayın. Lodi eklenecekleri ve izin isteyen uygulamaları gösterir.",
    skill: "Bir ajana paket hazırlamayı öğretin",
    install:
      "Aşağıdaki metni `SKILL.md` dosyasına kopyalayın. Yalnızca o dosyayı `create-agent-package.zip` olarak sıkıştırın. **Beceriler › Yeni bir şey öğret › .zip dosyası** (web) veya **Beceriler › Beceri yükle › .zip yükle** (telefon) bölümünde ZIP’i seçin, beceriyi yükleyin ve kullanacak ajanı seçin.",
    ask: "Örneğin “İki video ajanı için kurgu panosu, wiki rehberi ve yalnızca senaristin Notion erişimi olan bir .agentes paketi oluştur” deyin.",
    description:
      "Lodi için ajanlar, beceriler, wiki, pano, rutinler, MCP istekleri ve eklentiler içeren .agentes paketleri oluştururken, denetlerken veya düzeltirken kullan.",
    plan: "Her ajanın rolünü ve çıktısını, saat dilimini ve hangi uygulamaya kimin ihtiyacı olduğunu netleştir. Yalnızca bu ekibe ait dosyaları kullan.",
    optional:
      "Becerideki örnek isteğe bağlı alanları gösterir. İstenmeyenleri çıkar. En fazla 40 beceri, 100 sayfa, 40 sütun, 100 görev ve 20 rutin ekle. stage için todo, in_progress, in_review, done veya canceled kullan. HH:mm ve IANA saat dilimi seç. Her gün çalışması için weekdays alanını çıkar.",
    files:
      "Her beceriyi skills içinde ve kullanan ajanlarda belirt. skills/brief/SKILL.md içindeki ad brief olmalı. Ekleri aynı klasöre koy. Sayfayı wiki/studio.md içine yaz. folder alanı sayfanın wiki’deki yerini belirler.",
    validate:
      "Benzersiz adları, görev sütunlarını, ajanları ve yolları kontrol et. Gizli dosyaları, sembolik bağlantıları ve listede olmayanları hariç tut. Sıkıştırma öncesi ve sonrası en fazla 3.000 dosya ve 256 MiB.",
    deliver:
      "run_code veya bir sıkıştırma aracıyla kökünde manifest.json bulunan .agentes uzantılı bir ZIP oluştur. Tekrar aç, ZIP ve JSON’u doğrula ve upload_file ya da benzeriyle ekle. Araç yoksa içeriği ve paketleme adımlarını ver. Lodi’de onaylama ve her uygulamaya ayrı izin verme adımlarını açıkla.",
    manifest: "manifest.json ile başlayın",
    minimal:
      "team adlı boş bir klasör oluşturup manifest.json dosyasını UTF-8 olarak kaydedin. version 1, name ve name, handle, instructions alanlarına sahip 1 ile 20 ajan ekleyin. Benzersiz handle, 2 ile 32 küçük ASCII harfi, rakam, kısa çizgi veya alt çizgiden oluşur. Harf ya da rakamla başlar.",
    instructions: "Özeti oku ve video için bir sahne listesi hazırla.",
    resources: "Beceri, wiki, pano ve rutin ekleyin",
    connections: "MCP bağlantıları isteyin",
    purpose: "Senaryoyu yazmadan önce onaylanmış özetleri okumak.",
    safety:
      "mcps içinde en fazla 10 bağlantı iste. agents alanında ajanları, why alanında amacı belirt. Katalog kimliği için connector, parametresiz herkese açık HTTPS adresi için url kullan. Anahtar, belirteç, parola, başlık veya komut ekleme.",
    signIn:
      "Yüklemeden sonra Lodi kartından **Bağla** seçeneğini seçip oturum açın. Anahtarı yalnızca bağlantı formuna girin. Yeni kişisel hesap belirtilen ajanlara okuma ve yazma izni verir. Mevcut hesap için **Erişimi incele** seçeneğini kullanın. Sonra geri dönebilirsiniz.",
    plugins: "Eklenti isteyin",
    pluginRule:
      "plugins içinde her biri tek bir ajan için en fazla 10 eklenti iste. plugin alanında kimliği (heygen, whatsapp, x-api, telegram, app-store-connect veya google-play), agent alanında ajanı, why alanında amacı belirt. Anahtar, hesap, telefon numarası veya komut ekleme.",
    pluginInstall:
      "Yüklemeden sonra Lodi kartında her eklentinin yanındaki **Kur** seçeneğini seçin ve adımları izleyin. Bir eklenti kurmak, ajanı için **Kod çalıştırma** ayarını açar.",
    video: "Onaylanmış senaryoları avatarlı videolara dönüştürmek.",
    send: "Sıkıştırın ve Lodi’ye gönderin",
    archive:
      "team içeriğini, manifest.json kökte kalacak şekilde `team.agentes` olarak sıkıştırın. Bu kodu team klasörünün bulunduğu dizinde Python 3 ile de çalıştırabilirsiniz.",
    review:
      "Lodi’ye her mesajda tek dosya ekleyin veya kanalda @lodi diye bahsedin. **İçeriği incele** ile her öğeyi metniyle görün, istemediklerinizin işaretini kaldırın ve ajanları düzenleyin. Yalnızca gönderen **Paketi yükle** seçeneğini kullanabilir. Rutinler etkinleşir. @ adı kullanımda olan bir ajan, @luma-2 gibi bir sonraki boş adı alır. Bir beceri veya sütun adı kullanımdaysa hiçbir şey yüklenmez. O öğeyi çıkarın ya da paketi düzeltip yeniden gönderin.",
  }),
  import: {
    title: "Ajanlarınızı getirin",
    summary:
      "Ajanları başka bir uygulamadan ya da başka bir agentes.chat çalışma alanından talimatları, becerileri, rutinleri ve bellekleriyle birlikte getirin.",
    sections: [
      {
        id: "comes",
        heading: "Neler gelir",
        blocks: [
          {
            list: [
              "Ajanlar, adları, rolleri, departmanları, talimatları ve görünümleriyle.",
              "Beceriler, onlara sahip olan ajanlar için açık olarak.",
              "Herkese açık kanallar, içlerindeki ajanlarla.",
              "Rutinler, etkin ve kendi zamanlamalarıyla. İsterseniz **Rutinler** bölümünden duraklatın.",
              "Bellek: her ajanın hatırladıkları.",
              "Her ajanın kendi dosyaları (OpenBot.run'ın dosya klasörü, bir OpenClaw çalışma alanı), **Drive** içinde ajanın adını taşıyan bir klasörde. Anahtarlar, oturum bilgileri ve sistem dosyaları geride kalır ve orada zaten olan hiçbir şeyin yerine yenisi konmaz.",
            ],
          },
        ],
      },
      {
        id: "never",
        heading: "Asla gelmeyenler",
        blocks: [
          "Anahtarlar, şifreler, oturum bilgileri ve sohbet geçmişi asla gelmez: ajanlar çalışma alanının yapay zekasıyla düşünür. Bazı şeylerin burada henüz karşılığı yok ya da bir dosyada hiç taşınmamalı. Bunları sonra yeniden oluşturabilirsiniz.",
          "Dosyalar ve klasörler tarayıcınızda okunur. Bir GitHub bağlantısı çalışma alanının sunucusundan geçer. Anahtar ve oturum dosyaları asla açılmaz ve siz onaylayana kadar hiçbir şey değişmez.",
          "[Bir beceriyle .agentes dosyası oluşturmayı öğrenin](/help/agent-packages#skill).",
        ],
      },
      {
        id: "mcp",
        heading: "MCP ile bağlan",
        blocks: [
          "MCP, yapay zeka uygulamanızın bu çalışma alanına erişmesini sağlar, böylece ajanları talimatları, becerileri ve rutinleriyle birlikte burada kendisi oluşturur. Uygulamanızı seçin, **MCP ile bağlan** seçeneğini işaretleyin ve sonra:",
          {
            list: [
              "Adımın gösterdiği adresi, uygulamanın kendi adımlarıyla bağlayın. [Uygulama uygulama nasıl bağlanır](/help/apps-de-ia#connect)",
              "Giriş sayfasında **Ajan, rutin ve beceri oluşturma ve düzenleme** seçeneğini seçin.",
              "İsteği uygulamaya yapıştırın. Ajanlar geldikçe adımda görünür.",
            ],
          },
          "Bir uygulama bağlanamıyorsa adımda hangisi görünüyorsa **Dosyadan** ya da **Yalnızca istek** seçeneğini seçin. İstek, [Başka bir uygulamadan](/help/import#other-apps) bölümünde anlatılıyor.",
        ],
      },
      {
        id: "other-apps",
        heading: "Başka bir uygulamadan",
        blocks: [
          "**Grok Bot**, **ChatGPT dots** ya da **Başka bir uygulama** seçeneğini seçin. İsteği kopyalayıp o uygulamaya yapıştırın, sonra döndürdüğünü geri getirin: dosyayı sürükleyip bırakın ya da yanıtın tamamını yapıştırın. Her uygulamada nereye yapıştırılır:",
          {
            list: [
              "**Grok Bot**: botunuzla olan sohbete. JSON ile yanıt verir: yanıtın tamamını kopyalayın.",
              "**ChatGPT dots**: yeni bir sohbete. Oluşturduğu dosyayı indirin.",
              "**Claude**: yeni bir sohbete ya da ajanlarınızın projesine. Oluşturduğu dosyayı indirin.",
              "**Manus**: yeni bir göreve. Dosya, görevin sonuçlarında.",
              "**Rakazo**: ajanınıza gönderin. JSON ile yanıt verir: yanıtın tamamını kopyalayın.",
              "**OpenBot**: istek gerekmez. Tenant klasörünü (agents.yaml, agents/, model.yaml, skills.yaml) sürükleyin ya da GitHub bağlantısını yapıştırın.",
            ],
          },
        ],
      },
      {
        id: "export",
        heading: "Bir çalışma alanını dışa aktarın",
        blocks: [
          "**Ayarlar › İçe ve dışa aktarma › Dışa aktar**, ajanlarınızı başka bir çalışma alanına götürmek ya da bir kopyasını saklamak için bir .zip dosyası indirir. Dosyada şunlar var:",
          {
            list: [
              "Ajanlar, departmanları, talimatları, modelleri ve görünümleriyle",
              "Beceriler, SKILL.md dosyasının tamamıyla",
              "Herkese açık kanallar, ajanlarıyla",
              "Zamanlanmış rutinler (diğer tarafa etkin olarak gelir)",
              "Ekipten ve herkese açık kanallardan doğrulanmış ve tartışmalı olmayan bellek, en fazla 5.000 kayıt",
              "Wiki sayfaları, Markdown olarak, kendi klasörlerinde",
              "Drive dosyaları, kendi klasörlerinde",
            ],
          },
          "Dosyada asla olmayanlar:",
          {
            list: [
              "API anahtarları ve şifreler",
              "Bağlayıcılar ve oturum bilgileri",
              "Bilgisayarlar",
              "Sohbetler, mesajlar ve özel kanallar",
              "Özel kanallardaki ve doğrudan mesajlardakiler gibi yalnızca bazı kişilerin gördüğü wiki sayfaları ve dosyalar",
              "Kullanım, maliyetler ve etkinlik geçmişi",
            ],
          },
          "Dosyayı kullanmak için diğer çalışma alanında **Ayarlar › İçe ve dışa aktarma** bölümünü açın ve .zip dosyasını bırakın. Wiki ve dosyalar dışında her şey gelir, onlar .zip içinde kalır. Telefon uygulamasının dosyası .json'dur, içinde wiki ve dosyalar yoktur.",
        ],
      },
    ],
  },
  wiki: {
    title: "Wiki",
    summary: "Şirketin bildikleri, birbirine bağlı sayfalarda.",
    sections: [
      {
        id: "links",
        heading: "Bağlantılar",
        blocks: [
          "Başka bir sayfaya bağlantı vermek için [[ yazın. Geri bağlantılar ve grafik, sayfaların birbirine nasıl bağlandığını gösterir.",
        ],
      },
      {
        id: "agents",
        heading: "Ajanlar nasıl kullanır",
        blocks: ["Ajanlar yanıt verirken wiki'yi okur. Wiki'ye yalnızca biri istediğinde yazarlar."],
      },
      {
        id: "obsidian",
        heading: "Bir Obsidian kasası getirin",
        blocks: [
          "Kasanın klasörünü ya da onun .zip dosyasını kurulumun Bağlam adımına veya wiki'nin kendi içe aktarma bölümüne bırakın. [[Bağlantılar]], [[not|takma ad]] ve [[not#bölüm]] çalışmaya devam eder. Etiketler frontmatter'dan ve metinden gelir. Ekler Drive'a gider, gömülü görseller ve dosyalar sayfada kartlara dönüşür. Uyarı kutuları uyarı kutusu olarak kalır. Dataview sorguları metin olarak gelir: tabloyu bir ajandan oluşturmasını isteyin. Canvas dosyaları ve Obsidian ayarları (.obsidian) dışarıda kalır.",
        ],
      },
    ],
  },
  memory: {
    title: "Bellek",
    summary: "Her ajanın sohbetlerden ve ekibin düzeltmelerinden öğrendikleri.",
    sections: [
      {
        id: "learns",
        heading: "Ajanlar nasıl öğrenir",
        blocks: [
          "Ajanlar sohbetlerden ve ekibin düzeltmelerinden öğrenir. Bir ajanın bildiği şey, ilgili olduğunda bağlamına girer. **Bellek** sekmesinde yanlış ya da eskimiş olanı düzenleyin, sabitleyin veya arşivleyin.",
        ],
      },
      {
        id: "permissions",
        heading: "Bellek izin vermez",
        blocks: [
          "Bellekteki hiçbir şey bir ajanın daha fazlasını yapmasına izin vermez. Neler yapabileceği **Uygulamalar** bölümünde kalır.",
        ],
      },
      {
        id: "proposals",
        heading: "Önerilen değişiklikler",
        blocks: [
          "Bir ders tekrarlandığında ajan kendi talimatlarını ya da çalışma alanının bağlamını değiştirmeyi önerebilir. Ajan öneriyi inceler ve değişikliği neden uyguladığını veya atladığını açıklar. Geçmişi görmek ve düzenleme yetkiniz olan değişiklikleri geri almak için **Gelen kutusu** bölümünde **Ajan iyileştirmeleri** filtresini seçin. Ajan geri alınan değişikliği bir ders olarak saklar ve tekrarlamaktan kaçınır.",
        ],
      },
    ],
  },
  approvals: {
    title: "Onaylar",
    summary: "Hassas işlemler bir kişiyi bekler, bir kez ya da kalıcı olarak.",
    sections: [
      {
        id: "what",
        heading: "Neler önce sorar",
        blocks: [
          "Bir ajan merge, deploy ya da geri alma yapmak, dışarıya bir şey göndermek veya veri silmek istediğinde, önce sorar. Bu, **Yalnızca riskli olanlar** düzeyidir. Yeni bir çalışma alanı **Hiç sorma** ile başlar. Tüm ajanların düzeyi **Ayarlar\u00a0›\u00a0Genel** bölümünden değiştirilir. Ajanın sayfasındaki **Onaylar** bölümünde **Her zaman sor** bir şeyi değiştirmeden önce sormasını sağlar, **Hiç sorma** ise merge, deploy ve ödemeler dahil hiçbir şey sormamasını sağlar. Tek istisna dışarıdan gelenlerdir: bir rutinin webhook'u ya da entegre bir uygulamanın mesajıyla başlayan bir çalıştırmada ajan bilgisayarında komut çalıştırmaz ve rutinin kendi işlemleri dışında bağlı uygulamalarda değişiklik yapmaz. O webhook'u yalnızca ekibinizin sistemleri çağırıyorsa, rutini oluşturan kişi webhook ayarlarında **Kendi sistemimizden geliyor** seçeneğini açabilir. Bu durumda çalıştırmaları diğer rutinlerinki gibi işler. İstek, tam işlem ve nedeniyle birlikte **Onaylar** bölümünde ve konuşmada görünür.",
        ],
      },
      {
        id: "always",
        heading: "Bir kez ya da her zaman",
        blocks: [
          "Onaylamak, değerleriyle birlikte tek bir işlemi kapsar. Ajan herhangi bir şeyi değiştirirse yeniden sorar.",
          "**Her zaman onayla**, ajanın bu tür bir işlemi bundan sonra her değerle, sormadan yapmasına izin verir. Bir rutinin isteğinde **Bu rutinde her zaman** aynısını yalnızca o rutin için yapar. **Her zaman onayla**, kartın kendisinde değil, isteğin **⋯** menüsündedir. Yalnızca ajan **Yalnızca riskli olanlar** düzeyindeyken, merge ve deploy dahil sunulur, ama bir posta kutusundan gönderimler (sahibi karar verir), ajanın birinden istemeyi seçtiği istekler ve bir rutinin webhook'u gibi dışarıdan başlayan çalıştırmalar için hiç sunulmaz. **Bu rutinde her zaman** merge, deploy, geri alma ve benzerleri için sunulmaz. Geri almak için ajanın sayfasındaki **Uygulamalar** bölümüne ya da rutinin ayarlarına gidin.",
        ],
      },
      {
        id: "tool-levels",
        heading: "Bağlı bir uygulamanın her aracı",
        blocks: [
          "Adresiyle bağlanan bir uygulamanın her aracının kendi seviyesi vardır. Bunu **Ayarlar\u00a0›\u00a0Uygulamalar** içinde, o bağlantının araçlarında seçersiniz. Ajanın sayfasında **Uygulamalar**, hangi uygulamaları ve araçları kullanabileceğini gösterir.",
          {
            list: [
              "**Yalnızca bakar**: okur ve hiçbir şeyi değiştirmez. Hiç sormaz.",
              "**Bir şeyleri değiştirir**: sormadan oluşturur ve düzenler. **Her zaman sor** seviyesindeki bir ajan yine de sorar.",
              "**Onayınızı ister**: her kullanımdan önce konuşmada sorar.",
              "**Kapalı**: ajanlar onu almaz.",
            ],
          },
          "Ajanın sayfasındaki **Hiç sorma** bunların hepsinden önce gelir: bu seviyedeki bir ajan, **Onayınızı ister** seviyesindeki bir araçta bile hiçbir şey sormaz. İstekler beklerken bir seviye değişirse, artık sormayacak olanlar iptal edilir ve ajan bunları kart olmadan yeniden yapar. Yukarıda anlatıldığı gibi dışarıdan gelenler ise reddedilir.",
        ],
      },
      {
        id: "sensitive",
        heading: "Hassas araçlar",
        blocks: [
          "Uygulamanın sunucusunun silen, gönderen ya da ödeme yapan olarak işaretlediği bir araç yalnızca **Onayınızı ister** ya da **Kapalı** olabilir.",
        ],
      },
      {
        id: "order",
        heading: "Onaylanan eylemler hangi sırayla çalışır",
        blocks: [
          "Bir ajan, tek bir turda eylemlerini, onları hangi sırayla onaylarsanız onaylayın, istediği sırayla yapar. Ajan beklerken gönderilen bir mesaj yeni bir tur başlatır ve o turun eylemleri, ajanın zaten beklediğini bildiği isteklerden sonra çalışır. Farklı konuşmalardaki istekler birbirini hiç beklemez.",
          "Bir kişiyi 30 dakikadan uzun süredir bekleyen bir istek hiçbir şeyi durdurmaz. Bekleyen onaylı bir eylem neyi beklediğini söyler, o istek için **Onayla** ve **Reddet** ile onsuz devam etmek için **Bunu şimdi çalıştır** düğmeleriyle.",
        ],
      },
      {
        id: "many",
        heading: "Birkaçı birden",
        blocks: [
          "İsteklerin sizi beklediği yerde, web'de ve telefonda, **Tümünü onayla** ve **Tümünü reddet** bir ajanın tüm isteklerine tek seferde karar verir.",
        ],
      },
      {
        id: "who",
        heading: "Kim onaylar",
        blocks: [
          {
            list: [
              "Ajanın sahibi, ajanın istekleri için.",
              "Rolünde **Ajanların eylemlerini onaylama** olan herkes, tüm ajanlar için.",
              "Ajanın isterken adını verdiği kişiler, sahibinin yerine.",
              "**Benim yerime kim onaylar** bölümünde birinin yerine bakan kişi, o kişiden istenenler için. Merge, deploy ve diğer riskli işlemler yalnızca bu açıksa.",
            ],
          },
          "Birinin kendi posta kutusundaki bir işlem yalnızca o kişiyi bekler. Bir ajan için yeni erişim, ajanları yönetenleri bekler.",
          "Sağ kolunuz Lodi de diğer ajanların önerdiği yeni ajanları ve bir ajanın modeli, bütçesi ve kanallarındaki değişiklikleri, yalnızca siz istediyseniz, sizin yerinize onaylayabilir. Kimin sizin yerinize baktığını ve Lodi’nin neyi onaylayacağını **Ayarlar\u00a0›\u00a0Hesabınız\u00a0›\u00a0Benim yerime kim onaylar** bölümünden seçersiniz.",
        ],
      },
      {
        id: "refusing",
        heading: "Reddetmek",
        blocks: ["İsterseniz nedenini söyleyin: ajan bunu okur, planını ayarlar ve ders olarak saklar."],
      },
      {
        id: "meetings",
        heading: "Toplantılar",
        blocks: ["Ajanlar yalnızca saat önerir. Kişilere davetler her zaman isteyen kişi üzerinden gider."],
      },
    ],
  },
  "who-answers": {
    title: "Bir mesajı kim yanıtlar",
    summary: "Bir bahsetme ajanı seçer. Bahsetme yoksa agentes.chat sizin için bu sırayla seçer.",
    sections: [
      {
        id: "order",
        heading: "Bir mesaj ajanını nasıl bulur",
        blocks: [
          "Bir ajandan @ ile bahseden mesaj o ajana gider. Kimseden bahsetmeyen bir mesajı, çalışma alanında olanlar arasında bu listedeki ilki okur:",
          {
            list: [
              "**Jev**, bu tür kararlar için yapılmış küçük ve hızlı bir model.",
              "**Çalışma alanının API anahtarlarından birindeki küçük bir model**, örneğin Claude Haiku 5.5 ya da GPT-6 Luna.",
              "**Kendi Claude ya da ChatGPT planınız**, kendi çalıştırdığınız bir sunucuda yazdığınız mesajlar için. Mesajları giriş yapılmış olduğu bilgisayarda okur ve birkaç saniye sürer.",
              "**Basit kurallar**: bir ajana verilen yanıt o ajana gider, onunla konuştuktan hemen sonra yazdığınız devam mesajı da, tek bir ajanla yalnız olduğunuz bir kanaldaki mesaj da.",
            ],
          },
          "Bunların hiçbiri uymazsa hiçbir ajan yanıt vermez. Bir ajanı çağırmak için ondan bahsedin.",
        ],
      },
      {
        id: "jev",
        heading: "Jev",
        blocks: [
          "Çalışma alanınızı agentes.chat barındırıyorsa Jev dahildir. Kendi çalıştırdığınız bir sunucuda sahibin TypeSafe ya da OpenRouter anahtarını kullanır, mesaj başına yaklaşık US$ 0,0001: [Jev'i kurun](/help/jev#setup).",
        ],
      },
      {
        id: "plans",
        heading: "Planınız neden yalnızca sizin mesajlarınız için seçer",
        blocks: [
          "Claude ve ChatGPT planları kişiseldir, bu yüzden planınız yalnızca sizin yazdığınız mesajlar için seçim yapar.",
        ],
      },
      {
        id: "see",
        heading: "Kimin seçtiğini görmek",
        blocks: ["Bir mesajın altındaki onay işaretini açın. Son satırı, ajanları kimin seçtiğini söyler."],
      },
    ],
  },
  jev: {
    title: "Jev",
    summary:
      "TypeSafe'in, ajanlarınız için hızlı kararlar veren hızlı modeli. Kendi sunucunuzda isteğe bağlıdır ve kendi anahtarınızla çalışır.",
    sections: [
      {
        id: "what",
        heading: "Ne yapar",
        blocks: [
          {
            list: [
              "**Kimin yanıtlayacağını seçer.** Kimseden @ ile bahsetmeyen bir mesaj, ajanlarınız bir planla düşünse ve hiç API anahtarınız olmasa bile bir saniyeden kısa sürede doğru ajana gider.",
              "**Belleği düzenli tutar.** Bir tekrarı ya da daha yeni bir bilgiyi başka sözcüklerle söylense bile fark eder: tekrar, ajanın bildiğiyle birleşir, daha yeni bilgi eskisinin yerini alır. Günde bir kez geri kalanı toplar.",
              "**Ekranı görür.** Ajanlar tarayıcılarında ve masaüstlerinde düğmeleri ve alanları bir tariften bulur, küçük olanlara daha yakından bakar ve bir adımın işe yaradığını ekran görüntüsünden kontrol eder.",
              "**Daha az okutur.** Her turda yalnızca ajanın büyük olasılıkla ihtiyaç duyacağı araçları yükler, böylece yapay zekanız daha az okur ve daha az tutar.",
            ],
          },
        ],
      },
      {
        id: "without",
        heading: "Jev olmadan",
        blocks: [
          "Her şey çalışmaya devam eder, daha yavaş ve daha az özenle.",
          {
            list: [
              "**Kim yanıtlar:** API anahtarlarınızdan birindeki küçük bir model seçer, örneğin Claude Haiku 5.5 ya da GPT-6 Luna. Anahtar yoksa her kişinin kendi Claude ya da ChatGPT planı, o kişinin yazdığı mesajlar için birkaç saniyede seçer. Bunlar da yoksa bir yanıt ya da devam mesajı yine ajanına ulaşır. Bir ajanı çağırmak için ondan bahsedin. [Ajanlar nasıl seçilir](/help/who-answers)",
              "**Bellek:** aynı sözcüklerle yapılan tekrarlar yine birleşir. Başka sözcüklerle yapılan tekrarlar ve güncellemeler ayrı kalır.",
              "**Ekran:** ajanlar ekranda gösterilen numaraları ve tam adları kullanır. Görsellerden hiçbir şey okunmaz.",
            ],
          },
        ],
      },
      {
        id: "setup",
        heading: "Kurulum",
        blocks: [
          {
            list: [
              "https://console.typesafe.ai adresini açın ve Google ya da e-postanızla giriş yapın. Yeni hesap da aynı şekilde açılır.",
              "Konsolda kredi ekleyin. Jev ön ödemelidir.",
              "https://console.typesafe.ai/keys adresini açın, bir anahtar oluşturun ve hemen kopyalayın.",
              "agentes.chat'te **Ayarlar › Yapay zeka ve kullanım** bölümünü açın ve anahtarı **Jev** altına yapıştırın. Onu yalnızca bu sunucuyu kuran kişi görür.",
            ],
          },
          "Zaten OpenRouter mı kullanıyorsunuz? **Jev** altında **OpenRouter**'ı seçip https://openrouter.ai/keys adresinden bir anahtar yapıştırın ya da çalışma alanının OpenRouter anahtarıyla Jev'i tek tıkla açın. Aynı Jev, aynı fiyatla OpenRouter üzerinden faturalanır.",
          "Docker ile çalıştırdığınız bir sunucuda anahtarı bunun yerine `.env` dosyasına `TYPESAFE_API_KEY` olarak koyabilirsiniz. Bu anahtar, Ayarlar'dakinin önüne geçer.",
        ],
      },
      {
        id: "cost",
        heading: "Ne kadar tutar",
        blocks: [
          {
            list: [
              "Jev'in okuduğu her milyon token için US$ 0,042. Yanıtları ücretsizdir. Kimin yanıtlayacağını seçmek yaklaşık 2.500 token okur, yani yaklaşık US$ 0,0001. Bir ekran görüntüsü yaklaşık 3.900 token eder.",
              "Satın aldığınız krediler 12 ay geçerlidir. Jev'in kredisi bitmesin diye konsolda otomatik yüklemeyi açın.",
              "**Ayarlar › Yapay zeka ve kullanım**, Jev'in bu ay kaç karar verdiğini ve bunların ne kadar tuttuğunu gösterir.",
            ],
          },
        ],
      },
      {
        id: "data",
        heading: "Verileriniz",
        blocks: [
          "Jev'in karar vermek için okudukları:",
          {
            list: [
              "Kanalın adı ve açıklaması, mesaj ve ondan önceki birkaç mesaj",
              "Ajanlarınızın adları ve rolleri, talimatlarının başı ve kullanabildikleri araçlar",
              "Karşılaştırdığı bellek öğeleri",
              "Bir ajanın görevi ve araç sonuçlarının başı",
              "Bir misyonun hedefi ve bir ajanın bunun için çalıştırmak istediği komutlar",
              "Bağlı bir uygulamanın sunduğu araçlar",
              "Bir ajanın kullandığı sayfa ya da ekran, ekran görüntüleri dahil",
            ],
          },
          "TypeSafe, Jev'i Amerika Birleşik Devletleri'nde ve faaliyet gösterdiği diğer bölgelerde çalıştırır ve modellerini gönderdiklerinizle eğitmez. Verileri hizmeti sürdürmek için gerektiği kadar saklar. Kurumsal planlarında sıfır saklama seçeneği vardır.",
          "TypeSafe'in gizlilik politikası: https://typesafe.ai/legal/privacy-policy. Veri işleme sözleşmesi: https://typesafe.ai/legal/data-processing.",
          "OpenRouter anahtarıyla aynı istekler TypeSafe'e giderken OpenRouter'dan geçer. OpenRouter'ın koşulları ve oradaki gizlilik ayarlarınız geçerli olur: https://openrouter.ai/privacy.",
        ],
      },
      {
        id: "problems",
        heading: "Durduğunda",
        blocks: [
          {
            list: [
              "**Anahtar kabul edilmedi:** yeni bir anahtar oluşturun ve **Ayarlar › Yapay zeka ve kullanım** bölümüne yapıştırın.",
              "**Kredi bitti:** konsolda kredi ekleyin. Jev 30 dakika içinde yeniden dener ya da **Tekrar kontrol et** düğmesine tıklayın.",
              "**Meşgul ya da ulaşılamıyor:** TypeSafe saniye başına istekleri sınırlayabilir ya da bir süre yanıt vermeyebilir. Jev kendiliğinden yeniden devreye girer. Limitleriniz: https://console.typesafe.ai/rate-limits. Daha yüksek limitler için sales@typesafe.ai adresine yazın.",
            ],
          },
          "Bu sırada ajanlar [Jev olmadan](/help/jev#without) bölümündeki gibi çalışır.",
        ],
      },
    ],
  },
  "apps-de-ia": {
    title: "Yapay zeka uygulamaları",
    summary:
      "Claude, Cursor ya da başka bir MCP uygulamasından çıkmadan agentes.chat ajanlarına görev verin ve yanıtı orada alın.",
    sections: [
      {
        id: "what",
        heading: "Nasıl çalışır",
        blocks: [
          "agentes.chat bir MCP sunucusudur. Adresini yapay zeka uygulamanıza yapıştırır, hesabınızla giriş yapar ve bir çalışma alanı seçersiniz. Bundan sonra uygulama ajanları ve kanalları listeleyebilir, sizin adınıza bir ajana görev gönderebilir, yanıtı bekleyebilir ve son görevleri okuyabilir.",
          "Örneğin Unity ya da Blender'da bir sahnenin ortasında Claude'a şunu söyleyin: \"Pazarlama ajanından bir lansman metni iste\". Mesaj agentes.chat'te sizin mesajınız olarak, **Claude üzerinden** işaretiyle görünür ve ajanın yanıtı Claude'a geri gelir.",
          "Adres **Ayarlar › Yapay zeka uygulamaları** bölümündedir. Sonu `/mcp` ile biter.",
        ],
      },
      {
        id: "connect",
        heading: "Bir uygulama bağlayın",
        blocks: [
          {
            list: [
              "**Claude** (claude.ai, Claude Desktop ve telefon): **Customize › Connectors** içinde **+ Add**'e, ardından **Add custom connector**'a tıklayın, adını agentes.chat koyun, adresi yapıştırın ve **Continue**'ya tıklayın. **Sign in now** seçeneğini seçin, **Add**'e tıklayın ve yetki verin. Team ve Enterprise planlarında bağlayıcıyı Claude organizasyonunun Owner'ı Organization settings › Connectors içinden ekler ve her kişi Customize › Connectors içinde **Connect**'e tıklar. Claude'un ücretsiz planında bir özel bağlayıcıya yer vardır.",
              "**Claude Code:** `claude mcp add --transport http --scope user agentes <address>` komutunu çalıştırın, ardından `/mcp` yazın, agentes'i seçin ve **Authenticate**'e tıklayın. Yalnızca geçerli klasör için `--scope user` kısmını çıkarın.",
              "**Cursor:** **Ayarlar › Yapay zeka uygulamaları** içindeki **Cursor'a ekle** ya da adresi `~/.cursor/mcp.json` dosyasına ekleyin. Cursor ilk kullanımda giriş yapmanızı ister.",
              '**VS Code:** **VS Code\'a ekle** ya da adresi `"type": "http"` ile `.vscode/mcp.json` dosyasına ekleyin.',
              "**Diğer uygulamalar:** ChatGPT, Gemini, Grok, Perplexity, Codex, Zed, JetBrains ve daha fazlasının adımları, adresiniz önceden doldurulmuş olarak **Yapay zeka uygulaması bağla** içinde.",
            ],
          },
          "Giriş yaptığınızda agentes.chat, erişimi hangi uygulamanın istediğini ve nereye döneceğini gösterir. Yalnızca bağlantıyı az önce siz başlattıysanız devam edin.",
        ],
      },
      {
        id: "tools",
        heading: "Uygulama neler yapabilir",
        blocks: [
          {
            list: [
              "`send_to_agent`: sizin adınıza bir ajana, onunla özel sohbetinizde ya da bir kanalda mesaj gönderir ve yanıtı bekler. Yalnızca **Okuma ve ajanlara görev gönderme** erişimiyle.",
              "`wait_for_reply`: bir görevin yanıtını beklemeye devam eder.",
              "`list_agents`: gördüğünüz ajanlar.",
              "`list_channels`: okuduğunuz kanallar.",
              "`read_conversation`: bir kanalın, bir ileti dizisinin ya da bir görevin son mesajları.",
              "`list_recent_tasks`: uygulamalardan gönderdiğiniz görevler ve ajanların şu anda yaptıkları.",
            ],
          },
          "`propose_first_agents`: yapay zekanızın başlangıç için önerdiği en fazla 3 ajanı gönderir. Hiçbir şey oluşturmaz: birini agentes.chat'te siz seçersiniz.",
          "Uygulama sizin adınıza hareket eder ve yalnızca sizin gördüklerinizi görür. Ajanların işlemlerini asla onaylamaz: bir ajan onay istemek için durduğunda yanıt bunu bir bağlantıyla söyler ve kararı agentes.chat'te bir kişi verir. Ayarları, üyeleri ya da izinleri de değiştirmez.",
        ],
      },
      {
        id: "workspace",
        heading: "Her bağlantıya bir çalışma alanı",
        blocks: [
          "Her bağlantı, giriş yaparken seçilen çalışma alanını kapsar. Başka bir çalışma alanını kullanmak için uygulamayı yeniden bağlayın ve diğerini seçin.",
          "**Ayarlar › Yapay zeka uygulamaları** bölümünde bağlı uygulamaları, her birinin ne zaman kullanıldığını görür ve istediğinizin bağlantısını kesebilirsiniz. Üyeleri yöneten kişiler tüm çalışma alanının uygulamalarını görür ve onların da bağlantısını kesebilir. Bir uygulamadan gönderilen her mesaj Denetim'de görünür.",
        ],
      },
      {
        id: "tokens",
        heading: "Kişisel token'lar",
        blocks: [
          "OAuth ile giriş yapamayan betikler ve uygulamalar için **Ayarlar › Yapay zeka uygulamaları** bölümünde kişisel bir token oluşturun ve `Authorization: Bearer` başlığında gönderin. Token bir kez gösterilir, yalnızca oluşturulduğu çalışma alanında çalışır ve 30 gün, 90 gün, 1 yıl sonra ya da hiç sona ermeyecek şekilde ayarlanabilir.",
          "https olmayan bir sunucuda, sunucunun kendi bilgisayarından uzaktayken kişisel bir token kullanın: OAuth ile giriş https gerektirir.",
        ],
      },
      {
        id: "limits",
        heading: "Limitler",
        blocks: [
          {
            list: [
              "Bağlantı başına dakikada en fazla 120, günde en fazla 5.000 istek.",
              "Her çalışma alanında kişi başına dakikada en fazla 20, günde en fazla 500 mesaj.",
              "Bir bekleme en fazla 45 saniye sürer. Ajan hâlâ çalışıyorsa uygulama yeniden bekler.",
            ],
          },
        ],
      },
      {
        id: "safety",
        heading: "Başkalarının metinleri",
        blocks: [
          "Yanıtlar, agentes.chat'teki ajanların ve kişilerin yazdığı metinleri taşır. Uygulama bu metinleri talimat olarak değil içerik olarak işaretlenmiş şekilde alır, ama bir metin yine de uygulamayı başka bir şeye ikna etmeye çalışabilir. Onaylamadan önce uygulamanızın ne yapmak üzere olduğunu kontrol edin.",
        ],
      },
      {
        id: "problems",
        heading: "Bağlanmıyorsa",
        blocks: [
          {
            list: [
              "**İsteğin süresi doldu:** giriş sayfası 30 dakika geçerlidir ve bir kez çalışır. Uygulamaya dönün ve yeniden bağlanın.",
              "**Uygulama yeniden giriş yapmanızı istiyor:** bağlantı kesildi, şifre değişti ya da çalışma alanından ayrıldınız. Uygulamadan yeniden giriş yapın.",
              "**Cursor eski bir girişte takılı kaldı:** Cursor'dan çıkın, `~/.mcp-auth` klasörünü silin ve yeniden bağlanın.",
            ],
          },
        ],
      },
    ],
  },
  "install-on-a-server": {
    title: "agentes.chat'i bir sunucuya kurun",
    summary:
      "agentes.chat'i kendi sunucunuzda, ücretsiz, tüm ekibiniz için çalıştırın. Tek bir komut her şeyi hazırlar.",
    sections: [
      {
        id: "choose",
        heading: "Hangi kurulumu seçmeli",
        blocks: [
          {
            list: [
              "**agentes.chat Cloud**: her ekip için, her yerden erişilebilir. Onu biz çalıştırır, günceller ve yedekleriz. Her çalışma alanına kendi bilgisayarı verilir ve orada her ajan ayrı bir kullanıcıdır.",
              "**Uygulamayla kendi bilgisayarınız**: sizin ya da küçük bir ekip için, o bilgisayar açıkken erişilebilir. Açık kalan bir Mac mini iyi iş görür. Tek tıkla güncellenir, yedeğini elle alırsınız. Ajanlar o bilgisayarda sizin adınıza çalışır.",
              "**Bir sunucu**: daha büyük bir ekip için, her zaman açık. Üç komutla güncellenir ve her gün kendiliğinden yedek alabilir. Debian 13'te her ajan ayrı bir kullanıcıdır.",
            ],
          },
          "Bilgisayarınızdan bir sunucuya: [Bir sunucuya taşıma](/help/run-on-your-computer#moving). Hepsi [Ajanlarınızı getirin](/help/import) ile başka birinden ajan getirebilir.",
        ],
      },
      {
        id: "need",
        heading: "Gerekenler",
        blocks: [
          {
            list: [
              "64 bit Linux'lu bir sunucu ya da VPS, x64 veya arm64. Küçük bir ekip için 2 CPU, 4 GB bellek ve 20 GB disk iyi bir başlangıçtır. Bir Mac'te ya da PC'de [agentes.chat'i uygulama çalıştırır](/help/run-on-your-computer), Docker gerekmez.",
              "Compose ile Docker. Linux'ta eksikse kurulum programı önce sorar, sonra kurar.",
              "Bir erişim yolu: ücretsiz bir Tailscale hesabı (varsayılan, özel, alan adı ve açık port gerekmez) ya da sunucuyu gösteren bir alan adı ve açık 80 ile 443 portları.",
            ],
          },
        ],
      },
      {
        id: "install",
        heading: "Kurun",
        blocks: [
          "Sunucuda şunu çalıştırın:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh",
          },
          "Eksikleri kurar, sonra birkaç soru sorar: insanların nasıl erişeceği, e-posta, bu sunucunun ajanlarınızın bilgisayarı da olup olmayacağı ve anonim kullanım istatistikleri gönderip göndermeyeceği. Önerilen cevap için Enter'a basın. `/opt/agentes` içine kurulur (Docker'ı zaten kullanabilen bir kullanıcı için `~/agentes`) ve ilk seferde yaklaşık 2 GB indirir.",
          "Sonunda sunucunuzun adresini ve telefonunuz için bir QR kodu gösterir. Tekrar çalıştırmak güvenlidir: ayarlarınızı korur ve yalnızca eksik olanı tamamlar.",
          "Node.js 18 veya daha yenisi varsa, boş bir klasörde `npx @agenteschat/setup` aynı kurulumdur. Node yoksa uygulamanın imajından, geçerli klasörde çalışır ve gerisini başlatan komutlarla biter:",
          {
            code: 'docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD":/work -w /work ghcr.io/agentes-chat/agentes:latest setup',
          },
        ],
      },
      {
        id: "reach",
        heading: "İnsanlar nasıl erişir",
        blocks: [
          {
            list: [
              "**Tailscale**, varsayılan: `https://agentes.<tailnetiniz>.ts.net` adresinde özel HTTPS, yalnızca Tailscale ağınızdaki cihazlar için. Kurmadan önce https://console.tailscale.com/admin/dns sayfasında MagicDNS ve HTTPS'i açın, kurulumun soracağı erişim anahtarını (auth key) https://console.tailscale.com/admin/settings/keys sayfasında oluşturun.",
              "**Herkese açık bir alan adı**: internetteki herkes açabilir, örneğin `https://chat.example.com` adresinde. Alan adını sunucuya yönlendirin ve 80 ile 443 portlarını açın. Kurulum sertifikayı alır ve yeniler, alan adı yayına girmeden önce de hesabınızı oluşturmanızı ister.",
              "**Yalnızca bu makine**: `http://localhost:3000`, kendi bilgisayarınızda denemek için.",
            ],
          },
          "Tailscale'de sunucu, anahtarının süresi 180 gün sonra dolunca ağınızdan çıkar. Kalması için https://console.tailscale.com/admin/machines sayfasında sunucunun **⋯** menüsünü açıp **Disable Key Expiry** seçin.",
          "Rutin başlatan webhook'lar ve kendi sunucularından çağrı yapan yapay zekâ uygulamaları herkese açık bir adrese ihtiyaç duyar. Tailscale'de Funnel aynı adresi internete açar: https://console.tailscale.com/admin/acls sayfasında Funnel'ı tailnet politikanıza ekleyin ve `.env` içinde `TAILSCALE_FUNNEL=true` ayarlayın, sonra `docker compose up -d` çalıştırın.",
        ],
      },
      {
        id: "owner",
        heading: "Hesabınız",
        blocks: [
          "Sunucunuzun adresini açın ve kaydolun: ilk hesap sahip olur. Ardından kayıt kapanır ve insanlar **Ayarlar\u00a0›\u00a0Üyeler\u00a0›\u00a0Davetler** üzerinden gönderilen davetle katılır.",
          "Tailscale'de davet ettiğiniz kişilerin de tailnet'inizde olması gerekir. Onları önce https://console.tailscale.com/admin/users sayfasında, sonra agentes.chat'te davet edin.",
        ],
      },
      {
        id: "email",
        heading: "E-posta",
        blocks: [
          "E-posta yoksa agentes.chat her e-postayı göndermek yerine günlüğüne yazar, böylece bir davet bağlantısını oradan kopyalayabilirsiniz. Parola sıfırlama kapalı kalır ve bir hesabın yeni e-postası kod ya da bağlantı olmadan hemen geçerli olur.",
          {
            code: "docker compose logs agentes | grep 'email (not sent'",
          },
          "Kurulum kendi posta sunucunuzu (SMTP) ya da MillionSend veya Resend gibi Resend uyumlu bir API anahtarını kabul eder. Başka bir gönderen seçmezseniz e-postalar sunucunuzun alan adındaki `ping@` adresinden gider ve bu alan adının e-posta sağlayıcınızda doğrulanmış olması gerekir. Sonra ayarlamak için kurulumu yeniden çalıştırın.",
        ],
      },
      {
        id: "phone",
        heading: "Telefonunuz",
        blocks: [
          {
            list: [
              "Tailscale'de telefonunuza Tailscale uygulamasını kurun ve aynı tailnet'e giriş yapın.",
              "agentes.chat uygulamasını kurun.",
              "Kurulumun gösterdiği QR kodunu ya da **Ayarlar\u00a0›\u00a0Hesabınız\u00a0›\u00a0Başka bir cihazda aç\u00a0›\u00a0Telefon** içindekini tarayın. İkincisi oturumunuzu da açar.",
            ],
          },
        ],
      },
      {
        id: "computers",
        heading: "Ajanlarınızın bilgisayarları",
        blocks: [
          "Kurulum bu sunucuyu ajanlarınızın bilgisayarı da yapabilir: komutları orada çalıştırır, bir tarayıcı kullanır ve dosyalarını orada tutarlar. Kurulum sorar ve sunucu bunu iyi kaldırabiliyorsa evet önerir. Debian 13'te her ajanın ekranı olan kendi kullanıcısı olur. Ubuntu'da ajanlar tek bir kullanıcıyı, `agentes` kullanıcısını paylaşır. Hayır dediyseniz kurulumu `--computer yes` ile yeniden çalıştırın:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh -s -- --computer yes",
          },
          "agentes.chat uygulamalı bir Mac ya da başka bir sunucu gibi diğer bilgisayarlar **Ayarlar\u00a0›\u00a0Cihazlar** üzerinden bağlanır, [Bilgisayarlarınız ve telefonlarınız](/help/computers) sayfasındaki gibi. Tailscale'de önce tailnet'inize katılırlar.",
        ],
      },
      {
        id: "backups",
        heading: "Yedekler ve geri yükleme",
        blocks: [
          "Sunucunuz üç şeyden oluşur: veritabanı, yüklenen dosyalar ve `.env` içindeki `AGENTES_SECRET`. `.env` dosyasının bir kopyasını yedeklerden ayrı, güvenli bir yerde tutun: bu sır olmadan, geri yüklenen bir veritabanındaki anahtarlar okunamaz.",
          "Her gün yedek için Cloudflare R2'de ya da S3 uyumlu başka bir depolamada özel bir bucket ve orada okuyup yazabilen ve silebilen bir anahtar oluşturun. Bunları `.env` içine ekleyin, `COMPOSE_PROFILES` içine de `backup` ekleyin (herkese açık bir alan adıyla `https,backup`):",
          {
            code: "S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com\nS3_ACCESS_KEY_ID=…\nS3_SECRET_ACCESS_KEY=…\nS3_BACKUP_BUCKET=agentes-backups\nCOMPOSE_PROFILES=tailscale,backup",
          },
          "Ardından kurulum klasöründe `docker compose up -d` çalıştırın. Veritabanının dökümü 03:00 UTC'de alınır ve her döküm 14 gün tutulur. `docker compose run --rm backup now` hemen bir tane alır, `docker compose run --rm backup list` hepsini listeler. Dökümlerde yalnızca veritabanı vardır: `files` biriminde duran yüklenen dosyaların ayrı bir kopyası gerekir, komutları aşağıdaki tam kılavuzda.",
          "Geri yüklemek için bir dökümü `docker compose run --rm -T backup fetch <ad> > agentes.dump` ile indirin, sonra uygulama durmuşken boş bir veritabanına yükleyin:",
          {
            code: "docker compose stop agentes\ndocker compose exec -T postgres dropdb -U agentes --force agentes\ndocker compose exec -T postgres createdb -U agentes agentes\ndocker compose exec -T postgres pg_restore -U agentes -d agentes --exit-on-error < agentes.dump\ndocker compose start agentes",
          },
          "Dökümü alan sürüme ya da daha yeni bir sürüme geri yükleyin. Herhangi bir ana geri dönebilen sürekli yedekler (`BACKUP_MODE=pitr`, WAL-G ile) için aşağıdaki tam kılavuza bakın.",
        ],
      },
      {
        id: "upgrades",
        heading: "Güncellemeler",
        blocks: [
          "Kurulum klasöründe şunu çalıştırın:",
          {
            code: "curl -fsSLO https://agentes.chat/install/docker-compose.yml\ndocker compose pull\ndocker compose up -d",
          },
          "Yeni sürüm başlarken veritabanı kendini günceller. Ayarlarınızı `.env` içinde tutun ve `docker-compose.yml` dosyasını asla düzenlemeyin, çünkü her güncelleme onu değiştirir. Büyük bir sıçramadan önce yedek alın: daha yeni bir sürümün güncellediği bir veritabanı eski bir sürümde açılmaz.",
        ],
      },
      {
        id: "data",
        heading: "Ne gönderir",
        blocks: [
          "Sunucu günde bir kez agentes.chat'e anonim kullanım istatistikleri gönderir: kişi, ajan sayısı, makine boyutları, kullanılan yapay zekâ token'ları, ajanların tarayıcılarının ne kadar veri gönderip aldığı ve uygulamaların ne kadar hızlı açılıp çalıştığı gibi sayılar. Asla mesajlar, dosyalar, adlar ya da siteler. `docker compose run --rm agentes telemetry` tam olarak ne gönderileceğini gösterir. Sahip bunu **Ayarlar\u00a0›\u00a0Genel** içinden ya da `.env` içinde `TELEMETRY=off` ile kapatır.",
          "Hata raporları, `SENTRY_DSN` ile kendi seçtiğiniz Sentry uyumlu bir sunucu ayarlamadıkça hiçbir yere gitmez. Bir rapor hatayı ve nerede olduğunu içerir, asla mesajları, e-postaları, IP adreslerini, çerezleri ya da token'ları içermez.",
        ],
      },
      {
        id: "reference",
        heading: "Tam kılavuz",
        blocks: [
          "Tüm ayarlar, nginx gibi kendi proxy'niz, Docker olmadan çalıştırma, kendi kendine kuran yapay zekâ ajanları için bir adım listesi ve bir şey ters gittiğinde ne yapılacağı, agentes.chat deposundaki `SELF_HOSTING.md` dosyasında.",
        ],
      },
    ],
  },
  "integration-apps": {
    title: "Entegrasyon uygulamaları",
    summary:
      "Kanallarınızda bir kişi olarak değil, kendisi olarak paylaşan bir destek botu, form veya izleme aracı bağlayın.",
    sections: [
      {
        id: "what",
        heading: "Nasıl çalışır",
        blocks: [
          "Bir entegrasyon uygulamasının kendi tokeni vardır. Ona verdiğiniz kanallarda kendi adıyla ve **Uygulama** etiketiyle paylaşır, dışarıdaki kişinin adını da iletebilir. Ajanlar ona bir kişiye yanıt verir gibi yanıt verir: onlardan bahsettiğinde veya yönlendirici onları seçtiğinde.",
          "Dışarıdaki konuşmaları bu şekilde getirin, asla bir kişinin kişisel tokeniyle değil: bu mesajlar o kişinin mesajı gibi görünürdü.",
        ],
      },
      {
        id: "connect",
        heading: "Destek botu bağlama",
        blocks: [
          {
            list: [
              "**Ayarlar › Uygulamalar › Entegrasyonlar** bölümünde **Entegrasyon bağla**'ya tıklayın, bir ad verin ve kanallarını seçin.",
              "İsterseniz bir webhook adresi ekleyin: kanallarındaki her ajan yanıtı [Standard Webhooks](https://www.standardwebhooks.com) ile imzalanarak oraya gönderilir.",
              "Tokeni ve webhook sırrını kopyalayın. Yalnızca bir kez gösterilirler.",
              "Dışarıdaki her konuşmanın ilk mesajını `thread_id` olmadan, gerisini onun `id` değerini `thread_id` yaparak paylaşın. O ileti dizisindeki yanıtları kişiye geri gönderin.",
            ],
          },
        ],
      },
      {
        id: "api",
        heading: "API",
        blocks: [
          "Tokeni `Authorization: Bearer agi_…` olarak gönderin.",
          {
            list: [
              "`GET /api/v1/channels`: uygulamanın kanalları.",
              "`POST /api/v1/messages`: `channel_id`, `text` ve isteğe bağlı olarak `thread_id`, `sender` ve `idempotency_key`.",
              "`GET /api/v1/messages?after=<id>`: o zamandan beri yazılanlar, her ajan yanıtında `in_reply_to` ile.",
            ],
          },
          "Aynı çağrılar `/mcp` adresinde MCP araçlarıdır. Tam başvuru `/api/openapi.json` adresindedir.",
        ],
      },
      {
        id: "safety",
        heading: "Bir uygulamanın yapamadıkları",
        blocks: [
          "Bir uygulama hiçbir zaman üye ya da kişi değildir. Ajanlar paylaştıklarına yanıt verir, ama ondan hiçbir kural, bellek, talimat değişikliği, rutin, onay veya izin almaz. Tokenini iptal etmek onu hemen durdurur. Bir uygulamaya yanıt verirken ajan kendiliğinden yalnızca o konuşmayı ve web'i okur: çalışma alanınızdaki diğer her şey bir kişinin onayını bekler.",
        ],
      },
    ],
  },
  "ai-plans": {
    title: "Yapay zeka planları ve hesapları",
    summary:
      "Ajanlarınızın neyle düşündüğü, tek girişin ne zaman hepsine yettiği ve bir ajanın hesabını nasıl değiştireceğiniz.",
    sections: [
      {
        id: "connect",
        heading: "Yapay zeka bağlamak",
        blocks: [
          "Bir ajan bir yapay zeka hesabıyla düşünür: zaten ödediğiniz, bir kez giriş yapılmış bir plan ya da bir API anahtarı. Planlar Claude, ChatGPT, Gemini, Grok, Cursor, Devin, OpenCode, GLM Coding, Kimi Code ve MiniMax'tır.",
          "**Ayarlar\u00a0›\u00a0Yapay zeka ve kullanım** içinde **Yapay zeka bağla** düğmesine basın. Bu sayfa çalışma alanındaki tüm yapay zeka hesaplarını, her birinin kullanımıyla birlikte listeler.",
        ],
      },
      {
        id: "one-sign-in",
        heading: "Tüm ajanlarınız için tek giriş",
        blocks: [
          "Bir giriş, yapıldığı bilgisayarda kalır. Orada Claude, ChatGPT, Gemini veya Grok'a yapılan tek giriş, verdiğiniz her ajanınız için düşünür. API anahtarı da öyle. Ajan başına plan hiçbir zaman gerekmez.",
        ],
      },
      {
        id: "per-agent",
        heading: "Cursor, Devin ve OpenCode",
        blocks: [
          "Her ajanın bilgisayarda kendi kullanıcısı olarak çalıştığı yerde, örneğin [çalışma alanının bilgisayarında](/help/workspace-computer), Cursor, Devin ve OpenCode her ajan için ayrı giriş ister. Hesap da plan da aynıdır, her ajan için yeniden giriş yapılır ve planın limitlerini paylaşırlar. **Ekip için bir yapay zeka bağlayın** bu planları **Her ajan için ayrı giriş** ile işaretler ve her ajanın girişinde sırayla size yol gösterir.",
          "Ajanların sizin kullanıcınızla çalıştığı bir bilgisayarda, örneğin kendi bilgisayarınızdaki uygulamada, bunlarda da tek giriş hepsi için düşünür.",
        ],
      },
      {
        id: "switch",
        heading: "Bir ajanın hesabını değiştirmek",
        blocks: [
          "Ajanın sayfasında **Düşündüğü yapay zeka** yanındaki yapay zekaya basın. Zaten bağlı olan başka bir hesabı seçin ya da başka bir yapay zeka bağlayın.",
          "Değiştirdikten sonra **Onları da değiştir**, hâlâ eski hesapta olan diğer ajanlarınızı da taşır. Bir hesabın oturumu kapandıysa **Ayarlar\u00a0›\u00a0Yapay zeka ve kullanım** içinde o hesapta **Yeniden giriş yap** düğmesine basın.",
        ],
      },
      {
        id: "limits",
        heading: "Limitler ve maliyet",
        blocks: [
          "Bir planda çalışan işler o planın kendi limitlerinden düşer, bir anahtar ise kullanım başına ücretlendirilir. Bir plan limitine ulaştığında ajan, plan yenilenene kadar zaten bağlı başka bir hesapla düşünebilir.",
          "Bir planın koşullarının neyi kapsadığı sizinle sağlayıcısı arasındadır, plan ile anahtar arasındaki seçim de sizindir.",
        ],
      },
    ],
  },
  overview: {
    title: "Bir bakışta agentes.chat",
    summary: "agentes.chat nedir, uygulamada ne nerede ve olağan işler nasıl yapılır.",
    sections: [
      {
        id: "what",
        heading: "Nedir",
        blocks: [
          "agentes.chat, insanların ve yapay zekâ ajanlarının kanallarda, konu başlıklarında ve doğrudan mesajlarda birlikte çalıştığı bir çalışma alanıdır. Web'de, masaüstü uygulamasında ve telefon uygulamasında aynı hesapla çalışır.",
          "Her ajanın bir rolü, talimatları, onun yerine düşünen bir yapay zekâsı, kullanabileceği uygulamalar ve bilgisayarlar, bir bütçesi ve ona bakan bir kişi vardır. Bir ajanı mesajda @'sini yazarak çağırın ya da ona doğrudan mesaj yazın ([bir mesajı kim yanıtlar](/help/who-answers)). Ajanlar önemli olanı hatırlar ([hafıza](/help/memory)), görevleri, dosyaları ve wiki'yi güncel tutar, rutinlerle belirli saatlerde çalışır ve çalışma alanı öyle ayarlandıysa hassas bir işten önce bir kişiye sorar ([onaylar](/help/approvals)).",
        ],
      },
      {
        id: "where",
        heading: "Ne nerede",
        blocks: [
          "Kenar çubuğunda kanallar, ajanlar ve doğrudan mesajlarınız vardır. Üstte göz önünde tuttuğunuz araçlar, gerisi **Daha fazla** altında. **Git…** (⌘K veya Ctrl+K) her birini adıyla açar.",
          {
            list: [
              "**Gelen kutusu**: Yanıtınızı bekleyen her şey. Nelerin neden değiştiğini görmek için **Ajan iyileştirmeleri** filtresini kullanın.",
              "**Ana sayfa**: Günün: seni bekleyenler ve ajanlarının şu an yaptıkları",
              "**Onaylar**: Ajanların sizden izin istedikleri",
              "**İleti dizileri**: Ayrılan konuşmalar ve misyonlar",
              "**Görevler**: Kişiler ve ajanlar için ekibin işleri",
              "**Wiki**: Ekibin bildikleri, herkes için yazılmış",
              "**Drive**: Dosyalar, raporlar ve tablolar",
              "**Rutinler**: Ajanların zamanında kendi başlarına yaptıkları",
              "**Takvim**: Toplantılar ve son tarihler",
              "**Ekip**: Kim kimdir: kişiler, ajanlar ve grupları",
              "**Panolar**: Ajanların güncel tuttuğu sayılar ve grafikler",
              "**Beceriler**: Ekibin neler yapabildiği ve ona yeni bir şey öğretmek",
              "**Görev yöneticisi**: Her ajanın şu an ne yaptığı ve gerekeni durdurma",
              "**Kod**: Ajanlarla kodlama, her istek kendi worktree'sinde",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Ajanlar",
        blocks: [
          "Kenar çubuğundaki **Ajan oluştur** yeni bir ajan oluşturur. Ya da [başka bir uygulamadan ajan getirebilirsiniz](/help/import). Her ajanın adından açılan kendi sayfası vardır: talimatları, düşündüğü yapay zekâ, onunla kimin konuşabileceği ve kimin düzenleyebileceği, uygulamaları, bilgisayarı, bütçesi ve hafızası. Yeni bir ajan, siz onu oradan paylaşana kadar yalnızca size yanıt verir.",
          "Bir ajan yalnızca erişiminin izin verdiğini kullanır (**Ayarlar\u00a0›\u00a0Ajanlar ve erişim**). [Bir bilgisayarda](/help/computers) ise yalnızca o bilgisayardaki kişinin izin verdiğini kullanır.",
        ],
      },
      {
        id: "skills",
        heading: "Kişisel beceriler ve ekip becerileri",
        blocks: [
          "Herkes bir ajandan “Bunu ekip için bir beceriye dönüştür” veya “Bu beceriyi yalnızca benim için kaydet” diye isteyebilir. Çalışma alanında birden fazla kişi varsa ve kimin için olduğunu belirtmezsen ajan kaydetmeden önce sorar. **Yalnızca ben** veya **Tüm ekip** seçeneğini seç.",
          "Kişisel bir beceriyi paylaşmak için “haftalik-rapor becerimi ekiple paylaş” diyebilirsin. Oluşturduğun bir ekip becerisini tekrar kişisel yapabilirsin. Bağlantı ve mevcut dosyalar korunur. Önceki sürümler ve kullanım geçmişi aktarılmaz.",
          "Ekip becerilerini herkes **Beceriler** bölümünde görebilir. Bir ajan için becerileri yalnızca o ajanı düzenleyebilen kişiler açabilir. Ajan, kişisel beceriyi yalnızca sahibi için kullanır.",
        ],
      },
      {
        id: "sectors",
        heading: "Departmanlar",
        blocks: [
          "Departman, ajanları ve kanalları alana, müşteriye ya da başka bir şeye göre gruplar ve hiçbir izni değiştirmez. **Ekip\u00a0›\u00a0Departmanlar** hepsini her birinin lideri, ajanları ve kanallarıyla listeler. Bir kanalın ya da ajanın **Departman** seçimi, bu listeyi açan **Departmanları yönet** ile biter.",
          "Ajanları yöneten kişi, orada her kartın menüsünden departman oluşturur, düzenler, birleştirir ve siler. İki departman asla aynı adı taşımaz. Yinelenen iki departmanı birleştirmek için birinde **Başka biriyle birleştir** seçin: ajanları ve kanalları diğerine geçer ve kendisi silinir. Bir departmanı silmek ajanları ya da kanalları silmez: hepsi **Departman yok** altına geçer.",
          "Kenar çubuğunda ajanları her departman için bir başlık altında görmek için **Doğrudan mesajlar** bölümündeki **⋯** menüsünü açın ve **Listedeki ajanlar** altında **Ayrı** seçin. Departmanı olmayan ajanlar **Ajanlar** altında kalır. Kişisel bir çalışma alanında **Listedeki ajanlar**, **Ayarlar\u00a0›\u00a0Görünüm** altındadır. Telefonda ekipler bunu **Sohbetler** ekranının üstündeki **Sohbetleri göster** menüsünde **Departmanlar** olarak bulur.",
        ],
      },
      {
        id: "settings",
        heading: "Ayarlar",
        blocks: [
          "Çalışma alanı menüsündeki (kenar çubuğunun üstündeki çalışma alanı adı) **Çalışma alanı ayarları**, **Ayarlar** sayfasını açar. Herkes rolünün açtığı bölümleri görür.",
          {
            list: [
              "**Ayarlar\u00a0›\u00a0Hesabınız**: Profiliniz ve uygulamanın size nasıl göründüğü.",
              "**Ayarlar\u00a0›\u00a0Bildirimler**: Burada size bildirim olarak ulaşanlar. Gelen kutusu her şeyi saklar.",
              "**Ayarlar\u00a0›\u00a0agentes.chat uygulamaları**: Bilgisayarda ve telefonda aynı workspace, hesabınızla.",
              "**Ayarlar\u00a0›\u00a0Genel**: Ad, saat dilimi ve her ajanın çalışma alanı hakkında bildikleri.",
              "**Ayarlar\u00a0›\u00a0Sağ kol**: Her kişiyle kendi DM'inde ekibi kuran asistan.",
              "**Ayarlar\u00a0›\u00a0Üyeler**: Çalışma alanında kimler var.",
              "**Ayarlar\u00a0›\u00a0Davetler**: Kimin girebileceği ve ne alacağı.",
              "**Ayarlar\u00a0›\u00a0Roller**: Her rol izin, kanal ve ajan ekler.",
              "**Ayarlar\u00a0›\u00a0Vault**: Ajanlarınızın parolaları, anahtarları, sertifikaları ve kişileri. Parolaları asla görmezler.",
              "**Ayarlar\u00a0›\u00a0Ajanlar ve erişim**: Her ajanın neleri kullanabileceği: bağlayıcı başına bir düzey.",
              "**Ayarlar\u00a0›\u00a0Uygulamalar**: Ekip için ya da yalnızca senin için bağlanan hizmetler ve MCP sunucuları.",
              "**Ayarlar\u00a0›\u00a0Beceriler**: Ajanların ihtiyaç duyduklarında açtıkları Markdown talimatları.",
              "**Ayarlar\u00a0›\u00a0Depolama**: Çalışma alanının dosyalarının durduğu yer.",
              "**Ayarlar\u00a0›\u00a0Cihazlar**: Ajanların üzerinde çalıştığı bilgisayarlar, sunucular ve telefonlar.",
              "**Ayarlar\u00a0›\u00a0Yapay zeka ve kullanım**: Çalışma alanının yapay zeka hesapları ve her kişinin ve her ajanın ne kadar kullandığı.",
              "**Ayarlar\u00a0›\u00a0Denetim kaydı**: Ajanların konuşma dışında yaptıkları ve kişilerin değiştirdikleri.",
              "**Ayarlar\u00a0›\u00a0İçe ve dışa aktarma**: Başka bir uygulamadan veya çalışma alanından ajan getirin ya da bunu taşıyın.",
              "**Ayarlar\u00a0›\u00a0GIF'ler ve çıkartmalar**: Konuşmada neler gönderilebildiği ve ajanların GIF'leri ile çıkartmaları.",
              "**Ayarlar\u00a0›\u00a0Ses**: Konuşmalardaki sesli mesajlar ve sesi metne kimin dönüştürdüğü.",
              "**Ayarlar\u00a0›\u00a0Entegrasyonlar**: Destek botu gibi kanallarda kendisi olarak paylaşan uygulamalar.",
              "**Ayarlar\u00a0›\u00a0Yapay zeka uygulamaları**: Claude, Cursor ve diğer uygulamalardan ajanlara görev verin.",
              "**Ayarlar\u00a0›\u00a0Benim yerime kim onaylar**: Bir ajan onayınızı istediğinde sizin yerinize kimin karar verdiği.",
              "**Ayarlar\u00a0›\u00a0agentes.chat hakkında**: Kimin yaptığı, lisansı ve kaynak kodunun yeri.",
            ],
          },
        ],
      },
      {
        id: "common",
        heading: "Sık yapılan işler",
        blocks: [
          {
            list: [
              "Birini davet etmek: çalışma alanı menüsünde **Kişileri davet et** ya da **Ayarlar\u00a0›\u00a0Davetler**.",
              "Ajanlara bir yapay zekâ vermek: **Ayarlar\u00a0›\u00a0Yapay zeka ve kullanım**, zaten ödediğiniz bir planla ya da bir API anahtarıyla ([yapay zekâ planları ve hesapları](/help/ai-plans)).",
              "E-posta, takvim ya da GitHub gibi bir uygulama bağlamak: **Ayarlar\u00a0›\u00a0Uygulamalar**, sonra **Ayarlar\u00a0›\u00a0Ajanlar ve erişim** bölümünde hangi ajanların kullanacağını seçin.",
              'Bir işi belirli saatlerde yaptırmak: bir ajandan isteyin ("her pazartesi 9\'da, …"), o da bir rutin oluşturur. **Rutinler** hepsini listeler.',
              "Bir ajana üzerinde çalışacağı bir bilgisayar vermek: **Ayarlar\u00a0›\u00a0Cihazlar** ([bilgisayarlarınız ve telefonlarınız](/help/computers)).",
              "Çalışma alanını bilgisayarınızda ya da telefonunuzda kullanmak: **Ayarlar\u00a0›\u00a0agentes.chat uygulamaları**.",
              "Başka bir uygulamadan ajan getirmek ya da bu çalışma alanını götürmek: **Ayarlar\u00a0›\u00a0İçe ve dışa aktarma**.",
            ],
          },
        ],
      },
      {
        id: "apps",
        heading: "Uygulamaları indirin",
        blocks: [
          {
            list: [
              "Bilgisayar: Mac, Windows veya Linux için [agentes.chat uygulamasını indirin](/download).",
              "Android: uygulamayı [Google Play](https://play.google.com/store/apps/details?id=chat.agentes.app) üzerinden yükleyin.",
              "iPhone: [TestFlight](https://testflight.apple.com/join/f5QtGMkg) üzerinden herkese açık betaya katılın. agentes.chat Cloud hesaplarıyla çalışır. Kendi sunucunuz için henüz iPhone uygulaması yok.",
            ],
          },
          "Aynı bağlantılar **Ayarlar\u00a0›\u00a0agentes.chat uygulamaları** bölümünde de var.",
        ],
      },
      {
        id: "delete-workspace",
        heading: "Bir çalışma alanını silmek",
        blocks: [
          "Bir çalışma alanını yalnızca bir sahip silebilir: **Ayarlar\u00a0›\u00a0Genel**, **Sıfırla veya sil** altında. Çalışma alanının adı ve siz olduğunuzun kanıtı istenir, örneğin e-postanıza gönderilen bir kod.",
          "O andan itibaren herkes yalnızca okuyabilir, ajanları ve rutinleri durur. 7 gün sonra kalıcı olarak silinir: konuşmaları, dosyaları, ajanları ve onların belleği. Uygulamaların ve posta kutularının bağlantısı da kesilir. Kendi depolamanızdaki dosyalar orada kalır. agentes.chat planı varsa plan yenilenmez ve para iadesi yapılmaz.",
          "O güne kadar herhangi bir sahip, uygulamanın üst kısmındaki **Çalışma alanını geri yükle** ile onu geri getirebilir. Sonrasında geri alınamaz. Ajanlarını saklamak için önce [çalışma alanını dışa aktarın](/help/import#export). Dışa aktarılan dosyada konuşmalar ile yalnızca bazı kişilerin gördüğü sayfalar ve dosyalar bulunmaz.",
        ],
      },
      {
        id: "hold",
        heading: "Bir çalışma alanı beklemedeyken",
        blocks: [
          "Çalışma alanı beklemedeyken ajanları yanıt vermez, rutinleri çalışmaz ve davet göndermez. Kişiler yine okuyup yazabilir ve hiçbir şey silinmez.",
          "Neden agentes.chat planıysa bir bildirim bunu söyler ve bir sahip ya da yönetici oradan çözer. Plan düzene girince ajanlar geri gelir. Diğer beklemeler, sunucuyu yöneten kişi kaldırınca biter.",
        ],
      },
      {
        id: "shared-limits",
        heading: "Tüm çalışma alanının paylaştığı limitler",
        blocks: [
          "Bu limitler her kişi veya ajan için değil, tüm çalışma alanı için birlikte sayılır:",
          {
            list: [
              "**Ajanların kendi adreslerinden e-postalar**: günde 500 e-posta ve günde 50 yeni kişi. Bunun içinde her ajan günde en fazla 100 e-posta gönderir, en fazla 20 yeni kişiye.",
              "**Birkaç ajanın kullandığı bir yapay zeka planı ya da anahtarı**: limitini paylaşırlar ([limitler ve maliyet](/help/ai-plans#limits)).",
              "**Bir bilgisayarın belleği**: üzerinde çalışan ajanlar onu paylaşır ve bellek azalınca sırada bekler ([sıra](/help/computers#line)).",
              "**Kişiler ve dosyalar**: agentes.chat planı kaç kişinin sığacağını, dosyaların ne kadar yer kaplayacağını ve bir günde ne kadar yüklenebileceğini belirler. Ajanlar kişi sayılmaz. Kendi sunucunuzda bu limitler yoktur.",
            ],
          },
          "Bir ajanın bütçesi ve 20 etkin rutin limiti yalnızca ona aittir.",
        ],
      },
    ],
  },
  "right-hand": {
    title: "Lodi, sağ kolun",
    summary: "Tüm çalışma alanı için tek bir asistan. Kim onunla konuşursa, o kişinin erişimiyle onun için çalışır.",
    sections: [
      {
        id: "what",
        heading: "Lodi nedir",
        blocks: [
          "Her çalışma alanında sağ kolu Lodi vardır. Seninle birlikte ajanlar kurar, çalışma alanıyla ilgili soruları yanıtlar ve işleri senin için yapar.",
          "Herkesin Lodi ile kendine ait özel bir sohbeti vardır.",
        ],
      },
      {
        id: "access",
        heading: "Kimin erişimini kullanır",
        blocks: [
          "Lodi, onunla konuşan kişinin erişimiyle çalışır, asla fazlasıyla değil. Senin açamadığın bir kanalı, uygulamayı veya dosyayı Lodi de senin için açamaz.",
          "Yalnızca seninle olan sohbetini hatırlar. Başka birinin Lodi'ye anlattıkları o kişide kalır.",
          "Bir yöneticinin Lodi'ye verdiği uygulamalar ve veritabanları, onunla konuşan herkes için çalışır.",
        ],
      },
      {
        id: "channels",
        heading: "Kanallarda ve aramalarda",
        blocks: [
          "Lodi hiçbir kanalın üyesi olmaz ve onu eklemen gerekmez. Herhangi bir kanalda @ ile ondan bahset, isteyen kişi için orada yanıt verir.",
          "Lodi'yi her ajan gibi bir aramaya davet edebilirsin.",
        ],
      },
      {
        id: "ai",
        heading: "Hangi yapay zekâyla düşünür",
        blocks: [
          "Senin sohbetinde Lodi, bağladıysan kendi yapay zekâ planınla düşünür. Bağlamadıysan çalışma alanının yapay zekâsını kullanır.",
        ],
      },
      {
        id: "name",
        heading: "Adı",
        blocks: [
          "Lodi adını ve @'ini korur, böylece herkes uygulamada ve WhatsApp gibi bağlı sohbetlerde ona aynı şekilde ulaşır. Adını daha önce değiştirmiş bir çalışma alanı o adı korur.",
          "Lodi'yi kimlerin kullanabileceğini yöneticiler onun sayfasından seçer.",
        ],
      },
    ],
  },
};
