# BeduFX — dashboard forex web

Dashboard browser untuk memantau XAU/USD, BTC/USD, dan pasangan forex utama. Chart candlestick digambar di BeduFX menggunakan Lightweight Charts. Logika indikator CRT Sweep + SMC Confirmation dari `CRT_SMC_XAUUSD.pine` telah dipindahkan ke JavaScript agar dapat ditampilkan pada chart ini tanpa login TradingView.

## Menjalankan

1. Jalankan server dari folder ini:

   ```powershell
   node server.js
   ```

2. Buka `http://localhost:8000`.
3. Sambungkan API key Twelve Data melalui tombol pengaturan. Key disimpan di `localStorage` browser ini.
4. Pilih pasangan dan timeframe. Chart meminta candle historis untuk simbol/timeframe aktif; WebSocket memperbarui candle berjalan dan quote watchlist.

## Deploy online

Proyek ini berupa frontend statis. Jalankan `npm run build`; folder `dist/` berisi hanya file website (`index.html`, `style.css`, dan `app.js`) untuk dipublikasikan. `vercel.json` sudah memilih perintah build dan folder output tersebut. File Pine, README, dan server lokal tidak masuk ke paket website.

Untuk membuat URL publik, hubungkan repository proyek ke Vercel lalu deploy dengan konfigurasi bawaan ini. Setiap orang yang membuka domain baru perlu memasukkan API key Twelve Data sendiri; key yang tersimpan di `localhost` tidak ikut berpindah ke domain online.

## Chart dan indikator

- Candlestick, line chart, crosshair, pan/zoom, skala harga, timeframe, dan tombol Fit ditangani oleh Lightweight Charts.
- Timeframe kustom tersedia untuk 2–59 menit, 1–23 jam, dan 1–30 hari. Candle disusun dari interval dasar Twelve Data yang didukung.
- Alert sinyal tampil di dalam aplikasi ketika candle sinyal selesai dikonfirmasi. Klik `Aktifkan alert` untuk meminta izin notifikasi browser.
- CRT memakai high/low candle 1 jam sebelumnya yang telah selesai.
- Sweep bullish: wick menembus low CRT lalu candle ditutup kembali di atas low. Sweep bearish menerapkan aturan sebaliknya di high CRT.
- MSS menggunakan close yang melewati high/low lima candle sebelumnya. Setup berakhir setelah 12 candle.
- Stop memakai low/high sweep dengan buffer 0,10 ATR(14). Target memakai sisi CRT seberang. Garis SL/TP ditampilkan selama 20 candle.
- Marker sinyal hanya dihitung pada candle selesai. Chart menghilangkan candle terakhir yang masih terbentuk dari kalkulasi sinyal.
- Pilihan indikator menyediakan **CRT SMC** dan **My Indicator · OB + S&R**. Pengaturan indikator My Indicator dapat diubah lewat tombol **⚙ Atur** dan tersimpan lokal di browser/perangkat.
- My Indicator menggambar zona Supply/Demand, level Support/Resistance, panah Buy/Sell, serta panel bias HTF. Saat dipilih, chart memuat riwayat sebanyak nilai `Lookback` (default 1.500 candle) agar zona historis lebih lengkap. Jumlah panggilan Twelve Data tidak bertambah.
- Sinyal OB/S&R dikirim oleh pemantau Firebase/GitHub Actions dengan deduplikasi terpisah dari CRT SMC.

## Sumber dan batasan data

- Riwayat OHLC: [Twelve Data time series API](https://twelvedata.com/docs#time-series).
- Quote live: [Twelve Data WebSocket](https://twelvedata.com/docs/websocket/websocket-getting-started) (`/v1/quotes/price`).
- Aplikasi berlangganan tujuh simbol: XAU/USD, EUR/USD, GBP/USD, USD/JPY, USD/CHF, AUD/USD, dan BTC/USD. BTC/USD diperdagangkan 24/7. Akses simbol dan kuota ditentukan paket provider; pemilihan timeframe/simbol meminta riwayat tambahan.
- Perubahan persentase watchlist diukur sejak tick pertama diterima pada sesi browser, bukan persentase perubahan harian.
- Data vendor dapat berbeda dari broker, spread, dan harga eksekusi. Pasar forex tutup akhir pekan.
- Indikator ini port JavaScript dari aturan Pine yang tersedia. Chart tidak menjalankan Pine Script atau memakai login TradingView.
- API key disimpan di browser dan dikirim langsung ke Twelve Data. Ini sesuai untuk penggunaan pribadi/lokal. Untuk publikasi, pindahkan permintaan provider ke backend agar key tidak terekspos.

## Berkas

- `index.html` — struktur dashboard dan pengaturan koneksi
- `style.css` — tampilan responsif
- `app.js` — koneksi provider, chart, indikator CRT/SMC, dan antarmuka
- `indicators/my-indicator.mjs` dan `indicators/my-indicator-inputs.json` — algoritma serta pengaturan indikator OB + S&R
- `CRT_SMC_XAUUSD.pine` — sumber logika indikator asli
- `server.js` — server lokal sederhana

## APK Android dan notifikasi saat aplikasi ditutup

APK dibuat oleh GitHub Actions melalui `.github/workflows/android-apk.yml`. Untuk notifikasi Android, gunakan Firebase Spark dan FCM. Notifikasi FCM tidak memerlukan paket Blaze; layanan pemantau memakai GitHub Actions terjadwal agar tidak memakai Cloud Functions.

### Konfigurasi Firebase

1. Buat project Firebase dengan paket **Spark (gratis)** dan daftarkan aplikasi Android bernama `com.bedufx.app`.
2. Simpan isi `google-services.json` sebagai GitHub Actions secret bernama `GOOGLE_SERVICES_JSON`.
3. Buat kunci service account Firebase Admin SDK, lalu simpan seluruh JSON sebagai secret `FIREBASE_SERVICE_ACCOUNT_JSON`. Jangan commit atau membagikan file private key ini.
4. Simpan API key Twelve Data sebagai secret `TWELVE_DATA_API_KEY`.
5. Jalankan workflow **Build APK** atau push commit. Saat `GOOGLE_SERVICES_JSON` tersedia, APK akan dibangun dengan konfigurasi FCM.
6. Pasang APK, buka aplikasi, tekan **Aktifkan alert**, lalu salin token perangkat yang muncul pada pengaturan. Simpan sebagai secret `FCM_DEVICE_TOKEN`.

### Pemantau gratis

Workflow `.github/workflows/signal-monitor.yml` memeriksa sinyal **My Indicator · OB + S&R** pada `XAU/USD`, timeframe `5min` dan `15min`, setiap lima menit, lalu mengirim notifikasi melalui FCM. Sinyal CRT SMC tidak dikirim sebagai notifikasi.

Jadwal GitHub Actions dapat terlambat ketika layanan sedang sibuk, sehingga pengiriman tidak real-time atau dijamin tepat waktu. Satu simbol pada dua timeframe setiap lima menit memakai sekitar 576 kredit API per hari (dua permintaan per pemeriksaan), di bawah batas Basic gratis Twelve Data sebesar 800 kredit per hari. Pemakaian dashboard BeduFX dan permintaan lain dengan API key yang sama ikut memakai kuota tersebut. Pastikan repository Actions secrets berisi nilai di atas sebelum mengharapkan push.

Untuk menguji FCM tanpa memakai kredit Twelve Data, buka **Actions → Monitor BeduFX signals → Run workflow**, centang `test_push`, lalu jalankan workflow. Mode ini mengirim satu notifikasi uji ke `FCM_DEVICE_TOKEN` dan tidak mengubah status sinyal.
