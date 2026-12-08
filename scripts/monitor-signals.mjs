import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import myIndicator from '../indicators/my-indicator.mjs';

const API_KEY = process.env.TWELVE_DATA_API_KEY;
const SERVICE_ACCOUNT = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const DEVICE_TOKEN = process.env.FCM_DEVICE_TOKEN;
const TEST_PUSH = process.env.SIGNAL_TEST_PUSH === 'true';
const SYMBOLS = [...new Set((process.env.SIGNAL_SYMBOLS || 'XAU/USD')
  .split(',').map(symbol => symbol.trim()).filter(Boolean))];
const INTERVALS = [...new Set((process.env.SIGNAL_INTERVALS || '5min,15min')
  .split(',').map(interval => interval.trim()).filter(Boolean))];
const STATE_DIR = process.env.SIGNAL_STATE_DIR || '.github/bedufx-signal-state';
const INTERVAL_SECONDS = { '1min': 60, '5min': 300, '15min': 900 };
const USER_INDICATOR_DEFINITIONS = JSON.parse(await readFile(new URL('../indicators/my-indicator-inputs.json', import.meta.url), 'utf8'));
const USER_INDICATOR_INPUTS = Object.fromEntries(USER_INDICATOR_DEFINITIONS.map(definition => [definition.id, definition.defval]));

function stateFileFor(symbol, interval, strategy) {
  const stateId = `${symbol}_${interval}_${strategy}`.replace(/[^A-Z0-9_-]/gi, '_').toUpperCase();
  return join(STATE_DIR, `${stateId}.txt`);
}

if ((!TEST_PUSH && !API_KEY) || !SERVICE_ACCOUNT || !DEVICE_TOKEN || !SYMBOLS.length
  || !INTERVALS.length || INTERVALS.some(interval => !INTERVAL_SECONDS[interval])) {
  throw new Error('Lengkapi secrets Firebase/FCM dan API Twelve Data untuk pemantauan sinyal.');
}

async function sendTestPush() {
  const credentials = JSON.parse(SERVICE_ACCOUNT);
  const app = getApps()[0] || initializeApp({ credential: cert(credentials), projectId: credentials.project_id });
  await getMessaging(app).send({
    token: DEVICE_TOKEN,
    notification: {
      title: 'BeduFX · Tes notifikasi',
      body: 'FCM berhasil mengirim notifikasi ke HP ini.',
    },
    data: { test: 'true' },
    android: { priority: 'high', notification: { channelId: 'default' } },
  });
  console.log('Notifikasi tes berhasil dikirim melalui FCM.');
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

async function fetchBars(symbol, interval) {
  const url = new URL('https://api.twelvedata.com/time_series');
  url.search = new URLSearchParams({ symbol, interval, outputsize: '1500', timezone: 'UTC', apikey: API_KEY });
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

function findMyIndicatorSignals(bars) {
  const data = bars.map(bar => ({ timestamp: bar.time * 1000, open: bar.open, high: bar.high, low: bar.low, close: bar.close }));
  if (data.length) data.push({ ...data.at(-1) });
  const result = { extendData: { inputs: USER_INDICATOR_INPUTS } };
  myIndicator.calc(data, result);
  return (result._ob?.sigs || []).map(signal => ({
    time: Math.floor(signal.confirmedTime / 1000),
    signalTime: Math.floor(signal.t / 1000),
    side: signal.buy ? 'BUY' : 'SELL',
    close: signal.cl,
    strategy: signal.sr ? 'My Indicator S&R' : 'My Indicator OB',
  })).sort((a, b) => a.time - b.time);
}

async function lastNotifiedTime(stateFile) {
  try {
    const value = await readFile(stateFile, 'utf8');
    return Number(value.trim()) || null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function saveNotifiedTime(time, stateFile) {
  await mkdir(STATE_DIR, { recursive: true });
  await writeFile(stateFile, `${time}\n`, 'utf8');
}

async function notifyIfFresh({ now, symbol, interval, intervalSeconds, latest, strategy }) {
  const stateFile = stateFileFor(symbol, interval, strategy);
  const eventTime = latest.time;
  const lastSent = await lastNotifiedTime(stateFile);
  if (lastSent && eventTime <= lastSent) {
    console.log(`Sinyal terakhir ${symbol} ${interval} ${strategy} ${eventTime} sudah pernah dikirim.`);
    return;
  }

  const signalAge = now - (eventTime + intervalSeconds);
  if (signalAge > 20 * 60) {
    await saveNotifiedTime(eventTime, stateFile);
    console.log(`Sinyal ${symbol} ${interval} ${strategy} ${eventTime} terlalu lama (${signalAge}s); dilewati.`);
    return;
  }

  const credentials = JSON.parse(SERVICE_ACCOUNT);
  const app = getApps()[0] || initializeApp({ credential: cert(credentials), projectId: credentials.project_id });
  const number = value => Number(value).toLocaleString('en-US', { maximumFractionDigits: 3 });
  const title = `BeduFX · ${latest.side} ${symbol}`;
  const category = latest.strategy ? `${latest.strategy} · ` : '';
  const levels = Number.isFinite(latest.stop) && Number.isFinite(latest.target)
    ? ` · SL ${number(latest.stop)} · TP ${number(latest.target)}` : '';
  const body = `${category}${interval} · Harga ${number(latest.close)}${levels}`;
  await getMessaging(app).send({
    token: DEVICE_TOKEN,
    notification: { title, body },
    data: { symbol, interval, side: latest.side, strategy, signalTime: String(latest.signalTime ?? eventTime) },
    android: { priority: 'high', notification: { channelId: 'default' } },
  });
  await saveNotifiedTime(eventTime, stateFile);
  console.log(`Push terkirim: ${title} — ${body}`);
}

async function main() {
  if (TEST_PUSH) {
    await sendTestPush();
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  for (const symbol of SYMBOLS) {
    for (const interval of INTERVALS) {
      const intervalSeconds = INTERVAL_SECONDS[interval];
      const bars = (await fetchBars(symbol, interval)).filter(bar => bar.time + intervalSeconds <= now);
      if (bars.length < 20) throw new Error(`Data candle selesai untuk ${symbol} ${interval} dari Twelve Data belum cukup.`);

      const signals = findSignals(bars, hourlyBars(bars));
      const latest = signals.at(-1);
      if (!latest) console.log(`Tidak ada sinyal baru untuk ${symbol} ${interval}.`);
      else await notifyIfFresh({ now, symbol, interval, intervalSeconds, latest, strategy: 'CRT_SMC' });

      const userSignals = findMyIndicatorSignals(bars);
      const latestUserSignal = userSignals.at(-1);
      if (!latestUserSignal) console.log(`Tidak ada sinyal baru untuk ${symbol} ${interval} My Indicator.`);
      else await notifyIfFresh({ now, symbol, interval, intervalSeconds, latest: latestUserSignal, strategy: 'MY_INDICATOR' });
    }
  }
}
main().catch(error => {
  console.error(error.message || error);
  process.exitCode = 1;
});
