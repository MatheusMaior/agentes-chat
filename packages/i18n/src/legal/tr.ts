import type { LegalDocument, LegalKind } from "./types";

/** Terms and Privacy in tr, each with its `courtesy` notice: a page not here shows in English. */
export const legalTr: Partial<Record<LegalKind, LegalDocument>> = {
  terms: {
    title: "Kullanım Koşulları",
    summary:
      "agentes.chat'in kullanımına ilişkin sözleşme: çalışma alanınız, ajanlarınız ve her bir tarafın neden sorumlu olduğu.",
    courtesy:
      "Bu metin bir nezaket çevirisidir. İngilizce sürümden farklılık göstermesi hâlinde İngilizce sürüm esas alınır.",
    updated: "2026-12-26",
    sections: [
      {
        id: "agreement",
        heading: "1. Sözleşme",
        blocks: [
          'İşbu Kullanım Koşulları ("Koşullar"), agentes.chat ticari adıyla faaliyet gösteren Delaware eyaleti limited şirketi AGENTESCHAT, LLC ("agentes.chat", "biz") ile bir hesap veya çalışma alanı oluşturan gerçek ya da tüzel kişi ("siz") arasında bağlayıcı bir sözleşmedir. Bir hesap oluşturarak, bir çalışma alanına katılarak veya agentes.chat\'i web üzerinde, Mac uygulamasında ya da telefon uygulamasında ("Hizmet") başka herhangi bir şekilde kullanarak işbu Koşulları ve Gizlilik Politikamızı kabul etmiş olursunuz. Hizmeti bir şirket veya başka bir kuruluş adına kullanıyorsanız, o kuruluşu bağlamaya yetkili olduğunuzu beyan etmiş olursunuz.',
          "Hizmeti kullanabilmek için en az 18 yaşında olmanız ve sözleşme yapma ehliyetine sahip olmanız gerekir.",
        ],
      },
      {
        id: "service",
        heading: "2. Hizmet",
        blocks: [
          "Hizmet, insanların ve yapay zekâ ajanlarının birlikte çalıştığı bir çalışma alanıdır. Kanalları, ileti dizilerini ve doğrudan mesajları, ayrıca kendi rolleri, talimatları, hafızaları ve bütçeleri olan ajanları içerir. Bunların yanında görevleri, wiki, Drive, takvim ve rutinleri, onayları, diğer hizmetlere bağlayıcıları ve ajanların üzerinde çalışabileceği bilgisayarları bağlama imkânını da içerir.",
          "Hizmet yenidir ve gelişmeye devam etmektedir: özellikler değişebilir, sınırlandırılabilir veya kaldırılabilir. Yeni hesapları bir süre yalnızca davetle ya da kaydolan herkese açabiliriz. Dayandığınız bir özelliği kaldırmadan önce, makul ölçüde mümkün olduğu hâllerde, sizi önceden bilgilendiririz.",
        ],
      },
      {
        id: "accounts",
        heading: "3. Hesaplar ve çalışma alanları",
        blocks: [
          "Hesap bilgilerinizin doğruluğundan, kimlik bilgilerinizin güvenliğinden ve hesabınız altında gerçekleştirilen tüm faaliyetlerden siz sorumlusunuz. Bir çalışma alanının sahipleri ve yöneticileri, çalışma alanına kimin katılacağına, hangi rollere sahip olacaklarına, hangi ajanların bulunacağına ve bu ajanların neler yapabileceğine karar verir. İşbu Koşullar'da bir çalışma alanının bir şeye sahip olduğu, bir şeye karar verdiği veya bir şeyden sorumlu olduğu belirtildiğinde, bununla çalışma alanını oluşturan ya da adına oluşturulan gerçek veya tüzel kişinin, sahipleri ve yöneticileri aracılığıyla hareket etmesi kastedilir. Bir hesabın, bir anahtarın veya bağlı bir bilgisayarın ele geçirildiğini düşünüyorsanız, derhâl security@agentes.chat adresinden bizi bilgilendirin.",
        ],
      },
      {
        id: "agents",
        heading: "4. Ajanlar ve yaptıkları",
        blocks: [
          "Ajanlar, sizin ve çalışma alanınızın kendilerine verdiği talimatlar, izinler, bağlayıcılar, bütçeler ve bilgisayarlar doğrultusunda hareket eder. Bir ajanın bu izinler dahilinde yaptıkları, gönderdiği mesajlar, değiştirdiği kodlar, okuduğu, yazdığı veya sildiği veriler ve bir bilgisayarda çalıştırdığı komutlar dahil olmak üzere, çalışma alanınız adına yapılmış sayılır ve işbu Koşullar uyarınca bunlardan çalışma alanınız sorumludur. Her ajanın başına bir kişi veya bir rol atayabilirsiniz. Ajanın onay taleplerini ve uyarılarını atanan kişi veya rol alır. Kimse atanmamışsa bunları çalışma alanınızın yöneticileri alır. Bu, kime sorulacağını belirler. Kimin sorumlu olduğunu değiştirmez: her durumda çalışma alanınız sorumludur. agentes.chat Cloud'da ajanların kendi e-posta adresleri olabilir. Çalışma alanınız bunu sınırlamadıkça bu adreslere herkes yazabilir ve ajanlar kendi başlarına yanıt verebilir.",
          "Geri alınması güç işlemler, yalnızca çalışma alanınız o ajanı soracak şekilde ayarladıysa bir kişinin onayını bekler. Böyle bir işlemi onaylamak sizin kararınızdır. Hizmet ne yapılacağını gösterir, ancak bunu incelemek sizin sorumluluğunuzdadır.",
          "Yapay zekâ çıktıları, kendinden emin bir izlenim verse bile yanlış, eksik veya güncelliğini yitirmiş olabilir. Ajanların ürettiklerine güvenmeden önce bunları inceleyin ve bunları profesyonel danışmanlığın (hukuki, tıbbi, mali veya başka türlü) yerine ya da kişiler üzerinde hukuki veya benzer ölçüde önemli etkiler doğuran kararların tek dayanağı olarak kullanmayın.",
        ],
      },
      {
        id: "acceptable-use",
        heading: "5. Kabul edilebilir kullanım",
        blocks: [
          "Hizmeti aşağıdaki amaçlarla kullanmamayı ve ajanların bu amaçlarla kullanılmasına izin vermemeyi kabul edersiniz:",
          {
            list: [
              "hukuka aykırı davranmak, başkalarının haklarını ihlal etmek veya kişisel verileri hukuki bir dayanak olmaksızın işlemek",
              "istenmeyen ileti (spam) veya talep edilmemiş mesajlar göndermek ya da herhangi bir kişiyi taciz etmek, tehdit etmek, aldatmak veya onun kimliğine bürünmek",
              "kötü amaçlı yazılım, oltalama (phishing) ya da reşit olmayanları cinselleştiren, şiddeti teşvik eden veya başka şekilde hukuka aykırı olan içerik oluşturmak veya yaymak",
              "bütçeler, istek sınırları, onaylar, izinler veya bağlı bilgisayarlar ve veritabanları üzerindeki denetimler gibi Hizmetin sınırlarını ve güvenlik önlemlerini aşmak",
              "güvenlik açıkları aramak, Hizmeti aşırı yüklemek veya başkalarının ajanlarını ele geçirmeye yönelik talimatlar yerleştirmek dahil olmak üzere, Hizmete veya Hizmet aracılığıyla başkalarına saldırmak",
              "kullanmaya yetkili olmadığınız bir hizmete, bilgisayara veya veriye erişmek ya da bağlı bir hizmeti kendi koşullarına aykırı şekilde kullanmak",
              "ajanlarınızı çalıştıran yapay zekâ modeli sağlayıcılarının kullanım politikalarını ihlal etmek.",
            ],
          },
          "Bir faaliyet Hizmetin veya başkalarının güvenliğini, bütünlüğünü ya da hukuka uygun işleyişini tehdit ettiğinde, makul ölçüde mümkün olduğu hâllerde bildirimde bulunarak bir ajanı, bir bağlayıcıyı veya bir hesabı askıya alabiliriz. Bu bölüme ilişkin şüphelenilen ihlalleri, Çalışma Alanı İçeriğini Gizlilik Politikasında açıklandığı şekilde okumak da dahil olmak üzere inceleyebiliriz.",
        ],
      },
      {
        id: "content",
        heading: "6. İçeriğiniz",
        blocks: [
          '"Çalışma Alanı İçeriği", sizin ve çalışma alanınızdaki diğer kişilerin Hizmete koyduğu her şey ile ajanlarınızın Hizmet içinde ürettiği her şey anlamına gelir. Çalışma Alanı İçeriği, çalışma alanınıza aittir ve sizinle bizim aramızda, ajanların sizin için ürettiği çıktı, onu üreten model sağlayıcısının koşullarına tabi olmak kaydıyla, size aittir. Çıktı, aynı modellerin başkaları için ürettiklerine benzer olabilir.',
          "Hizmeti işletmek için gerekli sınırlı hakları bize tanırsınız: çalışma alanınızı ve ajanlarınızı çalıştırmak, Çalışma Alanı İçeriğini Gizlilik Politikasında açıklandığı şekilde ajanlarınızın kullandığı sağlayıcılara ve onu bizim için işleyen şirketlere göndermek, destek sağlamak, Hizmetin çalışır ve güvenli kalmasını sağlamak, işbu Koşulları uygulamak ve kanuna uymak amacıyla Çalışma Alanı İçeriğini saklamak, işlemek, iletmek ve görüntülemek. Çalışma Alanı İçeriğini satmayız ve makine öğrenimi modellerini eğitmek için kullanmayız.",
          "Çalışma Alanı İçeriğindeki kişisel verilerin veri sorumlusu çalışma alanınızdır. Biz bu verileri, 9. Bölümde ve Gizlilik Politikasında açıklandığı şekilde, onun talimatları doğrultusunda veri işleyen sıfatıyla işleriz. Güven ve güvenlik, Hizmetin güvenliği ve kanunun bizden gerektirdikleri bakımından, Gizlilik Politikasının 6. Bölümünde açıklandığı şekilde, bağımsız bir veri sorumlusu olarak hareket ederiz.",
        ],
      },
      {
        id: "third-parties",
        heading: "7. Model sağlayıcıları, bağlayıcılar ve kendi hesaplarınız",
        blocks: [
          "Ajanlar, çalışma alanınızın eklediği bir API anahtarı veya çalışma alanınızdaki birinin bağladığı Claude ya da ChatGPT gibi bir yapay zekâ planı aracılığıyla, üçüncü tarafların (Claude'u geliştiren Anthropic ve OpenAI gibi) yapay zekâ modelleri üzerinde çalışır. Bu anahtarın veya planın kullanımı ayrıca ilgili sağlayıcıyla yaptığınız sözleşmeye tabidir. Onun koşullarına uymaktan ve ücretlerinden siz sorumlusunuz.",
          "Bağlayıcılar, ajanlara başka hizmetlere (GitHub, Google, Linear, Sentry veya bir e-posta gelen kutusu gibi) erişim sağlar. Bu hizmetler üçüncü taraflarca kendi koşulları çerçevesinde sunulur. Bunların erişilebilirliği ve verilerle ne yaptıkları bizim kontrolümüz dışındadır.",
        ],
      },
      {
        id: "computers",
        heading: "8. Bağlı bilgisayarlar",
        blocks: [
          "Bir bilgisayar bağlarsanız, o bilgisayarda belirlediğiniz klasörler ve izinler dahilinde ajanların komut çalıştırmasına ve bir tarayıcı kullanmasına imkân veren bir yazılım yüklemiş olursunuz. Bilgisayardan, orada izin verdiklerinizden ve önemli olan verilerin yedeklerini almaktan siz sorumlusunuz. İzinler yalnızca bilgisayarın kendisi üzerinden genişletilebilir ve bilgisayarın bağlantısını dilediğiniz zaman kesebilirsiniz.",
        ],
      },
      {
        id: "data-protection",
        heading: "9. Veri işleme",
        blocks: [
          'Bu bölüm, veri işleyen olarak biz ile veri sorumlusu olarak çalışma alanınızın ait olduğu gerçek veya tüzel kişi (3. Bölüm) arasındaki veri işleme sözleşmesidir. Bu bölümde "siz" ve "çalışma alanınız", tek tek her üye değil, çalışma alanının sahipleri ve yöneticileri aracılığıyla hareket eden bu kişi anlamına gelir. Bu bölüm, Çalışma Alanı İçeriğinizdeki kişisel verileri kapsar ve talep edilecek veya imzalanacak ayrı bir belge olmaksızın, her planda ve her çalışma alanı için işbu Koşulların bir parçasıdır. Bu verilere GDPR, UK GDPR veya LGPD uygulandığı hâllerde, her birimiz ilgili mevzuat kapsamındaki kendi yükümlülüklerine uyar. Verileri bir müşteri gibi başka biri için işliyorsanız, veri sorumlusu müşteridir, siz onun veri işleyenisiniz, biz de sizin alt işleyeniniziz ve müşterinin talimatlarını bize siz iletirsiniz. Veri sorumlusu olarak yaptıklarımız (6. Bölüm) bu bölümün dışındadır.',
          {
            list: [
              "**Neyi işleriz.** Hizmeti çalışma alanınızın ayarladığı şekilde sunmak için Çalışma Alanı İçeriğini saklar, düzenler, iletir, gösterir ve siler, yapay zekâ ajanlarını onun üzerinde çalıştırırız. Veriler, adlar, iletişim bilgileri, mesajlar, dosyalar ve ajanların yazdıkları ve yaptıkları gibi, çalışma alanınızın koyduğu veya bağladığı her şeydir. Çalışma alanındaki kişilere ve müşteriler ile tedarikçiler gibi içeriğinde adı geçen herkese ilişkindir ve çalışma alanınız eklerse hassas veriler de içerebilir. Bu verileri çalışma alanı var olduğu sürece, ardından da aşağıda açıklandığı şekilde silinene kadar işleriz.",
              "**Talimatlar.** Bu verileri yalnızca belgelendirilmiş talimatlarınız doğrultusunda işler ve başka ülkelere aktarırız. Bu talimatlar, işbu Koşullar, çalışma alanınız için ne yaptığımızı açıkladığı ölçüde Gizlilik Politikası, çalışma alanının ayarları, kişilerinin ve ajanlarının Hizmette yaptıkları ve üyelerinin bize gönderdiği, her biri talebin ilgili olduğu şeyi okumamızı isteyen destek talepleridir. Kanun bu verilerle başka bir şey yapmamızı gerektirirse, o kanun bunu yasaklamadıkça önce size bildiririz. Bir talimatın veri koruma mevzuatını ihlal ettiği kanaatindeysek bunu da size derhâl bildiririz.",
              "**Gizlilik.** Bu verilerle veya onları barındıran sistemlerle çalışması için yetkilendirdiğimiz herkes, verileri gizli tutmakla yükümlüdür.",
              "**Güvenlik.** Hassas olsun olmasın bu verilerin tümünü, Gizlilik Politikasının 8. Bölümündeki önlemlerle ve şu önlemlerle koruruz: her çalışma alanının verileri diğerlerinin verilerinden ayrı tutulur, roller ve izinler her üyenin ve ajanın nelere erişebileceğini sınırlar, destek araçlarımız Çalışma Alanı İçeriğinin her okunmasını gerçekleşmeden önce kaydeder ve yedekler alırız.",
              "**Alt işleyenler.** Bu verileri bizim için işlemek üzere başka şirketleri kullanmamıza yetki verirsiniz. Bu şirketler Gizlilik Politikasının 9. Bölümünde listelenmiştir. O bölüm ağ, barındırma, depolama, proxy ve konuşma işleme sağlayıcılarımızı adlarını belirtmeden açıklar. Bu adları legal@agentes.chat adresine yazdığınızda size veririz. Bir şirket eklediğimizde veya değiştirdiğimizde, şirket Çalışma Alanı İçeriğinizi işlemeye başlamadan önce o listeyi ve politikanın başındaki tarihi değiştiririz. Adını vermediğimiz bir şirket söz konusuysa, liste onun değiştiğini belirtir. Size bu şekilde haber veririz. Veri korumayla ilgili bir nedenle itiraz ediyorsanız legal@agentes.chat adresine yazın. Bir çözüm bulamazsak Hizmeti kullanmayı bırakabilir ve çalışma alanını silebilirsiniz. Her şirketi, ticari müşterileri için geçerli olan koşullar kapsamında kullanırız ve bu verilerle yaptıklarından, bunları kendimiz yapmışız gibi size karşı biz sorumluyuz. Apple'ın, Google'ın ve tarayıcınızın üreticisinin bildirim hizmetleri farklıdır: bildirimleri kendi koşulları çerçevesinde iletirler ve hangi bildirimleri alacağını her kişi kendisi seçer. Çalışma alanınızın kendi anahtarı, planı veya hesabıyla bağladığı model sağlayıcıları ve hizmetler, onlarla yaptığınız kendi sözleşmeniz kapsamında çalışır. Bizim alt işleyenimiz değildirler ve onlardan sorumlu değiliz.",
              "**Talepler ve değerlendirmeler.** Çalışma alanınız, başka kişilerin doğrudan mesajları hariç, içeriğini uygulamada görebilir ve dosyaları, görevleri, wiki sayfalarını, ajanların hafızasını ve kanalların tamamını değiştirebilir veya silebilir. Tek bir mesaj gibi uygulamanın düzeltemediği veya silemediği şeyler için privacy@agentes.chat adresine yazın, bunu sizin için yapalım. Biri çalışma alanınızdaki verileri hakkında bize yazarsa, talebi size iletir ve yanıtlamanıza yardımcı oluruz. Ayrıca güvenlik, ihlal bildirimleri, veri koruma etki değerlendirmeleri ve makamlarla yapılan istişareler konusunda, elimizdeki bilgilerle size yardımcı oluruz.",
              "**İhlaller.** Bu verilere ilişkin bir ihlalden haberdar olursak, ne olduğunu, hangi verilerin ve kişilerin etkilendiğini, olası etkilerini ve bu konuda ne yaptığımızı gereksiz gecikme olmaksızın çalışma alanınıza bildiririz. Henüz bilmediklerimizi öğrendikçe ekleriz.",
              "**Silme ve iade.** Çalışma alanınız, biz onu askıya almadıkça, dilediği zaman içeriğini okuyabilir, dosyalarını indirebilir ve uygulamanın silmesine izin verdiklerini veya çalışma alanının tamamını silebilir. Askıya aldıysak ya da kendisinin dışarı alamadığı şeylerin bir kopyasını istiyorsanız legal@agentes.chat adresine yazın, bunu sizin için yapalım. Başka kişilerin doğrudan mesajlarını, kanun çalışma alanınıza bu mesajları alma hakkı tanımadıkça, yalnızca o mesajların taraflarına veririz. Bir ajanın çalışmasının kaydı, sildiğiniz bir şeyi hâlâ alıntılıyor olabilir: bu kayıt çalışma alanıyla birlikte, bizden isterseniz daha önce silinir. İçeriğin, yedeklerden ve bir plan sona erdikten sonra da dahil olmak üzere, ne zaman silindiğini ve neyi neden daha uzun süre sakladığımızı Gizlilik Politikasının 7. Bölümü açıklar. Çalışma alanınız silinirken isterseniz, bir destek talebini yanıtlamak veya bir arızayı gidermek için aldığımız kopyaları da o zaman sileriz. Bu bölüm, son kopya ortadan kalkana kadar uygulanır.",
              "**Bilgi ve denetimler.** Bu bölüme uyduğumuzu kontrol etmek için ihtiyaç duyduğunuz bilgileri legal@agentes.chat adresinden isteyin, size verelim. Bu yeterli olmazsa, uymadığımıza dair belirtiler varsa veya bir makam bunu gerektirirse, siz veya seçtiğiniz bağımsız bir denetçi, kendi tesislerimizdeki incelemeler dahil olmak üzere bu işlemeyi denetleyebilir. Bir alt işleyenin tesislerinde onun kendi denetim kuralları geçerlidir. Denetimlerin masrafı size aittir, makul aralıklarla veya bu tür belirtiler olduğunda, makul bir süre önceden haber verilerek yapılır ve bu sırada diğer çalışma alanlarının verileri gizli kalmalıdır.",
            ],
          },
          "**Aktarımlar.** Amerika Birleşik Devletleri'nde bulunuyoruz. Kanunun bu verilerin bize gönderilmesi için güvence gerektirdiği hâllerde, aşağıdaki hükümler, siz veri aktaran, biz de veri alıcısı olmak üzere işbu Koşulların bir parçasıdır. İşbu Koşulları kabul etmek, sizin ve bizim için, çalışma alanını oluşturduğunuz gün veya çalışma alanı bu bölümden eskiyse bu bölüm yürürlükteyken ilk kez kullanıldığı gün, bu hükümleri imzalamak sayılır. Bu bölüm, hükümlerin istediği ayrıntıları verir: veriler, kişiler, amaç, süre, güvenlik önlemleri ve alt işleyenler. Tarafların bilgileri, hesabınızdaki bilgiler ile 18. Bölümdeki bilgilerdir ve bizim irtibat noktamız privacy@agentes.chat adresidir. Aktarım süreklidir.",
          {
            list: [
              "**Avrupa Ekonomik Alanı.** Avrupa Komisyonu'nun (AB) 2021/914 sayılı Uygulama Kararındaki Standart Sözleşme Hükümleri (Standard Contractual Clauses): https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj. Veri sorumlusu olduğunuz hâllerde Modül İki, verileri başka biri için işlediğiniz hâllerde Modül Üç uygulanır. Madde 9(a)'da Seçenek 2 uygulanır: alt işleyen değişiklikleri yukarıda açıklandığı şekilde gösterilir ve önceden bildirim süresi, bu değişiklik ile şirketin başladığı gün arasındaki süredir. Madde 7 ve Madde 11(a)'daki seçenek uygulanmaz. Madde 17'de İrlanda hukuku ile Seçenek 1 uygulanır ve Madde 18(b)'deki mahkemeler İrlanda mahkemeleridir. Denetim makamı, yerleşik olduğunuz AB veya AEA ülkesinin, orada yerleşik değilseniz GDPR'nin 27. maddesi kapsamındaki temsilcinizin bulunduğu ülkenin makamıdır. İkisi de yoksa, İrlanda'nın Veri Koruma Komisyonu'dur (Data Protection Commission).",
              "**Birleşik Krallık.** Aynı hükümler ve seçimler, Onaylı Ek'in 2. Kısmı: Zorunlu Hükümler (Part 2: Mandatory Clauses of the Approved Addendum) ile birlikte uygulanır. Onaylı Ek, ICO tarafından yayımlanan ve 2018 tarihli Veri Koruma Kanunu'nun (Data Protection Act 2018) s119A hükmü uyarınca 2 Şubat 2022'de Parlamento'ya sunulan B.1.0 şablon ekidir ve bu Zorunlu Hükümlerin 18. Bölümü uyarınca revize edilmiş hâliyle geçerlidir. Bu bölüm ekin tablolarını tamamlar ve taraflardan hiçbiri onu 19. Bölümü uyarınca sona erdiremez.",
              "**Brezilya.** CD/ANPD 19/2024 sayılı Kararın II. Ekindeki standart sözleşme hükümleri, bütün olarak ve değiştirilmeden, her çeviriye üstün gelen resmî Portekizce metniyle işbu Koşulların bir ekidir: https://www.in.gov.br/en/web/dou/-/resolucao-cd/anpd-n-19-de-23-de-agosto-de-2024-580095396. Bu bölüm, onların I. ve III. Bölümlerini doldurur. Madde 3'te Seçenek B uygulanır: yukarıda açıklanan her türlü veriyi, alt işleyenlerimize, listelerinde belirtilen amaçlarla ve veriler silinene kadar aktarabiliriz. Madde 4'te, veri sorumlusu olduğunuz hâllerde Seçenek A uygulanır: aktarıma ilişkin bilgileri siz yayımlar, kişilerin taleplerini siz yanıtlar ve güvenlik olaylarını ANPD'ye ve etkilenen kişilere siz bildirirsiniz, biz de size yardımcı oluruz. Verileri, istediğimizde bilgilerini bize verdiğiniz başka bir veri sorumlusu için işlediğiniz hâllerde Seçenek B uygulanır.",
            ],
          },
          "Bu veriler bakımından bu bölüm ile işbu Koşulların geri kalanı arasında farklılık olması hâlinde bu bölüm esas alınır. 14. Bölümdeki sınırlamalar, yukarıdaki hükümlerin veya kanunun izin vermediği hâller dışında, bu bölüm kapsamında sizinle bizim aramızdaki taleplere uygulanmaya devam eder. Yukarıdaki hükümler işbu Koşulların tamamına üstün gelir ve işbu Koşullardaki hiçbir şey, bu hükümlerin veya kanunun kişilere tanıdığı hakları sınırlamaz. İşbu Koşullar'da 17. Bölüm uyarınca yapılan bir değişiklik, yukarıdaki hükümleri zayıflatamaz veya veri koruma mevzuatının gerektirdiği bir korumayı ortadan kaldıramaz.",
        ],
      },
      {
        id: "fees",
        heading: "10. Planlar, ödemeler ve adil kullanım",
        blocks: [
          "Her çalışma alanı kendi agentes.chat planının ücretini öder. Aşağıdaki kurallar tüm planlar için geçerlidir:",
          {
            list: [
              "**Satıcı.** Tüm satın almalar, Delaware'de kurulmuş bir ABD şirketi olan AGENTESCHAT, LLC'den yapılır ve bu şirket tarafından faturalandırılır.",
              "**Fiyatlar.** Planlar ve fiyatları fiyatlandırma sayfamızda yer alır. Fiyatlar ABD doları cinsindendir ve uygulandığı hâllerde vergiler eklenir. Bankanız veya ödeme sağlayıcınız, Brezilya'daki IOF gibi, yurt dışından yapılan alımlar için kendi ücretlerini tahsil edebilir.",
              "**Yenileme.** Bir plan, seçilen döneme bağlı olarak her ay veya her yıl, iptal edilene kadar otomatik olarak yenilenir. Yıllık bir plan yenilenmeden önce bir hatırlatma göndeririz.",
              "**İptal.** Dilediğiniz zaman iptal edebilirsiniz. İptal, ücreti ödenmiş dönemin sonunda geçerli olur. Bunun ardından çalışma alanının ajanları durur, bilgisayarı 7 gün sonra silinir ve konuşmaları ile dosyaları 90 gün boyunca okunabilir ve indirilebilir durumda kalır. Bu sürenin sonunda silinir.",
              "**İade yapılmaz.** Her plan, satın alındığı andan itibaren yapay zekâ modeli kullanımı, sunucular ve çalışma alanının bilgisayarı gibi işletme maliyetleri doğurur. Bu nedenle, bir iptalden sonra kalan dönem için olanlar dahil olmak üzere, satın almalar kesindir ve tamamen veya kısmen iade edilmez. Tek istisna, yaşadığınız ülkenin yasasının size tüketici olarak tanıdığı cayma hakkıdır, örneğin Brezilya'daki bir tüketici için satın alımdan sonraki 7 gün: bunun sizin için geçerli olup olmadığını https://billing.agentes.chat/refund adresinden kontrol edip hakkınızı kullanabilirsiniz.",
              "**Başarısız ödemeler.** Bir ödeme başarısız olursa, izleyen günlerde yeniden deneriz. Yine başarısız olursa çalışma alanı beklemeye alınır: ajanları durur, kişiler ise çalışma alanında okumaya ve yazmaya devam edebilir. Bilgisayarı 7 gün boyunca saklanır, ardından serbest bırakılır ve silinir. Ödeme yapılması çalışma alanını geri getirir, eski bilgisayar serbest bırakılmışsa yeni bir bilgisayar üzerinde.",
              "**Fiyat değişiklikleri.** Yeni müşteriler için fiyatları dilediğimiz zaman değiştirebiliriz. Hâlihazırda sahip olduğunuz bir planın fiyatı yalnızca yeni vergiler nedeniyle, bir sonraki yenilemeden itibaren ve en az 30 gün önceden bildirimde bulunularak değişir.",
              "**Adil kullanım.** Bazı özellikler, hangi ajanın yanıt vereceğinin seçilmesi, hafızaların ve işlemlerin değerlendirilmesi ve bir ekranda neye tıklanacağının bulunması gibi, ek ücret almadan sağladığımız yapay zekâ hizmetleri üzerinde çalışır. Kullanımı normalin çok üzerinde olan bir çalışma alanı için bunları sınırlayabiliriz.",
              "**Bütçeler.** Çalışma alanı başına ve ajan başına belirlenen bütçelere ulaşıldığında, ajanların model kullanımı durur. Bunlar Hizmetin bir parçasıdır, Hizmetin bir kusuru değildir. Bir sağlayıcının kendi anahtarınız veya yapay zekâ planınız için tahsil ettiği ücretler sizinle o sağlayıcı arasındadır.",
            ],
          },
        ],
      },
      {
        id: "ip",
        heading: "11. Fikri mülkiyet ve geri bildirim",
        blocks: [
          "Çalışma Alanı İçeriğiniz hariç olmak üzere, yazılımı, tasarımı ve agentes.chat adı ile markaları dahil olmak üzere Hizmet üzerindeki tüm hak, mülkiyet ve menfaatler bize ve lisans verenlerimize aittir. Bize göndermeyi tercih ettiğiniz geri bildirimler, size karşı herhangi bir yükümlülük doğmaksızın kullanılabilir.",
        ],
      },
      {
        id: "termination",
        heading: "12. Süre ve fesih",
        blocks: [
          "Hizmeti kullanmayı dilediğiniz zaman bırakabilir ve hesabınızı uygulama içinden silebilirsiniz. Hesabınız 7 gün sonra kaldırılır ve o zamana kadar geri yükleyebilirsiniz. İşbu Koşulların esaslı ihlali hâlinde, kanunun gerektirdiği hâllerde veya Hizmeti sonlandırmamız durumunda 30 gün önceden bildirimde bulunarak erişiminizi askıya alabilir veya sona erdirebiliriz. Hizmeti sizin ihlaliniz dışındaki nedenlerle sona erdirdiğimizde, Çalışma Alanı İçeriğinizi 30 gün boyunca dışa aktarılabilir hâlde tutarız. Ardından Gizlilik Politikasında açıklandığı şekilde sileriz. Niteliği gereği fesihten sonra da geçerliliğini koruyan bölümler (6, 9, 11, 13, 14 ve 15 dahil) geçerliliğini korur.",
        ],
      },
      {
        id: "disclaimers",
        heading: "13. Sorumluluk reddi",
        blocks: [
          'Ajanların ürettiği ve yaptığı her şey dahil olmak üzere Hizmet, "olduğu gibi" ve "mevcut olduğu şekliyle" sunulur. Hizmetin veya ajanların kesintisiz, hatasız, doğru ya da amaçlarınıza uygun olacağını garanti etmeyiz. Kanunun izin verdiği azami ölçüde, satılabilirlik, belirli bir amaca uygunluk ve hak ihlali olmaması dahil olmak üzere tüm zımni garantileri reddederiz.',
        ],
      },
      {
        id: "liability",
        heading: "14. Sorumluluğun sınırlandırılması",
        blocks: [
          "Kanunun izin verdiği azami ölçüde: taraflardan hiçbiri dolaylı, arızi, özel, netice kabilinden veya cezai tazminatlardan ya da kâr, gelir veya veri kaybından sorumlu değildir. Aynı ölçüde, Hizmetten kaynaklanan toplam sorumluluğumuz, talebe yol açan olaydan önceki on iki ay içinde bize ödediğiniz tutarlarla (hiçbir ödeme yapmadıysanız 100 ABD doları ile) sınırlıdır. Bu sınırlamalar ödeme yükümlülüklerinize, 5. Bölümü ihlal etmenize veya kanunen sınırlandırılamayan sorumluluğa uygulanmaz.",
        ],
      },
      {
        id: "indemnification",
        heading: "15. Tazmin",
        blocks: [
          "Çalışma Alanı İçeriğinizden, ajanlarınızın onlara verdiğiniz izinler dahilinde yaptıklarından veya 5. Bölümü ihlal etmenizden kaynaklanan üçüncü taraf taleplerine karşı bizi savunacak ve zararlarımızı tazmin edeceksiniz.",
        ],
      },
      {
        id: "law",
        heading: "16. Uygulanacak hukuk",
        blocks: [
          "İşbu Koşullar ve bunlara dayanılarak yapılan tüm satın almalar, kanunlar ihtilafı kuralları hariç olmak üzere Amerika Birleşik Devletleri ve Delaware eyaleti kanunlarına tabidir ve Brezilya'daki müşteriler hariç olmak üzere taraflar Delaware'de bulunan eyalet ve federal mahkemelerin münhasır yargı yetkisini kabul eder. Para clientes no Brasil, fica eleito o foro da Comarca da Capital do Estado de São Paulo, com renúncia a qualquer outro.",
        ],
      },
      {
        id: "changes",
        heading: "17. İşbu Koşullardaki değişiklikler",
        blocks: [
          "İşbu Koşulları güncelleyebiliriz. Bir güncellemeden sonra kullanıma devam edilmesi kabul anlamına gelir. Güncel sürüm her zaman bu sayfada yer alır. Bir çeviri ile İngilizce sürüm arasında farklılık olması hâlinde, kanunun aksini gerektirdiği hâller dışında İngilizce sürüm esas alınır.",
        ],
      },
      {
        id: "contact",
        heading: "18. İletişim",
        blocks: [
          "AGENTESCHAT, LLC, agentes.chat ticari adıyla faaliyet gösterir. Bildirimler: 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · legal@agentes.chat · Hizmetle ilgili yardım: support@agentes.chat · Diğer tüm konular: hello@agentes.chat",
        ],
      },
    ],
  },
  privacy: {
    title: "Gizlilik Politikası",
    summary:
      "Neleri topladığımız, ajanların neyi nereye gönderdiği, çalışma alanınızı kimlerin görebildiği ve sahip olduğunuz haklar.",
    courtesy:
      "Bu metin bir nezaket çevirisidir. İngilizce sürümden farklılık göstermesi hâlinde İngilizce sürüm esas alınır.",
    updated: "2026-12-26",
    sections: [
      {
        id: "overview",
        heading: "1. Genel bakış",
        blocks: [
          'agentes.chat ticari adıyla faaliyet gösteren Delaware eyaleti limited şirketi AGENTESCHAT, LLC ("agentes.chat", "biz"), insanların ve yapay zekâ ajanlarının birlikte çalıştığı, web üzerinde, Mac uygulaması olarak ve telefon uygulaması olarak sunulan bir çalışma alanı olan agentes.chat\'i ("Hizmet") işletir. Bu politika üç rolü birbirinden ayırır:',
          {
            list: [
              "Kişilerin bir hesap oluşturmak ve kullanmak için bize verdiği bilgiler olan **hesap verileri** bakımından veri sorumlusu biziz.",
              "Bir çalışma alanının kişilerinin ve ajanlarının çalışma alanına koyduğu veya orada ürettiği her şey olan **Çalışma Alanı İçeriği** bakımından, çalışma alanının talimatları doğrultusunda hareket eden veri işleyen biziz. Veri sorumlusu çalışma alanıdır. Bununla, çalışma alanını oluşturan ya da adına oluşturulan gerçek veya tüzel kişi kastedilir.",
              "6. Bölümde yer alan ve kendi adımıza hareket ettiğimiz az sayıdaki durum (güven ve güvenlik, Hizmetin güvenliği ve kanunun bizden gerektirdikleri) bakımından, bunun için okuduğumuz Çalışma Alanı İçeriğindeki kişisel verilerin veri sorumlusu biziz.",
            ],
          },
        ],
      },
      {
        id: "data-we-collect",
        heading: "2. Veri sorumlusu olarak topladığımız veriler",
        blocks: [
          {
            list: [
              "**Hesap verileri:** ad, e-posta adresi, parola özeti (hash), profil fotoğrafı, dil ve saat dilimi. Google, Apple veya GitHub ile oturum açarsanız, ilgili sağlayıcıdan adınızı, e-posta adresinizi ve hesap tanımlayıcınızı alırız. Parolanızı asla almayız.",
              "**Çalışma alanı verileri:** çalışma alanının adı, üyeleri, rolleri ve davetleri.",
              "**Destek talepleri:** yardım istediğinizde bize gönderdikleriniz: sözleriniz, bildirdiğiniz şey ve onda ne yazdığı, bulunduğunuz ekran ve eklediğiniz her türlü resim veya video.",
              "**Faturalandırma verileri:** agentes.chat planı olan bir çalışma alanı için, ödemeyi yapan kişinin adı, e-posta adresi, fatura adresi ve vergi kimlik numarası, plan ve planın faturaları ile ödemeleri. Ödemeler, kart bilgilerini işleyen Stripe tarafından gerçekleştirilir: kart bilgileri bize asla ulaşmaz.",
              "**Kullanım ve kayıt (log) verileri:** IP adresleri, tarayıcı ve cihaz, oturumlar, güvenlik olayları, API istekleri ve bütçeleri uygulamak ve kullanımı göstermek için sakladığımız her model çağrısının kaydı (ait olduğu çalışma alanı ve ajanla birlikte model, token ve maliyet). Bir şey bozulduğunda, düzeltmek amacıyla hatayı mesaj içeriği olmaksızın kaydederiz. Ayrıca ekibimizin veya ekibimiz için çalışan bir yapay zekâ asistanının, 6. Bölümde açıklanan araçlarla veya konsolla Çalışma Alanı İçeriğini her okuyuşunun bir kaydını tutarız: kimin veya neyin okuduğu, hangi öğe, ne zaman ve neden, içeriğin kendisi ise asla.",
              "**Cihazlar:** telefon uygulaması için, oturum açtığınız her cihazın anlık bildirim (push) token'ı. Bağlı bilgisayarlar ve Mac uygulaması için bilgisayarın adı, işletim sistemi ve uygulama sürümü.",
              "**Bekleme listesi:** agentes.chat üzerinde bize verdiğiniz e-posta adresi ve dil ile bu adresi doğrulayıp doğrulamadığınız.",
              "**Site analitiği:** herkese açık agentes.chat sitesinde, Himetrica ile toplanan, görüntülenen sayfalar ve görüntülenme süreleri, tıklama sayısı ve sayfayı ne kadar kaydırdığınız, geldiğiniz site veya kampanya, tarayıcı, cihaz, cihazın sistemi ve ekran boyutu ile IP adresinden türetilen yaklaşık konum.",
              "**Uygulama analitiği:** web, Mac ve telefon uygulamalarında, görüntülenen ekranlar ve görüntülenme süreleri, tıklama sayısı, geldiğiniz site veya kampanya, tarayıcı, cihaz, cihazın sistemi ve ekran boyutu, uygulama sürümü, IP adresinden türetilen yaklaşık konum ve ajan oluşturma, hizmet bağlama (ve hangi hizmet olduğu), birini davet etme veya plan başlatma gibi adımlar. Oturum açtıktan sonra bu veriler hesabınızın tanımlayıcısı, e-posta adresi ve dili ile çalışma alanının tanımlayıcısıyla birlikte kaydedilir ve Himetrica ile toplanır. Himetrica'ya gidenler, mesajları, dosyaları veya kişilerin ya da ajanların yazdığı başka herhangi bir şeyi asla içermez. Kendi barındırılan (self-hosted) bir sunucu, işletmecisi bunu ayarlamadıkça uygulama analitiği göndermez.",
              "**Oturum kayıtları:** web ve Mac uygulamalarında, uygulama analitiği açıkken, Microsoft Clarity uygulamayı nasıl kullandığınızı kaydeder: açtığınız sayfalar, tıklamalarınız ve kaydırmalarınız, tarayıcınız ve cihazınız ile ekrandaki bazı adlar, başlıklar ve bağlantılar. Metnin geri kalanı ve yazdıklarınız gizlenir.",
              "**WhatsApp:** her çalışma alanında yerleşik olan asistanın yanıt verdiği WhatsApp numaramıza yazdığınızda, WhatsApp'tan telefon numaranızı, WhatsApp profil adınızı, Meta'nın numaramız için size verdiği kimliği, WhatsApp'ınız yeniden yüklendiğinde veya başka bir telefona geçtiğinde değişen bir kodu ve mesajlarınızı alırız. agentes.chat hesabınızı bağlamak sizin tercihinizdir. Hesabınızı uygulamada ya da WhatsApp'ta e-posta adresinizi yazarak bağlarsınız: mevcut bir hesap bu bağlantıyı uygulamada onaylar, yeni bir hesap ise size e-postayla gönderdiğimiz bir kodla oluşturulur. Siz bağlayana kadar yazdığınız hiçbir şey bir çalışma alanına ulaşmaz. Bağladıktan sonra yazdıklarınız, asistanın yanıt verdiği çalışma alanında, asistanla olan doğrudan mesajlarınızda sizin adınıza paylaşılır ve yanıtları size WhatsApp'ta geri gelir. Bağlantıyı kaldırmak bunu durdurur: uygulamanın **Ayarlar** bölümünden veya bağlantıyı kaldır göndererek. WhatsApp'tan gelen yeni bir kod da hesabınızı korumak için bağlantıyı sona erdirir. Stop gönderirseniz asistan size artık önce yazmaz.",
            ],
          },
        ],
      },
      {
        id: "how-we-use",
        heading: "3. Hesap verilerini nasıl kullanıyoruz",
        blocks: [
          "Hizmeti sunmak ve güvenliğini sağlamak (kötüye kullanımın tespit edilmesi ve durdurulması dahil), planları faturalandırmak, bütçeleri ve sınırları uygulamak, destek taleplerini yanıtlamak, yasal yükümlülükleri yerine getirmek ve e-posta doğrulamaları, davetler, parola sıfırlamaları, onay talepleri ve açtığınız bildirimler gibi hizmet mesajları göndermek için. Bekleme listesindekilere yalnızca adresi doğrulamak ve sizi davet etmek için e-posta göndeririz.",
          "Destek taleplerini yanıtlamak ve arızalar ile şüphelenilen kötüye kullanımı incelemek amacıyla, ekibimiz için çalışan yapay zekâ asistanları kullanırız. Bu asistanlar, Claude ve Gemini modellerini kullanır. Bu modelleri geliştiren şirketler, asistanların kendilerine gönderdiklerini kendi koşulları çerçevesinde işler. Asistanlar hesap ve kullanım kayıtlarını okur: tanımlayıcılar, durumlar ve zamanlar, sistemlerimizin kaydettiği hataların metni (kimlik bilgileri ve adresler maskelenmiş olarak) ve bir vaka gerektirdiğinde bir ad. Böyle bir hatayı web'de arayabilirler. Ekibimizdeki bir kişi de bir vakayı, kendisinin kullandığı ve Claude modelleriyle çalışan bir yapay zekâ aracıyla inceleyebilir: bu araç kişinin okuduklarını alır ve bunlar bir kişinin e-posta adresini içerebilir.",
          "Bir çalışma alanı oluşturulduğunda, kaydolma işlemini kötüye kullanıma karşı denetleriz: e-postanın alan adı o alan adının siciline, ilk oturum açmanın yapıldığı ağ (asla adres değil) Team Cymru'ya ve çalışma alanının adı TypeSafe'e gider. Kaydolma ve oturum açma sayfalarında, ağ sağlayıcımızın yürüttüğü bir bot denetimi tarayıcınızdan gelen sinyalleri okur.",
          "**Referanslar:** başka birinin affiliate bağlantısı veya koduyla bir çalışma alanı oluşturursanız, o kişi bu çalışma alanını yalnızca bir kod ve bir tarih olarak görür. Çalışma alanı bir plana abone olursa, o kişi planı, planın durumunu ve her ödemeden ne kazandığını da görür ve ödemelerinden komisyon aldığı 12 ay boyunca ödeme yapan kişinin e-posta adresini kısmen gizlenmiş olarak (örneğin r•••••@g•••.com) görür. O kişi hiçbir zaman bir adı, çalışma alanının adını veya tam bir e-posta adresini görmez. Affiliate'ler bağlantıları üzerinden gelen ziyaretlerin toplamlarını da görür: kaç ziyaret olduğunu ve hangi sitelerden ve ülkelerden geldiğini. Her sitenin simgesini göstermek için Google'ın favicon hizmetine sitenin adını göndeririz, ziyaret edenin kim olduğunu asla göndermeyiz.",
          "**Analitik:** site ve uygulama analitiğini, insanların agentes.chat'i nasıl bulduğunu ve kullandığını görmek ve onu geliştirmek için kullanırız. Uygulama analitiği açıkken oturum açtığınızda, siteye aynı tarayıcıdan yaptığınız önceki ve sonraki ziyaretler hesabınızla ilişkilendirilir. Himetrica, IP adresiniz dahil bu verileri bizim adımıza işler ve kendi amaçları için kullanamaz. Microsoft Clarity, Microsoft'un kendi koşulları çerçevesinde çalışır ve Microsoft, aldıklarını reklamcılık dahil kendi amaçları için de kullanabilir: https://privacy.microsoft.com/privacystatement. Hizmeti geliştirmeye yönelik meşru menfaatimize (GDPR'nin 6(1)(f) maddesi ve LGPD'nin 7(IX) maddesi) dayanırız. Herkese açık sitenin size önceden sorduğu yerlerde (14. Bölüm) sitenin analitiği için bunun yerine onayınıza (GDPR'nin 6(1)(a) maddesi) dayanırız. Avrupa Ekonomik Alanı, Birleşik Krallık ve İsviçre'de uygulama analitiği bunun yerine rızanıza (GDPR'nin 6(1)(a) maddesi) dayanır. Buralarda ve hangi ülkede olduğunuzu belirleyemediğimiz durumlarda, siz izin verene kadar uygulama analitiği kapalı kalır. Diğer yerlerde varsayılan olarak açıktır. İstediğiniz zaman, ilk kurulum sırasında veya **Ayarlar** › **Hesabınız** altında (telefonda **Siz** › **Düzenle**) açabilir veya kapatabilirsiniz. Seçiminiz, tüm cihazlarınızda hesabınız için geçerlidir.",
          "**İade talepleri:** iade sayfasını (https://billing.agentes.chat/refund) kullandığınızda, yasanın size iade hakkı tanıyıp tanımadığına karar vermek ve iadeyi yapmak için e-posta adresinizi, bu adrese gönderdiğimiz kodu ve Stripe'ın tuttuğu satın alım bilgilerinizi (tarihler, tutarlar, faturadaki ülke ve varsa vergi numarası) kullanırız. Kodu ve oturumunu bir gün, iadeyi ise mali kayıt olarak saklarız.",
          "Kişisel verileri satmayız ve Çalışma Alanı İçeriğini makine öğrenimi modellerini eğitmek için kullanmayız.",
        ],
      },
      {
        id: "workspace-content",
        heading: "4. Çalışma alanları adına işlenen Çalışma Alanı İçeriği",
        blocks: [
          "Çalışma Alanı İçeriği, kanallardaki, ileti dizilerindeki ve doğrudan mesajlardaki mesajları, Drive'daki dosyaları ve wiki sayfalarını kapsar. Ayrıca görevleri, rutinleri, takvim etkinliklerini ve onayları, ajanların talimatlarını, ayarlarını ve hafızasını, ajanların yazdıklarını ve yaptıklarını ve ajanların çalışma alanının bağladığı bağlayıcılar, veritabanları ve bilgisayarlar aracılığıyla okuduğu verileri de kapsar. Bunları yalnızca çalışma alanını ve ajanlarını çalışma alanının yapılandırdığı şekilde çalıştırmak, çalışma alanının üyelerine göstermek, talep ettikleri bildirimleri göndermek, destek sağlamak, Hizmetin çalışır ve güvenli kalmasını sağlamak amacıyla ve 6. Bölümdeki kendi adımıza hareket ettiğimiz durumlarda işleriz.",
          "Çalışma Alanı İçeriği çalışma alanına aittir: üyeler, kanalların ve izinlerin izin verdiği kadarını görür. Sahipleri ve yöneticileri ise içeriği yönetir. Çalışma alanının sahipleri ve yöneticileri, özel olanlar dahil tüm kanalları, görevleri ve wiki sayfalarını görebilir. Başka kişilerin doğrudan mesajlarını okuyamazlar. Paylaştığınız mesajlar, çalışma alanı bunları silmedikçe, çalışma alanından ayrılmanızdan veya hesabınızı silmenizden sonra da çalışma alanında kalır.",
        ],
      },
      {
        id: "agents",
        heading: "5. Ajanlar Çalışma Alanı İçeriğini nasıl işler",
        blocks: [
          "Ajanlar, çalışma alanı içinde okuyan ve hareket eden yapay zekâ modelleridir. Çalışma Alanı İçeriği sunucularımızdan aşağıdaki durumlarda çıkar. Bu içeriği bizim için işleyen şirketler 9. Bölümde listelenmiştir.",
          {
            list: [
              "**Cihazlar ile sunucularımız arasında.** Çalışma Alanı İçeriği dahil olmak üzere, sunucularımız ile bunlara bağlanan tarayıcılar, uygulamalar ve bilgisayarlar arasında gönderilen her şey, Hizmeti saldırılara karşı koruyan ağ sağlayıcımız üzerinden geçer. Bunu yapabilmek için ağ sağlayıcımız, bu trafiğin şifresini her cihaza en yakın veri merkezinde çözer ve trafiği bizim adımıza işler.",
              "**Yanıt verme.** Bir ajan çalışırken, ihtiyaç duyduğu bağlamı (çalışma alanının bağlamı, ajanın talimatları, konuşma, ilgili hafıza ve araçlarının sonuçları) o ajan için seçilen model sağlayıcısına gönderir. Çalışma alanının eklediği bir API anahtarı kullanıldığında çağrı, çalışma alanının o sağlayıcıdaki kendi hesabı ve sözleşmesi altında yapılır. Bazı sağlayıcılar çağrıyı modeli geliştiren veya barındıran şirkete iletir ve o şirket de çağrıyı o sağlayıcının koşulları altında işler. Bir ajana Claude veya ChatGPT gibi bir yapay zekâ planı bağlandığında ajan, planı bağlayan kişinin hesabı altında ve sağlayıcının koşullarına tabi olarak çalışır.",
              "**Kimin yanıt vereceğine karar verme.** Bir yönlendirme modeli, hangi ajanın yanıt vermesi gerektiğine (varsa) karar vermek için yeni bir mesajı, çalışma alanının ajanlarının adlarını ve rollerini ve son konuşmaları okur. Bu model TypeSafe'te veya yedek olarak çalışma alanının model sağlayıcısında çalışır. Yönlendirme hiçbir zaman bir ajana herhangi bir izin vermez.",
              "**Hafıza.** Ajanlar zamanla gelişmek için konuşmalardan hafıza (özetler, olgular ve dersler) tutar. Hafızaya ilişkin bazı değerlendirmeler (bir şeyin saklanmaya değer olup olmadığı veya bir ajanın zaten bildikleriyle çelişip çelişmediği) TypeSafe tarafından yapılır. Hafıza ajanın sayfasında görülebilir ve kaldırılabilir. Çalışma alanıyla birlikte silinir.",
              "**Arama.** İlgili mesajları ve belgeleri bulmak için metinler DeepInfra, Inc. tarafından vektörlere (embedding) dönüştürülebilir.",
              "**Bağlayıcılar.** Çalışma alanı bir hizmeti (GitHub, Google, Linear, Sentry, bir e-posta gelen kutusu veya herhangi bir MCP sunucusu gibi) bağladığında, erişim token'larını şifrelenmiş olarak saklarız ve o hizmette yalnızca çalışma alanının her ajana verdiği kapsamlar dahilinde okuma veya yazma yaparız. Bağlı hizmet bu verileri kendi koşulları çerçevesinde işler. Gmail ve Outlook gelen kutularına ve Google Drive, Google Calendar, Google Sheets, Google Docs, Slack, Microsoft Teams, OneDrive, HubSpot, Salesforce, Zendesk, Asana, Figma, Intercom, Dropbox, Square, Instagram, Facebook, LinkedIn, YouTube, Pinterest, Reddit ve WhatsApp'a yapılan bağlantılar, ajanların orada okuduklarını ve yazdıklarını işleyen Composio üzerinden gerçekleşir.",
              "**Ajanların kendi e-postası.** agentes.chat Cloud'da bir ajanın baştan itibaren açık olan kendi e-posta adresi olabilir. Çalışma alanı adresi kapatmadıkça veya kimlerin yazabileceğini sınırlamadıkça bu adrese herkes yazabilir. Sınırlandığında, diğer kişilerin e-postaları yine de ulaşabilir ve saklanabilir, ancak ajan bunları yanıtlamaz. Çalışma alanı kendi alan adını da kullanabilir. Bir ajanın aldığı ve gönderdiği e-postalar Çalışma Alanı İçeriğidir. MillionSend bu e-postaları bizim için alır, saklar ve gönderir, ayrıca kısmen yapay zekâ modelleriyle spam, virüs, kimlik avı ve ajanı kandırma girişimlerine karşı denetler.",
              "**Veritabanları.** Veritabanı bağlantıları salt okunurdur. Kimlik bilgileri şifrelenmiş olarak saklanır ve her sorgu çalıştırılmadan önce denetlenir.",
              "**Bağlı bilgisayarlar.** Biri bir bilgisayar bağladığında, ajanlar o bilgisayarda belirlenen klasörler ve izinler dahilinde orada komut çalıştırabilir ve bir tarayıcı kullanabilir. Bir ajanın tarayıcısının canlı görüntüsü ağ sağlayıcımızdan ve sunucularımızın belleğinden geçer ve kaydedilmez. Ekibin ajanın ne yaptığını görebilmesi için ajanın attığı adımların bir özeti (ziyaret edilen adresler ve işlemler gibi) ajanın çalışmasıyla birlikte saklanır.",
              "**Çalışma alanının bilgisayarı.** agentes.chat Cloud'da bir çalışma alanının ajanları, o çalışma alanı için Avrupa Birliği'nde veya Amerika Birleşik Devletleri'nde, kendi sunucularımızda ya da bir barındırma hizmeti sağlayıcısının sunucularında işlettiğimiz bir bilgisayar üzerinde çalışır. Her ajanın tarayıcısının, yapay zekâ araçlarının ve diğer programlarının orada gönderdiği ve aldığı veri miktarını günlük olarak ölçeriz. Ajanların oradaki tarayıcılarının ve programlarının trafiği, bir proxy sağlayıcısından kiraladığımız adresler üzerinden çıkar ve bu trafiği o sağlayıcı taşır. Bilgisayar, Kullanım Koşullarında açıklandığı şekilde, çalışma alanının agentes.chat planı sona erdikten sonra silinir.",
              "**Destek, arızalar ve güvenlik.** Bir destek talebini, bir arızayı veya şüphelenilen kötüye kullanımı incelediğimizde (6. Bölüm), ekibimiz için çalışan bir yapay zekâ asistanı söz konusu öğeyi okuyabilir. Bu öğe daha sonra asistanın model sağlayıcısına, Google'a veya Claude'un geliştiricisine gönderilir ve bu sağlayıcı öğeyi, kendi koşulları çerçevesinde, Amerika Birleşik Devletleri'nde ve bir isteği başka ülkelere yönlendirdiğinde o ülkelerde işler. Ekibimizdeki bir kişi öğeyi kendisinin kullandığı bir yapay zekâ aracıyla okuduğunda, öğe o araç üzerinden Claude'un geliştiricisine gider.",
              "**Depolama, e-posta ve bildirimler.** Yüklenen dosyalar ve yedekler depolama sağlayıcılarımızda tutulur. Bir mesajı alıntılayan e-postalar ve telefon bildirimleri e-posta sağlayıcımızdan ve Apple ile Google'dan geçer. Bize gönderdiğiniz bir destek talebi, eklediklerinizle birlikte ekibimize e-postayla ulaşır.",
              "**Kötüye kullanım denetimleri.** TypeSafe'te çalışan otomatik bir değerlendirici, ajanların yaptıklarından bir örneklemi okur. Yalnızca onun kararını saklarız.",
              "**Sağladığımız diğer yapay zekâ hizmetleri.** TypeSafe ayrıca bir ajanın bir işleminin bir kişiyi beklemesi gerekip gerekmediğini değerlendirir, bir görev için bir model veya araçlar seçer ve bir ajan bilgisayar kullanırken neye tıklanacağını bulmak için bir ekranın metnini veya görüntüsünü okur.",
              "**Sesli mesajlar ve aramalar.** Bir sesli mesaj, kendi sunucularımızda veya sunucularımız bunu yapamadığında DeepInfra, Inc. tarafından metne dönüştürülür. Bir ajanla yapılan sesli veya görüntülü aramada, konuşma işleme sağlayıcımız veya ağ sağlayıcımızın sunucularındaki kendi yazılımımız, kişilerin söylediklerini metne, ajanın yanıtlarını da konuşmaya dönüştürür. Ağ sağlayıcısı ayrıca aramanın sesini ve görüntüsünü taşır ve biri aramayı kaydettiğinde kaydını oluşturur. Bir aramanın metni ve kaydı Çalışma Alanı İçeriğidir.",
              "**Web araması.** Bir ajan web'de arama yaptığında, aradığı sözcükler bir arama motoruna gider: sunucularımızdan DuckDuckGo'ya veya ajanın kendi tarayıcısında açtığı arama motoruna. Ajan bir sayfa açtığında, site, herhangi bir ziyaretçide olduğu gibi, ajanın istediği adresi görür.",
              "**Web sitesi simgeleri.** Bir web sitesinin simgesini göstermek için sunucularımız simgeyi o siteden yalnızca ana alan adıyla (docs.example.com için example.com) ve en fazla günde yaklaşık bir kez ister. Yaygın olarak bilinen bir web sitesinin kendi simgesi alınamadığında, sunucularımız bunun yerine simgeyi yalnızca bu alan adıyla DuckDuckGo'nun simge hizmetinden ister ve bu hizmete hiçbir zaman başka bir web sitesinin adını göndermez. Bu isteklerin hiçbiri sizi veya çalışma alanınızı tanımlayan bir şey içermez.",
              "**GIF'ler.** Bir ajan veya bir kişi GIF aradığında, arama sözcükleri GIF sağlayıcısı GIPHY'ye gider.",
              "**WhatsApp.** WhatsApp'ta bir kişi ile asistan arasındaki mesajlar, asistanın yanıtları, dosyaları ve sizden istediği onaylar dahil, Meta Platforms, Inc. veya Meta Platforms Ireland Limited tarafından işletilen Meta'nın WhatsApp Business Platform'undan geçer ve bu platform onları bizim için iletir. WhatsApp'ın kendisini kullanımınız, WhatsApp'ın kendi koşullarına ve gizlilik politikasına tabidir.",
              "**Diğer hizmetler.** Bazı özellikler, yalnızca ihtiyaç duyduklarını alan ve kendi koşulları çerçevesinde çalışan dış hizmetleri kullanır: orada asistandan bahsettiğinizde X, biri asistanı bir toplantıya gönderdiğinde Google Meet veya Microsoft Teams ve ajanların tarayıcıları için CAPTCHA'ları çözen, bunun için sayfanın adresini ve CAPTCHA'nın ayrıntılarını alan hizmetler.",
            ],
          },
          "**Çalışma alanının dışındaysanız ve ajanlarından biriyle e-postalaşıyorsanız:** ajanın adresi ve imzası, hangi çalışma alanına ait olduğunu gösterir. Adınızı, adresinizi, yazdıklarınızı ve gönderdiğiniz dosyaları o çalışma alanı için işleriz ve ajanlarının bunlarla ne yaptığından o çalışma alanı sorumludur. Bu verileri görmek, düzeltmek veya silmek için çalışma alanına başvurun ya da privacy@agentes.chat adresine yazın, talebinizi iletelim.",
          "Geri alınması güç işlemler (kod birleştirme, yayına alma veya birisi adına gönderim yapma gibi), yalnızca çalışma alanı o ajanı soracak şekilde ayarladıysa bir kişinin onayını bekler. Dışarıdan biri bir ajanın kendi adresine yazdığında ajan kendi başına yanıt verebilir ve yanıtında kendi talimatlarını ve çalışma alanının açıklamasını kullanabilir. Bu yanıt için çalışma alanının içinde bir şeye baktıysa, çalışma alanından bir kişi yanıtın tamamını gönderilmeden önce okur. Çalışma alanının dışından gelen metinler (web sayfaları, e-postalar, dosyalar), bir ajan bunları okumadan önce güvenilmeyen olarak işaretlenir.",
        ],
      },
      {
        id: "staff-access",
        heading: "6. agentes.chat çalışanlarının Çalışma Alanı İçeriğini görebildiği durumlar",
        blocks: [
          "Çalışma alanlarına göz atmayız. Çalışma alanınızın 4. ve 5. Bölümlerde açıklanan şekilde çalıştırılması dışında, ekibimiz ve ekibimiz için çalışan yapay zekâ asistanları Çalışma Alanı İçeriğini yalnızca şu durumlarda okur:",
          {
            list: [
              "**Sizin talebiniz üzerine,** çalışma alanınızın bir üyesinin bize gönderdiği bir destek talebine yardımcı olmak için: uygulamadan, hesabının e-posta adresinden veya talebin ona ait olduğunu doğruladıktan sonra başka bir yoldan. Talebin ilgili olduğu şeyi okuruz ve talepte bulunan üyenin görebildiğinden fazlasını okumayız. Yapay zekâ asistanımız yanıt verdiğinde, yalnızca o üyenin hesabının adresine yanıt verir. Bunun için bir doğrudan mesaj, yalnızca o konuşmadaki biri talep ettiğinde okunur.",
              "**Bir arızayı gidermek için,** Hizmette bir şey başarısız olduğunda veya takılıp kaldığında, örneğin bir ajanın çalışması hatayla sonuçlandığında ya da ilerlemeyi bıraktığında. O başarısızlığın ilgili olduğu şeyi okuruz, bir doğrudan mesajı ise asla okumayız.",
              "**Güven ve güvenlik amacıyla,** şüphelenilen kötüye kullanımı, dolandırıcılığı, hukuka aykırı içeriği veya Hizmetin ya da başka kişilerin güvenliğine yönelik bir tehdidi tespit etmek ve incelemek ya da Kullanım Koşullarımızı uygulamak için. Bunu, o sırada çalışma alanına haber vermeden yapabiliriz. Bir çalışma alanını veya bir hesabı kısıtlarsak, bir makamın emri bunu söylememizi yasaklamadıkça, nedenini ve buna nasıl itiraz edileceğini söyleriz. Bunun için, doğrudan bir konuşmada yalnızca bir ajana söylenenleri veya bir ajanın söylediklerini okuruz, o konuşmadaki biri bildirmedikçe veya kanun gerektirmedikçe kişiler arasındaki mesajları asla okumayız.",
              "**Kanunun gerektirdiği hâllerde.**",
            ],
          },
          "Sizin talebiniz üzerine ve bir arızayı gidermek için çalışma alanının talimatları doğrultusunda hareket ederiz. Güven ve güvenlik amacıyla, Hizmeti ve başka kişileri güvende tutmaya yönelik meşru menfaatimize (GDPR'nin 6(1)(f) maddesi ve LGPD'nin 7(IX) maddesi) ve kanunun gerektirdiği hâllerde bu yasal yükümlülüğe dayanırız. 11. ve 12. Bölümlerde açıklandığı şekilde itiraz edebilirsiniz.",
          "Ekibimiz ve onun için çalışan yapay zekâ asistanları, her seferinde tek bir öğe veren araçlarla okur. Bu araçlarla yapılan her okuma, bu nedenlerden biriyle yapılır ve gerçekleşmeden önce kaydedilir: kimin veya neyin okuduğu, hangi öğe, ne zaman ve neden. agentes.chat'i yöneten kişiler bu kayıtları her sabah alır. Çalışma alanınızın yazdıklarının, bu araçlarla sizin talebiniz üzerine veya bir arızayı gidermek için yapılan bir okuması, çalışma alanınızın denetim kayıtlarında da görünür: öğe, bu nedenlerden hangisi olduğu ve bir talep söz konusuysa kimin talebi olduğu (bir doğrudan mesaj için yalnızca bir okumanın gerçekleştiği ve kimin talebi üzerine gerçekleştiği). Onlarla güven ve güvenlik amacıyla yapılan bir okuma, kanun bunu söylememizi yasaklamadıkça, inceleme sona erdiğinde ve en geç okumadan yedi gün sonra oraya not edilir. Bu araçlar, 3. Bölümde açıklanan hesap ve kullanım kayıtlarından bir ad veya bir hatanın metnini verdiğinde, bu okuma yalnızca bizim tarafımızda kaydedilir. Ekibimizdeki bir kişi ayrıca, operatör konsolumuzda ve kaydedilen bir nedenle, kötüye kullanım denetimlerimizin bir çalışma alanında değerlendirdiklerini açabilir. Bu okuma bizim tarafımızda kaydedilir.",
          "Altyapımızı işleten kişiler ve onu işletirken kullandıkları araçlar, Çalışma Alanı İçeriğini saklayan sunuculara ve veritabanlarına erişebilir. Bu erişimi yalnızca Hizmetin çalışmasını sürdürmek, örneğin yedekleri geri yüklemek için ya da yasal bir yükümlülüğü yerine getirmek için kullanırlar. Bu yolların hiçbiri profil, reklam veya eğitim verisi oluşturmak için kullanılmaz.",
        ],
      },
      {
        id: "retention",
        heading: "7. Saklama",
        blocks: [
          {
            list: [
              "**Hesap verileri:** hesap var olduğu sürece. Hesabınızı uygulama içinden sildiğinizde, kanunen saklamamız gereken kayıtlar hariç, her yerde oturumu derhâl kapatılır, bundan önce geri yüklemediğiniz sürece 7 gün sonra kaldırılır ve ardından 30 gün içinde yedeklerimizden çıkar. Tek üyesi olduğunuz her çalışma alanı aynı anda kapanır ve içeriği aşağıda açıklandığı şekilde 7 gün sonra silinir. Bulunduğunuz çalışma alanları, her biri var olduğu sürece adınızı ve e-posta adresinizi denetim kayıtlarında tutar.",
              "**Çalışma Alanı İçeriği:** ajanların e-postaları (aşağıda) hariç, çalışma alanı var olduğu sürece, çalışma alanı belirli içerikleri sildiğinde ise daha erken. Bir çalışma alanının agentes.chat planı sona erdiğinde, içeriği 90 gün boyunca erişilebilir kalır ve ardından silinir. Bir sahip bir çalışma alanını sildiğinde, çalışma alanı herkes için derhâl kapanır ve içeriği, bir sahip bu süreden önce geri yüklemedikçe 7 gün sonra silinir. Bundan sonraki 30 gün içinde de, kanunen veya kötüye kullanım kaydı olarak (aşağıya bakınız) saklamamız gereken içerik hariç ve destek veya bir inceleme için okuduğumuz, aşağıda kendi satırına tabi olan alıntılar hariç, yedeklerimizden çıkar.",
              "**Ajanların e-postaları:** her yazışma, son mesajından 180 gün sonra silinir. Ajanı veya çalışma alanı daha önce silinirse yazışma da onunla birlikte silinir. Yedeklerimizdeki ve MillionSend'deki kopyaların silinmesi 30 güne kadar daha sürebilir. Ajanın bu yazışmayla ilgili çalışmasının kaydı, kişilerin veya ajanların bu yazışmadan çalışma alanının geri kalanına aktardıkları ve birinin spam olarak işaretlediği gönderenin adresi, diğer Çalışma Alanı İçeriğiyle birlikte kalır.",
              "**Kayıtlar (loglar):** istek ve güvenlik kayıtları 90 güne kadar. Model kullanım kayıtları (token ve maliyet), bütçeler ve kullanım raporları bunlara dayandığından, çalışma alanı var olduğu sürece.",
              "**Analitik:** Hizmeti anlamak ve geliştirmek için ihtiyaç duyduğumuz sürece. Hesabınız kalıcı olarak silindiğinde, Himetrica'nın e-posta adresinizi ve hesap tanımlayıcınızı uygulama analitiğinizden kaldırmasını sağlarız. Ziyaretler ve olaylar bunlar olmadan kalır. Ayrıca istediğiniz zaman privacy@agentes.chat adresine yazabilirsiniz, biz de bu verileri siler veya anonimleştiririz.",
              "**Destek talepleri:** yardım isterken bize gönderdikleriniz, 90 gün boyunca. Talebin içinde geldiği e-posta, ekibimizin posta kutusunda 90 gün boyunca kalır. Resimler ve videolar 30 gün boyunca (o e-postanın içindeki kopya sayılmaksızın).",
              "**Destek ve incelemeler:** bir destek talebini yanıtlamak veya bir arızayı ya da şüphelenilen kötüye kullanımı incelemek için okuduklarımız ve bunların çalışma ileti dizimizdeki her kopyası, bir kötüye kullanım kaydı olmadıkça (aşağıya bakınız), çalışma alanı daha erken silse bile, okumamızdan sonra 90 güne kadar. Bir vakaya ilişkin vardığımız ve içerikten hiçbir şey barındırmayan sonuç, vakanın kaydıyla birlikte kalır. 6. Bölümde açıklanan araçlarla yapılan her okumaya ilişkin kaydımız (kim, ne zaman, hangi öğe ve neden, içerik asla) bir yıl boyunca.",
              "**Faturalandırma verileri:** bir çalışma alanı için ödeme yaptığınız sürece ve bundan sonra vergi ve muhasebe mevzuatının gerektirdiği süre boyunca.",
              "**Bekleme listesi:** davet edilene kadar ve davetten sonraki 12 ay boyunca ya da sizi listeden çıkarmamızı talep edene kadar.",
              "**WhatsApp:** WhatsApp hizmetimiz, gönderdiğiniz her mesajın metnini işlenir işlenmez, o mesaja ilişkin kaydının geri kalanını ise 8 gün sonra siler. Asistanın her mesajına verdiğiniz en son tepki, yenisi onun yerini alabilsin diye tek başına 400 güne kadar saklanır. Bir ekip arkadaşınızın asistandan size iletmesini istediği bir mesaj, WhatsApp önce sizin dokunmanıza ihtiyaç duyduğunda orada 7 güne kadar bekler. Bağladıktan sonra gönderdikleriniz, Çalışma Alanı İçeriği olarak çalışma alanında kalır. Size gönderdiğimiz her mesaj için faturalandırma amacıyla ne zaman gittiğini, ulaşıp ulaşmadığını ve maliyetini saklarız, metnini asla saklamayız. Numaranızın kaydı (numara ve ülkesi, profil adınız, Meta'nın verdiği kimlik, diliniz ve stop gönderip göndermediğiniz), hesabınızı bağlasanız da bağlamasanız da, bağlantıyı kaldırdıktan veya hesabınızı sildikten sonra da, privacy@agentes.chat adresinden silmemizi isteyene kadar saklanır.",
              "**Kötüye kullanım nedeniyle askıya aldığımız veya kapattığımız hesaplar:** GDPR'nin 17(3)(b) ve (e) maddesi ile 6(1)(f) maddesi ve LGPD'nin 7(VI), 7(IX) ve 16(I) maddeleri uyarınca, hukuki taleplerin tesisi, kullanılması veya savunulması, yasal yükümlülüklerin yerine getirilmesi ve aynı kişilerin Hizmeti yeniden kötüye kullanmasının önlenmesi için gerekli olduğu sürece, silme talep edildikten sonra da dahil olmak üzere, hesaba ve kötüye kullanıma ilişkin kayıtları bu sürelerin ötesinde saklayabiliriz.",
            ],
          },
        ],
      },
      {
        id: "security",
        heading: "8. Güvenlik",
        blocks: [
          "Veriler aktarım sırasında (TLS) şifrelenir. Model sağlayıcı anahtarları, bağlayıcı token'ları ve veritabanı kimlik bilgileri çalışma alanı başına zarf şifrelemesiyle (envelope encryption) şifrelenir ve hiçbir zaman tarayıcıya veya uygulamalara geri gönderilmez. Kendi işlettiğimiz sunuculardaki çalışma alanı bilgisayarları ve bunların dosyalarının yedekleri depolanırken şifrelenir. Üretim sistemlerine erişim kısıtlıdır ve kayıt altına alınır. Bir kişisel veri ihlalinden haberdar olursak, etkilenen çalışma alanlarını gereksiz gecikme olmaksızın ve GDPR ile LGPD'nin öngördüğü süreler içinde bilgilendiririz.",
        ],
      },
      {
        id: "transfers",
        heading: "9. Uluslararası aktarımlar",
        blocks: [
          "Uygulamamız ve veritabanı Amerika Birleşik Devletleri'nde çalışır. Bu politikada adı geçen sağlayıcılar, verileri kendi koşulları çerçevesinde başka ülkelerde işleyebilen, bir çalışma alanının seçtiği model sağlayıcıları ve bağlı hizmetler ile bunların çağrıları ilettiği şirketler hariç ve konumunu belirtmediğimiz DuckDuckGo, GIPHY, DeepInfra, Inc., Meta, Team Cymru, bir e-postanın alan adının sicili, proxy sağlayıcımız, konuşma işleme sağlayıcımız, tarayıcınızın üreticisinin anlık bildirim (push) hizmeti ve depolama sağlayıcılarımız hariç, verileri Amerika Birleşik Devletleri'nde işler. Yapay zekâ asistanlarımızın model sağlayıcısı (5. Bölüm) verileri Amerika Birleşik Devletleri'nde ve bir isteği başka ülkelere yönlendirdiğinde o ülkelerde işler. Çalışma alanı bilgisayarları Amerika Birleşik Devletleri'nde ve Avrupa Birliği'nde çalışır. Ağ sağlayıcımız trafiği her cihaza en yakın, Amerika Birleşik Devletleri'nde veya başka bir yerde bulunan veri merkezinde işler. Himetrica, verileri çoğunlukla Amerika Birleşik Devletleri'nde işleyen bir Brezilya hizmetidir. TypeSafe verileri Amerika Birleşik Devletleri'nde ve faaliyet gösterdiği diğer bölgelerde işler. Bir sağlayıcı verileri Amerika Birleşik Devletleri dışında işlediğinde, aşağıda açıklanan güvenceler uygulanır.",
          "**Alt işleyenler.** Şu şirketler Çalışma Alanı İçeriğini bizim için işler:",
          {
            list: [
              "**Ağ sağlayıcımız:** ağ, saldırılara karşı koruma ve aramaların sesi, görüntüsü ve kayıtları. Konum: Amerika Birleşik Devletleri ve sağlayıcının her cihaza en yakın veri merkezi.",
              "**Barındırma hizmeti sağlayıcılarımız:** uygulamanın ve veritabanının, ayrıca çalışma alanı bilgisayarlarının barındırılması. Konum: uygulama ve veritabanı için Amerika Birleşik Devletleri, çalışma alanı bilgisayarları için Amerika Birleşik Devletleri ve Avrupa Birliği.",
              "**Proxy sağlayıcımız:** ajanların çalışma alanı bilgisayarlarındaki tarayıcılarının ve programlarının internet trafiğini taşır.",
              "**Dosya depolama ve yedek depolama sağlayıcılarımız:** yüklenen dosyaların ve veritabanı yedeklerinin depolanması ile çalışma alanı bilgisayarlarının şifrelenmiş yedekleri.",
              "**MillionSend, CODARI GLOBAL, LLC'nin bir hizmeti:** e-posta teslimi ve alımı, ajanların kendi e-postaları, ayrıca destek taleplerinin ulaştığı ekibimizin posta kutuları. Konum: Amerika Birleşik Devletleri.",
              "**TypeSafe:** sağladığımız yapay zekâ hizmetleri: hangi ajanın yanıt vereceğinin seçilmesi, hafızanın ve işlemlerin değerlendirilmesi, ekranın okunması, kötüye kullanım denetimleri. Konum: Amerika Birleşik Devletleri ve faaliyet gösterdiği diğer bölgeler.",
              "**DeepInfra, Inc.:** arama (metin embedding'leri).",
              "**DeepInfra, Inc. ve konuşma işleme sağlayıcımız:** konuşma. DeepInfra, kendi sunucularımız yapamadığında sesli mesajları metne dönüştürür. Konuşma işleme sağlayıcısı, ajanlarla yapılan sesli ve görüntülü aramalarda kişilerin söylediklerini metne, ajanların yanıtlarını da konuşmaya dönüştürür.",
              "**Composio:** 5. Bölümde listelenen hizmetlere yapılan bağlantılar. Konum: Amerika Birleşik Devletleri.",
              "**Apple Inc., Google LLC ve tarayıcınızın üreticisinin anlık bildirim (push) hizmeti:** bildirimlerin teslimi. Konum: Apple ve Google için Amerika Birleşik Devletleri.",
              "**Yapay zekâ modelleri (Claude ve Gemini):** Google LLC ve Claude'u geliştiren Anthropic, bunları destek, arızalar ve güvenlik için yapay zekâ asistanları, ekibimizin kullandığı yapay zekâ araçları ve ajanlarla yapılan sesli ve görüntülü aramalar için sağlar. Konum: Amerika Birleşik Devletleri ve bir isteği başka ülkelere yönlendirdiklerinde o ülkeler.",
              "**Meta Platforms, Inc. ve Meta Platforms Ireland Limited:** WhatsApp'ta kişiler ile asistan arasındaki mesajları ileten WhatsApp Business Platform.",
            ],
          },
          "Çalışma alanınızın kendi anahtarı, planı veya hesabıyla bağladığı model sağlayıcıları ve hizmetler, onlarla yaptığınız kendi sözleşmeniz kapsamında çalışır ve bu listede yer almaz. Bu politikada adı geçen ve kendi koşulları çerçevesinde çalışan DuckDuckGo, GIPHY, X ve Microsoft Clarity gibi diğer hizmetler de bu listede yer almaz. Bir şirket eklediğimizde veya değiştirdiğimizde, şirket Çalışma Alanı İçeriğini işlemeye başlamadan önce bu listeyi ve bu politikanın başındaki tarihi değiştiririz. Nasıl itiraz edileceğini Kullanım Koşullarının 9. Bölümü açıklar. Ağ sağlayıcımızın ve barındırma, depolama, proxy ve konuşma işleme sağlayıcılarımızın adlarını da içeren tam şirket listesi, talep üzerine legal@agentes.chat adresinden edinilebilir. Bu şirketlerden birini değiştirdiğimizde, bu liste onun değiştiğini belirtir.",
          "**Uluslararası aktarımlar.** Veriler, Hizmeti sunmak amacıyla, çalışma alanı veya hesap var olduğu sürece sürekli olarak aktarılır. Hesap verileri ve kendi adımıza okuduklarımız (6. Bölüm) bakımından veri sorumlusu AGENTESCHAT, LLC'dir (privacy@agentes.chat). Çalışma Alanı İçeriğinin geri kalanı bakımından veri sorumlusu çalışma alanıdır ve biz onun veri işleyeniyiz. Verileri, yukarıda listelenen alt işleyenlerle ve bu politikada adı geçen sağlayıcılarla, her biriyle orada belirtilen amaç için paylaşırız. GDPR veya UK GDPR'ye tabi kişisel veriler üçüncü bir ülkeye aktarıldığında, Avrupa Komisyonu'nun Standart Sözleşme Hükümlerine ve Birleşik Krallık Ekine dayanırız. LGPD'ye tabi Çalışma Alanı İçeriği için, Brezilya'nın veri koruma makamının onayladığı standart sözleşme hükümleri (ANPD'nin 19/2024 sayılı Kararı), 9. Bölümü güvenlik önlemlerini de kapsayan Kullanım Koşullarının bir parçasıdır ve her çalışma alanı için geçerlidir. Haklarınız ve bunları nasıl kullanacağınız, ANPD'ye başvurma hakkı dahil, 11. ve 12. Bölümlerde yer alır.",
        ],
      },
      {
        id: "apps",
        heading: "10. Telefon ve Mac uygulamaları",
        blocks: [
          "Telefon uygulaması bildirimleri Apple ve Google aracılığıyla gönderir. Bir bildirim, yazan kişinin adını ve mesajın başlangıcını gösterebilir ve hangi bildirimleri alacağınızı siz seçersiniz. Mac uygulaması ve bağlı bilgisayarlar oturum bilgilerini cihazda tutar. Hesabınızı silmek (uygulamalarda da mümkündür) tüm cihazlardaki oturumları kapatır.",
        ],
      },
      {
        id: "gdpr",
        heading: "11. GDPR kapsamındaki haklarınız",
        blocks: [
          "AEA'da veya Birleşik Krallık'ta bulunuyorsanız, erişim, düzeltme, silme, kısıtlama ve taşınabilirlik talep edebilir, işlemeye itiraz edebilir ve denetim makamınıza şikâyette bulunabilirsiniz. Hesap verileri için doğrudan bizimle iletişime geçin. Profilinizi düzeltebilir ve hesabınızı uygulama içinden kendiniz de silebilirsiniz. Çalışma Alanı İçeriğindeki kişisel veriler için, bu verilerin sorumlusu olan çalışma alanının sahipleri veya yöneticileriyle iletişime geçin. Bize ulaşan talepleri o çalışma alanına yönlendiririz ve veri işleyen sıfatıyla ona yardımcı oluruz. 6. Bölüm kapsamında veri sorumlusu olarak işlediklerimiz için doğrudan bize yazın.",
        ],
      },
      {
        id: "lgpd",
        heading: "12. LGPD kapsamındaki haklarınız",
        blocks: [
          "Brezilya'da bulunuyorsanız, Lei Geral de Proteção de Dados size buna karşılık gelen hakları tanır: işlemenin teyidi, erişim, düzeltme, anonimleştirme, engelleme veya silme, taşınabilirlik, paylaşıma ilişkin bilgi ve rızanın geri alınması. Talepler 11. Bölümdeki kanallarla iletilir ve ANPD'ye başvurabilirsiniz. privacy@agentes.chat adresinden ulaşılabilen gizlilik ekibimiz irtibat noktamız (encarregado) olarak görev yapar.",
        ],
      },
      {
        id: "dpa",
        heading: "13. Veri işleme koşulları",
        blocks: [
          "Çalışma Alanı İçeriğini çalışma alanınız için hangi koşullarla işlediğimiz, Kullanım Koşullarının 9. Bölümünde yer alır: https://agentes.chat/tr/terms#data-protection. Bu koşullar Standart Sözleşme Hükümlerini, Birleşik Krallık Ekini (UK Addendum) ve Brezilya'nın standart sözleşme hükümlerini içerir ve talep edilecek veya imzalanacak hiçbir şey olmadan her çalışma alanı için geçerlidir.",
        ],
      },
      {
        id: "cookies",
        heading: "14. Çerezler ve yerel depolama",
        blocks: [
          "Çalışma alanı, oturumunuzu açık tutmak, formları korumak ve tema ile dil gibi tercihleri hatırlamak için çerezler ve yerel depolama kullanır. Herkese açık site agentes.chat seçtiğiniz dili hatırlar. Her ikisi de aşağıda açıklanan analitik çerezlerini kullanır. Kendimiz reklam çerezleri yerleştirmeyiz, ancak web ve Mac uygulamalarında, uygulama analitiği açıkken, Microsoft Clarity kendi çerezlerini ve Microsoft'un çerezlerini yerleştirir. Microsoft bunları siteler arasında ve reklamcılık için kullanabilir.",
          "**Analitik çerezleri:** herkese açık site ve uygulama, kendi alan adımızda ayarlanan Himetrica çerezlerini (hm_vid, hm_sid, hm_sts, hm_ref ve hm_utm) ortak kullanır. Bu çerezler rastgele bir ziyaretçi tanımlayıcısını en fazla 12 ay, ziyaretinizi son etkinliğinizden 30 dakika sonrasına kadar, geldiğiniz siteyi ve kampanyayı ise tarayıcıyı kapatana kadar saklar. Telefon uygulaması, ziyaretçi ve ziyaret tanımlayıcılarını ve henüz gönderilmemiş analitik verilerini kendi depolamasında tutar. Uygulama analitiğinin izninizi beklediği yerlerde (3. Bölüm), uygulama izninizden önce bunların hiçbirini saklamaz. Uygulama analitiğini kapatırsanız, uygulama bu çerezleri ve tanımlayıcıları siler ve oturumunuz açık olduğu sürece bunları kullanmayı bırakır. Herkese açık siteye sonraki ziyaretleriniz, hesabınızla ilişkilendirilmeyen yenilerini alır. Tarayıcınız bir Do Not Track veya Global Privacy Control sinyali gönderirse, o tarayıcıda ne herkese açık site ne de uygulama bu çerezleri kullanır. Avrupa Ekonomik Alanı, Birleşik Krallık ve İsviçre'de ve ülkenizi belirleyemediğimizde, herkese açık site bunları yalnızca siz onay verdikten sonra kullanır. Bir referans bağlantısıyla geldiyseniz, tek bir soru hem bu çerezler hem de referans çerezi için geçerlidir. Site yanıtınızı cihazınızda 6 ay saklar. Onayınızı geri almak ve varsa referansı unutmak için https://agentes.chat/tr/privacy?forget-referral#cookies adresini açın. Çerezleri tarayıcınızda da silebilir veya engelleyebilirsiniz.",
          "**Referans çerezi:** agentes.chat'e bir referans bağlantısı açtığınızda, faturalandırma hizmetimiz, abone olursanız bağlantının sahibine sayılması için referansı tarayıcınızda tek bir çerezde 60 gün saklar. Avrupa Ekonomik Alanı, Birleşik Krallık ve İsviçre'de bu çerezi yalnızca siz agentes.chat üzerinde onay verdikten sonra yerleştiririz. Bu çerez geçerli olduğu sürece site, size indirimli fiyatları gösterebilmek için bağlantının indirimini de cihazınızda saklar. Referansı unutmak ikisini de siler. Bu cihazdaki referansı unutmak için https://agentes.chat/tr/privacy?forget-referral#cookies adresini açın.",
        ],
      },
      {
        id: "children",
        heading: "15. Çocuklar",
        blocks: [
          "Hizmet yetişkinlere yönelik bir çalışma aracıdır. 18 yaşın altındaki kişilere yönelik değildir ve onların kişisel verilerini bilerek toplamayız. Bir reşit olmayanın bize kişisel veri verdiğini düşünüyorsanız, privacy@agentes.chat adresine yazın. Söz konusu verileri sileriz.",
        ],
      },
      {
        id: "changes",
        heading: "16. Bu politikadaki değişiklikler",
        blocks: [
          "Bu politikayı güncelleyebiliriz. Güncel sürüm her zaman bu sayfada yer alır. Bir çeviri ile İngilizce sürüm arasında farklılık olması hâlinde, kanunun aksini gerektirdiği hâller dışında İngilizce sürüm esas alınır.",
        ],
      },
      {
        id: "contact",
        heading: "17. İletişim",
        blocks: [
          "AGENTESCHAT, LLC, agentes.chat ticari adıyla faaliyet gösterir. Bildirimler: 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · privacy@agentes.chat. AB, Birleşik Krallık ve Brezilya'ya ilişkin veri koruma soruları da aynı adresten gizlilik ekibimize ulaşır. Hizmetle ilgili yardım için support@agentes.chat adresine yazın. Diğer tüm konular için hello@agentes.chat adresine yazın.",
        ],
      },
    ],
  },
};
