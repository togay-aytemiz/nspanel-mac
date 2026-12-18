# Masa Paneli · NSPanel Pro ve Mac

Masa Paneli, kare ekranlı Sonoff NSPanel Pro’yu Mac için dokunmatik bir kısayol paneline dönüştürür. Mac’te çalışan yerel servis, panel arayüzünü eWeLink’in **Webpages** özelliği üzerinden sunar. Kurulum için Home Assistant veya özel panel yazılımı gerekmez.

<p>
  <img src="docs/panel.png" width="330" alt="Kısayollar, haftalık Codex kotası ve örnek bildirimler">
  <img src="docs/saat.png" width="330" alt="Mac kilitliyken analog ve dijital saat">
</p>

Görsellerdeki bildirimler, kota ve toplantı süreleri örnek veridir.

## Panelde neler var?

- **Teams** tuşu medyayı duraklatmayı dener ve Teams’i öne getirir. Toplantı algılandığında mikrofon, kamera, paylaşım ve ayrılma kontrolleri görünür.
- **Kitle** tuşu ses çıkışını kontrol eder, etkin medyayı duraklatmayı dener ve Mac’i kilitler. Kilit doğrulandıktan sonra Mac ekranı kararır. Panelde saat görünümü açılır.
- **Spotify ve Wispr** tuşları çalan parçayı, kayıt durumunu ve not alma süresini gösterir.
- **Codex** tuşu devam eden işleri, hazır yanıtları, onay bekleyen ve kesilen işleri gösterir. Sol üstte son yerel ölçüme göre kalan haftalık kota yer alır. Ölçüm 24 saati doldurduğunda veya kota yenilendiğinde yeni veri gelene kadar yüzde gizlenir.
- **Outlook** tuşu okunmamış posta sayısını ve bugünkü sıradaki toplantıya kalan süreyi gösterir.
- **Odak ve mola** sayaçları 25 ve 5 dakika sürer. Dişli simgesinden arka planı değiştirebilirsiniz.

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
4. Kullanacağınız özelliklere göre macOS’ta Masa Paneli için Erişilebilirlik, Otomasyon ve Yerel Ağ izinlerini verin. Outlook toplantılarını görmek için takvimi ayrı bir pencerede bu haftanın haftalık görünümünde açık tutun. Pencereyi küçültebilirsiniz.

Servis kullanıcı oturumu açılınca otomatik başlar. Bağlantı sayfasını kapatabilirsiniz. Mac uyurken kısayol komutlarını işleyemez.

## Yerel veriler ve erişim

Panel yerel ağda HTTP kullanır. Yalnızca güvendiğiniz ağda kullanın ve 47831 numaralı bağlantı noktasını internete açmayın. Eşleşmiş cihaz Mac’teki kısayolları çalıştırabilir. Erişimi Mac’teki bağlantı sayfasından kaldırabilirsiniz.

Ayarlar ve eşleşme bilgileri `~/Library/Application Support/MasaPaneli/` altında tutulur. Codex göstergesi yerel oturum kayıtlarından durum ve kullanım ölçümlerini okur. Wispr göstergesi kayıt süresini belirlemek için yerel toplantı bilgilerini kullanabilir. Uygulama sürümleri ve izinler bu göstergelerin çalışmasını etkileyebilir.

## Güncelleme ve test

Kaynakları güncelledikten sonra kurulu kopyayı yenilemek için aşağıdaki komutları çalıştırın. Arayüz değiştiyse NSPanel’de sayfayı bir kez yenileyin.

```sh
node --test tests/*.test.mjs
./Başlat.command --update
```

`./Durdur.command` servisi durdurur ve otomatik başlangıcı kapatır. Eşleşme bilgilerini korur.
