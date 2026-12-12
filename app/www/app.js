/* EmberChute app — controls any FreeFall-based grill (stock FreeFall or EmberChute firmware) (Masterbuilt Gravity 560 / 800 / 1150 / XT; FreeFall 0.1.5+) straight over its local HTTP API
   (home Wi-Fi, the grill's own hotspot, or Tailscale away from home). 2026-12-11.
   API: /api/status, /api/control, /api/config, /api/history (FreeFall 0.3.2 doc/api.md). All temps on the wire are °C. */
'use strict';
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
const NATIVE = !!(window.Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform());
const IOS = NATIVE && Capacitor.getPlatform && Capacitor.getPlatform() === 'ios';
const Grill = NATIVE ? Capacitor.Plugins.Grill : null;
const Http = NATIVE ? Capacitor.Plugins.CapacitorHttp : null;
const APP_VER = '@VER@';
const PROBE_COLORS = ['#4ea8ff', '#c08cff', '#3ecf8e', '#f5c542'];
const COOK_TYPES = ['Brisket', 'Brisket Burnt Ends', 'Beef Ribs', 'Beef Roast', 'Rib Roast', 'Pulled Pork (Pork Butt)',
  'Pork Shoulder (Picnic)', 'Spare Ribs', 'St. Louis Ribs', 'Baby Back Ribs', 'Pork Belly Burnt Ends', 'Whole Chicken',
  'Spatchcock Chicken', 'Chicken Leg Quarters', 'Pulled Chicken', 'Whole Turkey', 'Steaks / Reverse Sear', 'Other'];
// probe target presets, °F
const MEAT_PRESETS = [['Brisket', 203], ['Pork butt', 203], ['Ribs', 198], ['Beef ribs', 205], ['Chicken breast', 165],
  ['Chicken thigh', 180], ['Turkey', 165], ['Pork loin', 145], ['Steak · MR', 130], ['Steak · M', 140], ['Salmon', 135], ['Sausage', 160]];
const PIT_PRESETS_F = [180, 225, 250, 275, 300, 325, 350, 400, 450, 500, 600, 700];

/* ---------------- storage ---------------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem('sg.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { localStorage.setItem('sg.' + k, JSON.stringify(v)); },
  del(k) { localStorage.removeItem('sg.' + k); },
};
const DEFAULT_CFG = { host: 'freefall800.local', mac: null, units: 'auto',
  alerts: { probe: true, almost: true, pit: true, pitDev: 25, timer: true, lost: true } };
const cfg = Object.assign({}, DEFAULT_CFG, store.get('cfg', {}));
cfg.alerts = Object.assign({}, DEFAULT_CFG.alerts, cfg.alerts || {});
const saveCfg = () => store.set('cfg', cfg);

/* ---------------- units ---------------- */
let grillF = true;
const useF = () => (cfg.units === 'auto' ? grillF : cfg.units === 'f');
const toU = (c) => (c == null ? null : useF() ? c * 1.8 + 32 : c);
const fromU = (u) => (useF() ? (u - 32) / 1.8 : u);
const dU = (dc) => (useF() ? dc * 1.8 : dc);            // a °C difference in display units
const fmt = (c) => (c == null ? '--' : Math.round(toU(c)) + '°');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

/* ---------------- http ---------------- */
// Grill API password (EmberChute firmware). Kept apart from cfg so it never ends up in an export.
let grillPw = store.get('pw', '');
const AP_HOST = '192.168.4.1';   // the grill's backup hotspot (grill rescue)
let rescueOn = false;              // joined to it through Grill.joinHotspot
const setGrillPw = (pw) => { grillPw = pw || ''; if (grillPw) store.set('pw', grillPw); else store.del('pw'); };
let locked = false;            // the grill answered 401: it needs a password we don't have (or ours is wrong)
const isLockReply = (e) => e instanceof ApiError && e.code === 401;
function hdrs(body) { const h = body ? { 'Content-Type': 'application/json' } : {}; if (grillPw) h.Authorization = 'Bearer ' + grillPw; return h; }
function baseUrl(host) { host = (host || cfg.host || '').trim(); return /^https?:\/\//.test(host) ? host.replace(/\/+$/, '') : 'http://' + host; }
async function api(method, path, body, timeout = 4000, host) {
  const url = baseUrl(host) + path;
  if (NATIVE && rescueOn && host === AP_HOST) {   // grill rescue: on the hotspot's own sockets
    const r = await Grill.hotspotHttp({ url, method, headers: hdrs(body), body: body ? JSON.stringify(body) : undefined, timeout });
    if (r.status >= 400) throw new ApiError(r.status, r.data || '');
    try { return JSON.parse(r.data); } catch (e) { return r.data; }
  }
  if (Http) {
    const r = await Http.request({ url, method, headers: hdrs(body),
      data: body, connectTimeout: timeout, readTimeout: timeout + 4000, responseType: 'text' });
    let data = r.data;
    if (r.status >= 400) throw new ApiError(r.status, typeof data === 'string' ? data : JSON.stringify(data));
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { /* plain text, e.g. OK */ } }
    return data;
  }
  const ac = new AbortController(); const to = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(url, { method, signal: ac.signal, headers: hdrs(body),
      body: body ? JSON.stringify(body) : undefined });
    const txt = await r.text();
    if (!r.ok) throw new ApiError(r.status, txt);
    try { return JSON.parse(txt); } catch (e) { return txt; }
  } finally { clearTimeout(to); }
}
class ApiError extends Error { constructor(code, msg) { super(msg || 'HTTP ' + code); this.code = code; } }

/* ---------------- state ---------------- */
let st = null;                 // last /api/status
let lastOk = 0, fails = 0, connecting = true, scanning = false, lastScan = 0;
let busy = false;              // a control request is in flight (skip the poll that would flicker old values)
const S = { t: [], pit: [], set: [], fan: [], p: [[], [], [], []], ps: [[], [], [], []] };
let rangeS = store.get('range', 7200);
let chart, active = store.get('active', null);

function pushSample(t, s) {
  S.t.push(t); S.pit.push(s.current_temp_c); S.set.push(s.set_temp_c); S.fan.push(s.fan_speed_pct);
  for (let i = 0; i < 4; i++) { S.p[i].push(s.probe_temp_c ? s.probe_temp_c[i] : null); S.ps[i].push(s.probe_set_temp_c ? s.probe_set_temp_c[i] : null); }
  const cut = Date.now() - 13 * 3600e3;
  while (S.t.length && S.t[0] < cut) { S.t.shift(); S.pit.shift(); S.set.shift(); S.fan.shift(); for (let i = 0; i < 4; i++) { S.p[i].shift(); S.ps[i].shift(); } }
}
async function loadHistory() {
  try {
    const now = Date.now();
    const h = await api('GET', '/api/history', null, 10000);
    if (!Array.isArray(h)) return;
    for (const k of Object.keys(S)) { if (Array.isArray(S[k][0])) S[k].forEach((a) => (a.length = 0)); else S[k].length = 0; }
    for (let i = h.length - 1; i >= 0; i--) pushSample(now - h[i].age * 1000, h[i]);
    drawChart();
  } catch (e) { /* history is a nice-to-have */ }
}

/* ---------------- polling ---------------- */
let pollTimer = null, lastPush = 0;
async function poll() {
  clearTimeout(pollTimer);
  try {
    const s = await api('GET', '/api/status', null, 3500);
    if (!busy) { st = s; grillF = s.temp_unit_f !== false; }
    fails = 0; lastOk = Date.now(); connecting = false;
    if (locked) { locked = false; loadConfig().then(renderSettings); loadHistory(); }
    if (Date.now() - lastPush >= 15000) { pushSample(Date.now(), s); lastPush = Date.now(); drawChart(); }
    if (!NATIVE && active) browserRecord(s);
    render();
  } catch (e) {
    if (isLockReply(e)) {             // the grill is there, but locked
      const first = !locked; locked = true; connecting = false; fails = 0; render();
      if (first) askPassword(!!grillPw);
    } else {
      fails++;
      if (fails >= 3) { connecting = false; render(); maybeRediscover(); }
    }
  }
  pollTimer = setTimeout(poll, document.hidden ? 15000 : 2000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { poll(); if (Date.now() - lastPush > 60000) loadHistory(); } });

async function maybeRediscover() {
  if (!cfg.mac || scanning || Date.now() - lastScan < 120000) return;
  lastScan = Date.now();
  const found = await scanForGrill(cfg.mac, true);
  if (found && found !== cfg.host) { cfg.host = found; saveCfg(); toast('Found the grill at ' + found); syncWatch(); poll(); loadHistory(); }
}

/* Find a FreeFall: the current address's /24 (works over Tailscale's subnet route too), the hotspot and mDNS. */
async function scanForGrill(mac, quiet) {
  scanning = true;
  try {
    // every model's default mDNS name, the hotspot address, then the /24
    const cands = ['freefall800.local', 'freefall560.local', 'freefall1150.local', 'freefallxt.local', '192.168.4.1'];
    const m = /^(\d+\.\d+\.\d+)\.\d+$/.exec((cfg.host || '').trim());
    // the current address's /24, or the two most common home networks when we don't know one yet
    for (const net of m ? [m[1]] : ['192.168.1', '192.168.0']) for (let i = 1; i < 255; i++) cands.push(net + '.' + i);
    const want = mac ? mac.toUpperCase() : null;
    for (let i = 0; i < cands.length; i += 32) {
      const batch = cands.slice(i, i + 32);
      const res = await Promise.all(batch.map(async (h) => {
        try {
          const c = await api('GET', '/api/config', null, 1500, h);
          if (isFreeFall(c) && (!want || c.mac_address.toUpperCase() === want)) return h;
        } catch (e) { if (isLockedFreeFall(e) && !want) return h; /* else not it */ }
        return null;
      }));
      const hit = res.find(Boolean);
      if (hit) return hit;
      if (!quiet) toast('Searching… ' + Math.min(100, Math.round((i + 32) / cands.length * 100)) + '%');
    }
    return null;
  } finally { scanning = false; }
}

// A FreeFall with an API password we don't have: it can't prove its MAC, so only an open search accepts it.
const isLockedFreeFall = (e) => isLockReply(e) && /grill password/i.test(e.message || '');
// EmberChute firmware reports api_password_set; stock FreeFall doesn't.
const fwName = (c) => (c && 'api_password_set' in c) ? 'EmberChute' : 'FreeFall';
// Any FreeFall build: hw_model only exists from ~0.2 (multi-model support), so don't require it.
function isFreeFall(c) {
  return !!(c && typeof c === 'object' && c.mac_address && (c.hw_model || c.version || c.mdns_hostname) && ('wifi_config' in c || 'gain_p' in c));
}
const MODEL_NAMES = { gravity_560: 'Gravity 560', gravity_800: 'Gravity 800', gravity_1150: 'Gravity 1150', gravity_xt: 'Gravity XT' };
function modelName(m) {
  if (!m) return 'Masterbuilt Gravity';
  return MODEL_NAMES[m] || m.replace(/_/g, ' ').replace(/\b\w/g, (x) => x.toUpperCase());
}
let grillModel = (store.get('grillcfg', {}) || {}).hw_model || null;

async function loadConfig() {
  try {
    const c = await api('GET', '/api/config', null, 4000);
    if (c && c.mac_address) {
      if (!cfg.mac) { cfg.mac = c.mac_address; saveCfg(); }
      grillF = c.temp_unit_f !== false;
      grillModel = c.hw_model || null;
      $('#grillModel').textContent = modelName(c.hw_model) + ' · ' + fwName(c) + ' ' + (c.version || '');
      store.set('grillcfg', { fw: fwName(c), version: c.version, hw_model: c.hw_model, mac: c.mac_address, build: c.build_sha, host: cfg.host,
        pwSupport: 'api_password_set' in c, pwSet: !!c.api_password_set, branch: c.build_branch || '',
        fbSupport: 'fallback_ap' in c, fbOn: c.fallback_ap !== false, fbPwSet: !!c.fallback_ap_password_set, ssid: (c.wifi_config || {}).ssid || '', gs: grillSettings(c) });
    }
  } catch (e) { /* offline */ }
}

/* ---------------- control ---------------- */
async function control(body, okMsg) {
  busy = true;
  try {
    await api('POST', '/api/control', body, 5000);
    if (okMsg) toast(okMsg);
    if (navigator.vibrate) navigator.vibrate(12);
    return true;
  } catch (e) {
    if (isLockReply(e)) askPassword(!!grillPw);
    else toast(e instanceof ApiError ? (e.message || 'The grill refused that') : "Couldn't reach the grill", true);
    return false;
  } finally { busy = false; poll(); }
}

/* ---------------- render ---------------- */
const ARC_LEN = 100;
function render() {
  // connection
  const conn = $('#conn'), ok = Date.now() - lastOk < 10000;
  conn.className = 'conn ' + (ok ? 'ok' : connecting ? '' : locked ? 'warn' : 'bad');
  $('#connText').textContent = ok ? 'Connected' : connecting ? 'Connecting…' : locked ? 'Locked' : 'Offline';

  const s = st;
  const on = !!(s && s.power_on);
  document.body.classList.toggle('stale', !!s && !ok);
  $('#hero').classList.toggle('off', !on);
  $('#pitTemp').textContent = s && s.current_temp_c != null ? Math.round(toU(s.current_temp_c)) : '--';
  $('#setTemp').textContent = s && s.set_temp_c != null ? fmt(s.set_temp_c) : on ? 'not set' : 'off';
  // gauge: 0 .. max(target*1.25, pit*1.1, 300F)
  const tgt = s && s.set_temp_c, pit = s && s.current_temp_c;
  const maxC = Math.max(tgt ? tgt * 1.25 : 0, pit ? pit * 1.08 : 0, 150);
  const frac = pit == null ? 0 : Math.max(0, Math.min(1, pit / maxC));
  const fill = $('#gFill');
  fill.setAttribute('pathLength', ARC_LEN); fill.style.strokeDasharray = ARC_LEN; fill.style.strokeDashoffset = ARC_LEN * (1 - frac);
  const tick = $('#gTick');
  if (tgt) {
    const a = (135 + 270 * Math.min(1, tgt / maxC)) * Math.PI / 180;
    const r1 = 76, r2 = 98;
    tick.setAttribute('x1', 100 + r1 * Math.cos(a)); tick.setAttribute('y1', 100 + r1 * Math.sin(a));
    tick.setAttribute('x2', 100 + r2 * Math.cos(a)); tick.setAttribute('y2', 100 + r2 * Math.sin(a));
    tick.style.display = '';
  } else tick.style.display = 'none';

  $('#fanPct').textContent = s ? s.fan_speed_pct : '--';
  $('#fanBar').style.width = (s ? s.fan_speed_pct : 0) + '%';
  const lid = $('#lidState');
  // Gravity XT: lid_open = hopper lid OR ash door
  $('#lidLabel').textContent = grillModel === 'gravity_xt' ? 'Doors' : 'Lid';
  lid.textContent = !s || s.lid_open == null ? '--' : s.lid_open ? 'Open' : 'Closed'; lid.classList.toggle('warn', !!(s && s.lid_open));
  $('#timerText').textContent = s && s.timer_remaining_s != null ? hms(s.timer_remaining_s) : 'Off';

  const pw = $('#actPower');
  pw.classList.toggle('power-on', on); $('#actPowerTxt').textContent = on ? 'On' : 'Off';
  // fan pause arrived in FreeFall 0.3.0: hide the button on older builds
  const canPause = !s || 'fan_pause' in s;
  $('#actPause').classList.toggle('hidden', !canPause); $('.actions').classList.toggle('three', !canPause);
  $('#actPause').classList.toggle('on', !!(s && s.fan_pause)); $('#actPauseTxt').textContent = s && s.fan_pause ? 'Resume fan' : 'Pause fan';
  for (const id of ['#actTemp', '#actTimer', '#actPause', '#actPower']) $(id).disabled = !s || !ok;

  renderProbes();
  renderCookbar();
}

function renderProbes() {
  const box = $('#probes'), s = st;
  if (!box.children.length) {
    box.innerHTML = [0, 1, 2, 3].map((i) => `<button class="probe" data-i="${i}" style="--pc:${PROBE_COLORS[i]}">
      <div class="p-head"><span class="p-name"></span><span class="p-tag hidden"></span></div>
      <div class="p-temp"></div><div class="p-sub"><span class="p-tgt"></span><span class="p-eta"></span></div>
      <div class="p-bar"><i></i></div></button>`).join('');
    $$('.probe', box).forEach((b) => b.addEventListener('click', () => { if (Date.now() - lastOk < 10000) openProbe(+b.dataset.i); else toast("Can't reach the grill", true); }));
  }
  for (let i = 0; i < 4; i++) {
    const el = box.children[i];
    const t = s && s.probe_temp_c ? s.probe_temp_c[i] : null;
    const tg = s && s.probe_set_temp_c ? s.probe_set_temp_c[i] : null;
    const nm = (s && s.probe_name && s.probe_name[i]) || 'Probe ' + (i + 1);
    el.classList.toggle('off', t == null);
    $('.p-name', el).textContent = nm;
    $('.p-temp', el).innerHTML = t == null ? 'Not connected' : Math.round(toU(t)) + '<span class="deg">°</span>';
    $('.p-tgt', el).textContent = tg != null ? 'Target ' + fmt(tg) : t == null ? '' : 'No target';
    const tag = $('.p-tag', el);
    const tr = t != null ? trend(i) : null;
    let tagTxt = '', tagCls = '';
    if (t != null && tg != null && t >= tg) { tagTxt = 'Done'; tagCls = 'done'; }
    else if (tr && tr.stall) { tagTxt = 'Stall'; tagCls = 'stall'; }
    tag.textContent = tagTxt; tag.className = 'p-tag ' + tagCls + (tagTxt ? '' : ' hidden');
    let eta = '';
    if (t != null && tg != null && t < tg && tr && tr.rate > 0.02) eta = '~' + dur((tg - t) / tr.rate * 60);
    $('.p-eta', el).textContent = eta;
    const start = tr && tr.first != null ? Math.min(tr.first, t) : 4;
    $('.p-bar i', el).style.width = (t != null && tg != null ? Math.max(3, Math.min(100, (t - start) / Math.max(1, tg - start) * 100)) : 0) + '%';
  }
}
// rate in °C/min over the last 20 min, stall = meat between 60-80 °C that rose < 0.6 °C in 30 min
function trend(i) {
  const now = Date.now(), A = S.p[i];
  let first = null;
  for (let k = 0; k < A.length; k++) if (A[k] != null && S.t[k] > now - 12 * 3600e3) { first = A[k]; break; }
  const pts = [];
  for (let k = S.t.length - 1; k >= 0 && S.t[k] > now - 30 * 60000; k--) if (A[k] != null) pts.push([S.t[k], A[k]]);
  if (pts.length < 6) return { first };
  const recent = pts.filter((p) => p[0] > now - 20 * 60000);
  const a = recent[recent.length - 1], b = recent[0];
  const rate = a && b && b[0] - a[0] > 8 * 60000 ? (b[1] - a[1]) / ((b[0] - a[0]) / 60000) : 0;
  const span30 = pts[0][0] - pts[pts.length - 1][0];
  const stall = span30 > 25 * 60000 && pts[0][1] > 60 && pts[0][1] < 80 && Math.abs(pts[0][1] - pts[pts.length - 1][1]) < 0.6;
  return { rate, stall, first };
}

function drawChart() {
  if (!chart) return;
  const t1 = Date.now(), t0 = t1 - rangeS * 1000;
  const series = [
    { label: 'Fan', color: 'rgba(255,255,255,.06)', tipColor: '#666d76', data: S.fan, axis: 'pct', area: true },
    { label: 'Pit', color: '#ff6a2b', data: S.pit.map(toU), width: 2.4 },
    { label: 'Target', color: 'rgba(255,106,43,.55)', data: S.set.map(toU), dash: true, width: 1.5, noTip: false },
  ];
  const names = (st && st.probe_name) || [];
  for (let i = 0; i < 4; i++) {
    if (!S.p[i].some((v) => v != null)) continue;
    series.push({ label: esc(names[i] || 'Probe ' + (i + 1)), color: PROBE_COLORS[i], data: S.p[i].map(toU) });
    if (S.ps[i].some((v) => v != null)) series.push({ label: 'Target', color: PROBE_COLORS[i] + '88', data: S.ps[i].map(toU), dash: true, width: 1.2, noTip: true });
  }
  chart.draw({ t: S.t, series, t0, t1, fmt: (v) => Math.round(v) + '°' });
  $('#legend').innerHTML = series.filter((s) => !s.noTip && s.axis !== 'pct').map((s) =>
    `<span><i class="${s.dash ? 'dash' : ''}" style="background:${s.color};--c:${s.color}"></i>${s.label}</span>`).join('') +
    '<span><i style="background:#4a5058;height:8px"></i>Fan</span>';
}

/* ---------------- sheet / toast ---------------- */
let sheetClose = null;
function openSheet(html, onClose) {
  $('#sheetBody').innerHTML = html;
  $('#scrim').classList.remove('hidden');
  requestAnimationFrame(() => $('#sheet').classList.add('open'));
  sheetClose = onClose || null;
  return $('#sheetBody');
}
function closeSheet() {
  $('#sheet').classList.remove('open'); $('#scrim').classList.add('hidden');
  const f = sheetClose; sheetClose = null; if (f) f();
}
$('#scrim').addEventListener('click', closeSheet);
window.__back = () => { if ($('#sheet').classList.contains('open')) { closeSheet(); return true; }
  if (!$('#tab-grill').classList.contains('active')) { showTab('grill'); return true; } return false; };
let toastT;
function toast(msg, err) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), 2600);
}
// press-and-hold button: fires after ms
function holdButton(btn, ms, fn) {
  const fill = document.createElement('span'); fill.className = 'fill'; btn.classList.add('hold'); btn.prepend(fill);
  let t0 = 0, raf = 0, done = false;
  const step = () => { const p = Math.min(1, (performance.now() - t0) / ms); fill.style.width = p * 100 + '%';
    if (p >= 1) { done = true; if (navigator.vibrate) navigator.vibrate(30); fn(); } else raf = requestAnimationFrame(step); };
  const start = (e) => { e.preventDefault(); if (done) return; t0 = performance.now(); raf = requestAnimationFrame(step); };
  const stop = () => { cancelAnimationFrame(raf); if (!done) fill.style.width = '0'; };
  btn.addEventListener('pointerdown', start); btn.addEventListener('pointerup', stop); btn.addEventListener('pointerleave', stop); btn.addEventListener('pointercancel', stop);
}
// repeat while held (steppers)
function repeatButton(btn, fn) {
  let t = null, iv = null;
  const stop = () => { clearTimeout(t); clearInterval(iv); };
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); fn(); t = setTimeout(() => { iv = setInterval(fn, 90); }, 420); });
  btn.addEventListener('pointerup', stop); btn.addEventListener('pointerleave', stop); btn.addEventListener('pointercancel', stop);
}

/* ---------------- power ---------------- */
function openPower() {
  const on = st && st.power_on;
  const b = openSheet(on ? `
    <h2>Turn the grill off?</h2>
    <div class="sub">The controller shuts down the fan. The charcoal will keep burning until it goes out.</div>
    <div class="sheet-actions"><button class="btn" id="pc">Cancel</button><button class="btn danger" id="pgo">Hold to turn off</button></div>` : `
    <h2>Turn the grill on?</h2>
    <div class="warnbox"><svg viewBox="0 0 24 24"><path d="M12 3 2 20h20L12 3Z"/><path d="M12 10v4M12 17.5v.01"/></svg>
      <div>Check the hopper has charcoal, the ash bin is in and the hopper lid is closed. Then light the firestarters as usual.</div></div>
    <div class="sheet-actions"><button class="btn" id="pc">Cancel</button><button class="btn primary" id="pgo">Hold to turn on</button></div>`);
  $('#pc', b).onclick = closeSheet;
  holdButton($('#pgo', b), 900, async () => { closeSheet(); await control({ power_on: !on }, on ? 'Grill turned off' : 'Grill is on'); });
}

/* ---------------- set temp ---------------- */
function openSetTemp() {
  const on = st && st.power_on;
  const F = useF();
  let v = Math.round(toU(st && st.set_temp_c != null ? st.set_temp_c : fromU(F ? 225 : 110)));
  const min = F ? 150 : 65, max = F ? 700 : 370, step = F ? 5 : 2;
  const presets = F ? PIT_PRESETS_F : PIT_PRESETS_F.map((f) => Math.round((f - 32) / 1.8 / 5) * 5);
  const b = openSheet(`
    <h2>Pit temperature</h2>
    <div class="sub">${on ? 'Current pit ' + fmt(st.current_temp_c) : 'The grill is off. Setting a temperature turns it on.'}</div>
    <div class="stepper"><button id="m">−</button><div class="big-val"><span id="v"></span><small>°${F ? 'F' : 'C'}</small></div><button id="p">+</button></div>
    <input type="range" id="r" min="${min}" max="${max}" step="${step}">
    <div class="presets">${presets.map((p) => `<button data-v="${p}">${p}°</button>`).join('')}</div>
    <div class="sheet-actions">${on && st.set_temp_c != null ? '<button class="btn" id="clr">Clear</button>' : ''}<button class="btn primary" id="go">${on ? 'Set temperature' : 'Hold to turn on & set'}</button></div>`);
  const show = () => { $('#v', b).textContent = v; $('#r', b).value = v; $$('.presets button', b).forEach((x) => x.classList.toggle('on', +x.dataset.v === v)); };
  const clamp = (x) => Math.max(min, Math.min(max, x));
  repeatButton($('#m', b), () => { v = clamp(v - step); show(); });
  repeatButton($('#p', b), () => { v = clamp(v + step); show(); });
  $('#r', b).oninput = (e) => { v = +e.target.value; show(); };
  $$('.presets button', b).forEach((x) => (x.onclick = () => { v = +x.dataset.v; show(); }));
  show();
  const send = async () => { closeSheet(); const c = +fromU(v).toFixed(2);
    await control(on ? { set_temp_c: c } : { power_on: true, set_temp_c: c }, 'Pit set to ' + v + '°'); };
  if (on) $('#go', b).onclick = send; else holdButton($('#go', b), 900, send);
  const clr = $('#clr', b); if (clr) clr.onclick = async () => { closeSheet(); await control({ set_temp_c: null }, 'Pit target cleared'); };
}

/* ---------------- probe ---------------- */
function openProbe(i) {
  const s = st || {};
  const on = !!s.power_on, F = useF();
  const cur = s.probe_temp_c ? s.probe_temp_c[i] : null;
  const tgt0 = s.probe_set_temp_c ? s.probe_set_temp_c[i] : null;
  const name0 = (s.probe_name && s.probe_name[i]) || '';
  let v = Math.round(toU(tgt0 != null ? tgt0 : fromU(F ? 203 : 95)));
  const min = F ? 90 : 32, max = F ? 250 : 120;
  const b = openSheet(`
    <h2 style="display:flex;align-items:center;gap:8px"><span style="width:10px;height:10px;border-radius:3px;background:${PROBE_COLORS[i]}"></span>Probe ${i + 1}</h2>
    <div class="sub">${cur == null ? 'Not plugged in' : 'Now ' + fmt(cur)}${tgt0 != null ? ' · target ' + fmt(tgt0) : ''}</div>
    <label class="field"><span>Name</span><input id="nm" maxlength="40" placeholder="e.g. Brisket point" value="${esc(name0)}"></label>
    <div class="stepper"><button id="m">−</button><div class="big-val sm"><span id="v"></span><small>°${F ? 'F' : 'C'}</small></div><button id="p">+</button></div>
    <div class="presets">${MEAT_PRESETS.map(([n, f]) => { const u = F ? f : Math.round((f - 32) / 1.8); return `<button data-v="${u}">${n}<small>${u}°</small></button>`; }).join('')}</div>
    ${on ? '' : '<div class="hint" style="margin:-6px 0 12px">The grill is off, so only the name can be saved (the controller takes targets only while on).</div>'}
    <div class="sheet-actions">${tgt0 != null ? '<button class="btn" id="clr">Clear target</button>' : ''}<button class="btn primary" id="go">Save</button></div>`);
  const show = () => { $('#v', b).textContent = v; $$('.presets button', b).forEach((x) => x.classList.toggle('on', +x.dataset.v === v)); };
  const clamp = (x) => Math.max(min, Math.min(max, x));
  repeatButton($('#m', b), () => { v = clamp(v - 1); show(); });
  repeatButton($('#p', b), () => { v = clamp(v + 1); show(); });
  $$('.presets button', b).forEach((x) => (x.onclick = () => { v = +x.dataset.v; show(); }));
  show();
  $('#go', b).onclick = async () => {
    const nm = $('#nm', b).value.trim();
    const body = {};
    if (nm !== name0) body.probe_name = { [i]: nm || null };
    if (on) body.probe_set_temp_c = { [i]: +fromU(v).toFixed(2) };
    closeSheet();
    if (Object.keys(body).length) await control(body, on ? 'Probe ' + (i + 1) + ' target ' + v + '°' : 'Name saved');
  };
  const clr = $('#clr', b); if (clr) clr.onclick = async () => { closeSheet(); await control({ probe_set_temp_c: { [i]: null } }, 'Target cleared'); };
}

/* ---------------- timer ---------------- */
function openTimer() {
  const s = st || {};
  const running = s.timer_remaining_s != null;
  let h = 2, m = 0;
  const b = openSheet(`
    <h2>Cook timer</h2>
    <div class="sub">${running ? hms(s.timer_remaining_s) + ' left of ' + dur(s.timer_duration_s / 60) : s.power_on ? 'Counts down on the grill; you get an alert at zero.' : 'The grill is off. The controller only runs a timer while on.'}</div>
    <div class="timer-pick">
      <div class="col"><button id="hu">+</button><div class="big-val sm" id="hv"></div><button id="hd">−</button><span class="unit">hours</span></div>
      <div class="colon">:</div>
      <div class="col"><button id="mu">+</button><div class="big-val sm" id="mv"></div><button id="md">−</button><span class="unit">min</span></div>
    </div>
    <div class="presets">${[[0, 30], [1, 0], [2, 0], [3, 0], [4, 0], [6, 0], [8, 0]].map(([a, c]) => `<button data-h="${a}" data-m="${c}">${a ? a + 'h' : ''}${c ? c + 'm' : ''}</button>`).join('')}</div>
    <div class="sheet-actions">${running ? '<button class="btn danger" id="cx">Cancel timer</button>' : ''}<button class="btn primary" id="go" ${s.power_on ? '' : 'disabled'}>Start timer</button></div>`);
  const show = () => { $('#hv', b).textContent = h; $('#mv', b).textContent = String(m).padStart(2, '0'); };
  repeatButton($('#hu', b), () => { h = Math.min(99, h + 1); show(); });
  repeatButton($('#hd', b), () => { h = Math.max(0, h - 1); show(); });
  repeatButton($('#mu', b), () => { m = (m + 5) % 60; show(); });
  repeatButton($('#md', b), () => { m = (m + 55) % 60; show(); });
  $$('.presets button', b).forEach((x) => (x.onclick = () => { h = +x.dataset.h; m = +x.dataset.m; show(); }));
  show();
  $('#go', b).onclick = async () => { const sec = h * 3600 + m * 60; if (!sec) return toast('Pick a time'); closeSheet();
    await control({ timer_duration_s: sec }, 'Timer set for ' + dur(sec / 60)); };
  const cx = $('#cx', b); if (cx) cx.onclick = async () => { closeSheet(); await control({ timer_duration_s: null }, 'Timer cancelled'); };
}

/* ---------------- cooks ---------------- */
const cooks = () => store.get('cooks', []);
const saveCooks = (l) => store.set('cooks', l);

function renderCookbar() {
  $('#cookIdle').classList.toggle('hidden', !!active);
  $('#cookLive').classList.toggle('hidden', !active);
  if (active) {
    $('#cookTitle').textContent = active.type + (active.desc ? ' · ' + active.desc : '');
    $('#cookElapsed').textContent = hms((Date.now() - active.start) / 1000);
    $('#cookNoteHint').textContent = active.notes ? 'notes added' : 'tap to add notes';
  }
}

function openStartCook() {
  let type = store.get('lastType', 'Brisket');
  const b = openSheet(`
    <h2>Start a cook</h2>
    <div class="sub">Logs pit, fan and every probe until you end it. Alerts run on this phone, even with the app closed.</div>
    <div class="type-grid">${COOK_TYPES.map((t) => `<button data-t="${esc(t)}">${esc(t)}</button>`).join('')}</div>
    <label class="field"><span>Description (optional)</span><input id="desc" maxlength="60" placeholder="e.g. 14 lb packer, Costco prime"></label>
    <div class="sheet-actions"><button class="btn" id="cn">Cancel</button><button class="btn primary" id="go">Start logging</button></div>`);
  const show = () => $$('.type-grid button', b).forEach((x) => x.classList.toggle('on', x.dataset.t === type));
  $$('.type-grid button', b).forEach((x) => (x.onclick = () => { type = x.dataset.t; show(); }));
  show();
  $('#cn', b).onclick = closeSheet;
  $('#go', b).onclick = async () => {
    store.set('lastType', type);
    active = { id: 'c' + Date.now(), type, desc: $('#desc', b).value.trim(), start: Date.now(), notes: '', unitF: useF() };
    store.set('active', active);
    closeSheet(); render(); await syncWatch(); toast('Cook started');
  };
}

function openActiveCook() {
  const b = openSheet(`
    <h2>${esc(active.type)}</h2>
    <div class="sub">Started ${when(active.start)} · ${hms((Date.now() - active.start) / 1000)} so far</div>
    <label class="field"><span>Description</span><input id="desc" maxlength="60" value="${esc(active.desc)}"></label>
    <label class="field"><span>Notes (wood, rub, wrap time…)</span><textarea id="notes" placeholder="Wrapped at 165° in butcher paper">${esc(active.notes)}</textarea></label>
    <div class="sheet-actions"><button class="btn" id="sv">Save</button><button class="btn danger" id="end">End cook</button></div>`, () => {});
  const save = () => { active.desc = $('#desc', b).value.trim(); active.notes = $('#notes', b).value; store.set('active', active); renderCookbar(); syncWatch(); };
  $('#sv', b).onclick = () => { save(); closeSheet(); toast('Saved'); };
  $('#end', b).onclick = () => { save(); confirmEnd(); };
}

function confirmEnd() {
  const b = openSheet(`
    <h2>End this cook?</h2>
    <div class="sub">${esc(active.type)} · ${hms((Date.now() - active.start) / 1000)}. The log is saved to the Cooks tab. This doesn't turn the grill off.</div>
    <div class="sheet-actions"><button class="btn" id="cn">Keep cooking</button><button class="btn primary" id="go">End & save</button></div>`);
  $('#cn', b).onclick = closeSheet;
  $('#go', b).onclick = async () => { $('#go', b).disabled = true; $('#go', b).textContent = 'Saving…'; await endCook(); };
}

async function endCook() {
  const c = active; c.end = Date.now();
  let pts = [];
  // 1) what this phone recorded
  if (NATIVE) {
    try { const r = await Grill.readSamples({ id: c.id }); pts = (r.text || '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean); } catch (e) { /* none */ }
  } else pts = store.get('rec_' + c.id, []);
  // 2) fill gaps (phone asleep / away) from the grill's own 12 h history
  try {
    const now = Date.now();
    const h = await api('GET', '/api/history?seconds=' + Math.ceil((now - c.start) / 1000 + 60), null, 12000);
    if (Array.isArray(h)) {
      const have = pts.map((p) => p.t).sort((a, b) => a - b);
      const near = (t) => { let lo = 0, hi = have.length - 1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (Math.abs(have[mid] - t) < 75000) return true; if (have[mid] < t) lo = mid + 1; else hi = mid - 1; } return false; };
      for (const x of h) { const t = now - x.age * 1000; if (t >= c.start && t <= c.end && !near(t)) pts.push({ t, pit: x.current_temp_c, set: x.set_temp_c, fan: x.fan_speed_pct, p: x.probe_temp_c, ps: x.probe_set_temp_c, src: 'g' }); }
    }
  } catch (e) { /* grill unreachable: keep the phone's samples */ }
  pts.sort((a, b) => a.t - b.t);
  // 3) thin to <= 1500 points
  if (pts.length > 1500) { const k = pts.length / 1500; pts = Array.from({ length: 1500 }, (_, i) => pts[Math.floor(i * k)]); }
  c.stats = stats(pts, c);
  c.n = pts.length;
  const series = { t: pts.map((p) => p.t), pit: pts.map((p) => p.pit), set: pts.map((p) => p.set), fan: pts.map((p) => p.fan),
    lid: pts.map((p) => (p.lid == null ? null : p.lid ? 1 : 0)), p: [0, 1, 2, 3].map((i) => pts.map((p) => (p.p ? p.p[i] : null))),
    ps: [0, 1, 2, 3].map((i) => pts.map((p) => (p.ps ? p.ps[i] : null))) };
  await saveSeries(c.id, series);
  const list = cooks(); list.unshift(c); saveCooks(list);
  active = null; store.del('active'); store.del('rec_' + c.id);
  await syncWatch();
  if (NATIVE) try { await Grill.deleteSamples({ id: c.id }); } catch (e) { /* ok */ }
  closeSheet(); render();
  setTimeout(() => openCookDetail(c.id), 320);
}

function stats(pts, c) {
  const on = pts.filter((p) => p.pit != null);
  const pits = on.map((p) => p.pit);
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  let lidOpens = 0, prev = false;
  for (const p of pts) { if (p.lid && !prev) lidOpens++; prev = !!p.lid; }
  const names = (st && st.probe_name) || [];
  const probes = [];
  for (let i = 0; i < 4; i++) {
    const v = pts.map((p) => (p.p ? p.p[i] : null)).filter((x) => x != null);
    if (!v.length) continue;
    const tg = pts.map((p) => (p.ps ? p.ps[i] : null)).filter((x) => x != null);
    probes.push({ i, name: names[i] || 'Probe ' + (i + 1), max: Math.max(...v), final: v[v.length - 1], target: tg.length ? tg[tg.length - 1] : null });
  }
  const sets = pts.map((p) => p.set).filter((x) => x != null);
  return { durMin: (c.end - c.start) / 60000, pitAvg: avg(pits), pitMax: pits.length ? Math.max(...pits) : null,
    setAvg: avg(sets), fanAvg: avg(pts.map((p) => p.fan).filter((x) => x != null)), lidOpens, probes };
}

// browser fallback recorder (the Android app records in its background service instead)
let lastRec = 0;
function browserRecord(s) {
  if (Date.now() - lastRec < 30000) return; lastRec = Date.now();
  const k = 'rec_' + active.id, l = store.get(k, []);
  l.push({ t: Date.now(), pit: s.current_temp_c, set: s.set_temp_c, fan: s.fan_speed_pct, p: s.probe_temp_c, ps: s.probe_set_temp_c, lid: s.lid_open, on: s.power_on });
  store.set(k, l);
}

async function saveSeries(id, series) {
  const text = JSON.stringify(series);
  if (NATIVE) { try { await Grill.writeFile({ name: id + '.json', text }); return; } catch (e) { /* fall back */ } }
  try { store.set('series_' + id, series); } catch (e) { toast('Phone storage is full; the graph was not saved', true); }
}
async function loadSeries(id) {
  if (NATIVE) { try { const r = await Grill.readFile({ name: id + '.json' }); if (r && r.text) return JSON.parse(r.text); } catch (e) { /* fall through */ } }
  return store.get('series_' + id, null);
}

function renderCooks() {
  const list = cooks();
  $('#cookCount').textContent = list.length ? list.length + (list.length === 1 ? ' cook' : ' cooks') : '';
  const box = $('#cookList');
  if (!list.length) {
    box.innerHTML = `<div class="empty"><svg viewBox="0 0 24 24"><path d="M5 4h11l3 3v13H5z"/><path d="M8 10h8M8 14h8M8 18h5"/></svg><div>No cooks yet.</div><div>Tap <b>Start cook</b> on the Grill tab.</div></div>`;
    return;
  }
  box.innerHTML = list.map((c) => {
    const d = new Date(c.start); const s = c.stats || {};
    const meat = s.probes && s.probes.length ? Math.max(...s.probes.map((p) => p.final)) : null;
    return `<button class="cook-item" data-id="${c.id}">
      <div class="ci-date"><b>${d.getDate()}</b><span>${d.toLocaleString(undefined, { month: 'short' })}</span></div>
      <div><div class="ci-title">${esc(c.type)}</div><div class="ci-sub">${esc(c.desc || '')}${c.desc ? ' · ' : ''}${dur(s.durMin || 0)}${c.rating ? ' · <span class="stars">' + '★'.repeat(c.rating) + '</span>' : ''}</div></div>
      <div class="ci-right"><b>${s.pitAvg != null ? fmt(s.pitAvg) : '--'}</b>avg pit${meat != null ? '<br>' + fmt(meat) + ' meat' : ''}</div></button>`;
  }).join('');
  $$('.cook-item', box).forEach((x) => (x.onclick = () => openCookDetail(x.dataset.id)));
}

async function openCookDetail(id) {
  const list = cooks(); const c = list.find((x) => x.id === id); if (!c) return;
  const s = c.stats || {};
  const b = openSheet(`
    <h2>${esc(c.type)}</h2>
    <div class="sub">${esc(c.desc ? c.desc + ' · ' : '')}${when(c.start)} → ${new Date(c.end).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</div>
    <div class="d-chart"><canvas class="detail-chart" id="dc"></canvas><div class="chart-tip hidden" id="dtip"></div></div>
    <div class="d-stats">
      <div class="d-stat"><div class="k">Time</div><div class="v">${dur(s.durMin || 0)}</div></div>
      <div class="d-stat"><div class="k">Avg pit</div><div class="v">${s.pitAvg != null ? fmt(s.pitAvg) : '--'}</div></div>
      <div class="d-stat"><div class="k">Max pit</div><div class="v">${s.pitMax != null ? fmt(s.pitMax) : '--'}</div></div>
      <div class="d-stat"><div class="k">Avg fan</div><div class="v">${s.fanAvg != null ? Math.round(s.fanAvg) + '%' : '--'}</div></div>
      <div class="d-stat"><div class="k">Lid opens</div><div class="v">${s.lidOpens != null ? s.lidOpens : '--'}</div></div>
      <div class="d-stat"><div class="k">Samples</div><div class="v">${c.n || 0}</div></div>
    </div>
    ${s.probes && s.probes.length ? '<div class="d-probes">' + s.probes.map((p) => `<div class="d-probe" style="--pc:${PROBE_COLORS[p.i]}"><span>${esc(p.name)}</span><span>final <b>${fmt(p.final)}</b> · max ${fmt(p.max)}${p.target != null ? ' · target ' + fmt(p.target) : ''}</span></div>`).join('') + '</div>' : ''}
    <div class="form-h" style="margin:4px 0 2px">How did it turn out?</div>
    <div class="rating">${[1, 2, 3, 4, 5].map((n) => `<button data-n="${n}">★</button>`).join('')}</div>
    <label class="field"><span>Notes</span><textarea id="notes" placeholder="Wood, rub, wrap, rest time, what to change next time">${esc(c.notes || '')}</textarea></label>
    <div class="sheet-actions"><button class="btn danger" id="del">Delete</button><button class="btn" id="csv">Share CSV</button><button class="btn primary" id="done">Done</button></div>`,
  () => { const n = $('#notes', b); if (n) { const l = cooks(); const x = l.find((y) => y.id === id); if (x) { x.notes = n.value; saveCooks(l); } } renderCooks(); });
  let rating = c.rating || 0;
  const showR = () => $$('.rating button', b).forEach((x) => x.classList.toggle('on', +x.dataset.n <= rating));
  $$('.rating button', b).forEach((x) => (x.onclick = () => { rating = +x.dataset.n; showR(); const l = cooks(); const y = l.find((z) => z.id === id); y.rating = rating; saveCooks(l); }));
  showR();
  $('#done', b).onclick = closeSheet;
  $('#del', b).onclick = () => {
    const btn = $('#del', b);
    if (btn.dataset.sure) { saveCooks(cooks().filter((x) => x.id !== id)); store.del('series_' + id); if (NATIVE) Grill.deleteFile({ name: id + '.json' }).catch(() => {}); sheetClose = null; closeSheet(); renderCooks(); toast('Cook deleted'); }
    else { btn.dataset.sure = 1; btn.textContent = 'Tap again'; }
  };
  const ser = await loadSeries(id);
  $('#csv', b).onclick = () => shareCsv(c, ser);
  if (ser && ser.t && ser.t.length) {
    const dc = new TChart($('#dc', b), $('#dtip', b));
    const series = [{ label: 'Fan', color: 'rgba(255,255,255,.06)', tipColor: '#666d76', data: ser.fan, axis: 'pct', area: true },
      { label: 'Pit', color: '#ff6a2b', data: ser.pit.map(toU), width: 2.2 },
      { label: 'Target', color: 'rgba(255,106,43,.55)', data: ser.set.map(toU), dash: true, width: 1.4 }];
    for (const p of s.probes || []) series.push({ label: esc(p.name), color: PROBE_COLORS[p.i], data: ser.p[p.i].map(toU) });
    setTimeout(() => dc.draw({ t: ser.t, series, t0: c.start, t1: c.end, fmt: (v) => Math.round(v) + '°' }), 300);
  }
}

async function shareCsv(c, ser) {
  if (!ser) return toast('No graph data for this cook', true);
  const u = useF() ? 'F' : 'C';
  const names = [0, 1, 2, 3].map((i) => { const p = (c.stats.probes || []).find((x) => x.i === i); return p ? p.name : 'Probe ' + (i + 1); });
  const r = (v) => (v == null ? '' : (Math.round(toU(v) * 10) / 10).toString());
  let csv = `time,pit_${u},setpoint_${u},fan_pct,lid_open,${names.map((n) => '"' + n.replace(/"/g, "'") + ` ${u}"`).join(',')}\n`;
  for (let k = 0; k < ser.t.length; k++) {
    csv += new Date(ser.t[k]).toISOString() + ',' + r(ser.pit[k]) + ',' + r(ser.set[k]) + ',' + (ser.fan[k] == null ? '' : ser.fan[k]) + ',' +
      (ser.lid && ser.lid[k] != null ? ser.lid[k] : '') + ',' + ser.p.map((a) => r(a[k])).join(',') + '\n';
  }
  const name = 'cook-' + new Date(c.start).toISOString().slice(0, 10) + '-' + c.type.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.csv';
  if (NATIVE) { try { await Grill.share({ name, text: csv, mime: 'text/csv' }); } catch (e) { toast("Couldn't share", true); } return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = name; a.click();
}

/* ---------------- background watch (Android) ---------------- */
async function syncWatch() {
  if (!NATIVE) return;
  try {
    if (!active) { await Grill.stopWatch(); return; }
    const al = cfg.alerts, k = useF() ? 1.8 : 1;
    await Grill.startWatch({ host: cfg.host, password: grillPw, id: active.id, title: active.type + (active.desc ? ' · ' + active.desc : ''), unitF: useF(),
      probe: !!al.probe, almost: !!al.almost, almostC: 10 / k, pit: !!al.pit, pitDevC: (+al.pitDev || 25) / k, timer: !!al.timer, lost: !!al.lost });
  } catch (e) { toast('Background logging failed to start: ' + (e.message || e), true); }
}

/* ---------------- settings ---------------- */
function renderSettings() {
  $('#setHost').value = cfg.host;
  $$('#segUnits button').forEach((b) => b.classList.toggle('on', b.dataset.u === cfg.units));
  const al = cfg.alerts;
  $('#alProbe').checked = al.probe; $('#alAlmost').checked = al.almost; $('#alPit').checked = al.pit; $('#alTimer').checked = al.timer; $('#alLost').checked = al.lost;
  $('#alPitDev').value = al.pitDev;
  const g = store.get('grillcfg', null);
  $('#grillInfo').innerHTML = g ? `<div>Firmware</div><div>${esc(g.fw || 'FreeFall')} ${esc(g.version)}${g.build ? ' (' + esc(g.build) + ')' : ''}${g.branch && g.branch !== 'main' ? ' · ' + esc(g.branch) : ''}</div><div>Model</div><div>${esc(modelName(g.hw_model))}</div>${st && !('fan_pause' in st) ? '<div>Fan pause</div><div>needs FreeFall 0.3.0+</div>' : ''}<div>Grill ID</div><div>${esc(g.mac)}</div>` : '';
  renderPwCard(g);
  renderHotspotCard(g);
  renderGrillSettings(g);
  $('#aboutKv').innerHTML = `<div>App</div><div>EmberChute ${APP_VER.startsWith('@') ? 'dev' : APP_VER}</div><div>Cooks saved</div><div>${cooks().length}</div><div>Runs on</div><div>${IOS ? 'iPhone' : NATIVE ? 'Android' : 'Browser'}</div>`;
}
function forgetGrill() {   // new address: drop everything shown from the old one
  st = null; lastOk = 0; fails = 0; connecting = true; lastPush = 0;
  S.t.length = 0; S.pit.length = 0; S.set.length = 0; S.fan.length = 0;
  S.p.forEach((a) => { a.length = 0; }); S.ps.forEach((a) => { a.length = 0; });
  localStorage.removeItem('sg.grillcfg'); grillModel = null;
  drawChart();
}
$('#setHost').addEventListener('change', (e) => { cfg.host = e.target.value.trim(); cfg.mac = null; saveCfg(); forgetGrill(); render(); loadConfig().then(renderSettings); poll(); loadHistory(); syncWatch(); });
$('#btnTestHost').onclick = async () => {
  const h = $('#setHost').value.trim();
  try { const c = await api('GET', '/api/config', null, 4000, h); if (isFreeFall(c)) { toast('Grill found: ' + fwName(c) + ' ' + c.version); if (h !== cfg.host) forgetGrill(); cfg.host = h; saveCfg(); loadConfig().then(renderSettings); poll(); } else toast('Something answered, but it is not a FreeFall grill', true); }
  catch (e) {
    if (isLockedFreeFall(e)) { if (h !== cfg.host) forgetGrill(); cfg.host = h; saveCfg(); askPassword(!!grillPw); return; }
    toast('No grill at ' + h + '. On Tailscale? On home Wi-Fi?', true);
  }
};
$('#btnRescue').onclick = openRescue;
$('#btnFindGrill').onclick = async () => {
  if (scanning) return;
  toast('Searching your network…');
  const h = await scanForGrill(cfg.mac, false);
  if (h) { if (h !== cfg.host) forgetGrill(); cfg.host = h; saveCfg(); toast('Found it at ' + h); renderSettings(); loadConfig().then(renderSettings); poll(); loadHistory(); syncWatch(); }
  else toast("Couldn't find the grill. Is it plugged in and on Wi-Fi?", true);
};
$$('#segUnits button').forEach((b) => (b.onclick = () => { cfg.units = b.dataset.u; saveCfg(); renderSettings(); render(); drawChart(); syncWatch(); }));
for (const [id, k] of [['#alProbe', 'probe'], ['#alAlmost', 'almost'], ['#alPit', 'pit'], ['#alTimer', 'timer'], ['#alLost', 'lost']])
  $(id).addEventListener('change', (e) => { cfg.alerts[k] = e.target.checked; saveCfg(); syncWatch(); });
$('#alPitDev').addEventListener('change', (e) => { const v = Math.max(5, Math.min(150, +e.target.value || 25)); cfg.alerts.pitDev = v; e.target.value = v; saveCfg(); syncWatch(); });

/* ---------------- grill password ---------------- */
function renderPwCard(g) {
  const k = $('#pwInfo'), b = $('#pwBtns');
  const support = g && g.pwSupport;
  let rows = '<div>On the grill</div><div>' + (!g ? 'unknown (not connected)' : !support ? 'not supported by this firmware' : g.pwSet ? 'on' : 'off') + '</div>';
  rows += '<div>Saved in app</div><div>' + (grillPw ? 'yes' : 'no') + '</div>';
  k.innerHTML = rows;
  $('#pwHint').textContent = support ? 'Anyone who can reach the grill must know this password to see or change anything. Keep a copy somewhere safe.'
    : 'Stock FreeFall has no API password. EmberChute firmware adds one.';
  b.innerHTML = (support ? `<button class="btn" id="btnPwSet">${g.pwSet ? 'Change' : 'Turn on'}</button>` + (g.pwSet ? '<button class="btn danger" id="btnPwOff">Turn off</button>' : '') : '')
    + `<button class="btn" id="btnPwEnter">${grillPw ? 'Re-enter' : 'Enter'}</button>`;
  if ($('#btnPwSet')) $('#btnPwSet').onclick = () => openSetPassword(g.pwSet);
  if ($('#btnPwOff')) $('#btnPwOff').onclick = () => openPasswordOff();
  $('#btnPwEnter').onclick = () => askPassword(false, true);
}

const PW_OK = (p) => /^[\x21-\x7e]{8,63}$/.test(p);
let asking = false;
// The grill wants a password: ask for it, try it, keep it if it works.
function askPassword(wrong, manual) {
  if (asking) return; asking = true;
  const el = openSheet(`<h2>Grill password</h2>
    <div class="hint">${wrong ? 'That password didn\'t work. ' : ''}${manual ? 'The password set on the grill.' : 'This grill is locked with a password.'}</div>
    <label class="field"><span>Password</span><input id="pw" type="password" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
    <label class="switch-row"><span>Show</span><input type="checkbox" id="pwShow"><i></i></label>
    <button class="btn primary block" id="pwGo">Unlock</button>`, () => { asking = false; });
  const inp = el.querySelector('#pw');
  el.querySelector('#pwShow').onchange = (e) => { inp.type = e.target.checked ? 'text' : 'password'; };
  el.querySelector('#pwGo').onclick = async () => {
    const pw = inp.value;
    if (!pw) return;
    const old = grillPw; setGrillPw(pw);
    try {
      await api('GET', '/api/status', null, 4000);
      locked = false; closeSheet(); toast('Unlocked');
      loadConfig().then(renderSettings); poll(); loadHistory(); syncWatch();
    } catch (e) {
      if (isLockReply(e)) { setGrillPw(old); toast('Wrong password', true); inp.select(); }
      else { toast("Saved. Couldn't reach the grill to check it.", true); closeSheet(); renderSettings(); syncWatch(); }
    }
  };
  setTimeout(() => inp.focus(), 250);
}

async function postConfigPassword(newPw) {   // newPw = string, or null to turn it off
  return postConfigPatch({ api_password: newPw }, 'api_password_set', 'This firmware has no API password');
}
// Read the grill's config, change some fields, send it all back (the API takes whole configs).
async function postConfigPatch(patch, needKey, needMsg) {
  const c = await api('GET', '/api/config', null, 5000);
  if (!c || !(needKey in c)) throw new Error(needMsg);
  const body = Object.assign({}, c, patch);
  // output-only fields: the grill ignores them, but keep the request small
  for (const f of ['api_password_set', 'fallback_ap_password_set', 'hw_model', 'version', 'build_sha', 'build_branch', 'build_time', 'mac_address']) delete body[f];
  if (body.wifi_config) { body.wifi_config = Object.assign({}, body.wifi_config); delete body.wifi_config.password_set; }
  await api('POST', '/api/config', body, 6000);
}

function openSetPassword(isChange) {
  const el = openSheet(`<h2>${isChange ? 'Change' : 'Turn on'} grill password</h2>
    <div class="hint">8 to 63 characters, no spaces. This phone remembers it. Other phones and the grill's web page will ask for it.</div>
    <label class="field"><span>New password</span><input id="p1" type="password" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
    <label class="field"><span>Again</span><input id="p2" type="password" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
    <label class="switch-row"><span>Show</span><input type="checkbox" id="pwShow"><i></i></label>
    <div class="hint">Forgotten passwords can only be cleared by flashing the grill over USB.</div>
    <button class="btn primary block" id="pwSave">Save to grill</button>`);
  const a = el.querySelector('#p1'), b = el.querySelector('#p2');
  el.querySelector('#pwShow').onchange = (e) => { a.type = b.type = e.target.checked ? 'text' : 'password'; };
  el.querySelector('#pwSave').onclick = async () => {
    if (!PW_OK(a.value)) { toast('8 to 63 characters, letters, numbers and symbols, no spaces', true); return; }
    if (a.value !== b.value) { toast("The two don't match", true); return; }
    try {
      await postConfigPassword(a.value);
      setGrillPw(a.value); closeSheet(); toast('Grill password ' + (isChange ? 'changed' : 'on'));
      setTimeout(() => { loadConfig().then(renderSettings); syncWatch(); }, 1500);
    } catch (e) { toast(isLockReply(e) ? 'The grill wants the current password first' : 'Not saved: ' + (e.message || e), true); }
  };
  setTimeout(() => a.focus(), 250);
}

function openPasswordOff() {
  const el = openSheet(`<h2>Turn off grill password?</h2>
    <div class="hint">Anyone who can reach the grill will be able to control it again.</div>
    <button class="btn danger block" id="pwOff">Hold to turn off</button>`);
  holdButton(el.querySelector('#pwOff'), 900, async () => {
    try {
      await postConfigPassword(null);
      setGrillPw(''); closeSheet(); toast('Grill password off');
      setTimeout(() => { loadConfig().then(renderSettings); syncWatch(); }, 1500);
    } catch (e) { closeSheet(); toast('Not changed: ' + (e.message || e), true); }
  });
}

/* ---------------- backup hotspot (EmberChute firmware) ---------------- */
function renderHotspotCard(g) {
  const card = $('#hsCard');
  if (!g || !g.fbSupport) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  $('#hsInfo').innerHTML = `<div>If home Wi-Fi is lost</div><div>${g.fbOn ? 'opens its own hotspot' : 'keeps retrying home Wi-Fi'}</div>`
    + (g.fbOn ? `<div>Hotspot password</div><div>${g.fbPwSet ? 'private' : '<span class="warn-t">published default</span>'}</div>` : '');
  $('#hsOn').checked = g.fbOn;
  $('#hsBtns').innerHTML = g.fbOn ? `<button class="btn" id="btnHsPw">${g.fbPwSet ? 'Change password' : 'Set private password'}</button>`
    + (g.fbPwSet ? '<button class="btn" id="btnHsDefault">Use default</button>' : '') : '';
  if ($('#btnHsPw')) $('#btnHsPw').onclick = openHotspotPassword;
  if ($('#btnHsDefault')) $('#btnHsDefault').onclick = async () => { if (await saveHotspot({ fallback_ap_password: null }, 'Hotspot back to the default password')) store.del('hspw'); };
}
async function saveHotspot(patch, msg) {
  try {
    await postConfigPatch(patch, 'fallback_ap', 'This firmware has no backup hotspot settings');
    toast(msg); setTimeout(() => loadConfig().then(renderSettings), 1200); return true;
  } catch (e) {
    if (isLockReply(e)) askPassword(!!grillPw); else toast('Not saved: ' + (e.message || e), true);
    loadConfig().then(renderSettings); return false;
  }
}
$('#hsOn').addEventListener('change', (e) => {
  const on = e.target.checked;
  if (!on) {   // turning it off: make sure they know the way back in
    const el = openSheet(`<h2>Turn off the backup hotspot?</h2>
      <div class="hint">If home Wi-Fi goes down, the grill will keep retrying it instead of opening its own hotspot. Nobody nearby can get in, but you can't reach the grill either until home Wi-Fi is back. Its buttons and screen still work.</div>
      <div class="hint">If home Wi-Fi changes for good (new router or password), update the grill first, or reflash it over USB.</div>
      <button class="btn danger block" id="hsOff">Hold to turn off</button>`, () => renderSettings());
    holdButton(el.querySelector('#hsOff'), 900, async () => { closeSheet(); await saveHotspot({ fallback_ap: false }, 'Backup hotspot off'); });
  } else saveHotspot({ fallback_ap: true }, 'Backup hotspot on');
});
function openHotspotPassword() {
  const el = openSheet(`<h2>Backup hotspot password</h2>
    <div class="hint">Used only when the grill can't find home Wi-Fi. 8 to 63 characters. Keep a copy: it's how you'd reach the grill during an outage.</div>
    <label class="field"><span>New password</span><input id="h1" type="password" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
    <label class="field"><span>Again</span><input id="h2" type="password" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
    <label class="switch-row"><span>Show</span><input type="checkbox" id="hsShow"><i></i></label>
    <button class="btn primary block" id="hsSave">Save to grill</button>`);
  const a = el.querySelector('#h1'), b = el.querySelector('#h2');
  el.querySelector('#hsShow').onchange = (e) => { a.type = b.type = e.target.checked ? 'text' : 'password'; };
  el.querySelector('#hsSave').onclick = async () => {
    if (a.value.length < 8 || a.value.length > 63) { toast('8 to 63 characters', true); return; }
    if (a.value !== b.value) { toast("The two don't match", true); return; }
    if (await saveHotspot({ fallback_ap_password: a.value }, 'Hotspot password saved')) { store.set('hspw', a.value); closeSheet(); }
  };
  setTimeout(() => a.focus(), 250);
}

/* ---------------- grill settings: the grill's own config (stock FreeFall and EmberChute) ---------------- */
const PID_FIELDS = [   // key, label, firmware default
  ['gain_p', 'Proportional gain', 5], ['gain_i', 'Integral gain', 0.5], ['gain_d', 'Derivative gain', 1],
  ['integral_limit', 'Integral limit', 100], ['ff_gain', 'Feedforward gain (%/°C)', 0.01685], ['ff_offset', 'Feedforward offset (%)', 2.4908]];
const GS_KEYS = ['lid_switch_enable', 'display_auto_cycle', 'temp_unit_f', 'feedback_thermocouple', 'feedback_probe', 'feedback_combine', ...PID_FIELDS.map((f) => f[0])];
const COMBINE = { average: 'Average', median: 'Median', midrange: 'Midrange' };
function grillSettings(c) {   // null when the firmware doesn't report them all (then the card stays hidden)
  if (!c || !GS_KEYS.every((k) => k in c || k === 'display_auto_cycle')) return null;
  return Object.fromEntries(GS_KEYS.filter((k) => k in c).map((k) => [k, c[k]]));
}
const num6 = (v) => String(+(+v).toPrecision(6));   // the grill stores 32-bit floats: hide their noise
const sameSetting = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= 1e-5 * Math.max(1, Math.abs(a)) : JSON.stringify(a) === JSON.stringify(b));
function sourceText(s) {
  const on = [s.feedback_thermocouple ? 'pit sensor' : null, ...s.feedback_probe.map((p, i) => (p ? 'probe ' + (i + 1) : null))].filter(Boolean);
  return on.join(' + ') + (on.length > 1 ? ' (' + (COMBINE[s.feedback_combine] || s.feedback_combine).toLowerCase() + ')' : '');
}
function renderGrillSettings(g) {
  const s = g && g.gs;
  $('#gsCard').classList.toggle('hidden', !s);
  if (!s) return;
  $('#gsLid').checked = s.lid_switch_enable;
  $('#gsCycleRow').classList.toggle('hidden', !('display_auto_cycle' in s)); $('#gsCycle').checked = !!s.display_auto_cycle;
  $$('#gsUnits button').forEach((b) => b.classList.toggle('on', (b.dataset.f === '1') === s.temp_unit_f));
  $('#gsInfo').innerHTML = `<div>Fan follows</div><div>${esc(sourceText(s))}</div><div>P / I / D</div><div>${num6(s.gain_p)} / ${num6(s.gain_i)} / ${num6(s.gain_d)}</div>`;
}
// Save, then read back: the grill answers before it has applied the change, so "saved" means the grill says so.
let gsBusy = false;
async function saveGrillSettings(patch, msg) {
  if (gsBusy) { renderSettings(); return false; }
  gsBusy = true;
  try {
    await postConfigPatch(patch, 'lid_switch_enable', "This grill doesn't have these settings");
    let ok = false;
    for (let i = 0; i < 4 && !ok; i++) {
      await new Promise((r) => setTimeout(r, 400));
      const c = await api('GET', '/api/config', null, 5000);
      ok = Object.keys(patch).every((k) => sameSetting(patch[k], c[k]));
    }
    if (!ok) throw new Error("the grill didn't keep the change");
    toast(msg); return true;
  } catch (e) {
    if (isLockReply(e)) askPassword(!!grillPw);
    else toast(e instanceof ApiError ? 'Not saved: ' + e.message : "Couldn't confirm the change: " + (e.message || 'no answer from the grill'), true);
    return false;
  } finally { gsBusy = false; await loadConfig(); renderSettings(); poll(); }
}
$('#gsLid').addEventListener('change', (e) => { const on = e.target.checked; saveGrillSettings({ lid_switch_enable: on }, on ? 'Fan stops when a door opens' : 'Fan keeps running with a door open'); });
$('#gsCycle').addEventListener('change', (e) => { const on = e.target.checked; saveGrillSettings({ display_auto_cycle: on }, on ? 'Display cycles through readings' : 'Display stays on one reading'); });
$$('#gsUnits button').forEach((b) => (b.onclick = () => saveGrillSettings({ temp_unit_f: b.dataset.f === '1' }, 'Grill shows ' + b.textContent)));
$('#btnTempControl').onclick = async () => {
  let s;
  try { s = grillSettings(await api('GET', '/api/config', null, 5000)); }   // always edit what the grill has now
  catch (e) { if (isLockReply(e)) askPassword(!!grillPw); else toast("Couldn't reach the grill", true); return; }
  if (!s) { toast("This grill doesn't have these settings", true); return; }
  openTempControl(s);
};

function openTempControl(s) {
  const el = openSheet(`<h2>Temperature control</h2>
    <div class="form-h">Temperature the fan follows</div>
    <label class="switch-row"><span>Pit sensor</span><input type="checkbox" id="tcTc"${s.feedback_thermocouple ? ' checked' : ''}><i></i></label>
    ${s.feedback_probe.map((p, i) => `<label class="switch-row"><span>Probe ${i + 1}</span><input type="checkbox" class="tcP"${p ? ' checked' : ''}><i></i></label>`).join('')}
    <div class="hint">Use a probe only if it hangs in the pit air, never one in meat: the fan would chase the meat's temperature and overheat the pit.</div>
    <label class="field"><span>If more than one is on, use their</span><select id="tcComb">${Object.keys(COMBINE).map((k) => `<option value="${k}"${k === s.feedback_combine ? ' selected' : ''}>${COMBINE[k]}</option>`).join('')}</select></label>
    <div class="form-h">Fan tuning</div>
    <div class="hint">Most people never need these. Change one number at a time.</div>
    ${PID_FIELDS.map(([k, label]) => `<label class="field compact"><span>${label}</span><input type="text" inputmode="${k.startsWith('ff_') ? 'text' : 'decimal'}" autocomplete="off" data-k="${k}" value="${num6(s[k])}"></label>`).join('')}
    <button class="btn block" id="tcDef">Fill in the default tuning</button>
    <button class="btn primary block" id="tcSave">Save to grill</button>`);
  const inputs = [...el.querySelectorAll('[data-k]')];
  el.querySelector('#tcDef').onclick = () => { inputs.forEach((i) => { i.value = PID_FIELDS.find((f) => f[0] === i.dataset.k)[2]; }); toast('Filled in. Tap Save to grill to use them.'); };
  el.querySelector('#tcSave').onclick = async () => {
    const want = { feedback_thermocouple: el.querySelector('#tcTc').checked, feedback_probe: [...el.querySelectorAll('.tcP')].map((x) => x.checked), feedback_combine: el.querySelector('#tcComb').value };
    if (!want.feedback_thermocouple && !want.feedback_probe.some(Boolean)) { toast('Turn on at least one temperature', true); return; }
    for (const i of inputs) {
      const raw = i.value.trim().replace(',', '.'), v = Number(raw), label = PID_FIELDS.find((f) => f[0] === i.dataset.k)[1];
      if (!raw || !Number.isFinite(v) || Math.abs(v) > 10000) { toast(label + ' needs a number', true); i.focus(); return; }
      if (v < 0 && !i.dataset.k.startsWith('ff_')) { toast(label + " can't be negative", true); i.focus(); return; }
      want[i.dataset.k] = raw === num6(s[i.dataset.k]) ? s[i.dataset.k] : v;
    }
    const patch = Object.fromEntries(Object.entries(want).filter(([k, v]) => !sameSetting(v, s[k])));
    if (!Object.keys(patch).length) { closeSheet(); toast('Nothing changed'); return; }
    const btn = el.querySelector('#tcSave'); btn.disabled = true; btn.textContent = 'Saving…';
    if (await saveGrillSettings(patch, 'Temperature control saved')) closeSheet();
    else { btn.disabled = false; btn.textContent = 'Save to grill'; }
  };
}

/* ---------------- grill rescue: reach the grill on its backup hotspot ---------------- */
// After about a minute without home Wi-Fi the grill opens its own hotspot (freefall_800_XXXXXX at 192.168.4.1).
// A browser often can't reach it: Android keeps traffic on mobile data when a Wi-Fi network has no internet.
// On iPhone the app asks iOS to join it (NEHotspotConfiguration).
// The app joins it as an app-only network instead (Grill.joinHotspot), so that can't happen.
const AP_DEFAULT_PW = { gravity_560: 'Gravity560', gravity_800: 'Gravity800', gravity_1150: 'Gravity1150', gravity_xt: 'GravityXT' };
function leaveRescue() { if (rescueOn && NATIVE) Grill.leaveHotspot().catch(() => {}); rescueOn = false; }

function openRescue() {
  if (!NATIVE) {
    openSheet(`<h2>Grill rescue</h2>
      <div class="hint">Join the Wi-Fi network named <b>freefall_…</b> with the hotspot password. Turn mobile data off for a minute, tap <b>Keep</b> or <b>Stay connected</b> if the phone warns about no internet, then open <b>http://${AP_HOST}</b> and pick your home network under Config → WiFi.</div>`);
    return;
  }
  const g = store.get('grillcfg', {}) || {};
  const pw0 = store.get('hspw', '') || (g.fbPwSet ? '' : AP_DEFAULT_PW[g.hw_model || grillModel] || '');
  const el = openSheet(`<h2>Grill rescue</h2>
    <div class="hint">For when the grill can't reach home Wi-Fi: a new router, a new Wi-Fi password, or an outage. After about a minute without home Wi-Fi it opens its own hotspot, <b>freefall_…</b>. The app joins it directly, so mobile data can't get in the way.</div>
    <label class="field"><span>Hotspot password</span><input id="rsPw" type="password" autocapitalize="off" autocomplete="off" spellcheck="false" value="${esc(pw0)}"></label>
    <label class="switch-row"><span>Show</span><input type="checkbox" id="rsShow"><i></i></label>
    <div class="hint">${g.fbPwSet ? 'The private password you set for the backup hotspot.' : 'Unless you set a private one, it is the published default (Gravity800 on a Gravity 800).'}</div>
    <button class="btn primary block" id="rsGo">Connect to the grill's hotspot</button>
    <div id="rsBody"></div>`, leaveRescue);
  const inp = el.querySelector('#rsPw');
  el.querySelector('#rsShow').onchange = (e) => { inp.type = e.target.checked ? 'text' : 'password'; };
  el.querySelector('#rsGo').onclick = async () => {
    const pw = inp.value;
    if (pw.length < 8 || pw.length > 63) { toast('The hotspot password is 8 to 63 characters', true); return; }
    const go = el.querySelector('#rsGo'); go.disabled = true; go.textContent = IOS ? 'Tap Join in the box iOS shows…' : 'Pick the grill in the box Android shows…';
    try {
      await Grill.joinHotspot({ prefix: 'freefall_', password: pw }); rescueOn = true;
      go.textContent = 'Connected to the hotspot';
      await rescueStart(el.querySelector('#rsBody'));
    } catch (e) {
      go.disabled = false; go.textContent = "Connect to the grill's hotspot";
      toast("Didn't join: " + ((e && e.message) || 'is the hotspot up, and is the password right?'), true);
    }
  };
}

async function rescueStart(box) {
  box.innerHTML = '<div class="hint">Talking to the grill…</div>';
  let c;
  try { c = await api('GET', '/api/config', null, 6000, AP_HOST); }
  catch (e) {
    if (isLockReply(e)) { rescueUnlock(box); return; }
    const why = String(e && e.message || e);
    const vpn = /EPERM|not permitted/i.test(why);
    box.innerHTML = `<div class="hint">${vpn ? 'A VPN on this phone is blocking the grill\'s hotspot (it is set to block connections without the VPN). Turn the VPN off for a minute, then try again.' : `Joined, but the grill didn't answer at ${AP_HOST}.`}<br><small>${esc(why)}</small></div><button class="btn block" id="rsRetry">Try again</button>`;
    box.querySelector('#rsRetry').onclick = () => rescueStart(box); return;
  }
  if (!isFreeFall(c)) { box.innerHTML = '<div class="hint">Something answered, but it is not a FreeFall grill.</div>'; return; }
  const w = c.wifi_config || {};
  box.innerHTML = `<div class="kv"><div>Grill</div><div>${esc(modelName(c.hw_model))} · ${esc(fwName(c))} ${esc(c.version || '')}</div>
      <div>Home network saved</div><div>${w.station_mode ? esc(w.ssid) : 'none'}</div></div>
    <div class="form-h">Networks the grill can see</div><div id="rsNets" class="hint">Scanning…</div>`;
  rescueScan(box, c);
}

function rescueUnlock(box) {
  box.innerHTML = `<div class="hint">This grill has a password. Enter it to go on.</div>
    <label class="field"><span>Grill password</span><input id="rsApi" type="password" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
    <button class="btn primary block" id="rsApiGo">Unlock</button>`;
  box.querySelector('#rsApiGo').onclick = async () => {
    const v = box.querySelector('#rsApi').value; if (!v) return;
    const old = grillPw; setGrillPw(v);
    try { await api('GET', '/api/status', null, 5000, AP_HOST); rescueStart(box); }
    catch (e) { setGrillPw(old); toast(isLockReply(e) ? 'Wrong password' : "Couldn't reach the grill", true); }
  };
}

async function rescueScan(box, c) {
  const list = box.querySelector('#rsNets');
  let nets = [];
  try { nets = await api('GET', '/api/wifi_scan', null, 20000, AP_HOST); } catch (e) { /* shown below */ }
  const best = new Map();
  for (const n of Array.isArray(nets) ? nets : []) if (n.ssid && (!best.has(n.ssid) || best.get(n.ssid).signal_strength < n.signal_strength)) best.set(n.ssid, n);
  const saved = (c.wifi_config || {}).ssid;
  const rows = [...best.values()].sort((a, b) => b.signal_strength - a.signal_strength);
  list.className = 'netlist';
  list.innerHTML = (rows.length ? rows.map((n) => `<button class="btn block netrow" data-ssid="${esc(n.ssid)}" data-lock="${n.password_protected ? 1 : 0}">${esc(n.ssid)}${n.password_protected ? ' 🔒' : ''}<span class="sig">${n.ssid === saved ? 'saved · ' : ''}${bars(n.signal_strength)}</span></button>`).join('')
    : '<div class="hint">No networks found.</div>') + '<button class="btn block" id="rsRescan">Scan again</button>';
  list.querySelector('#rsRescan').onclick = () => { list.className = 'hint'; list.textContent = 'Scanning…'; rescueScan(box, c); };
  list.querySelectorAll('.netrow').forEach((b) => (b.onclick = () => rescuePick(box, c, b.dataset.ssid, b.dataset.lock === '1')));
}
const bars = (dbm) => (dbm >= -55 ? '▂▄▆█' : dbm >= -67 ? '▂▄▆' : dbm >= -78 ? '▂▄' : '▂');

function rescuePick(box, c, ssid, locked) {
  const w = c.wifi_config || {};
  const keep = ssid === w.ssid && w.station_mode && w.password_set;
  box.innerHTML = `<div class="form-h">Join ${esc(ssid)}</div>
    ${locked ? `<label class="field"><span>Wi-Fi password</span><input id="rsWpw" type="password" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="${keep ? 'Blank keeps the saved password' : ''}"></label>
    <label class="switch-row"><span>Show</span><input type="checkbox" id="rsWshow"><i></i></label>` : '<div class="hint">Open network: no password.</div>'}
    <button class="btn primary block" id="rsSave">Send to the grill</button><button class="btn block" id="rsBack">Back</button>`;
  const p = box.querySelector('#rsWpw');
  if (p) box.querySelector('#rsWshow').onchange = (e) => { p.type = e.target.checked ? 'text' : 'password'; };
  box.querySelector('#rsBack').onclick = () => rescueStart(box);
  box.querySelector('#rsSave').onclick = async () => {
    const wifi = { station_mode: true, ssid };
    if (!locked) wifi.password = '';
    else if (p.value) { if (p.value.length < 8 || p.value.length > 63) { toast('Wi-Fi passwords are 8 to 63 characters', true); return; } wifi.password = p.value; }
    else if (!keep) { toast('Enter the Wi-Fi password', true); return; }
    const body = Object.assign({}, c, { wifi_config: wifi });
    for (const f of ['api_password_set', 'fallback_ap_password_set', 'hw_model', 'version', 'build_sha', 'build_branch', 'build_time', 'mac_address']) delete body[f];
    box.innerHTML = '<div class="hint">Sending…</div>';
    try { await api('POST', '/api/config', body, 6000, AP_HOST); }
    catch (e) {
      if (e instanceof ApiError) { box.innerHTML = `<div class="hint">The grill refused that: ${esc(e.message)}</div>`; return; }
      /* no answer: it may have switched networks before replying */
    }
    leaveRescue();
    rescueWaitHome(box, ssid, c.mac_address);
  };
}

async function rescueWaitHome(box, ssid, mac) {
  box.innerHTML = `<div class="hint">The grill is joining <b>${esc(ssid)}</b>. Waiting for it on your network…</div>`;
  if (mac && !cfg.mac) { cfg.mac = mac; saveCfg(); }
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    await new Promise((r) => setTimeout(r, 5000));
    try { await api('GET', '/api/status', null, 3000); }
    catch (e) {
      if (!isLockReply(e)) {
        if (Date.now() - t0 < 45000) continue;
        const h = await scanForGrill(cfg.mac, false);   // a new router may have given it a new address
        if (!h) continue;
        if (h !== cfg.host) { cfg.host = h; saveCfg(); }
      }
    }
    box.innerHTML = `<div class="hint">The grill is back on <b>${esc(ssid)}</b> at ${esc(cfg.host)}.</div>`;
    toast('Grill is back online'); loadConfig().then(renderSettings); poll(); loadHistory(); syncWatch();
    return;
  }
  box.innerHTML = `<div class="hint">Not back yet. If the Wi-Fi password was wrong, the grill reopens its hotspot within about 2 minutes. Run Grill rescue again then. Make sure this phone is on <b>${esc(ssid)}</b> too.</div>`;
}

/* ---------------- helpers ---------------- */
function hms(s) { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + String(x).padStart(2, '0') : m + ':' + String(x).padStart(2, '0'); }
function dur(min) { min = Math.round(min); const h = Math.floor(min / 60), m = min % 60; return h ? h + 'h' + (m ? ' ' + m + 'm' : '') : m + 'm'; }
function when(t) { return new Date(t).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }

/* ---------------- tabs + wiring ---------------- */
function showTab(name) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  $$('.tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  if (name === 'cooks') renderCooks();
  if (name === 'settings') renderSettings();
  if (name === 'grill') setTimeout(drawChart, 30);
  window.scrollTo(0, 0);
}
$$('.tabbar button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
$('#actPower').onclick = openPower;
$('#actTemp').onclick = openSetTemp;
$('#btnTarget').onclick = () => { if (!$('#actTemp').disabled) openSetTemp(); };
$('#actTimer').onclick = openTimer;
$('#actPause').onclick = () => control({ fan_pause: !(st && st.fan_pause) }, st && st.fan_pause ? 'Fan resumed' : 'Fan paused');
$('#btnStartCook').onclick = openStartCook;
$('#btnEndCook').onclick = () => confirmEnd();
$('.cb-main').onclick = openActiveCook;
$('#conn').onclick = () => showTab('settings');
$$('#rangeChips button').forEach((b) => { b.classList.toggle('on', +b.dataset.r === rangeS);
  b.onclick = () => { rangeS = +b.dataset.r; store.set('range', rangeS); $$('#rangeChips button').forEach((x) => x.classList.toggle('on', x === b)); drawChart(); }; });
window.addEventListener('resize', drawChart);

chart = new TChart($('#chart'), $('#chartTip'));
render();
loadConfig().then(() => { render(); });
poll();
loadHistory();
setInterval(() => { if (active) renderCookbar(); if (st && st.timer_remaining_s > 0 && !busy) { st.timer_remaining_s--; $('#timerText').textContent = hms(st.timer_remaining_s); } }, 1000);
setInterval(drawChart, 30000);
if (active) syncWatch();
if (IOS) { const h = document.querySelector('#alertsHint'); if (h) h.textContent = 'Alerts come from the phone while EmberChute is open. iPhone pauses apps in the background, so during a cook the screen stays on: keep EmberChute open. The grill keeps its own 12 h history, so the graph fills in either way.'; }
