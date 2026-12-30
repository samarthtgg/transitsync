'use strict';
// driver.js — Driver view: trip start/end controls, capacity meter and Device GPS.
// Shares globals ($, state, api, ICONS, helpers) with app.js.

// ================================================================ DRIVER

function defaultStopFor(direction) {
  const stops = state.routeInfo?.stops || [];
  return direction === 'reverse' ? (stops[stops.length - 1]?.id ?? null) : (stops[0]?.id ?? null);
}

function startOptions(data, direction) {
  if (!state.routeInfo) return data.stops;
  const total = state.routeInfo.route.total_m;
  return data.stops.filter((s) => (direction === 'forward' ? total - s.dist_m : s.dist_m) >= 150);
}

function renderDriver() {
  $('#main').innerHTML = `
  <div class="page-head">
    <div>
      <div class="eyebrow">DRIVER · <span id="drBusName">…</span></div>
      <h1>Namaste, <span>${esc((state.user.name || '').split(' ')[0])}</span></h1>
      <p class="muted">Start a trip, broadcast GPS and watch your seats fill up.</p>
    </div>
    <div id="drStatusBadge"></div>
  </div>
  <div class="driver-grid">
    <section class="panel">
      <div class="panel-head"><h2>Today's trip</h2><span class="muted small">${esc(state.routeInfo?.route.name || '')}</span></div>
      <div id="drBody"></div>
    </section>
    <section class="panel map-panel">
      <div class="panel-head"><h2>Route map</h2><span class="badge badge-cyan"><span class="dot"></span>LIVE</span></div>
      <div id="drMap" class="map"></div>
      <div class="map-legend">
        <span><i class="lg lg-route"></i>Route (OSRM road path)</span>
        <span><i class="lg lg-stop"></i>Stop</span>
        <span><i class="lg lg-bus"></i>Your bus</span>
      </div>
    </section>
  </div>`;

  state.driverDraft = { direction: 'forward', startStopId: defaultStopFor('forward'), mode: 'sim' };
  createBaseMap('drMap');
  $('#main').onclick = onDriverClick;
  $('#main').onchange = onDriverChange;
  startPolling(loadDriver);
}

async function loadDriver() {
  const data = await api('/api/driver/overview');
  state.data = data;
  if (state.user?.role === 'driver' && $('#drBody')) updateDriver(data);
}

function updateDriver(data) {
  const busName = $('#drBusName');
  if (busName) busName.textContent = data.bus ? `${data.bus.name} · ${data.bus.plate_no}` : 'No bus assigned';
  const badge = $('#drStatusBadge');
  if (badge) {
    badge.innerHTML = data.trip
      ? `<span class="pill pill-ok"><span class="dot"></span>Trip #${data.trip.id} live</span>`
      : '<span class="pill pill-muted">Idle · not on a trip</span>';
  }
  const body = $('#drBody');
  if (!body) return;
  if (data.trip) renderDriverActive(data);
  else renderDriverStart(data);
  updateBusMarkers(data.trip ? [data.trip] : []);
  if (data.trip && data.trip.mode === 'gps') ensureGpsRunning();
  else stopGps();
}

function recentTripsHtml(list) {
  if (!list || !list.length) return '';
  return `<div class="recent-trips"><div class="field-label" style="margin:0">Recent trips</div>${list
    .map(
      (r) => `<div class="recent-row"><span><strong>#${r.id}</strong> · ${r.direction === 'forward' ? 'To Almala' : 'To Latur'} · ${r.mode === 'sim' ? 'Sim' : 'GPS'}</span><span>${r.passengers} pax · ${fmtDateTime(r.started_at)}${r.ended_at ? ` → ${fmtTime(r.ended_at)}` : ''}</span></div>`
    )
    .join('')}</div>`;
}

function renderDriverStart(data) {
  const body = $('#drBody');
  if (!body) return;
  if (!data.bus) {
    body.innerHTML = `<div class="empty-state"><strong>No bus is assigned to your account.</strong><span>Ask the transport office to assign a bus and route.</span></div>`;
    return;
  }
  const d = state.driverDraft || (state.driverDraft = { direction: 'forward', startStopId: null, mode: 'sim' });
  const opts = startOptions(data, d.direction);
  if (!opts.some((s) => s.id === d.startStopId)) d.startStopId = opts[0]?.id ?? null;
  const simSpeedup = state.routeInfo?.sim_speedup ?? 10;
  body.innerHTML = `
    <div class="field-label">Direction</div>
    <div class="seg" role="group" aria-label="Direction">
      <button type="button" class="seg-btn ${d.direction === 'forward' ? 'is-active' : ''}" data-action="pick-direction" data-value="forward" aria-pressed="${d.direction === 'forward'}">To Almala</button>
      <button type="button" class="seg-btn ${d.direction === 'reverse' ? 'is-active' : ''}" data-action="pick-direction" data-value="reverse" aria-pressed="${d.direction === 'reverse'}">To Latur</button>
    </div>
    <div class="field-label">Start from stop</div>
    <select data-driver-field="start" aria-label="Start from stop">
      ${opts.map((s) => `<option value="${s.id}" ${s.id === d.startStopId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
    </select>
    <div class="field-label">GPS source</div>
    <div class="radio-cards">
      <label class="radio-card"><input type="radio" name="drive-mode" value="sim" data-driver-field="mode" ${d.mode === 'sim' ? 'checked' : ''}><div><strong>Simulated GPS</strong><small>Moves the bus along the real route at ×${simSpeedup} time-lapse. Best for a demo.</small></div></label>
      <label class="radio-card"><input type="radio" name="drive-mode" value="gps" data-driver-field="mode" ${d.mode === 'gps' ? 'checked' : ''}><div><strong>Device GPS</strong><small>Uses this device's real location. Allow location access when the browser asks.</small></div></label>
    </div>
    <button type="button" class="btn btn-primary btn-lg btn-block" data-action="start-trip">Start trip</button>
    <p class="fine start-note">${esc(data.bus.name)} · ${esc(data.bus.plate_no)} · ${data.bus.capacity} seats · Driver ${esc(data.user.name)}. The trip follows ${esc(data.route?.name || 'the route')} (${data.route ? (data.route.total_m / 1000).toFixed(1) : '—'} km).</p>
    ${recentTripsHtml(data.recent_trips)}`;
}

function renderDriverActive(data) {
  const body = $('#drBody');
  if (!body) return;
  const t = data.trip;
  const fill = Math.round((t.onboard / t.capacity) * 100);
  const meterCls = t.onboard >= t.capacity ? 'is-full' : fill >= 70 ? 'is-high' : '';
  const pax = t.onboard_list.length
    ? t.onboard_list
        .map(
          (p) => `<div class="pax-row"><span class="avatar small">${esc(initials(p.student_name))}</span>
            <span class="pax-names"><strong>${esc(p.student_name)}</strong><small>${esc(p.roll_no || '')} · ${esc(p.stop_name)} · ${fmtTime(p.boarded_at)}</small></span></div>`
        )
        .join('')
    : '<p class="muted small">No students on board yet. They tap their RFID cards at a stop.</p>';
  body.innerHTML = `
    <div class="trip-live">
      <div class="trip-line"><span class="pill pill-ok"><span class="dot"></span>Trip #${t.id} live</span><span class="muted small">started ${fmtTime(t.started_at)} · ${tripDirectionLabel(t)}</span></div>
      <div class="progress"><div class="progress-bar" style="width:${Math.max(3, t.progress_pct)}%"></div></div>
      <div class="trip-foot"><span>${t.progress_pct}% of trip done</span><span>${t.eta_to_end_min} min to end</span></div>
      <div class="trip-meta"><span>${esc(t.bus.name)} · ${esc(t.bus.plate_no)}</span><span>${tripModeLabel(t)}</span><span>Avg ${t.speed_kmh} km/h</span></div>
    </div>
    <div class="capacity">
      <div class="cap-head">
        <div><div class="cap-num"><strong>${t.onboard}</strong><span>/ ${t.capacity}</span></div><small>passengers on board</small></div>
        <div class="cap-right"><strong>${t.seats_left}</strong><small>seats free</small></div>
      </div>
      <div class="meter ${meterCls}"><div class="meter-fill" style="width:${Math.min(100, fill)}%"></div></div>
    </div>
    <h3 class="sec-title">Students on board <span class="count">${t.onboard}</span></h3>
    <div class="pax-list">${pax}</div>
    ${t.mode === 'gps' ? `<p id="gpsNote" class="gps-note">${esc(state.gps.note || 'Device GPS: waiting for the first location ping…')}</p>` : ''}
    <p class="fine" style="margin-top:14px">${t.mode === 'sim' ? `Simulated GPS moves this bus at ${t.speed_kmh} km/h of route time, sped up ×${t.sim_speedup} for the demo.` : "Device GPS sends this browser's location every 3 seconds. Keep this tab open."}</p>
    <button type="button" class="btn btn-danger btn-lg btn-block" data-action="end-trip">End trip &amp; clear passengers</button>
    ${recentTripsHtml(data.recent_trips)}`;
}

async function onDriverClick(e) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const a = btn.dataset.action;
  const d = state.driverDraft;
  if (a === 'pick-direction') {
    if (!d) return;
    d.direction = btn.dataset.value === 'reverse' ? 'reverse' : 'forward';
    d.startStopId = defaultStopFor(d.direction);
    if (state.data) renderDriverStart(state.data);
  } else if (a === 'start-trip') {
    await startDriverTrip(btn);
  } else if (a === 'end-trip') {
    await endDriverTrip(btn);
  }
}

function onDriverChange(e) {
  const f = e.target.closest('[data-driver-field]');
  if (!f || !state.driverDraft) return;
  if (f.dataset.driverField === 'start') state.driverDraft.startStopId = Number(f.value);
  else if (f.dataset.driverField === 'mode') state.driverDraft.mode = f.value === 'gps' ? 'gps' : 'sim';
}

async function startDriverTrip(btn) {
  if (state.actionBusy) return;
  const d = state.driverDraft;
  if (!d) return;
  state.actionBusy = true;
  btn.disabled = true;
  try {
    await api('/api/driver/trips', {
      method: 'POST',
      body: { direction: d.direction, mode: d.mode, start_stop_id: d.startStopId },
    });
    toast(d.mode === 'sim' ? 'Trip started. Simulated GPS is moving the bus.' : 'Trip started. Allow location access to send GPS.', 'ok');
    await loadDriver();
  } catch (err) {
    toast(err.message, 'bad');
    btn.disabled = false;
  } finally {
    state.actionBusy = false;
  }
}

async function endDriverTrip(btn) {
  if (state.actionBusy) return;
  const tripId = state.data?.trip?.id;
  if (!tripId) return;
  if (!window.confirm('End this trip? Everyone on board is marked as alighted.')) return;
  state.actionBusy = true;
  btn.disabled = true;
  try {
    await api(`/api/driver/trips/${tripId}/end`, { method: 'POST' });
    stopGps();
    state.driverDraft = null;
    toast('Trip ended. Everyone is marked off board.', 'ok');
    await loadDriver();
  } catch (err) {
    toast(err.message, 'bad');
    btn.disabled = false;
  } finally {
    state.actionBusy = false;
  }
}

// ---------------------------------------------------------------- device GPS

function setGpsNote(msg) {
  state.gps.note = msg;
  const el = $('#gpsNote');
  if (el) el.textContent = msg;
}

function ensureGpsRunning() {
  if (state.gps.watchId != null || state.gps.timer != null) return;
  if (!('geolocation' in navigator)) {
    setGpsNote('This browser does not give location. End the trip and use Simulated GPS.');
    return;
  }
  state.gps.watchId = navigator.geolocation.watchPosition(
    (pos) => {
      state.gps.lastPos = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    },
    () => {
      setGpsNote('Location access was denied. Allow location, or end the trip and use Simulated GPS.');
    },
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 8000 }
  );
  let lastSent = 0;
  state.gps.timer = setInterval(async () => {
    const trip = state.data?.trip;
    if (!state.gps.lastPos || !trip || trip.mode !== 'gps') return;
    if (Date.now() - lastSent < 2500) return;
    lastSent = Date.now();
    try {
      await api(`/api/driver/trips/${trip.id}/ping`, { method: 'POST', body: state.gps.lastPos });
      setGpsNote(`Device GPS: location sent at ${fmtTime(new Date().toISOString())}.`);
    } catch (err) {
      if (err.code !== 'unauthorized') setGpsNote(err.message);
    }
  }, 3000);
}

function stopGps() {
  if (state.gps.watchId != null && 'geolocation' in navigator) {
    try {
      navigator.geolocation.clearWatch(state.gps.watchId);
    } catch {
      /* ignore */
    }
  }
  clearInterval(state.gps.timer);
  state.gps.watchId = null;
  state.gps.timer = null;
  state.gps.lastPos = null;
  state.gps.note = null;
}
