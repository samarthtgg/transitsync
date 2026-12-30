'use strict';
// student.js — Student view: ETA card, stop list, RFID tap and tap out.
// Shares globals ($, state, api, ICONS, helpers) with app.js.

// ================================================================ STUDENT

function bestForStop(trips, stopId) {
  let best = null;
  for (const t of trips || []) {
    const eta = t.etas ? t.etas[stopId] : null;
    if (eta == null) continue;
    if (!best || eta < best.eta) best = { eta, trip: t };
  }
  return best;
}

function ensureSelectedStop(data) {
  const exists = (id) => data.stops.some((s) => s.id === id);
  if (!exists(state.selectedStopId)) {
    state.selectedStopId = null;
    state.selectedStopAuto = true;
  }
  if (state.selectedStopAuto) {
    const curHasEta = state.selectedStopId ? !!bestForStop(data.trips, state.selectedStopId) : false;
    if (!curHasEta) {
      const ahead = data.stops.find((s) => bestForStop(data.trips, s.id));
      state.selectedStopId = ahead ? ahead.id : exists(state.selectedStopId) ? state.selectedStopId : data.stops[0]?.id ?? null;
    }
  }
  return data.stops.find((s) => s.id === state.selectedStopId) || null;
}

function renderStudent() {
  const first = esc((state.user.name || '').split(' ')[0]);
  $('#main').innerHTML = `
  <div class="page-head">
    <div>
      <div class="eyebrow">STUDENT · <span id="stRouteName">${esc(state.routeInfo?.route.name || 'Route')}</span></div>
      <h1>Hi, <span>${first}</span> 👋</h1>
      <p class="muted">Tap your RFID card, check your ETA and track your bus live.</p>
    </div>
    <div id="stFeeBadge"></div>
  </div>
  <div class="student-grid">
    <section class="panel">
      <div class="panel-head"><h2>Your bus</h2><span class="badge badge-cyan"><span class="dot"></span>LIVE</span></div>
      <div id="stEtaCard" class="eta-card" aria-live="polite"></div>
      <hr class="rule">
      <div class="stop-head"><h3>Where are you boarding?</h3><span id="stStopSelLabel" class="muted small"></span></div>
      <div id="stStopList" class="stop-list"></div>
      <div id="stAction" class="action-area"></div>
      <div id="stScan" class="scan-result" aria-live="polite" hidden></div>
    </section>
    <div class="stack">
      <section class="panel map-panel">
        <div class="panel-head"><h2>Live map</h2><span class="muted small">${esc(state.routeInfo?.route.name || '')}</span></div>
        <div id="stMap" class="map"></div>
        <div class="map-legend">
          <span><i class="lg lg-route"></i>Route (OSRM road path)</span>
          <span><i class="lg lg-stop"></i>Stop</span>
          <span><i class="lg lg-bus"></i>Bus</span>
        </div>
      </section>
      <section class="panel">
        <div class="panel-head"><h2>Recent trips</h2></div>
        <div id="stHistory" class="history"></div>
      </section>
    </div>
  </div>`;

  state.selectedStopId = null;
  state.selectedStopAuto = true;
  state.scan = null;
  createBaseMap('stMap');
  $('#main').onclick = onStudentClick;
  startPolling(loadStudent);
}

async function loadStudent() {
  const data = await api('/api/student/overview');
  state.data = data;
  if (state.user?.role === 'student' && $('#stEtaCard')) updateStudent(data);
}

function updateStudent(data) {
  const u = data.user;
  const feeEl = $('#stFeeBadge');
  if (feeEl) {
    feeEl.innerHTML = u.fee_ok
      ? `<span class="pill pill-ok">${ICONS.check} Fee paid · valid till ${esc(fmtDate(u.fee_valid_till))}</span>`
      : `<span class="pill pill-bad">${ICONS.cross} Fee unpaid · visit the transport office</span>`;
  }
  const routeName = $('#stRouteName');
  if (routeName) routeName.textContent = data.route.name;

  const sel = ensureSelectedStop(data);
  renderStudentEta(data, sel);
  renderStudentStops(data, sel);
  renderStudentAction(data, sel);
  renderStudentScan();
  renderStudentHistory(data);
  updateBusMarkers(data.trips);
  updateStopMarkers(state.selectedStopId);
}

function renderStudentEta(data, sel) {
  const el = $('#stEtaCard');
  if (!el) return;
  const mt = data.my_trip;
  if (mt) {
    const t = data.trips.find((x) => x.id === mt.trip_id);
    el.innerHTML = `
      <div class="eta-onboard">
        <div class="eta-top">
          <div>
            <span class="pill pill-ok"><span class="dot"></span>ON BOARD</span>
            <div class="eta-num" style="margin-top:8px"><span class="big">${esc(mt.bus_name)}</span></div>
            <p class="muted small" style="margin-top:4px">You boarded at <strong>${esc(mt.stop_name)}</strong> at ${fmtTime(mt.boarded_at)}. ${mt.direction === 'forward' ? 'Toward Almala' : 'Toward Latur'}.</p>
          </div>
          ${t ? `<div class="eta-side"><span class="pill pill-cyan">${t.seats_left} seats free</span><span class="muted small">${esc(t.driver.name)} · ${tripModeLabel(t)}</span></div>` : ''}
        </div>
        ${t ? `<div class="progress"><div class="progress-bar" style="width:${Math.max(3, t.progress_pct)}%"></div></div>
        <div class="eta-meta"><span>${t.progress_pct}% of trip done</span><span>${t.eta_to_end_min} min to trip end</span></div>` : ''}
      </div>`;
    return;
  }
  if (!data.trips.length) {
    el.innerHTML = `<div class="empty-state"><strong>No bus is running right now.</strong><span>A driver starts a trip from the Driver dashboard. This board refreshes by itself every 3 seconds.</span></div>`;
    return;
  }
  if (!sel) {
    el.innerHTML = '';
    return;
  }
  const best = bestForStop(data.trips, sel.id);
  if (!best) {
    el.innerHTML = `<div class="empty-state"><strong>The bus has passed ${esc(sel.name)}.</strong><span>Pick the next stop on the list, or wait for the next trip.</span></div>`;
    return;
  }
  const t = best.trip;
  const eta = best.eta;
  el.innerHTML = `
    <div class="eta-top">
      <div>
        <div class="eta-label">Next bus to <strong>${esc(sel.name)}</strong></div>
        <div class="eta-num">${eta <= 0 ? '<span class="big">Now</span><span class="unit">arriving</span>' : `<span class="big">${eta}</span><span class="unit">min</span>`}</div>
      </div>
      <div class="eta-side">
        ${t.seats_left > 0 ? `<span class="pill pill-ok">${t.seats_left} seats free</span>` : '<span class="pill pill-bad">Bus full</span>'}
        <span class="muted small">${esc(t.bus.name)} · ${esc(t.driver.name)}</span>
      </div>
    </div>
    <div class="progress"><div class="progress-bar" style="width:${Math.max(3, t.progress_pct)}%"></div></div>
    <div class="eta-meta"><span>${tripDirectionLabel(t)}</span><span>${tripModeLabel(t)}</span><span>${t.progress_pct}% of trip done</span><span>${t.eta_to_end_min} min to trip end</span></div>`;
}

function renderStudentStops(data, sel) {
  const list = $('#stStopList');
  if (!list) return;
  const label = $('#stStopSelLabel');
  if (label) label.textContent = sel ? `Boarding at ${sel.name}` : 'Pick a stop';
  list.innerHTML = data.stops
    .map((s) => {
      const b = bestForStop(data.trips, s.id);
      let eta;
      if (!data.trips.length) eta = '<span class="eta-pill muted">—</span>';
      else if (!b) eta = '<span class="eta-pill eta-passed">Passed</span>';
      else eta = `<span class="eta-pill">${b.eta <= 0 ? 'Arriving' : `${b.eta} min`}</span>`;
      const active = s.id === state.selectedStopId;
      return `<button type="button" class="stop-item ${active ? 'is-selected' : ''}" data-action="select-stop" data-stop-id="${s.id}" aria-pressed="${active}">
        <span class="stop-dot" aria-hidden="true"></span>
        <span class="stop-names"><strong>${esc(s.name)}</strong><small>${esc(s.name_mr || '')}</small></span>
        ${eta}
      </button>`;
    })
    .join('');
}

function renderStudentAction(data, sel) {
  const el = $('#stAction');
  if (!el) return;
  const u = data.user;
  if (data.my_trip) {
    el.innerHTML = `<div class="onboard-box">
      <div class="onboard-row"><span class="pill pill-ok"><span class="dot"></span>On board</span><span class="muted small">${esc(data.my_trip.bus_name)} · since ${fmtTime(data.my_trip.boarded_at)}</span></div>
      <button type="button" class="btn btn-ghost btn-block" data-action="alight">Tap out (I got off)</button>
    </div>`;
    return;
  }
  const note = u.fee_ok
    ? 'The reader sends your card UID. The server checks fee, route and seats before it approves entry.'
    : 'Your fee is unpaid. The reader will deny entry until the transport office marks it paid.';
  el.innerHTML = `
    <button type="button" class="tap-btn" data-action="tap" ${sel ? '' : 'disabled'}>
      <span class="tap-ico" aria-hidden="true">${ICONS.card}</span>
      <span class="tap-text"><strong>Tap RFID card</strong><small>Card ${esc(u.rfid_uid || '—')}${sel ? ` · boarding at ${esc(sel.name)}` : ''}</small></span>
      <span class="tap-arrow" aria-hidden="true">${ICONS.arrow}</span>
    </button>
    <p class="fine">${note}</p>`;
}

function renderStudentScan() {
  const box = $('#stScan');
  if (!box) return;
  const r = state.scan;
  if (!r) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const ok = r.result === 'approved';
  box.hidden = false;
  box.className = `scan-result ${ok ? 'is-ok' : 'is-bad'}`;
  box.innerHTML = `<div class="scan-ico" aria-hidden="true">${ok ? ICONS.check : ICONS.cross}</div>
    <div><strong>${ok ? 'Entry approved' : 'Entry denied'}</strong><p>${esc(r.message)}</p>
    <small>${ok ? `ETA ${r.eta_min} min · ${r.seats_left} seats still free` : `Code: ${esc(r.code)}`}</small></div>`;
}

function renderStudentHistory(data) {
  const el = $('#stHistory');
  if (!el) return;
  if (!data.history.length) {
    el.innerHTML = '<p class="muted small">No trips yet. Tap your card to board.</p>';
    return;
  }
  el.innerHTML = data.history
    .map(
      (h) => `<div class="hist-row"><span class="hist-ico" aria-hidden="true">${ICONS.bus}</span>
        <span><strong>${esc(h.bus_name)}</strong><small>${esc(h.stop_name)} · ${fmtDateTime(h.boarded_at)}${h.alighted_at ? ` → ${fmtTime(h.alighted_at)}` : ''}</small></span></div>`
    )
    .join('');
}

async function onStudentClick(e) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'select-stop') {
    state.selectedStopId = Number(btn.dataset.stopId);
    state.selectedStopAuto = false;
    if (state.data) updateStudent(state.data);
  } else if (action === 'tap') {
    await doTap(btn);
  } else if (action === 'alight') {
    await doAlight(btn);
  }
}

async function doTap(btn) {
  if (state.scanBusy) return;
  if (!state.selectedStopId) {
    toast('Select a boarding stop first.', 'bad');
    return;
  }
  state.scanBusy = true;
  btn.disabled = true;
  try {
    const res = await api('/api/rfid/scan', {
      method: 'POST',
      body: { rfid_uid: state.user.rfid_uid, stop_id: state.selectedStopId },
    });
    state.scan = res;
    if (res.result === 'approved') toast(`Entry approved. ${res.bus_name} arrives in ${res.eta_min} min.`, 'ok');
    await loadStudent();
  } catch (err) {
    toast(err.message, 'bad');
    btn.disabled = false;
  } finally {
    state.scanBusy = false;
  }
}

async function doAlight(btn) {
  if (state.scanBusy) return;
  state.scanBusy = true;
  btn.disabled = true;
  try {
    const res = await api('/api/student/alight', { method: 'POST' });
    state.scan = null;
    toast(res.message, 'ok');
    await loadStudent();
  } catch (err) {
    toast(err.message, 'bad');
    btn.disabled = false;
  } finally {
    state.scanBusy = false;
  }
}
