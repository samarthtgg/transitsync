'use strict';
// admin.js — Admin view: fleet map, buses, students, fees, scan log and add-student dialog.
// Shares globals ($, state, api, ICONS, helpers) with app.js.

// ================================================================ ADMIN

function renderAdmin() {
  const routeName = state.routeInfo?.route.name || 'Route';
  $('#main').innerHTML = `
  <div class="page-head">
    <div>
      <div class="eyebrow">ADMIN · FLEET OPERATIONS</div>
      <h1>Fleet control</h1>
      <p class="muted">Monitor buses, manage students and fees, and watch every RFID scan.</p>
    </div>
    <div class="pill pill-violet" id="adRoutePill">${esc(routeName)}</div>
  </div>
  <div class="admin-stack">
    <div id="adStats" class="stats-row"></div>
    <section class="panel map-panel">
      <div class="panel-head"><h2>Live fleet map</h2><span id="adMapNote" class="muted small">Loading…</span></div>
      <div id="adMap" class="map"></div>
      <div class="map-legend">
        <span><i class="lg lg-route"></i>Route (OSRM road path)</span>
        <span><i class="lg lg-stop"></i>Stop</span>
        <span><i class="lg lg-bus"></i>Bus on a trip</span>
      </div>
    </section>
    <section class="panel">
      <div class="panel-head"><h2>Buses</h2><span class="muted small">Change capacity, then press Save</span></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Bus</th><th>Driver</th><th>Capacity</th><th>Status</th><th>On board</th><th>Free</th></tr></thead>
          <tbody id="adFleet"></tbody>
        </table>
      </div>
    </section>
    <div class="admin-row">
      <section class="panel">
        <div class="panel-head"><h2>Students</h2><button type="button" class="btn btn-sm btn-primary" data-action="open-add-student">+ Add student</button></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Student</th><th>Card UID</th><th>Fee</th><th>On board</th><th></th></tr></thead>
            <tbody id="adStudents"></tbody>
          </table>
        </div>
      </section>
      <section class="panel">
        <div class="panel-head"><h2>RFID scan log</h2><span class="muted small">Last 40 scans</span></div>
        <div class="table-wrap table-log">
          <table class="data-table">
            <thead><tr><th>Time</th><th>Student</th><th>Stop</th><th>Result</th><th>Detail</th></tr></thead>
            <tbody id="adLogs"></tbody>
          </table>
        </div>
      </section>
    </div>
  </div>
  <dialog id="addStudentDlg" class="dialog" aria-label="Add student">
    <form id="addStudentForm" novalidate>
      <div class="dialog-head"><h3>Add student</h3><button type="button" class="icon-btn" data-action="close-add-student" aria-label="Close">✕</button></div>
      <div class="form-grid">
        <label>Full name<input name="name" required maxlength="60" placeholder="e.g. Meera Kale"></label>
        <label>Roll number<input name="roll_no" required maxlength="20" placeholder="CE-2023-052"></label>
        <label>Email<input name="email" type="email" required maxlength="80" placeholder="name@viet.edu"></label>
        <label>RFID card UID<input name="rfid_uid" required maxlength="20" placeholder="TS-1006"></label>
        <label>Fee status<select name="fee_status"><option value="unpaid">Unpaid</option><option value="paid">Paid</option></select></label>
        <label>Password<input name="password" required minlength="6" maxlength="60" value="student123"></label>
      </div>
      <div id="asError" class="form-error" role="alert" hidden></div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-ghost" data-action="close-add-student">Cancel</button>
        <button type="submit" class="btn btn-primary">Add student</button>
      </div>
    </form>
  </dialog>`;

  createBaseMap('adMap');
  state.rendered = {};
  $('#main').onclick = onAdminClick;

  const form = $('#addStudentForm');
  if (form) {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const errEl = $('#asError');
      errEl.hidden = true;
      const fd = new FormData(form);
      const body = {
        name: fd.get('name'),
        roll_no: fd.get('roll_no'),
        email: fd.get('email'),
        rfid_uid: fd.get('rfid_uid'),
        fee_status: fd.get('fee_status'),
        password: fd.get('password'),
      };
      const submit = form.querySelector('button[type="submit"]');
      if (submit) {
        submit.disabled = true;
        submit.textContent = 'Adding…';
      }
      try {
        const out = await api('/api/admin/students', { method: 'POST', body });
        const dlg = $('#addStudentDlg');
        if (dlg) dlg.close();
        toast(`${out.student.name} added. Card ${out.student.rfid_uid}.`, 'ok');
        await loadAdmin();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
        if (submit) {
          submit.disabled = false;
          submit.textContent = 'Add student';
        }
      }
    };
  }
  const dlg = $('#addStudentDlg');
  if (dlg) {
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
  }
  startPolling(loadAdmin);
}

async function loadAdmin() {
  const data = await api('/api/admin/overview');
  state.data = data;
  if (state.user?.role === 'admin' && $('#adStats')) updateAdmin(data);
}

function updateAdmin(data) {
  const rendered = state.rendered || (state.rendered = {});
  const st = $('#adStats');
  const s = data.stats;
  if (st) {
    const html = `
      <div class="stat accent-cyan"><div class="stat-label">Buses running</div><div class="stat-num">${s.active_buses} <small>/ ${s.total_buses}</small></div><div class="stat-sub">on the road now</div></div>
      <div class="stat accent-green"><div class="stat-label">Students on board</div><div class="stat-num">${s.onboard}</div><div class="stat-sub">across active trips</div></div>
      <div class="stat accent-cyan"><div class="stat-label">Seats free</div><div class="stat-num">${s.seats_free}</div><div class="stat-sub">in running buses</div></div>
      <div class="stat ${s.fee_dues ? 'accent-amber' : 'accent-green'}"><div class="stat-label">Fee dues</div><div class="stat-num">${s.fee_dues}</div><div class="stat-sub">of ${s.students} students</div></div>
      <div class="stat accent-violet"><div class="stat-label">Scans today</div><div class="stat-num">${s.scans_today}</div><div class="stat-sub">${s.approved_today} approved · ${s.denied_today} denied</div></div>`;
    if (rendered.stats !== html) { st.innerHTML = html; rendered.stats = html; }
  }
  const pill = $('#adRoutePill');
  if (pill && data.route) pill.textContent = `${data.route.name} · ${(data.route.total_m / 1000).toFixed(1)} km`;
  const note = $('#adMapNote');
  if (note) {
    note.textContent = data.active_trips.length
      ? `${data.active_trips.length} bus${data.active_trips.length > 1 ? 'es' : ''} moving now`
      : 'No bus is moving right now';
  }
  updateBusMarkers(data.active_trips);

  const fleet = $('#adFleet');
  if (fleet && !fleet.contains(document.activeElement)) {
    const html = data.buses.length
      ? data.buses
          .map((b) => {
            const t = b.trip;
            return `<tr>
              <td><strong>${esc(b.name)}</strong><small class="cell-sub">${esc(b.plate_no)}</small></td>
              <td>${esc(b.driver ? b.driver.name : '—')}</td>
              <td><div class="cap-edit"><input type="number" min="1" max="80" step="1" value="${b.capacity}" data-cap-input="${b.id}" aria-label="Capacity for ${esc(b.name)}"><button type="button" class="btn btn-xs btn-ghost" data-action="save-capacity" data-bus="${b.id}">Save</button></div></td>
              <td>${t ? `<span class="pill pill-ok"><span class="dot"></span>Running</span><small class="cell-sub">Trip #${t.id} · ${tripDirectionLabel(t)}</small>` : '<span class="pill pill-muted">Idle</span>'}</td>
              <td>${t ? `${t.onboard}<small class="cell-sub">of ${b.capacity}</small>` : '<span class="muted">—</span>'}</td>
              <td>${t ? `${t.seats_left}` : '<span class="muted">—</span>'}</td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="6" class="empty-row">No buses yet.</td></tr>';
    if (rendered.fleet !== html) { fleet.innerHTML = html; rendered.fleet = html; }
  }

  const students = $('#adStudents');
  if (students) {
    const html = data.students.length
      ? data.students
          .map((st) => {
            const feeSub = st.fee_ok
              ? `valid till ${fmtDate(st.fee_valid_till)}`
              : st.fee_valid_till
                ? `expired ${fmtDate(st.fee_valid_till)}`
                : 'not paid yet';
            return `<tr>
              <td><strong>${esc(st.name)}</strong><small class="cell-sub">${esc(st.roll_no || '')} · ${esc(st.email)}</small></td>
              <td><span class="mono">${esc(st.rfid_uid || '—')}</span></td>
              <td>${st.fee_ok ? '<span class="pill pill-ok">Paid</span>' : '<span class="pill pill-bad">Unpaid</span>'}<small class="cell-sub">${esc(feeSub)}</small></td>
              <td>${st.onboard ? `<span class="pill pill-cyan">${esc(st.onboard.bus_name)}</span><small class="cell-sub">${esc(st.onboard.stop_name)} · ${fmtTime(st.onboard.boarded_at)}</small>` : '<span class="muted">—</span>'}</td>
              <td><button type="button" class="btn btn-xs ${st.fee_ok ? 'btn-ghost' : 'btn-primary'}" data-action="fee" data-id="${st.id}" data-to="${st.fee_ok ? 'unpaid' : 'paid'}">${st.fee_ok ? 'Mark unpaid' : 'Mark paid'}</button></td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="5" class="empty-row">No students yet.</td></tr>';
    if (rendered.students !== html) { students.innerHTML = html; rendered.students = html; }
  }

  const logs = $('#adLogs');
  if (logs) {
    const html = data.logs.length
      ? data.logs
          .map(
            (l) => `<tr>
              <td class="mono nowrap">${fmtTime(l.ts)}</td>
              <td>${esc(l.student_name || 'Unknown card')}<small class="cell-sub mono">${esc(l.rfid_uid || '—')}</small></td>
              <td>${esc(l.stop_name || '—')}</td>
              <td>${l.result === 'approved' ? '<span class="pill pill-ok">Approved</span>' : '<span class="pill pill-bad">Denied</span>'}</td>
              <td><span class="cell-msg">${esc(l.message)}</span></td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="empty-row">No RFID scans yet. Tap a card from the Student dashboard.</td></tr>';
    if (rendered.logs !== html) { logs.innerHTML = html; rendered.logs = html; }
  }
}

async function onAdminClick(e) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const a = btn.dataset.action;
  if (a === 'fee') await toggleFee(btn);
  else if (a === 'save-capacity') await saveCapacity(btn);
  else if (a === 'open-add-student') openAddStudent();
  else if (a === 'close-add-student') {
    const dlg = $('#addStudentDlg');
    if (dlg) dlg.close();
  }
}

async function toggleFee(btn) {
  if (state.actionBusy) return;
  const id = Number(btn.dataset.id);
  const to = btn.dataset.to === 'paid' ? 'paid' : 'unpaid';
  state.actionBusy = true;
  btn.disabled = true;
  try {
    const out = await api(`/api/admin/students/${id}/fee`, { method: 'PATCH', body: { fee_status: to } });
    toast(`${out.student.name}: fee marked ${to}.`, 'ok');
    await loadAdmin();
  } catch (err) {
    toast(err.message, 'bad');
    btn.disabled = false;
  } finally {
    state.actionBusy = false;
  }
}

async function saveCapacity(btn) {
  if (state.actionBusy) return;
  const busId = Number(btn.dataset.bus);
  const row = btn.closest('tr');
  const input = row?.querySelector('input[data-cap-input]');
  const capacity = Number(input?.value);
  if (!Number.isInteger(capacity)) {
    toast('Enter a whole number for capacity.', 'bad');
    return;
  }
  state.actionBusy = true;
  btn.disabled = true;
  try {
    const out = await api(`/api/admin/buses/${busId}`, { method: 'PATCH', body: { capacity } });
    toast(`${out.bus.name}: capacity set to ${out.bus.capacity}.`, 'ok');
    if (input) input.blur();
    await loadAdmin();
  } catch (err) {
    toast(err.message, 'bad');
    const b = (state.data?.buses || []).find((x) => x.id === busId);
    if (input && b) input.value = b.capacity;
    btn.disabled = false;
  } finally {
    state.actionBusy = false;
  }
}

function openAddStudent() {
  const dlg = $('#addStudentDlg');
  const form = $('#addStudentForm');
  if (!dlg || !form) return;
  form.reset();
  form.elements.password.value = 'student123';
  $('#asError').hidden = true;
  dlg.showModal();
}
