// server.js — TransitSync API and static file server.
import express from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3002;
const SECRET = process.env.SESSION_SECRET || 'transitsync-demo-secret-change-me';
const TOKEN_TTL_MS = 7 * 24 * 3600 * 1000;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '50kb' }));
app.use(express.static(join(__dirname, 'public')));

// ---------------------------------------------------------------- helpers

function fail(res, status, code, error) {
  return res.status(status).json({ error, code });
}

function signToken(user) {
  const payload = Buffer.from(
    JSON.stringify({ uid: user.id, exp: Date.now() + TOKEN_TTL_MS })
  ).toString('base64url');
  const sig = createHmac('sha256', SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function readToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const want = createHmac('sha256', SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(want);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!data.uid || !data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const data = readToken(token);
  const user = data ? store.getUserRow(data.uid) : null;
  if (!user) return fail(res, 401, 'unauthorized', 'Please sign in again.');
  req.user = user;
  next();
}

function allow(...roles) {
  return (req, res, next) => {
    if (roles.includes(req.user.role)) return next();
    return fail(res, 403, 'forbidden', 'You do not have access to this area.');
  };
}

// ---------------------------------------------------------------- auth

app.get('/api/health', (req, res) => {
  res.json({ ok: true, app: 'TransitSync', time: new Date().toISOString() });
});

app.post('/api/auth/login', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password) {
    return fail(res, 400, 'bad_request', 'Enter your email and password.');
  }
  const row = store.findUserByEmail(email);
  if (!row || !store.verifyPassword(password, row.password_hash)) {
    return fail(res, 401, 'bad_credentials', 'Email or password is not correct.');
  }
  res.json({ token: signToken(row), user: store.publicUser(row) });
});

app.get('/api/auth/me', auth, (req, res) => {
  res.json({ user: store.publicUser(req.user) });
});

app.get('/api/route', auth, (req, res) => {
  const info = store.routeInfo();
  if (!info) return fail(res, 404, 'no_route', 'No route is configured.');
  res.json(info);
});

// ---------------------------------------------------------------- student

app.get('/api/student/overview', auth, allow('student'), (req, res) => {
  const data = store.studentOverview(req.user.id);
  if (!data) return fail(res, 404, 'not_found', 'Student not found.');
  res.json(data);
});

// RFID tap. Students can only use their own card. Admins can simulate any card
// (useful to test the fee / route / capacity rules from the admin desk).
app.post('/api/rfid/scan', auth, allow('student', 'admin'), (req, res) => {
  let rfidUid = String(req.body?.rfid_uid || '').trim().toUpperCase();
  if (req.user.role === 'student') {
    if (rfidUid && rfidUid !== req.user.rfid_uid) {
      return fail(res, 403, 'forbidden', 'This card does not belong to your account.');
    }
    rfidUid = req.user.rfid_uid || '';
  }
  const stopId = Number(req.body?.stop_id);
  if (!rfidUid) return fail(res, 400, 'bad_request', 'Card UID is missing.');
  if (!Number.isInteger(stopId) || stopId <= 0) {
    return fail(res, 400, 'bad_request', 'Select a boarding stop.');
  }
  res.json(store.scanRfid({ rfidUid, stopId }));
});

app.post('/api/student/alight', auth, allow('student'), (req, res) => {
  const out = store.alightStudent(req.user.id);
  if (!out) return fail(res, 404, 'not_boarded', 'You are not on board right now.');
  res.json(out);
});

// ---------------------------------------------------------------- driver

app.get('/api/driver/overview', auth, allow('driver'), (req, res) => {
  const data = store.driverOverview(req.user.id);
  if (!data) return fail(res, 404, 'not_found', 'Driver not found.');
  res.json(data);
});

app.post('/api/driver/trips', auth, allow('driver'), (req, res) => {
  const direction = req.body?.direction;
  if (direction !== 'forward' && direction !== 'reverse') {
    return fail(res, 400, 'bad_request', 'Choose a travel direction.');
  }
  const mode = req.body?.mode;
  if (mode !== 'sim' && mode !== 'gps') {
    return fail(res, 400, 'bad_request', 'Choose Simulated GPS or Device GPS.');
  }
  const startStopId =
    req.body?.start_stop_id === null || req.body?.start_stop_id === undefined
      ? null
      : Number(req.body.start_stop_id);
  const out = store.startTrip({
    driverId: req.user.id,
    direction,
    mode,
    startStopId,
  });
  if (!out.ok) return fail(res, out.status || 400, out.code, out.error);
  res.status(201).json({ trip: out.trip });
});

app.post('/api/driver/trips/:id/ping', auth, allow('driver'), (req, res) => {
  const tripId = Number(req.params.id);
  const lat = Number(req.body?.lat);
  const lng = Number(req.body?.lng);
  if (
    !Number.isFinite(tripId) ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    Math.abs(lat) > 90 ||
    Math.abs(lng) > 180
  ) {
    return fail(res, 400, 'bad_request', 'GPS coordinates are not valid.');
  }
  const out = store.pingTrip({ driverId: req.user.id, tripId, lat, lng });
  if (!out.ok) return fail(res, out.status || 400, out.code, out.error);
  res.json({ trip: out.trip });
});

app.post('/api/driver/trips/:id/end', auth, allow('driver'), (req, res) => {
  const tripId = Number(req.params.id);
  if (!Number.isFinite(tripId)) return fail(res, 400, 'bad_request', 'Trip id is not valid.');
  const out = store.endTrip({ driverId: req.user.id, tripId });
  if (!out.ok) return fail(res, out.status || 400, out.code, out.error);
  res.json({ trip: out.trip });
});

// ---------------------------------------------------------------- admin

app.get('/api/admin/overview', auth, allow('admin'), (req, res) => {
  res.json(store.adminOverview());
});

app.patch('/api/admin/students/:id/fee', auth, allow('admin'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return fail(res, 400, 'bad_request', 'Student id is not valid.');
  const out = store.setStudentFee(id, req.body?.fee_status);
  if (!out.ok) return fail(res, out.status || 400, out.code, out.error);
  res.json({ student: out.student });
});

app.post('/api/admin/students', auth, allow('admin'), (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const rollNo = String(b.roll_no || '').trim().toUpperCase();
  const email = String(b.email || '').trim().toLowerCase();
  const rfidUid = String(b.rfid_uid || '').trim().toUpperCase();
  const password = String(b.password || 'student123');
  const feeStatus = b.fee_status === 'paid' ? 'paid' : 'unpaid';

  if (name.length < 2 || name.length > 60) {
    return fail(res, 400, 'bad_request', 'Name must be 2 to 60 characters.');
  }
  if (rollNo.length < 2 || rollNo.length > 20) {
    return fail(res, 400, 'bad_request', 'Roll number must be 2 to 20 characters.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 80) {
    return fail(res, 400, 'bad_request', 'Enter a valid email address.');
  }
  if (!/^[A-Z0-9][A-Z0-9-]{3,19}$/.test(rfidUid)) {
    return fail(res, 400, 'bad_request', 'Card UID must be 4 to 20 letters, digits or dashes (for example TS-1006).');
  }
  if (password.length < 6 || password.length > 60) {
    return fail(res, 400, 'bad_request', 'Password must be 6 to 60 characters.');
  }
  const out = store.createStudent({
    name,
    roll_no: rollNo,
    email,
    rfid_uid: rfidUid,
    password,
    fee_status: feeStatus,
  });
  if (!out.ok) return fail(res, out.status || 400, out.code, out.error);
  res.status(201).json({ student: out.student });
});

app.patch('/api/admin/buses/:id', auth, allow('admin'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return fail(res, 400, 'bad_request', 'Bus id is not valid.');
  const out = store.setBusCapacity(id, req.body?.capacity);
  if (!out.ok) return fail(res, out.status || 400, out.code, out.error);
  res.json({ bus: out.bus });
});

// ---------------------------------------------------------------- errors

app.use('/api', (req, res) => {
  fail(res, 404, 'not_found', 'API route not found.');
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number(err?.status || err?.statusCode) || 500;
  if (status >= 500) console.error(err);
  const message =
    status === 500
      ? 'Something went wrong on the server.'
      : String(err?.message || 'The request is not valid.');
  fail(res, status, status === 500 ? 'server_error' : 'bad_request', message);
});

// ---------------------------------------------------------------- start

const startedDemoTrip = store.ensureDemoTrip();
app.listen(PORT, '0.0.0.0', () => {
  console.log(`TransitSync is running on http://localhost:${PORT}`);
  console.log(`Database: ${store.DB_PATH}`);
  if (startedDemoTrip) console.log('No active trip was found, so a simulated demo trip started on VIET Express 1 (10x time-lapse).');
});
