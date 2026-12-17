// Tambahan zona konteks dari timeframe lebih tinggi (H1/M15), OB/FVG,
// level hari sebelumnya, level bulat, dan level manual.
const calcContextZones = (dataList, inp, chartMs) => {
  const num = (k, d) => inp[k] != null && inp[k] !== '' && Number.isFinite(Number(inp[k])) ? Number(inp[k]) : d;
  const bool = (k, d) => inp[k] == null ? d : !!inp[k];
  const atrP = Math.max(2, Math.floor(num('ATR_Period', 14)));
  const displacement = Math.max(0, num('Displacement', 1));
  const minGap = Math.max(0, num('FVG_MinGap', 0.25));
  const zoneMax = Math.max(0.2, num('ZoneMaxATR', 1));
  const maxAge = Math.max(1, Math.floor(num('ZoneFreshBars', 120)));
  const dayShift = num('DayStartUTC', 22) * 3600000;
  const result = { zones: [], poi: [], levels: [], previousDay: null };

  // Bentuk candle H1/M15 dari histori chart. Jika chart lebih besar, gunakan
  // resolusi chart yang tersedia agar zona tidak berpura-pura punya data M15.
  const aggregate = (targetMs) => {
    const ms = Math.max(chartMs || 60000, targetMs);
    const groups = [];
    let cur = null, key = null;
    for (let i = 0; i < dataList.length; i++) {
      const bar = dataList[i], bucket = Math.floor(bar.timestamp / ms);
      if (bucket !== key) {
        cur = { o: bar.open, h: bar.high, l: bar.low, c: bar.close, t: bar.timestamp, hi: i, lo: i };
        groups.push(cur); key = bucket;
      } else {
        if (bar.high > cur.h) { cur.h = bar.high; cur.hi = i; }
        if (bar.low < cur.l) { cur.l = bar.low; cur.lo = i; }
        cur.c = bar.close;
      }
    }
    // Candle terakhir mungkin belum close.
    if (groups.length) groups.pop();
    return { ms, bars: groups };
  };

  const enabled = (tf) => bool(tf === 'H1' ? 'UseH1' : 'UseM15', true);
  for (const tf of ['M15', 'H1']) {
    if (!enabled(tf)) continue;
    const { bars } = aggregate(tf === 'H1' ? 3600000 : 900000);
    if (bars.length < 8) continue;
    const sides = [1, -1].map(s => ({ s, swings: [], poi: [], lastBroken: -1 }));
    const flip = (c, s) => s > 0 ? c : { ...c, o: -c.o, h: -c.l, l: -c.h, c: -c.c, hi: c.lo, lo: c.hi };
    const tr = bars.map((b, i) => i ? Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c)) : b.h - b.l);
    const atrAt = (i) => {
      const from = Math.max(0, i - atrP + 1);
      const slice = tr.slice(from, i + 1);
      return slice.length >= Math.min(atrP, 5) ? slice.reduce((a, v) => a + v, 0) / slice.length : null;
    };
    for (let i = 0; i < bars.length; i++) {
      const m = i + 1;
      for (const st of sides) {
        const s = st.s, b = (j) => flip(bars[j], s), cur = b(i);
        st.swings = st.swings.filter(z => cur.c <= z.top);
        st.poi = st.poi.filter(z => cur.c <= z.top && m - z.created <= maxAge);

        // Swing high/low yang terkonfirmasi: candle m-3 dibanding dua candle di tiap sisi.
        if (m >= 5) {
          const c = b(m - 3);
          if ([m - 5, m - 4, m - 2, m - 1].every(j => b(j).h <= c.h)) {
            st.swings.push({ tf, s, idx: s > 0 ? c.hi : c.lo, top: c.h, bot: Math.max(c.o, c.c), type: 'swing' });
            if (st.swings.length > 20) st.swings.shift();
          }
        }

        if (m < 6) continue;
        const av = atrAt(i);
        if (!av || av <= 0) continue;
        const swingAt = (j, high) => [j - 2, j - 1, j + 1, j + 2].every(k => k < 0 || k >= m ||
          (high ? b(k).h <= b(j).h : b(k).l >= b(j).l));
        const lastSwing = (before, high) => {
          for (let j = before - 3; j >= Math.max(2, before - 30); j--) if (swingAt(j, high)) return j;
          return -1;
        };
        const big = (j) => j >= 0 && b(j).o - b(j).c >= displacement * av && b(j).o > b(j).c;
        const addPoi = (kind, src, top, bot, legStart) => {
          if (!(top > bot) || top - bot > zoneMax * av) return;
          if (st.poi.some(z => z.kind === kind && z.idx === (s > 0 ? b(src).hi : b(src).lo))) return;
          let hi = -Infinity, lo = Infinity;
          for (let j = Math.max(0, m - 40); j < m; j++) { hi = Math.max(hi, b(j).h); lo = Math.min(lo, b(j).l); }
          const q = lastSwing(Math.max(0, legStart), true);
          let legHigh = -Infinity;
          for (let j = Math.max(0, legStart); j <= i; j++) legHigh = Math.max(legHigh, b(j).h);
          const sweep = q >= 0 && legHigh > b(q).h && cur.c < b(q).h;
          st.poi.push({ tf, s, kind, idx: s > 0 ? b(src).hi : b(src).lo, top, bot,
            sweep, bos: kind === 'OB', premium: (top + bot) / 2 > (hi + lo) / 2, created: m, lastTouch: null });
          if (st.poi.length > 30) st.poi.shift();
        };

        // Fair value gap tiga candle, dengan displacement pada candle tengah.
        const fvgTop = b(m - 3).l, fvgBot = cur.h;
        if (fvgTop > fvgBot && fvgTop - fvgBot >= minGap * av && big(m - 2))
          addPoi('FVG', m - 3, fvgTop, fvgBot, m - 5);

        // BOS bearish dan order block pada candle naik terakhir sebelum dorongan.
        const q = lastSwing(m - 1, false);
        if (q >= 0 && st.lastBroken !== q && cur.c < b(q).l &&
            !bars.slice(q + 1, i).some((_, off) => b(q + 1 + off).c < b(q).l)) {
          st.lastBroken = q;
          let origin = q + 1;
          for (let j = q + 2; j <= i; j++) if (b(j).h > b(origin).h) origin = j;
          let ob = -1;
          for (let j = origin; j >= Math.max(0, origin - 5); j--) if (b(j).c > b(j).o) { ob = j; break; }
          if (ob >= 0 && Array.from({ length: i - ob }, (_, k) => ob + 1 + k).some(big)) {
            let top = b(ob).h, bot = b(ob).l;
            if (bool('OB_BodyOnly', false) || top - bot > zoneMax * av) { top = b(ob).c; bot = b(ob).o; }
            const invalid = Array.from({ length: i - ob }, (_, k) => ob + 1 + k).some(j => b(j).c > top);
            if (!invalid) addPoi('OB', ob, top, bot, ob - 2);
          }
        }

        for (const z of st.poi) {
          if (cur.h >= z.bot && cur.l <= z.top) z.lastTouch = m;
        }
      }
    }
    for (const st of sides) {
      for (const z of st.swings) result.zones.push({ ...z, top: st.s > 0 ? z.top : -z.bot, bot: st.s > 0 ? z.bot : -z.top });
      for (const z of st.poi) {
        if (z.lastTouch != null && bars.length - z.lastTouch > maxAge) continue;
        const score = 2 + (z.bos ? 1 : 0) + (z.sweep ? 1 : 0) + (z.premium ? 1 : 0);
        const minScore = Math.min(5, Math.max(2, Math.floor(num('ZoneMinScore', 4))));
        if (score < minScore || !bool(z.kind === 'OB' ? 'UseOB' : 'UseFVG', true)) continue;
        result.poi.push({ ...z, score, top: st.s > 0 ? z.top : -z.bot, bot: st.s > 0 ? z.bot : -z.top });
      }
    }
  }

  // High/low sesi hari sebelumnya, berdasarkan jam pergantian hari UTC.
  if (bool('UsePrevDay', true)) {
    const days = new Map();
    for (const b of dataList) {
      const day = Math.floor((b.timestamp - dayShift) / 86400000);
      let d = days.get(day);
      if (!d) { d = { h: b.high, l: b.low }; days.set(day, d); }
      else { d.h = Math.max(d.h, b.high); d.l = Math.min(d.l, b.low); }
    }
    const keys = [...days.keys()].sort((a, b) => a - b);
    if (keys.length > 1) result.previousDay = days.get(keys[keys.length - 2]);
  }
  const roundStep = Math.max(0, num('RoundStep', 50));
  if (roundStep > 0 && dataList.length) {
    const price = dataList[dataList.length - 1].close;
    const base = Math.round(price / roundStep) * roundStep;
    for (let k = -2; k <= 2; k++) result.levels.push({ price: base + k * roundStep, label: 'BULAT' });
  }
  for (let i = 1; i <= 4; i++) {
    const price = num('Level' + i, 0);
    if (price > 0) result.levels.push({ price, label: 'MANUAL ' + i });
  }
  return result;
};

const createMyIndicator = () => {
// ═══════════════════════════════════════════════════════════════════════════
//  SERI ALERT (tambahan; tampilan chart tidak berubah)
//
//  Seri buy / sell / srBuy / srSell hanya punya nilai di candle sinyal, jadi form alert
//  menolaknya ("no value to alert on"). Lima seri baru di bawah SELALU punya nilai dan
//  skalanya dekat harga close, jadi tidak mengganggu skala sumbu harga. Garisnya
//  transparan (tidak terlihat); di legend hanya muncul sebagai angka.
//
//    Alert Base      = harga close candle itu.
//    Alert Buy OB    = close x (1 + 0,01%) bila ADA sinyal Buy OB, selain itu close x (1 - 0,01%).
//    Alert Sell OB   = idem untuk sinyal Sell OB.
//    Alert Buy S&R   = idem untuk sinyal Buy S&R.
//    Alert Sell S&R  = idem untuk sinyal Sell S&R.
//
//  Cara pasang alert (form "Create alert"):
//    Kiri : My Indicator -> Alert Buy S&R   (atau Alert Buy OB / Alert Sell OB / Alert Sell S&R)
//    Kondisi: Crossing up
//    Kanan: My Indicator -> Alert Base
//    Trigger: Once per bar
//  SINYAL S&R DI PUCUK / BOTTOM (anti noise)
//    Sell S&R: pucuk tertinggi dari SR_PivotLeft (60) candle, LALU close turun minimal
//              SR_Reversal (2) x ATR dari pucuk itu dalam SR_MaxWait (5) candle.
//    Buy S&R : kebalikannya (bottom, lalu close naik).
//    Label ditaruh di pucuk/bottom, muncul (dan alert berbunyi) saat pembalikan terbukti.
//    Label yang sudah muncul tidak hilang lagi.
//    SR_Reversal lebih besar = sinyal lebih sedikit. SR_NeedPattern (true) = wajib pin bar / engulfing.
//  SINYAL OB (OB_FreshOnly = true): hanya dari zona yang MASIH AKTIF (belum pernah ditembus),
//    dan hanya pada sentuhan PERTAMA setelah harga meninggalkan zona. Isi false = cara lama.
//  OB_MinDepth (50): harga harus masuk LEBIH DARI 50% tinggi zona. Sentuhan dangkal diabaikan
//    dan zona tetap bisa memberi sinyal nanti.
//  OB SELL: aturan lama (searah HTF Bias, panah tersembunyi / ShowOBSell = false).
//  Seri alert ikut memeriksa candle yang BARU CLOSE walaupun tampilan chart melewatinya
//  (SR_LiveBar = false atau OnlyClosedBars = true), jadi alert tidak terlambat satu candle.
//
//  LABEL SINYAL (baru): di setiap panah tampil harga close candle sinyal dan jam candle itu
//  (dd/MM HH:mm). Input:
//    ShowSignalInfo  (true)  : tampilkan / sembunyikan label
//    SigPriceDigits  (2)     : jumlah desimal harga
//    SigTimeOffset   (kosong): jam dalam zona waktu browser. Isi mis. 8 untuk WITA (UTC+8)
// ═══════════════════════════════════════════════════════════════════════════
const hid = () => ({ color: 'rgba(0,0,0,0)' });

return {
  figures: [
    { key: 'buy',    title: 'Buy OB: ',   type: 'line' },
    { key: 'sell',   title: 'Sell OB: ',  type: 'line' },
    { key: 'srBuy',  title: 'Buy S&R: ',  type: 'line' },
    { key: 'srSell', title: 'Sell S&R: ', type: 'line' },
    // --- khusus alert ---
    { key: 'alTest',   title: 'Alert Test: ',     type: 'line', styles: hid },
    { key: 'alBase',   title: 'Alert Base: ',     type: 'line', styles: hid },
    { key: 'alOBBuy',  title: 'Alert Buy OB: ',   type: 'line', styles: hid },
    { key: 'alOBSell', title: 'Alert Sell OB: ',  type: 'line', styles: hid },
    { key: 'alSRBuy',  title: 'Alert Buy S&R: ',  type: 'line', styles: hid },
    { key: 'alSRSell', title: 'Alert Sell S&R: ', type: 'line', styles: hid }
  ],

  calc: (dataList, indicator) => {
    const inp = indicator?.extendData?.inputs || {};
    const num  = (k, d) => (inp[k] != null && !isNaN(Number(inp[k]))) ? Number(inp[k]) : d;
    const bool = (k, d) => (inp[k] == null) ? d : !!inp[k];

    // --- OB ---
    const S        = Math.max(1, Math.floor(num('SwingStrength', 5)));
    const lookback = Math.floor(num('Lookback', 1500));
    const maxZones = Math.floor(num('MaxZones', 30));
    const maxBreaks = Math.max(1, Math.floor(num('MaxBreaks', 3)));
    const sigBroken = bool('SigFromBroken', true);
    const freshOnly = bool('OB_FreshOnly', true);
    const minDepth = Math.min(100, Math.max(0, num('OB_MinDepth', 40))) / 100;
    const sellHTF  = bool('OB_SellFilterHTF', true);
    const atrP     = Math.floor(num('ATR_Period', 14));
    const impMult  = num('ImpulseMultiplier', 1.0);
    const swingZones = bool('SwingZones', false);
    const onlyClosed = bool('OnlyClosedBars', true);
    const useHTF   = bool('UseHTFBiasFilter', true);
    const fastP    = Math.floor(num('HTF_FastMA', 50));
    const slowP    = Math.floor(num('HTF_SlowMA', 200));
    const htfTf    = inp.HTF_Timeframe || '240';

    // --- S&R (sama dengan MT5) ---
    const srOn    = bool('SR_Enable', true);
    const SRL     = Math.max(1, Math.floor(num('SR_Lookback', 15)));
    const srMax   = Math.max(1, Math.floor(num('SR_MaxZones', 3)));
    const srPips  = num('SR_ZonePips', 12);
    const pipSize = num('SR_PipSize', 0.01);
    const useATRZone = bool('SR_UseATRZone', false);
    const srATR   = num('SR_ZoneATR', 0.5);
    const srLive  = bool('SR_LiveBar', false);
    const usePin  = bool('UsePinBar', true);
    const useEng  = bool('UseEngulfing', true);

    const n = dataList.length;
    const rows = new Array(n);
    // seri alert: selalu bernilai. di ATAS alBase = ada sinyal, di BAWAH alBase = tidak ada
    const AL = 1e-4;
    const alUp = (c) => c * (1 + AL);
    const alDn = (c) => c * (1 - AL);
    for (let i = 0; i < n; i++) {
      const cl = dataList[i].close, dn = alDn(cl);
      rows[i] = { buy: null, sell: null, srBuy: null, srSell: null,
                  alBase: cl,
                  alTest: Math.floor(dataList[i].timestamp / 60000) % 2 ? alUp(cl) : dn,   // tes: naik-turun tiap menit
                  alOBBuy: dn, alOBSell: dn, alSRBuy: dn, alSRSell: dn };
    }
    if (indicator) indicator._ob = { zones: [], sigs: [], bias: 0, n, srRes: [], srSup: [], srSize: 0 };
    if (n < Math.max(S, SRL) * 2 + 5) return rows;

    const O = new Array(n), H = new Array(n), L = new Array(n), C = new Array(n);
    for (let i = 0; i < n; i++) {
      const k = dataList[i];
      O[i] = k.open; H[i] = k.high; L[i] = k.low; C[i] = k.close;
    }

    // ---- ATR (Wilder) ----
    const atr = new Array(n).fill(null);
    let sumTR = 0;
    for (let i = 0; i < n; i++) {
      const tr = i === 0 ? H[i] - L[i]
        : Math.max(H[i] - L[i], Math.abs(H[i] - C[i - 1]), Math.abs(L[i] - C[i - 1]));
      if (i < atrP) {
        sumTR += tr;
        if (i === atrP - 1) atr[i] = sumTR / atrP;
      } else {
        atr[i] = (atr[i - 1] * (atrP - 1) + tr) / atrP;
      }
    }

    // ---- Bias HTF (EMA fast vs slow, dari bar HTF yang sudah selesai) ----
    const tfMs = (tf) => {
      const m = /^(\d*)([SDWM]?)$/i.exec(String(tf).trim());
      if (!m) return 240 * 60000;
      const k = parseInt(m[1] || '1', 10), u = (m[2] || '').toUpperCase();
      if (u === '')  return k * 60000;
      if (u === 'S') return k * 1000;
      if (u === 'D') return k * 86400000;
      if (u === 'W') return k * 7 * 86400000;
      return k * 30 * 86400000;
    };
    const htfMs = tfMs(htfTf);
    const isWeek = /W/i.test(String(htfTf));
    const bucketOf = (ts) => Math.floor((ts - (isWeek ? 4 * 86400000 : 0)) / htfMs);

    const bias = new Array(n).fill(0);
    if (useHTF) {
      const aF = 2 / (fastP + 1), aS = 2 / (slowP + 1);
      let curB = null, curClose = 0, fast = null, slow = null;
      for (let i = 0; i < n; i++) {
        const b = bucketOf(dataList[i].timestamp);
        if (curB !== null && b !== curB) {
          fast = fast === null ? curClose : curClose * aF + fast * (1 - aF);
          slow = slow === null ? curClose : curClose * aS + slow * (1 - aS);
        }
        curB = b; curClose = C[i];
        bias[i] = (fast === null) ? 0 : (fast > slow ? 1 : (fast < slow ? -1 : 0));
      }
    }

    // ---- Swing helpers ----
    const isSH = (c, s) => {
      if (c - s < 0 || c + s >= n) return false;
      for (let k = 1; k <= s; k++) if (H[c - k] > H[c] || H[c + k] > H[c]) return false;
      return true;
    };
    const isSL = (c, s) => {
      if (c - s < 0 || c + s >= n) return false;
      for (let k = 1; k <= s; k++) if (L[c - k] < L[c] || L[c + k] < L[c]) return false;
      return true;
    };

    const zones = [];
    const sigs = [];
    // catatan sinyal: t = timestamp candle sinyal, cl = harga close candle sinyal (untuk label)
    const pushSig = (i, price, buy, sr, confirmedIndex = i) =>
      sigs.push({ i, price, buy, sr, t: dataList[i].timestamp, cl: C[i], confirmedTime: dataList[confirmedIndex]?.timestamp ?? dataList[i].timestamp });
    const deadKeys = new Set();   // zona yang sudah dihapus (supaya tidak dibuat ulang)
    const keyOf = (s, demand) => s + (demand ? 'D' : 'S');
    const exists = (s, demand) => deadKeys.has(keyOf(s, demand)) || zones.some(z => z.s === s && z.demand === demand);
    const addZone = (z) => {
      zones.push(z);
      if (zones.length > maxZones) zones.shift();
    };
    const newZone = (s, top, bottom, demand) =>
      ({ s, top, bottom, demand, mit: -1, sig: false, breaks: 0, beyond: false, armed: false, used: false });
    // candle i seluruhnya di luar zona = harga sudah meninggalkan zona
    const away = (z, i) => z.demand ? L[i] > z.top : H[i] < z.bottom;
    // harga masuk lebih dari minDepth tinggi zona (demand dari atas, supply dari bawah)
    const deep = (z, i) => z.demand
      ? L[i] < z.top - (z.top - z.bottom) * minDepth && H[i] >= z.bottom
      : H[i] > z.bottom + (z.top - z.bottom) * minDepth && L[i] <= z.top;

    // =====================================================
    //  BAGIAN OB (Supply/Demand Order Block)
    // =====================================================
    const last = onlyClosed ? n - 2 : n - 1;
    const start = Math.max(S * 2, n - lookback);
    let lsh = -1, lshI = -1, lsl = -1, lslI = -1;

    for (let i = start; i <= last; i++) {
      // 1) zona yang sudah ada: hitung tembusan, lalu cek sentuhan untuk sinyal
      for (let zi = zones.length - 1; zi >= 0; zi--) {
        const z = zones[zi];
        const beyond = z.demand ? (C[i] < z.bottom) : (C[i] > z.top);

        if (beyond) {
          if (!z.beyond) {                 // tembusan baru
            z.beyond = true;
            z.breaks++;
            if (z.mit < 0) z.mit = i;      // penanda tembus pertama (zona jadi abu-abu)
            if (z.breaks >= maxBreaks) {   // sudah ditembus N kali -> hapus
              deadKeys.add(keyOf(z.s, z.demand));
              zones.splice(zi, 1);
            }
          }
          continue;                        // bar close di luar zona: tidak ada sinyal
        }
        z.beyond = false;

        if (freshOnly) {
          if (!z.armed) { if (away(z, i)) z.armed = true; continue; }
          if (z.used || z.mit >= 0) continue;              // sudah disentuh / pernah ditembus
          if (!deep(z, i)) continue;
          z.used = true;                                   // sentuhan dalam pertama, lolos filter atau tidak
        }

        if (z.sig || atr[i] === null) continue;
        if (z.breaks > 0 && !sigBroken) continue;
        const touched = deep(z, i);
        if (!touched) continue;

        if (z.demand && (!useHTF || bias[i] >= 0)) {
          const p = L[i] - atr[i] * 0.3;
          rows[i].buy = p; rows[i].alOBBuy = alUp(C[i]); pushSig(i, p, true, false); z.sig = true;
        } else if (!z.demand && (!useHTF || !sellHTF || bias[i] <= 0)) {
          const p = H[i] + atr[i] * 0.3;
          rows[i].sell = p; rows[i].alOBSell = alUp(C[i]); pushSig(i, p, false, false); z.sig = true;
        }
      }

      // 2) update swing OB (terkonfirmasi setelah S bar)
      const c = i - S;
      if (isSH(c, S)) {
        lsh = H[c]; lshI = c;
        if (swingZones && !exists(c, false)) {
          addZone(newZone(c, H[c], Math.min(O[c], C[c]), false));
        }
      }
      if (isSL(c, S)) {
        lsl = L[c]; lslI = c;
        if (swingZones && !exists(c, true)) {
          addZone(newZone(c, Math.max(O[c], C[c]), L[c], true));
        }
      }
      if (atr[i] === null) continue;

      // 3) Bullish BOS -> Demand OB
      if (lshI >= 0 && C[i] > lsh && C[i] > O[i] && (C[i] - O[i]) > atr[i] * impMult) {
        let ob = -1;
        for (let j = i - 1; j >= Math.max(lshI, i - 10); j--) {
          if (C[j] < O[j]) { ob = j; break; }
        }
        if (ob >= 0 && !exists(ob, true)) {
          const z = newZone(ob, H[ob], L[ob], true);
          z.armed = away(z, i);
          addZone(z);
        }
        lshI = -1;
      }

      // 4) Bearish BOS -> Supply OB
      if (lslI >= 0 && C[i] < lsl && O[i] > C[i] && (O[i] - C[i]) > atr[i] * impMult) {
        let ob = -1;
        for (let j = i - 1; j >= Math.max(lslI, i - 10); j--) {
          if (C[j] > O[j]) { ob = j; break; }
        }
        if (ob >= 0 && !exists(ob, false)) {
          const z = newZone(ob, H[ob], L[ob], false);
          z.armed = away(z, i);
          addZone(z);
        }
        lslI = -1;
      }
    }

    // ---- khusus alert: candle terakhir yang dilewati tampilan (OnlyClosedBars = true) ----
    // Dihitung tanpa mengubah zona, hitungan tembusan, maupun panah; hanya mengisi seri alert.
    if (last < n - 1) {
      const i = n - 1;
      if (atr[i] !== null) {
        for (const z of zones) {
          const beyond = z.demand ? (C[i] < z.bottom) : (C[i] > z.top);
          if (beyond || z.sig) continue;
          if (freshOnly && (!z.armed || z.used || z.mit >= 0)) continue;
          if (z.breaks > 0 && !sigBroken) continue;
          if (!deep(z, i)) continue;
          if (z.demand && (!useHTF || bias[i] >= 0)) rows[i].alOBBuy = alUp(C[i]);
          else if (!z.demand && (!useHTF || !sellHTF || bias[i] <= 0)) rows[i].alOBSell = alUp(C[i]);
        }
      }
    }

    // =====================================================
    //  BAGIAN S&R (disamakan dengan SupportResistance_Fixed.mq5)
    // =====================================================
    const srRes = [], srSup = [];
    let zoneSize = 0;

    if (srOn) {
      let lastAtr = null;
      for (let k = n - 1; k >= 0; k--) { if (atr[k] !== null) { lastAtr = atr[k]; break; } }
      zoneSize = (useATRZone && lastAtr !== null) ? lastAtr * srATR : srPips * pipSize;

      let rc = 0, sc = 0;
      for (let i = n - SRL - 1; i > SRL; i--) {
        let isRes = true, isSup = true;
        for (let j = i - SRL; j <= i + SRL; j++) {
          if (j < 0 || j >= n) continue;
          if (H[j] > H[i]) isRes = false;
          if (L[j] < L[i]) isSup = false;
          if (!isRes && !isSup) break;
        }
        if (isRes && rc < srMax) { srRes.push({ p: H[i], s: i }); rc++; }
        if (isSup && sc < srMax) { srSup.push({ p: L[i], s: i }); sc++; }
        if (rc >= srMax && sc >= srMax) break;
      }

      // ---- sinyal di pucuk / bottom, setelah harga terbukti berbalik ----
      const maxWait  = Math.max(1, Math.floor(num('SR_MaxWait', 5)));
      const reversal = Math.max(0, num('SR_Reversal', 2));
      const srLast   = srLive ? n - 1 : n - 2;      // candle terakhir yang boleh jadi konfirmasi
      const left     = Math.max(2, Math.floor(num('SR_PivotLeft', 60)));
      const needPat  = bool('SR_NeedPattern', true);
      const srStart  = Math.max(left, atrP, n - lookback);
      // lebih ekstrem dari semua candle di kirinya
      const isExtreme = (p, top) => {
        for (let j = p - left; j < p; j++) {
          if (top ? H[j] >= H[p] : L[j] <= L[p]) return false;
        }
        return true;
      };
      // true bila candle k adalah yang PERTAMA membuktikan pembalikan dari p
      const turnedAt = (p, k, top) => {
        for (let j = p + 1; j <= k; j++) {
          if (top ? H[j] > H[p] : L[j] < L[p]) return false;       // pucuk/bottom ditembus
          const move = top ? H[p] - C[j] : C[j] - L[p];
          if (move >= reversal * atr[p]) return j === k;
        }
        return false;
      };
      // pin bar / engulfing berlawanan arah di candle i
      const pattern = (i, top) => {
        const range = H[i] - L[i];
        if (range === 0) return false;
        const body = Math.abs(C[i] - O[i]);
        const tail = top ? H[i] - Math.max(O[i], C[i]) : Math.min(O[i], C[i]) - L[i];
        if (usePin && tail >= range * 0.7 && body <= range * 0.3) return true;
        if (!useEng || body <= Math.abs(C[i - 1] - O[i - 1])) return false;
        return top ? (C[i] < O[i] && C[i - 1] > O[i - 1] && C[i] <= O[i - 1])
                   : (C[i] > O[i] && C[i - 1] < O[i - 1] && C[i] >= O[i - 1]);
      };
      const hasPattern = (p, top) => !needPat || pattern(p, top) || pattern(p + 1, top);
      for (let k = srStart + 1; k < n; k++) {
        for (let p = Math.max(srStart, k - maxWait); p < k; p++) {
          for (const top of [false, true]) {
            if (!isExtreme(p, top) || !turnedAt(p, k, top) || !hasPattern(p, top)) continue;
            if (top) rows[k].alSRSell = alUp(C[k]);
            else     rows[k].alSRBuy  = alUp(C[k]);
            if (k > srLast) continue;
            const y = top ? H[p] + zoneSize * 0.5 : L[p] - zoneSize * 0.5;
            if (top) rows[p].srSell = y;
            else     rows[p].srBuy  = y;
            pushSig(p, y, !top, true, k);
          }
        }
      }
    }

    const gaps = [];
    for (let i = Math.max(1, n - 200); i < n; i++) gaps.push(dataList[i].timestamp - dataList[i - 1].timestamp);
    gaps.sort((a, b) => a - b);
    const chartMs = gaps[gaps.length >> 1] || 60000;
    const contextZones = calcContextZones(dataList, inp, chartMs);
    if (indicator) indicator._ob = { zones, sigs, bias: bias[n - 1], n, srRes, srSup, srSize: zoneSize, contextZones };
    return rows;
  },

  draw: (params) => {
    const { ctx, xAxis, yAxis, indicator, chart } = params;
    const ob = indicator && indicator._ob;
    if (!ob || !ctx || !xAxis || !yAxis) return true;

    let vr = params.visibleRange;
    if (!vr && chart && typeof chart.getVisibleRange === 'function') vr = chart.getVisibleRange();
    const from = (vr && vr.from != null) ? vr.from : 0;
    const to   = (vr && vr.to   != null) ? vr.to   : ob.n;

    let barSpace = params.barSpace;
    if (!barSpace && chart && typeof chart.getBarSpace === 'function') barSpace = chart.getBarSpace();

    const inp = indicator?.extendData?.inputs || {};
    const demandC = inp.DemandColor    || '#00FFFF';
    const supplyC = inp.SupplyColor    || '#FFB6C1';
    const mitC    = inp.MitigatedColor || '#808080';
    const buyC    = inp.BuyColor       || '#00FF00';
    const sellC   = inp.SellColor      || '#FF0000';
    const srResC  = inp.SRResColor     || '#CD5C5C';
    const srSupC  = inp.SRSupColor     || '#1E90FF';
    const srBuyC  = inp.SRBuyColor     || '#ADFF2F';
    const srSellC = inp.SRSellColor    || '#FF8C00';
    const showPanel = inp.ShowInfoPanel == null ? true : !!inp.ShowInfoPanel;
    const extendMit = inp.ExtendMitigated == null ? true : !!inp.ExtendMitigated;
    const srShow    = inp.SR_ShowZones == null ? false : !!inp.SR_ShowZones;
    const srOn      = inp.SR_Enable == null ? true : !!inp.SR_Enable;
    const contextShow = inp.ShowContextZones == null ? true : !!inp.ShowContextZones;
    const showOBBuy  = inp.ShowOBBuy  == null ? true  : !!inp.ShowOBBuy;
    const showOBSell = inp.ShowOBSell == null ? false : !!inp.ShowOBSell;
    const half = barSpace?.halfBar || 3;

    // --- label sinyal (harga + jam) ---
    const showInfo = inp.ShowSignalInfo == null ? true : !!inp.ShowSignalInfo;
    const digits = (inp.SigPriceDigits != null && !isNaN(Number(inp.SigPriceDigits)))
      ? Math.max(0, Math.floor(Number(inp.SigPriceDigits))) : 2;
    const tzOff = (inp.SigTimeOffset != null && inp.SigTimeOffset !== '' && !isNaN(Number(inp.SigTimeOffset)))
      ? Number(inp.SigTimeOffset) : null;           // null = zona waktu browser
    const p2 = (v) => (v < 10 ? '0' : '') + v;
    const fmtTime = (ts) => {
      let dd, mo, hh, mi;
      if (tzOff === null) {
        const d = new Date(ts);
        dd = d.getDate(); mo = d.getMonth() + 1; hh = d.getHours(); mi = d.getMinutes();
      } else {
        const u = new Date(ts + tzOff * 3600000);
        dd = u.getUTCDate(); mo = u.getUTCMonth() + 1; hh = u.getUTCHours(); mi = u.getUTCMinutes();
      }
      return p2(dd) + '/' + p2(mo) + ' ' + p2(hh) + ':' + p2(mi);
    };

    ctx.save();

    // Zona konteks H1/M15, OB/FVG, high/low kemarin, level bulat/manual.
    if (contextShow && ob.contextZones) {
      const cz = ob.contextZones;
      const contextRes = inp.ContextResColor || '#CD5C5C';
      const contextSup = inp.ContextSupColor || '#1E90FF';
      const contextPoi = inp.ContextPoiColor || '#D8B878';
      const drawBox = (z, color, label, dashed = false) => {
        const x1 = xAxis.convertToPixel(z.idx) - half;
        const x2 = xAxis.convertToPixel(ob.n - 1 + 100) + half;
        const y1 = yAxis.convertToPixel(z.top), y2 = yAxis.convertToPixel(z.bot);
        const top = Math.min(y1, y2), height = Math.max(2, Math.abs(y2 - y1));
        ctx.save(); ctx.globalAlpha = 0.16; ctx.fillStyle = color; ctx.fillRect(x1, top, x2 - x1, height);
        ctx.globalAlpha = 0.9; ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash(dashed ? [4, 3] : []);
        ctx.strokeRect(x1, top, x2 - x1, height); ctx.restore();
        ctx.font = 'bold 9px Arial'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
        ctx.fillStyle = color; ctx.fillText(label, Math.max(2, x1 + 2), top + height - 1);
      };
      for (const z of cz.zones) drawBox(z, z.s > 0 ? contextRes : contextSup, (z.s > 0 ? 'RES ' : 'SUP ') + z.tf);
      for (const z of cz.poi) drawBox(z, z.s > 0 ? contextRes : contextSup, z.kind + ' ' + z.tf + ' ' + z.score + '/5', z.kind === 'FVG');
      const line = (price, label, color, dash = [4, 3]) => {
        const y = yAxis.convertToPixel(price);
        if (!Number.isFinite(y)) return;
        ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash(dash);
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(xAxis.convertToPixel(ob.n - 1 + 100), y); ctx.stroke(); ctx.restore();
        ctx.font = 'bold 9px Arial'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
        ctx.fillStyle = color; ctx.fillText(label, 4, y - 2);
      };
      if (cz.previousDay) {
        line(cz.previousDay.h, 'HIGH KEMARIN', contextRes);
        line(cz.previousDay.l, 'LOW KEMARIN', contextSup);
      }
      for (const lv of cz.levels) line(lv.price, lv.label, contextPoi, lv.label.startsWith('MANUAL') ? [] : [2, 4]);
    }

    // zona S&R (opsional)
    if (srOn && srShow) {
      ctx.font = 'bold 9px Arial';
      const drawSR = (lv, isRes) => {
        const endIdx = ob.n - 1 + 100;
        if (lv.s > to || endIdx < from) return;
        const col = isRes ? srResC : srSupC;
        const x1 = xAxis.convertToPixel(lv.s) - half;
        const x2 = xAxis.convertToPixel(endIdx) + half;
        const yA = yAxis.convertToPixel(isRes ? lv.p + ob.srSize : lv.p);
        const yB = yAxis.convertToPixel(isRes ? lv.p : lv.p - ob.srSize);
        const h  = Math.max(3, yB - yA);
        ctx.globalAlpha = 0.35; ctx.fillStyle = col;
        ctx.fillRect(x1, yA, x2 - x1, h);
        ctx.globalAlpha = 0.95; ctx.strokeStyle = col; ctx.lineWidth = 1;
        ctx.strokeRect(x1, yA, x2 - x1, h);
        ctx.fillStyle = col; ctx.textAlign = 'right';
        if (isRes) { ctx.textBaseline = 'bottom'; ctx.fillText('RESISTANCE', xAxis.convertToPixel(ob.n - 1) + 80, yA - 2); }
        else       { ctx.textBaseline = 'top';    ctx.fillText('SUPPORT',    xAxis.convertToPixel(ob.n - 1) + 80, yA + h + 2); }
      };
      for (const lv of ob.srRes) drawSR(lv, true);
      for (const lv of ob.srSup) drawSR(lv, false);
    }

    // zona OB (zona yang sudah N kali tembus sudah dihapus di calc)
    ctx.font = 'bold 10px Arial';
    for (const z of ob.zones) {
      const endIdx = (z.mit >= 0 && !extendMit) ? z.mit : ob.n - 1 + 20;
      if (z.s > to || endIdx < from) continue;
      const col = z.mit >= 0 ? mitC : (z.demand ? demandC : supplyC);
      const x1 = xAxis.convertToPixel(z.s) - half;
      const x2 = xAxis.convertToPixel(endIdx) + half;
      const yT = yAxis.convertToPixel(z.top);
      const yB = yAxis.convertToPixel(z.bottom);
      ctx.globalAlpha = 0.22; ctx.fillStyle = col;
      ctx.fillRect(x1, yT, x2 - x1, yB - yT);
      ctx.globalAlpha = 0.9;  ctx.strokeStyle = col; ctx.lineWidth = 1;
      ctx.strokeRect(x1, yT, x2 - x1, yB - yT);
      ctx.fillStyle = col; ctx.textAlign = 'left';
      if (z.demand) { ctx.textBaseline = 'bottom'; ctx.fillText('DEMAND / BULLISH OB', x1 + 2, yT - 2); }
      else          { ctx.textBaseline = 'top';    ctx.fillText('SUPPLY / BEARISH OB', x1 + 2, yB + 2); }
    }

    // panah sinyal (OB: segitiga polos, S&R: segitiga bergaris putih + label "SR")
    ctx.globalAlpha = 1;
    const s = Math.max(5, (barSpace?.gapBar || 6));
    for (const g of ob.sigs) {
      if (!g.sr && g.buy  && !showOBBuy)  continue;
      if (!g.sr && !g.buy && !showOBSell) continue;
      if (g.i < from - 1 || g.i > to + 1) continue;
      const x = xAxis.convertToPixel(g.i);
      const gap = g.sr ? 4 : 0;
      const y = yAxis.convertToPixel(g.price) + (g.buy ? gap : -gap);
      const sz = g.sr ? s * 1.2 : s;
      ctx.fillStyle = g.sr ? (g.buy ? srBuyC : srSellC) : (g.buy ? buyC : sellC);
      ctx.beginPath();
      if (g.buy) { ctx.moveTo(x, y); ctx.lineTo(x - sz, y + sz * 1.6); ctx.lineTo(x + sz, y + sz * 1.6); }
      else       { ctx.moveTo(x, y); ctx.lineTo(x - sz, y - sz * 1.6); ctx.lineTo(x + sz, y - sz * 1.6); }
      ctx.closePath(); ctx.fill();
      if (g.sr) {
        ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 1; ctx.stroke();
        ctx.font = 'bold 9px Arial'; ctx.textAlign = 'center';
        ctx.fillStyle = '#FFFFFF';
        if (g.buy) { ctx.textBaseline = 'top';    ctx.fillText('SR', x, y + sz * 1.6 + 2); }
        else       { ctx.textBaseline = 'bottom'; ctx.fillText('SR', x, y - sz * 1.6 - 2); }
      }

      // label harga (close candle sinyal) + jam candle sinyal, di luar segitiga (dan label "SR")
      if (showInfo && g.t != null) {
        const edge = y + (g.buy ? 1 : -1) * (sz * 1.6 + (g.sr ? 13 : 3));
        const priceTxt = g.cl.toFixed(digits);
        const timeTxt  = fmtTime(g.t);
        ctx.font = 'bold 10px Arial'; ctx.textAlign = 'center';
        ctx.lineWidth = 3; ctx.lineJoin = 'round';
        ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.fillStyle = '#F0F0F0';
        if (g.buy) {
          ctx.textBaseline = 'top';
          ctx.strokeText(priceTxt, x, edge);      ctx.fillText(priceTxt, x, edge);
          ctx.strokeText(timeTxt,  x, edge + 11); ctx.fillText(timeTxt,  x, edge + 11);
        } else {
          ctx.textBaseline = 'bottom';
          ctx.strokeText(timeTxt,  x, edge);      ctx.fillText(timeTxt,  x, edge);
          ctx.strokeText(priceTxt, x, edge - 11); ctx.fillText(priceTxt, x, edge - 11);
        }
      }
    }

    // panel info
    if (showPanel) {
      const b = ob.bias;
      const broken = ob.zones.filter(z => z.mit >= 0).length;
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.font = 'bold 12px Arial';
      ctx.fillStyle = b === 1 ? '#00FF00' : (b === -1 ? '#FF3333' : '#FFFF00');
      ctx.fillText('HTF Bias: ' + (b === 1 ? 'BULLISH' : (b === -1 ? 'BEARISH' : 'NEUTRAL')), 10, 58);
      ctx.font = '11px Arial'; ctx.fillStyle = '#C0C0C0';
      ctx.fillText('Zona OB: ' + ob.zones.length + ' (pernah tembus: ' + broken + ')', 10, 76);
      if (srOn) ctx.fillText('S&R: R ' + ob.srRes.length + ' / S ' + ob.srSup.length, 10, 92);
    }

    ctx.restore();
    return true;
  }
};
};
export default createMyIndicator();
