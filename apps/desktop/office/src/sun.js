// Real sun, offline: place estimated from the time zone, sunrise/sunset and sky colour computed locally.
import { useOffice } from './store.js';

// ---------- Quyosh holati (SunCalc algoritmi asosida) ----------
const rad = Math.PI / 180;
const dayMs = 86400000;
const J1970 = 2440588;
const J2000 = 2451545;
const e = rad * 23.4397;
const toDays = (d) => d.valueOf() / dayMs - 0.5 + J1970 - J2000;

export function sunPosition(date, lat, lng) {
  const lw = rad * -lng;
  const phi = rad * lat;
  const d = toDays(date);
  const M = rad * (357.5291 + 0.98560028 * d);
  const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + rad * 102.9372 + Math.PI;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const H = rad * (280.16 + 360.9856235 * d) - lw - ra;
  return {
    altitude: Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H)) / rad,
    azimuth: Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)) / rad, // janubdan g'arbga
  };
}

// API ishlamasa: quyosh chiqishi/botishini o'zimiz topamiz (daqiqama-daqiqa)
function localTimes(date, lat, lng) {
  const start = new Date(date); start.setHours(0, 0, 0, 0);
  let rise = null, set = null, prev = sunPosition(start, lat, lng).altitude;
  for (let m = 2; m <= 1440; m += 2) {
    const t = new Date(start.getTime() + m * 60000);
    const a = sunPosition(t, lat, lng).altitude;
    if (prev < -0.833 && a >= -0.833 && !rise) rise = t;
    if (prev >= -0.833 && a < -0.833) set = t;
    prev = a;
  }
  return { sunrise: rise, sunset: set, source: 'hisob' };
}

// ---------- Ranglar ----------
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const toHex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => toHex(hex(a).map((v, i) => v + (hex(b)[i] - v) * t));
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// [balandlik°, osmon tepasi, ufq]
const SKY = [
  [-18, '#04060d', '#0a0f1e'],
  [-10, '#0a1230', '#1a2550'],
  [-5, '#1c2858', '#7a4f78'],
  [-1, '#34508e', '#e8835a'],
  [3, '#4a76bd', '#f6a765'],
  [8, '#5c95da', '#ffd4a3'],
  [18, '#4e98e8', '#cfe7ff'],
  [45, '#3a87e6', '#e2f1ff'],
];

function skyAt(alt) {
  if (alt <= SKY[0][0]) return { top: SKY[0][1], horizon: SKY[0][2] };
  for (let i = 1; i < SKY.length; i++) {
    if (alt <= SKY[i][0]) {
      const [a0, t0, h0] = SKY[i - 1];
      const [a1, t1, h1] = SKY[i];
      const t = (alt - a0) / (a1 - a0);
      return { top: mix(t0, t1, t), horizon: mix(h0, h1, t) };
    }
  }
  const last = SKY[SKY.length - 1];
  return { top: last[1], horizon: last[2] };
}

export function computeSky(alt, az) {
  const { top, horizon } = skyAt(alt);
  const dayK = smooth(-4, 12, alt); // 0 tun, 1 to'liq kun
  const lamps = 1 - smooth(-6, 3, alt);
  const lightAlt = Math.max(alt, 6) * rad;
  const azr = az * rad;
  const sunDir = [-Math.sin(azr) * Math.cos(lightAlt), Math.sin(lightAlt), Math.cos(azr) * Math.cos(lightAlt)];
  const sunColor = alt < 10 ? mix('#ff7a3d', '#ffd9ae', smooth(0, 10, alt)) : mix('#ffd9ae', '#fff6ea', smooth(10, 30, alt));
  return {
    alt, az, top, horizon, lamps, night: alt < -2,
    sunDir, sunColor, sunI: 2.7 * dayK,
    moonI: 0.35 * lamps,
    ambient: 0.12 + 0.3 * dayK,
    ambientColor: mix('#7f95d8', '#ffffff', dayK),
    hemiTop: mix('#2c3a66', top, dayK),
    hemiBottom: mix('#0b0d12', '#c7b9a4', dayK),
    hemiI: 0.2 + 0.6 * dayK,
    ground: mix('#1d2129', '#d9d2c6', dayK),
  };
}

// ---------- Joylashuv ----------
// Offline only: no GPS prompt, no IP geolocation, no web API. The place is estimated from the
// computer's time zone (good enough for the sky colour), and sunrise/sunset are computed locally.
const ZONES = {
  Europe: 48, America: 38, Asia: 32, Africa: 5, Australia: -30, Pacific: -15, Atlantic: 40, Indian: -10, Antarctica: -75,
};
function locate() {
  let zone = '';
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch {}
  const offsetMin = -new Date().getTimezoneOffset();
  const lng = Math.max(-180, Math.min(180, offsetMin / 4)); // 15° per hour of offset
  const lat = ZONES[zone.split('/')[0]] ?? 45;
  const city = zone.includes('/') ? zone.split('/').pop().replace(/_/g, ' ') : null;
  return { lat, lng, city, source: 'time zone' };
}

const fetchTimes = (lat, lng, date) => localTimes(date, lat, lng);

// ---------- Sikl ----------
let started = false;
export function startSun() {
  if (started) return;
  started = true;
  const S = useOffice.getState;
  let loc = null;
  let times = null;
  let timesDay = '';

  const tick = async () => {
    const { themeMode, timeOffsetH } = S();
    const now = new Date(Date.now() + timeOffsetH * 3600_000);
    let alt, az;
    if (themeMode === 'day') { alt = 42; az = 25; }
    else if (themeMode === 'night') { alt = -25; az = 160; }
    else if (loc) ({ altitude: alt, azimuth: az } = sunPosition(now, loc.lat, loc.lng));
    else { alt = 30; az = 20; }

    if (loc && timesDay !== now.toDateString()) {
      timesDay = now.toDateString();
      times = await fetchTimes(loc.lat, loc.lng, now);
    }
    useOffice.setState({
      sky: computeSky(alt, az),
      sunInfo: loc ? { city: loc.city, source: loc.source, sunrise: times?.sunrise, sunset: times?.sunset, timesSource: times?.source, now } : null,
    });
  };

  loc = locate();
  tick();
  setInterval(tick, 30_000);
  useOffice.subscribe((s, p) => { if (s.themeMode !== p.themeMode || s.timeOffsetH !== p.timeOffsetH) tick(); });
}
