'use strict';
// app.js — TransitSync client core: state, helpers, API client, auth shell, polling and maps.
// Loaded as a classic script; student.js, driver.js and admin.js share its globals.

const $ = (sel, root = document) => root.querySelector(sel);

const ICONS = {
  bus: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M4 6c0-1.66 3.58-3 8-3s8 1.34 8 3v9a2 2 0 0 1-2 2v1.5a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1V18H9v1.5a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V17a2 2 0 0 1-2-2V6Zm2 1v5h12V7H6Zm1 8a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Zm10 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z"/></svg>',
  card: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2.6"/><path d="M2.5 10h19"/><path d="M6.5 14.5h4"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>',
  cross: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
};

const state = {
  token: localStorage.getItem('ts_token') || null,
  user: null,
  routeInfo: null,
  data: null,
  selectedStopId: null,
  selectedStopAuto: true,
  scan: null,
  scanBusy: false,
  actionBusy: false,
  pollTimer: null,
  pollBusy: false,
  map: null,
  layers: { buses: new Map(), stops: new Map() },
  driverDraft: null,
  gps: { watchId: null, timer: null, lastPos: null, note: null },
  toastTimer: null,
};

// ---------------------------------------------------------------- helpers

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtTime = (iso) =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
const fmtDate = (d) =>
  new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtDateTime = (iso) =>
  `${new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${fmtTime(iso)}`;

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0]).join('').toUpperCase() || '?';
}
const tripDirectionLabel = (t) => (t.direction === 'forward' ? 'Toward Almala' : 'Toward Latur');
const tripModeLabel = (t) => (t.mode === 'sim' ? `Simulated GPS ×${t.sim_speedup}` : 'Device GPS');

function toast(msg, type = 'info') {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.dataset.type = type;
  el.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3200);
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error('Cannot reach the server. Check your connection.'), { code: 'network' });
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* response was not JSON */
  }
  if (res.status === 401 && path !== '/api/auth/login') {
    hardLogout('Your session ended. Please sign in again.');
    throw Object.assign(new Error('Session ended.'), { code: 'unauthorized' });
  }
  if (!res.ok) {
    throw Object.assign(new Error(data?.error || `Request failed (${res.status}).`), {
      code: data?.code,
      status: res.status,
    });
  }
  return data;
}

// ---------------------------------------------------------------- auth / shell

function showLogin() {
  $('#appView').hidden = true;
  $('#loginView').hidden = false;
}

function signedIn(out) {
  state.token = out.token;
  localStorage.setItem('ts_token', out.token);
  state.user = out.user;
  $('#loginPassword').value = '';
  $('#loginError').hidden = true;
  showApp();
}

function hardLogout(message) {
  stopPolling();
  cleanupMap();
  state.token = null;
  state.user = null;
  state.data = null;
  state.routeInfo = null;
  state.selectedStopId = null;
  state.selectedStopAuto = true;
  state.scan = null;
  state.scanBusy = false;
  state.actionBusy = false;
  state.driverDraft = null;
  state.rendered = {};
  localStorage.removeItem('ts_token');
  const main = $('#main');
  if (main) main.innerHTML = '';
  showLogin();
  const errEl = $('#loginError');
  if (errEl) {
    if (message) {
      errEl.textContent = message;
      errEl.hidden = false;
    } else {
      errEl.hidden = true;
    }
  }
}

function initLogin() {
  const form = $('#loginForm');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#loginEmail').value.trim();
    const password = $('#loginPassword').value;
    const errEl = $('#loginError');
    errEl.hidden = true;
    if (!email || !password) {
      errEl.textContent = 'Enter your email and password.';
      errEl.hidden = false;
      return;
    }
    const btn = $('#loginBtn');
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    try {
      const out = await api('/api/auth/login', { method: 'POST', body: { email, password } });
      signedIn(out);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign in';
    }
  });

  document.querySelectorAll('.demo-account').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const email = btn.dataset.email;
      const password = btn.dataset.password;
      $('#loginEmail').value = email;
      $('#loginPassword').value = password;
      const errEl = $('#loginError');
      errEl.hidden = true;
      btn.disabled = true;
      try {
        const out = await api('/api/auth/login', { method: 'POST', body: { email, password } });
        signedIn(out);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });
  });
}

async function boot() {
  initLogin();
  $('#logoutBtn').addEventListener('click', () => hardLogout());
  if (state.token) {
    try {
      const me = await api('/api/auth/me');
      state.user = me.user;
      await showApp();
      return;
    } catch {
      state.token = null;
      localStorage.removeItem('ts_token');
    }
  }
  showLogin();
}

function renderTopbar() {
  const u = state.user;
  const labels = { student: 'Student', driver: 'Driver', admin: 'Admin' };
  const role = $('#tbRole');
  role.textContent = labels[u.role] || u.role;
  role.className = `badge role-${u.role}`;
  $('#tbUser').innerHTML = `<span class="avatar">${esc(initials(u.name))}</span>
    <span class="tb-meta"><strong>${esc(u.name)}</strong><small>${esc(u.email)}</small></span>`;
}

async function showApp() {
  if (!state.user) {
    showLogin();
    return;
  }
  $('#loginView').hidden = true;
  $('#appView').hidden = false;
  renderTopbar();
  try {
    state.routeInfo = await api('/api/route');
  } catch (err) {
    state.routeInfo = null;
    if (err.code === 'unauthorized') return;
  }
  if ($('#appView').hidden || !state.user) return;
  cleanupMap();
  stopPolling();
  state.data = null;
  state.scan = null;
  const role = state.user.role;
  if (role === 'student') renderStudent();
  else if (role === 'driver') renderDriver();
  else renderAdmin();
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------- polling

function stopPolling() {
  clearInterval(state.pollTimer);
  state.pollTimer = null;
  state.pollBusy = false;
  stopGps();
}

function startPolling(fn) {
  stopPolling();
  const tick = async () => {
    if (state.pollBusy) return;
    state.pollBusy = true;
    try {
      await fn();
    } catch {
      /* keep the last good view; 401 is handled inside api() */
    } finally {
      state.pollBusy = false;
    }
  };
  tick();
  state.pollTimer = setInterval(tick, 3000);
}

// ---------------------------------------------------------------- maps

function cleanupMap() {
  if (state.map) {
    try {
      state.map.remove();
    } catch {
      /* ignore */
    }
  }
  state.map = null;
  state.layers = { buses: new Map(), stops: new Map() };
}

function createBaseMap(elId) {
  cleanupMap();
  const el = document.getElementById(elId);
  if (!el) return;
  const info = state.routeInfo;
  if (!window.L) {
    el.innerHTML = '<div class="map-fallback">The map library did not load. Check your internet connection and reload.</div>';
    return;
  }
  if (!info) {
    el.innerHTML = '<div class="map-fallback">Route data is not ready. Reload to try again.</div>';
    return;
  }
  const map = L.map(el, { zoomControl: true, scrollWheelZoom: true });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · Route: OSRM',
  }).addTo(map);
  const latlngs = info.polyline.map(([lat, lng]) => [lat, lng]);
  L.polyline(latlngs, { color: '#04101c', weight: 10, opacity: 0.85, lineCap: 'round' }).addTo(map);
  L.polyline(latlngs, { color: '#22d3ee', weight: 4, opacity: 0.95, lineCap: 'round' }).addTo(map);
  const stopMarkers = new Map();
  for (const s of info.stops) {
    const m = L.circleMarker([s.lat, s.lng], {
      radius: 6,
      color: '#06121f',
      weight: 3,
      fillColor: '#67e8f9',
      fillOpacity: 1,
    });
    m.bindTooltip(`<strong>${esc(s.name)}</strong><br><span class="tt-mr">${esc(s.name_mr || '')}</span>`, {
      direction: 'top',
      offset: [0, -8],
      opacity: 1,
      className: 'ts-tip',
    });
    m.addTo(map);
    stopMarkers.set(s.id, m);
  }
  map.fitBounds(L.latLngBounds(latlngs), { padding: [26, 26] });
  state.map = map;
  state.layers = { buses: new Map(), stops: stopMarkers };
  setTimeout(() => {
    if (state.map === map) map.invalidateSize();
  }, 90);
}

function updateBusMarkers(trips) {
  if (!state.map) return;
  const seen = new Set();
  for (const t of trips || []) {
    seen.add(t.id);
    const existing = state.layers.buses.get(t.id);
    if (existing) {
      existing.setLatLng([t.lat, t.lng]);
      continue;
    }
    const html = `<div class="bus-pin"><span class="bus-tag">${esc(t.bus.name)}</span><span class="bus-ico">${ICONS.bus}</span></div>`;
    const marker = L.marker([t.lat, t.lng], {
      icon: L.divIcon({ className: 'bus-div', html, iconSize: [0, 0] }),
      zIndexOffset: 500,
    });
    marker.bindTooltip(
      `${esc(t.bus.name)} · ${esc(t.driver.name)}<br>${tripDirectionLabel(t)} · ${t.seats_left} seats free`,
      { direction: 'top', offset: [0, -20], className: 'ts-tip' }
    );
    marker.addTo(state.map);
    state.layers.buses.set(t.id, marker);
  }
  for (const [id, m] of [...state.layers.buses]) {
    if (!seen.has(id)) {
      m.remove();
      state.layers.buses.delete(id);
    }
  }
}

function updateStopMarkers(selectedId) {
  if (!state.map) return;
  for (const [id, m] of state.layers.stops) {
    const sel = id === selectedId;
    m.setStyle(
      sel
        ? { radius: 9, color: '#f8fafc', weight: 3, fillColor: '#fbbf24', fillOpacity: 1 }
        : { radius: 6, color: '#06121f', weight: 3, fillColor: '#67e8f9', fillOpacity: 1 }
    );
    if (sel) m.bringToFront();
  }
}
