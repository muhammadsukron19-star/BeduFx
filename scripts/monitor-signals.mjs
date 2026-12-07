import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

const API_KEY = process.env.TWELVE_DATA_API_KEY;
const SERVICE_ACCOUNT = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const DEVICE_TOKEN = process.env.FCM_DEVICE_TOKEN;
const REPOSITORY = process.env.GITHUB_REPOSITORY;
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const SYMBOL = process.env.SIGNAL_SYMBOL || 'XAU/USD';
const INTERVAL = process.env.SIGNAL_INTERVAL || '15min';
const INTERVAL_SECONDS = { '1min': 60, '5min': 300, '15min': 900 }[INTERVAL];
const STATE_VARIABLE = `BEDUFX_LAST_SIGNAL_${SYMBOL.replace(/[^A-Z0-9]/gi, '_')}_${INTERVAL}`.toUpperCase();
const VARIABLE_URL = `https://api.github.com/repos/${REPOSITORY}/actions/variables/${STATE_VARIABLE}`;

if (!API_KEY || !SERVICE_ACCOUNT || !DEVICE_TOKEN || !REPOSITORY || !GITHUB_TOKEN || !INTERVAL_SECONDS) {
  throw new Error('Lengkapi secrets TWELVE_DATA_API_KEY, FIREBASE_SERVICE_ACCOUNT_JSON, FCM_DEVICE_TOKEN dan interval 1m/5m/15m.');
}

function barsFrom(values) {
  return values.map(value => ({
    time: Math.floor(Date.parse(`${value.datetime}Z`) / 1000),
    open: Number(value.open),
    high: Number(value.high),
    low: Number(value.low),
    close: Number(value.close),
  })).filter(bar => Number.isFinite(bar.time) && Number.isFinite(bar.close)).sort((a, b) => a.time - b.time);
}

async function fetchBars() {
  const url = new URL('https://api.twelvedata.com/time_series');
  url.search = new URLSearchParams({ symbol: SYMBOL, interval: INTERVAL, outputsize: '500', timezone: 'UTC', apikey: API_KEY });
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const data = await response.json();
  if (!response.ok || data.status === 'error' || !data.values) throw new Error(data.message || `Twelve Data HTTP ${response.status}`);
  return barsFrom(data.values);
}

function hourlyBars(bars) {
  const grouped = new Map();
  for (const bar of bars) {
    const time = Math.floor(bar.time / 3600) * 3600;
    const current = grouped.get(time);
    if (current) {
      current.high = Math.max(current.high, bar.high);
      current.low = Math.min(current.low, bar.low);
      current.close = bar.close;
    } else grouped.set(time, { ...bar, time });
  }
  return [...grouped.values()];
}

function atrValues(bars, length = 14) {
  const trueRanges = bars.map((bar, index) => index
    ? Math.max(bar.high - bar.low, Math.abs(bar.high - bars[index - 1].close), Math.abs(bar.low - bars[index - 1].close))
    : bar.high - bar.low);
  const out = Array(bars.length).fill(null);
  if (bars.length < length) return out;
  let average = trueRanges.slice(0, length).reduce((sum, value) => sum + value, 0) / length;
  out[length - 1] = average;
  for (let index = length; index < trueRanges.length; index++) {
    average = (average * (length - 1) + trueRanges[index]) / length;
    out[index] = average;
  }
  return out;
}

function findSignals(bars, higherTimeframe) {
  const atr = atrValues(bars);
  const signals = [];
  let pendingBull = null;
  let pendingBear = null;
  for (let index = 0; index < bars.length; index++) {
    const bar = bars[index];
    let hourIndex = -1;
    for (let candidate = 0; candidate < higherTimeframe.length && higherTimeframe[candidate].time <= bar.time; candidate++) hourIndex = candidate;
    const range = hourIndex > 0 ? higherTimeframe[hourIndex - 1] : null;
    const start = Math.max(0, index - 5);
    const prior = bars.slice(start, index);
    const priorHigh = index >= 5 ? Math.max(...prior.map(item => item.high)) : NaN;
    const priorLow = index >= 5 ? Math.min(...prior.map(item => item.low)) : NaN;
    if (range && bar.low < range.low && bar.close > range.low) {
      pendingBull = { low: bar.low, target: range.high, atr: atr[index], mss: priorHigh, index };
      pendingBear = null;
    }
    if (range && bar.high > range.high && bar.close < range.high) {
      pendingBear = { high: bar.high, target: range.low, atr: atr[index], mss: priorLow, index };
      pendingBull = null;
    }
    if (pendingBull && index - pendingBull.index > 12) pendingBull = null;
    if (pendingBear && index - pendingBear.index > 12) pendingBear = null;
    const buy = !!pendingBull && Number.isFinite(pendingBull.mss) && bar.close > pendingBull.mss;
    const sell = !!pendingBear && Number.isFinite(pendingBear.mss) && bar.close < pendingBear.mss;
    if (buy && !sell) {
      signals.push({ time: bar.time, side: 'BUY', close: bar.close, stop: pendingBull.low - (pendingBull.atr || 0) * 0.1, target: pendingBull.target });
      pendingBull = null;
    }
    if (sell && !buy) {
      signals.push({ time: bar.time, side: 'SELL', close: bar.close, stop: pendingBear.high + (pendingBear.atr || 0) * 0.1, target: pendingBear.target });
      pendingBear = null;
    }
  }
  return signals;
}

async function githubRequest(url, options = {}) {
  return fetch(url, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });
}

async function lastNotifiedTime() {
  const response = await githubRequest(VARIABLE_URL);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Tidak bisa membaca state notifikasi GitHub: HTTP ${response.status}`);
  const variable = await response.json();
  return Number(variable.value) || null;
}

async function saveNotifiedTime(time) {
  const previous = await githubRequest(VARIABLE_URL);
  const payload = JSON.stringify({ value: String(time) });
  if (previous.status === 404) {
    const created = await githubRequest(`https://api.github.com/repos/${REPOSITORY}/actions/variables`, {
      method: 'POST', body: JSON.stringify({ name: STATE_VARIABLE, value: String(time) }),
    });
    if (!created.ok) throw new Error(`Tidak bisa menyimpan state notifikasi GitHub: HTTP ${created.status}`);
    return;
  }
  if (!previous.ok) throw new Error(`Tidak bisa membaca state notifikasi GitHub: HTTP ${previous.status}`);
  const updated = await githubRequest(VARIABLE_URL, { method: 'PATCH', body: payload });
  if (!updated.ok) throw new Error(`Tidak bisa memperbarui state notifikasi GitHub: HTTP ${updated.status}`);
}

async function main() {
  const now = Math.floor(Date.now() / 1000);
  const bars = (await fetchBars()).filter(bar => bar.time + INTERVAL_SECONDS <= now);
  if (bars.length < 20) throw new Error('Data candle selesai dari Twelve Data belum cukup.');
  const signals = findSignals(bars, hourlyBars(bars));
  const latest = signals.at(-1);
  if (!latest) {
    console.log(`Tidak ada sinyal baru untuk ${SYMBOL} ${INTERVAL}.`);
    return;
  }

  const lastSent = await lastNotifiedTime();
  if (lastSent && latest.time <= lastSent) {
    console.log(`Sinyal terakhir ${latest.time} sudah pernah dikirim.`);
    return;
  }

  const signalAge = now - (latest.time + INTERVAL_SECONDS);
  if (signalAge > 20 * 60) {
    await saveNotifiedTime(latest.time);
    console.log(`Sinyal ${latest.time} terlalu lama (${signalAge}s); dilewati.`);
    return;
  }

  const credentials = JSON.parse(SERVICE_ACCOUNT);
  const app = getApps()[0] || initializeApp({ credential: cert(credentials), projectId: credentials.project_id });
  const number = value => Number(value).toLocaleString('en-US', { maximumFractionDigits: 3 });
  const title = `BeduFX · ${latest.side} ${SYMBOL}`;
  const body = `${INTERVAL} · Harga ${number(latest.close)} · SL ${number(latest.stop)} · TP ${number(latest.target)}`;
  await getMessaging(app).send({
    token: DEVICE_TOKEN,
    notification: { title, body },
    data: { symbol: SYMBOL, interval: INTERVAL, side: latest.side, signalTime: String(latest.time) },
    android: { priority: 'high', notification: { channelId: 'default' } },
  });
  await saveNotifiedTime(latest.time);
  console.log(`Push terkirim: ${title} — ${body}`);
}

main().catch(error => {
  console.error(error.message || error);
  process.exitCode = 1;
});
