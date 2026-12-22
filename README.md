# Masa Paneli · NSPanel Pro ve Mac

Masa Paneli, kare ekranlı Sonoff NSPanel Pro’yu Mac için dokunmatik bir kısayol paneline dönüştürür. Mac’te çalışan yerel servis, panel arayüzünü eWeLink’in **Webpages** özelliği üzerinden sunar. Kurulum için Home Assistant veya özel panel yazılımı gerekmez.

<p>
  <img src="docs/panel.png" width="330" alt="Kısayollar, haftalık Codex kotası ve örnek bildirimler">
  <img src="docs/saat.png" width="330" alt="Mac kilitliyken analog ve dijital saat">
</p>

Görsellerdeki bildirimler, kota ve toplantı süreleri örnek veridir.

## Panelde neler var?

- **Teams** tuşu medyayı duraklatmayı dener ve Teams’i öne getirir. Toplantı algılandığında Teams arka planda olsa da kumanda görünür. Başka bir uygulamadayken mikrofonu panelden açıp kapatabilirsiniz. **Tuşlar** ile kısayollara, **Görüşme** ile kumandaya dönersiniz. Kısa bağlantı kesintilerinde seçtiğiniz ekran korunur. Teams denetimleri yeniden doğrulanana kadar düğmeler pasif kalır. Panel art arda üç kontrolde görüşme bulamazsa ana ekrana döner. Durum belirsizse son doğrulamadan itibaren 20 saniye bekler.
- **Kitle** tuşu ses çıkışını kontrol eder, etkin medyayı duraklatmayı dener ve Mac’i kilitler. Kilit doğrulandıktan sonra Mac ekranı kararır. Panelde saat görünümü açılır.
- **Gün şeridi** bugünün kalan toplantılarını, sonraki etkinliği ve takvimi gösterir. Şerit her gün 09.00–19.00 aralığıyla başlar. 19.00’dan sonra odak veya görüşme ölçüldükçe bitiş birer saat ilerler. Örneğin 20.15’te çalışıyorsanız şerit 21.00’e kadar uzanır. Mola veya tek başına takvim kaydı süreyi uzatmaz. Halkaların ortasındaki sayı henüz başlamamış toplantıların sayısıdır. Yeşil çizgi şu anı işaretler. Geçmiş saatler ve bitmiş toplantılar soluk, devam eden ve sıradaki etkinlikler parlak mor görünür. Üst sıra Outlook’taki planı, alt sıra ölçülen odak, görüşme ve molaları gösterir. Saat işareti üst sırada kalır. Çok kısa kayıtlar alt sırada küçük bir renk işaretiyle görünür. Ölçülmeyen aralıklar boş kalır.
- Halkalara dokunup **Saatlik** sekmesini açın. Burada gün şeridindeki her saat için ölçülen süreleri görebilirsiniz. Saat sınırını aşan görüşme iki saate bölünür. Yalnızca ölçüm olan saatler listelenir. Günlük toplamlar bu saatlerin dışında da işlemeye devam eder.
- **Haftalık** sekmesinde pazartesiden pazara odak, toplantı ve mola toplamlarıyla gün gün dağılımı görebilirsiniz. Üstteki oklar kayıt bulunan geçmiş haftalara ve tekrar bugüne geçer. Ölçümü olmayan günlerde çizgi görünür. Toplantı süresi yalnızca ölçülen görüşmelerden gelir.
- **Codex** tuşu devam eden işleri, hazır yanıtları, onay bekleyen ve kesilen işleri gösterir. Sol üstte son yerel ölçüme göre kalan haftalık kota yer alır. Ölçüm 24 saati doldurduğunda veya kota yenilendiğinde yeni veri gelene kadar yüzde gizlenir.
- **Outlook** tuşu okunmamış posta sayısını gösterir. Sıradaki etkinliğe kalan süre gün şeridindedir.
- **Odak / Mola** tuşu iki sayacı da yönetir. Süre seçmek veya açık sayaca dönmek için dokunun. Dişli simgesinden arka planı değiştirebilirsiniz.

## Günlük kullanım

<p>
  <img src="docs/odak.png" width="248" alt="Odak süresi seçimi">
  <img src="docs/teams.png" width="248" alt="Teams kumandası ve Wispr kayıt süresi">
  <img src="docs/toplanti-notu.png" width="248" alt="Wispr Notetaker kumandası">
  <img src="docs/toplantilar.png" width="248" alt="Çakışan iki Teams toplantısı">
</p>

**Günlük süreler.** Yeşil halka tahmini odak süresini, mor halka görüşmeleri, turuncu halka molaları gösterir. Her halkada bir tam tur 4 saat, çeyrek tur 1 saattir. Yeni tur başladığında önceki tur koyu bir zemin olarak kalır. Örneğin 5 saatlik odakta yeşil halkanın tamamı dolu, ilk çeyreği parlaktır.

- Mac’in kilidi açıkken klavye veya işaretçi kullanımından sonraki ilk 4 dakika odak sayılır. Ardından otomatik mola başlar. Tekrar yazdığınızda veya işaretçiyi hareket ettirdiğinizde odak devam eder. Örneğin 10 dakikalık hareketsizlikte 4 dakika odak, 6 dakika mola kaydedilir. Bu bir tahmindir. Uzun okumalar da mola sayılabilir.
- Aktif Teams görüşmesi veya Wispr toplantı notu diğer sayaçların önüne geçer. İkisi birlikteyken aynı dakika bir kez sayılır. Takvimde bir etkinliğin bulunması süreyi artırmaz. Duraklatılmış not tek başına toplantı sayılmaz.
- Teams kapalıyken de Wispr toplantı notu alıyorsa, klavye ve fareyi kullanmasanız bile süre görüşmeye eklenir. Dikte sırasında veya Wispr mikrofonu kullanırken kayıt türü belirlenemiyorsa süre odak sayılır. Bu sırada mola sayacı açık olsa bile günlük mola süresi artmaz. Wispr yalnızca arka planda açıkken normal hareketsizlik kuralı geçerlidir.
- **Odak / Mola** ile 15, 25, 45 veya 60 dakikalık odak ya da 5, 10 veya 15 dakikalık mola seçin. Aktif sayaç boşta kalma kuralının önüne geçer. Yeni bir seçim açık sayacın yerini alır.
- Kurulumdan itibaren Mac servisi sayar. Ekran kapalıyken de yaklaşık on saniyede bir örnek alır. Kilitli süre ve 30 saniyeyi aşan kesintiler sayılmaz. Mac’in yerel saatiyle gece yarısında günlük sayaçlar sıfırlanır ve biten günün toplamları haftalık özette kalır.

**Odak müziği.** Mac’teki bağlantı sayfasının Odak müziği bölümüne isteğe bağlı bir Spotify çalma listesi bağlantısı kaydedebilirsiniz. Liste yalnızca Spotify zaten açıksa denenir. Alanı boş bırakırsanız müzik başlatılmaz. Sistem bildirim ayarları değişmez.

**Toplantı notu.** Wispr tuşu etkin medyayı duraklatmayı dener, çalışan odak sayacını beklemeye alır ve Notetaker’ı başlatır. Dikte ve not alma ayrı izlenir. Teams toplantısı sırasında kumanda açık kalır. Turuncu düğmede Wispr kayıt süresi görünür. Notu bitirmek için bu düğmeye dokunun. Ana ekranda gün şeridi kayıt süresini ve ses dalgasını gösterir. Şeridin sağ bölümüne veya Wispr tuşuna dokunarak kayıt denetimlerini açın. Diktede şeritte “Dinliyor” görünür. **Notu bitir** yalnızca Wispr’ın toplantı kaydına ait bitirme düğmesi veya menü komutu doğrulandığında çalışır. Düğme bulunamazsa Mac’te etkin toplantı notunu açıp tekrar deneyin. **Duraklat** yalnızca bu komutu sunan sürümlerde görünür. Çarpı yalnızca denetimleri kapatır. Wispr’a tekrar dokunarak geri dönebilirsiniz. Hareketli çizgiler kayıt durumunu temsil eder, ses ölçümü yapmaz. Kayıt bitince **Kaldığım yere dön** ile panelin duraklattığı odak sayacını ve doğrulanabilen müziği sürdürebilirsiniz. Sadece aynı açık Spotify veya Apple Music oturumunda aynı parça ve konum doğrulanırsa müzik devam eder. Tarayıcı videosu kendiliğinden başlamaz.

**Teams’e katılma.** Outlook’un Teams olarak işaretlediği toplantılar, başlamasına 5 dakika kala ana ekranın üst satırında görünür. Bitiş saati takvimdeki etkinliğin yüksekliğinden hesaplanır. Düğme planlanan bitişe kadar kalır. Süre okunamazsa başladıktan 5 dakika sonra gizlenir. Çakışma varsa **Seç** ile listeden seçim yapın. **Katıl** ön katılım ekranını açmayı dener. Doğrulanmış bağlantı bulunamazsa Outlook etkinliğinden veya Teams’ten devam edin. Son onayı Mac’te verirsiniz. Etkin görüşmede üst satır yerini Teams denetimlerine bırakır.

## Kurulum

Mac’te Swift derleyicisi ve güncel macOS SDK’sı için Xcode veya Command Line Tools gerekir. Mevcut [başlatıcı](Host.swift) Node.js’i doğrudan `~/.nvm/versions/node/v24.15.0/bin/node` yolundan çalıştırır. Bu nedenle bu sürüm için nvm ile Node.js 24.15.0 kurun.

```sh
git clone https://github.com/togay-aytemiz/nspanel-mac.git
cd nspanel-mac
nvm install 24.15.0
nvm use 24.15.0
./Başlat.command
```

1. Mac’te [bağlantı sayfasını](http://127.0.0.1:47831/) açın. Mac ve NSPanel aynı yerel ağda olmalı.
2. Bu sayfada gösterilen yerel ağ adresini eWeLink’te NSPanel Pro cihazının **Webpages** bölümüne ekleyin. Adresin sonunda `/panel` bulunur. `127.0.0.1` yalnızca Mac’te çalışır.
3. NSPanel’de sayfayı açın. Mac’te **Yeni kod al** düğmesine basın ve altı haneli kodu panele girin.
4. Kullanacağınız özelliklere göre macOS’ta Masa Paneli için Erişilebilirlik, Otomasyon ve Yerel Ağ izinlerini verin. Outlook açık ve arka plandayken, takvim penceresi eksikse panel bu pencereyi açıp küçültmeyi dener. Mac kilitliyken, Teams görüşmesi sırasında veya Outlook kapalı ya da gizliyken bunu yapmaz. Takvim okunamıyorsa Outlook’ta Takvim simgesine sağ tıklayıp yeni pencerede açın ve haftalık görünümde bu haftayı seçin. Pencereyi küçültebilirsiniz.

Servis kullanıcı oturumu açılınca otomatik başlar. Bağlantı sayfasını kapatabilirsiniz. Mac uyurken kısayol komutlarını işleyemez.

## Yerel veriler ve erişim

Panel yerel ağda HTTP kullanır. Yalnızca güvendiğiniz ağda kullanın ve 47831 numaralı bağlantı noktasını internete açmayın. Eşleşmiş cihaz Mac’teki kısayolları çalıştırabilir. Erişimi Mac’teki bağlantı sayfasından kaldırabilirsiniz.

Mac’teki `activity.json` bu hafta dahil son 52 takvim haftasının günlük odak, toplantı ve mola toplamlarını tutar. Yalnızca bugün için son 1024 ölçüm aralığının türü, başlangıcı ve bitişi de saklanır. Geçmiş haftaların toplamları yalnızca haftalık görünüm açıldığında, Mac’in kilidi açıkken istenebilir. Önceki sürümden gelen toplamlar korunur. O sürelerin hangi saatlerde geçtiği bilinmediği için geçmişe dağıtılmaz. Tuş içeriği ve fare konumları okunmaz. Outlook’tan alınan bugünkü saatli etkinliklerin kısa başlıkları ile saatleri eşleşmiş ekrana iletilir ve sayaç dosyasına yazılmaz.

Ayarlar ve eşleşme bilgileri `~/Library/Application Support/MasaPaneli/` altında tutulur. Codex göstergesi yerel oturum kayıtlarından durum ve kullanım ölçümlerini okur. Wispr göstergesi kayıt süresini belirlemek için yerel toplantı bilgilerini kullanabilir. Uygulama sürümleri ve izinler bu göstergelerin çalışmasını etkileyebilir.

## Güncelleme ve test

Kaynakları güncelledikten sonra kurulu kopyayı yenilemek için aşağıdaki komutları çalıştırın. Arayüz değiştiyse NSPanel’de sayfayı bir kez yenileyin.

```sh
node --test tests/*.test.mjs
./Başlat.command --update
```

`./Durdur.command` servisi durdurur ve otomatik başlangıcı kapatır. Eşleşme bilgilerini korur.

Chrome ve Playwright kuruluysa `node tests/panel-flow.mjs` ile dokunmatik akışları ayrıca sınayabilirsiniz. Bu test geçici bir sunucuda örnek toplantılar ve sahte Mac komutları kullanır. Gerçek kaydı, medyayı veya ekran kilidini tetiklemez.
