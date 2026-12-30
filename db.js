// db.js — SQLite data layer for TransitSync.
// Uses Node's built-in node:sqlite module (Node 22.5+). No external database driver.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { ROUTE_SEED } from './route-data.js';
import { buildRoute, stopDistances, pointAt, projectPoint } from './geo.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DB_PATH = process.env.DB_PATH || join(__dirname, 'data', 'transitsync.db');
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 3000;');
db.exec('PRAGMA foreign_keys = ON;');

export const SPEED_KMH = 30; // assumed average speed on this route, used for ETA
export const SIM_SPEEDUP = 10; // simulated GPS runs at 10x real time (demo time-lapse)

const nowIso = () => new Date().toISOString();
const dateOnly = (d = new Date()) => d.toISOString().slice(0, 10);
const inOneYear = () => dateOnly(new Date(Date.now() + 365 * 864e5));
const toMps = (kmh) => (kmh * 1000) / 3600;

// ---------------------------------------------------------------- schema

db.exec(`
CREATE TABLE IF NOT EXISTS routes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  total_m REAL NOT NULL DEFAULT 0,
  polyline TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  route_id INTEGER NOT NULL REFERENCES routes(id),
  seq INTEGER NOT NULL,
  name TEXT NOT NULL,
  name_mr TEXT,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  dist_m REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL CHECK (role IN ('admin', 'driver', 'student')),
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  phone TEXT,
  roll_no TEXT,
  rfid_uid TEXT UNIQUE,
  route_id INTEGER REFERENCES routes(id),
  fee_status TEXT NOT NULL DEFAULT 'unpaid',
  fee_valid_till TEXT,
  license_no TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS buses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  plate_no TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 40,
  driver_id INTEGER REFERENCES users(id),
  route_id INTEGER REFERENCES routes(id),
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS trips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bus_id INTEGER NOT NULL REFERENCES buses(id),
  driver_id INTEGER NOT NULL REFERENCES users(id),
  route_id INTEGER NOT NULL REFERENCES routes(id),
  direction TEXT NOT NULL CHECK (direction IN ('forward', 'reverse')),
  mode TEXT NOT NULL CHECK (mode IN ('sim', 'gps')),
  speed_kmh REAL NOT NULL DEFAULT 30,
  sim_speedup REAL NOT NULL DEFAULT 10,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
  start_progress_m REAL NOT NULL DEFAULT 0,
  progress_m REAL NOT NULL DEFAULT 0,
  last_lat REAL,
  last_lng REAL,
  last_ping_at TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_trip_per_bus
  ON trips(bus_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS boardings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_id INTEGER NOT NULL REFERENCES trips(id),
  student_id INTEGER NOT NULL REFERENCES users(id),
  stop_id INTEGER NOT NULL REFERENCES stops(id),
  boarded_at TEXT NOT NULL,
  alighted_at TEXT
);

CREATE TABLE IF NOT EXISTS rfid_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  rfid_uid TEXT,
  student_id INTEGER,
  student_name TEXT,
  trip_id INTEGER,
  stop_id INTEGER,
  stop_name TEXT,
  result TEXT NOT NULL CHECK (result IN ('approved', 'denied')),
  code TEXT NOT NULL,
  message TEXT NOT NULL,
  eta_min INTEGER
);
`);

// ---------------------------------------------------------------- passwords

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const test = scryptSync(String(password), salt, 64);
  const want = Buffer.from(hash, 'hex');
  return test.length === want.length && timingSafeEqual(test, want);
}

// ---------------------------------------------------------------- seed

function createUser(u) {
  const r = db
    .prepare(
      `INSERT INTO users (role, name, email, password_hash, phone, roll_no, rfid_uid, route_id, fee_status, fee_valid_till, license_no, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      u.role,
      u.name,
      String(u.email).toLowerCase(),
      hashPassword(u.password),
      u.phone ?? null,
      u.roll_no ?? null,
      u.rfid_uid ?? null,
      u.route_id ?? null,
      u.fee_status ?? 'unpaid',
      u.fee_valid_till ?? null,
      u.license_no ?? null,
      nowIso()
    );
  return Number(r.lastInsertRowid);
}

function seed() {
  const existing = db.prepare('SELECT COUNT(*) AS c FROM routes').get().c;
  if (existing > 0) return;

  const geo = buildRoute(ROUTE_SEED.polyline);
  const dists = stopDistances(geo, ROUTE_SEED.stops);
  const routeId = Number(
    db
      .prepare('INSERT INTO routes (name, total_m, polyline, created_at) VALUES (?, ?, ?, ?)')
      .run(ROUTE_SEED.name, geo.length, JSON.stringify(ROUTE_SEED.polyline), nowIso()).lastInsertRowid
  );
  const insStop = db.prepare(
    'INSERT INTO stops (route_id, seq, name, name_mr, lat, lng, dist_m) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  ROUTE_SEED.stops.forEach((s, i) =>
    insStop.run(routeId, s.seq, s.name, s.name_mr, s.lat, s.lng, dists[i])
  );

  createUser({
    role: 'admin',
    name: 'Transport Office',
    email: 'admin@viet.edu',
    password: 'admin123',
    phone: '+91 98220 10001',
  });
  const driver1 = createUser({
    role: 'driver',
    name: 'Santosh Patil',
    email: 'driver1@viet.edu',
    password: 'driver123',
    phone: '+91 98220 10002',
    license_no: 'MH-24-2019-00417',
  });
  const driver2 = createUser({
    role: 'driver',
    name: 'Mahesh Jadhav',
    email: 'driver2@viet.edu',
    password: 'driver123',
    phone: '+91 98220 10003',
    license_no: 'MH-24-2021-00832',
  });

  const students = [
    ['Samarth Kumbhar', 'student1@viet.edu', 'CE-2023-014', 'TS-1001', 'paid', '2027-12-31'],
    ['Priya Deshmukh', 'student2@viet.edu', 'CE-2023-022', 'TS-1002', 'paid', '2027-12-31'],
    ['Rohan Patil', 'student3@viet.edu', 'CE-2023-031', 'TS-1003', 'unpaid', '2026-06-30'],
    ['Ananya Joshi', 'student4@viet.edu', 'CE-2023-040', 'TS-1004', 'paid', '2027-12-31'],
    ['Yash Shinde', 'student5@viet.edu', 'CE-2023-047', 'TS-1005', 'paid', '2027-12-31'],
  ];
  for (const [name, email, roll, rfid, fee, till] of students) {
    createUser({
      role: 'student',
      name,
      email,
      password: 'student123',
      roll_no: roll,
      rfid_uid: rfid,
      route_id: routeId,
      fee_status: fee,
      fee_valid_till: till,
    });
  }

  const insBus = db.prepare(
    'INSERT INTO buses (name, plate_no, capacity, driver_id, route_id, is_active) VALUES (?, ?, ?, ?, ?, 1)'
  );
  insBus.run('VIET Express 1', 'MH-24-BX-1042', 40, driver1, routeId);
  insBus.run('VIET Express 2', 'MH-24-BY-2207', 30, driver2, routeId);
}

seed();

// ---------------------------------------------------------------- users

export function findUserByEmail(email) {
  return db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).toLowerCase()) || null;
}

export function getUserRow(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
}

export function feeOk(user) {
  return user.fee_status === 'paid' && !!user.fee_valid_till && user.fee_valid_till >= dateOnly();
}

export function publicUser(row) {
  return {
    id: row.id,
    role: row.role,
    name: row.name,
    email: row.email,
    phone: row.phone,
    roll_no: row.roll_no,
    rfid_uid: row.rfid_uid,
    route_id: row.route_id,
    fee_status: row.fee_status,
    fee_valid_till: row.fee_valid_till,
    fee_ok: row.role === 'student' ? feeOk(row) : null,
    license_no: row.license_no,
  };
}

// ---------------------------------------------------------------- routes

const routeCache = new Map();

export function getRoute(routeId) {
  if (routeCache.has(routeId)) return routeCache.get(routeId);
  const row = db.prepare('SELECT * FROM routes WHERE id = ?').get(routeId);
  if (!row) return null;
  const geo = buildRoute(JSON.parse(row.polyline));
  const stops = db.prepare('SELECT * FROM stops WHERE route_id = ? ORDER BY seq').all(routeId);
  const route = { id: row.id, name: row.name, geo, stops };
  routeCache.set(routeId, route);
  return route;
}

function stopsPublic(route) {
  return route.stops.map((s) => ({
    id: s.id,
    seq: s.seq,
    name: s.name,
    name_mr: s.name_mr,
    lat: s.lat,
    lng: s.lng,
    dist_m: Math.round(s.dist_m),
  }));
}

export function routeInfo() {
  const row = db.prepare('SELECT * FROM routes ORDER BY id LIMIT 1').get();
  if (!row) return null;
  const route = getRoute(row.id);
  return {
    route: {
      id: route.id,
      name: route.name,
      total_m: Math.round(route.geo.length),
      source: ROUTE_SEED.source,
    },
    polyline: JSON.parse(row.polyline),
    stops: stopsPublic(route),
    speed_kmh: SPEED_KMH,
    sim_speedup: SIM_SPEEDUP,
  };
}

// ---------------------------------------------------------------- trips

function finishTrip(trip, when) {
  const iso = when.toISOString();
  const route = getRoute(trip.route_id);
  const endP = trip.direction === 'forward' ? route.geo.length : 0;
  const pos = pointAt(route.geo, endP);
  const changed = db
    .prepare(
      "UPDATE trips SET status = 'completed', ended_at = ?, progress_m = ?, last_lat = ?, last_lng = ? WHERE id = ? AND status = 'active'"
    )
    .run(iso, endP, pos.lat, pos.lng, trip.id).changes;
  if (changed > 0) {
    db.prepare('UPDATE boardings SET alighted_at = ? WHERE trip_id = ? AND alighted_at IS NULL').run(
      iso,
      trip.id
    );
  }
}

// Advance simulated trips based on elapsed time. Completes trips that reached the end.
export function refreshTrips() {
  const rows = db
    .prepare("SELECT * FROM trips WHERE status = 'active' AND mode = 'sim'")
    .all();
  if (rows.length === 0) return;
  const now = Date.now();
  const upd = db.prepare(
    'UPDATE trips SET progress_m = ?, last_lat = ?, last_lng = ?, last_ping_at = ? WHERE id = ? AND status = \'active\''
  );
  for (const t of rows) {
    const route = getRoute(t.route_id);
    if (!route) continue;
    const len = route.geo.length;
    const dir = t.direction === 'forward' ? 1 : -1;
    const speed = toMps(t.speed_kmh) * t.sim_speedup;
    if (!speed || speed <= 0) continue;
    const startP = Math.max(0, Math.min(len, t.start_progress_m));
    const tripDist = dir > 0 ? len - startP : startP;
    const startedMs = Date.parse(t.started_at);
    const finishAt = startedMs + (tripDist / speed) * 1000;
    if (now >= finishAt) {
      finishTrip(t, new Date(finishAt));
      continue;
    }
    const p = Math.max(0, Math.min(len, startP + dir * speed * ((now - startedMs) / 1000)));
    const pos = pointAt(route.geo, p);
    upd.run(p, pos.lat, pos.lng, new Date(now).toISOString(), t.id);
  }
}

function tripPublic(t) {
  const route = getRoute(t.route_id);
  const len = route.geo.length;
  const bus = db
    .prepare('SELECT id, name, plate_no, capacity FROM buses WHERE id = ?')
    .get(t.bus_id);
  const driver = db.prepare('SELECT id, name FROM users WHERE id = ?').get(t.driver_id);
  const onboard = db
    .prepare('SELECT COUNT(*) AS c FROM boardings WHERE trip_id = ? AND alighted_at IS NULL')
    .get(t.id).c;
  const p = Math.max(0, Math.min(len, t.progress_m));
  const pos =
    t.last_lat != null && t.last_lng != null
      ? { lat: t.last_lat, lng: t.last_lng }
      : pointAt(route.geo, p);
  const dir = t.direction === 'forward' ? 1 : -1;
  const startP = Math.max(0, Math.min(len, t.start_progress_m));
  const tripDist = dir > 0 ? len - startP : startP;
  const covered = Math.max(0, Math.min(tripDist, dir * (p - startP)));
  const remainingM = Math.max(0, tripDist - covered);
  return {
    id: t.id,
    status: t.status,
    direction: t.direction,
    mode: t.mode,
    speed_kmh: t.speed_kmh,
    sim_speedup: t.mode === 'sim' ? t.sim_speedup : 1,
    route_id: t.route_id,
    started_at: t.started_at,
    ended_at: t.ended_at,
    last_ping_at: t.last_ping_at,
    progress_m: Math.round(p),
    total_m: Math.round(len),
    trip_m: Math.round(tripDist),
    progress_pct: tripDist > 0 ? Math.round((covered / tripDist) * 100) : 100,
    lat: pos.lat,
    lng: pos.lng,
    onboard,
    capacity: bus.capacity,
    seats_left: Math.max(0, bus.capacity - onboard),
    eta_to_end_min: Math.ceil(remainingM / toMps(t.speed_kmh) / 60),
    bus: { id: bus.id, name: bus.name, plate_no: bus.plate_no },
    driver: { id: driver.id, name: driver.name },
  };
}

function tripEtas(t) {
  const route = getRoute(t.route_id);
  const dir = t.direction === 'forward' ? 1 : -1;
  const speed = toMps(t.speed_kmh);
  const out = {};
  for (const s of route.stops) {
    if (t.status !== 'active') {
      out[s.id] = null;
      continue;
    }
    const ahead = (s.dist_m - t.progress_m) * dir;
    out[s.id] = ahead < -30 ? null : Math.ceil(Math.max(0, ahead) / speed / 60);
  }
  return out;
}

export function startTrip({ driverId, direction, mode, startStopId = null }) {
  refreshTrips();
  const bus = db
    .prepare('SELECT * FROM buses WHERE driver_id = ? AND is_active = 1 ORDER BY id LIMIT 1')
    .get(driverId);
  if (!bus) return { ok: false, status: 400, code: 'no_bus', error: 'No bus is assigned to your account.' };

  const active = db.prepare("SELECT id FROM trips WHERE bus_id = ? AND status = 'active'").get(bus.id);
  if (active) {
    return {
      ok: false,
      status: 409,
      code: 'trip_active',
      error: `${bus.name} already has an active trip (#${active.id}). End it before you start a new one.`,
    };
  }
  const route = getRoute(bus.route_id);
  if (!route) return { ok: false, status: 400, code: 'no_route', error: 'This bus has no route.' };

  let startP = direction === 'forward' ? 0 : route.geo.length;
  if (startStopId != null) {
    const stop = route.stops.find((s) => s.id === Number(startStopId));
    if (!stop) return { ok: false, status: 400, code: 'bad_stop', error: 'That stop is not on this route.' };
    startP = stop.dist_m;
  }
  const ahead = direction === 'forward' ? route.geo.length - startP : startP;
  if (ahead < 150) {
    return {
      ok: false,
      status: 400,
      code: 'no_road_ahead',
      error: 'No stop is ahead from that start point. Pick a stop earlier on the route.',
    };
  }
  const pos = pointAt(route.geo, startP);
  try {
    const r = db
      .prepare(
        `INSERT INTO trips (bus_id, driver_id, route_id, direction, mode, speed_kmh, sim_speedup, status, start_progress_m, progress_m, last_lat, last_lng, last_ping_at, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        bus.id,
        driverId,
        bus.route_id,
        direction,
        mode,
        SPEED_KMH,
        SIM_SPEEDUP,
        startP,
        startP,
        pos.lat,
        pos.lng,
        nowIso(),
        nowIso()
      );
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(Number(r.lastInsertRowid));
    return { ok: true, trip: tripPublic(trip) };
  } catch {
    return { ok: false, status: 409, code: 'trip_active', error: 'This bus already has an active trip.' };
  }
}

export function pingTrip({ driverId, tripId, lat, lng }) {
  refreshTrips();
  const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
  if (!trip || trip.driver_id !== driverId) {
    return { ok: false, status: 404, code: 'not_found', error: 'Trip not found.' };
  }
  if (trip.status !== 'active') {
    return { ok: false, status: 409, code: 'trip_ended', error: 'This trip has already ended.' };
  }
  if (trip.mode !== 'gps') {
    return {
      ok: false,
      status: 400,
      code: 'not_gps',
      error: 'This trip uses simulated GPS. Start a Device GPS trip to send locations.',
    };
  }
  const route = getRoute(trip.route_id);
  const p = projectPoint(route.geo, lat, lng);
  db.prepare(
    'UPDATE trips SET progress_m = ?, last_lat = ?, last_lng = ?, last_ping_at = ? WHERE id = ?'
  ).run(p, lat, lng, nowIso(), trip.id);
  return { ok: true, trip: tripPublic(db.prepare('SELECT * FROM trips WHERE id = ?').get(trip.id)) };
}

export function endTrip({ driverId, tripId }) {
  refreshTrips();
  const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
  if (!trip || trip.driver_id !== driverId) {
    return { ok: false, status: 404, code: 'not_found', error: 'Trip not found.' };
  }
  if (trip.status !== 'active') {
    return { ok: false, status: 409, code: 'trip_ended', error: 'This trip has already ended.' };
  }
  finishTrip(trip, new Date());
  return { ok: true, trip: tripPublic(db.prepare('SELECT * FROM trips WHERE id = ?').get(trip.id)) };
}

// Starts a simulated demo trip when no trip is active (used at server startup).
export function ensureDemoTrip() {
  refreshTrips();
  const active = db.prepare("SELECT COUNT(*) AS c FROM trips WHERE status = 'active'").get().c;
  if (active > 0) return false;
  const driver = db
    .prepare(
      "SELECT u.id FROM users u JOIN buses b ON b.driver_id = u.id WHERE u.role = 'driver' AND b.is_active = 1 ORDER BY b.id LIMIT 1"
    )
    .get();
  if (!driver) return false;
  return !!startTrip({ driverId: driver.id, direction: 'forward', mode: 'sim' }).ok;
}

// ---------------------------------------------------------------- RFID

export function scanRfid({ rfidUid, stopId }) {
  refreshTrips();
  const now = nowIso();
  const student = db
    .prepare("SELECT * FROM users WHERE role = 'student' AND rfid_uid = ?")
    .get(rfidUid);
  const stop = stopId ? db.prepare('SELECT * FROM stops WHERE id = ?').get(stopId) : null;

  const log = (result, code, message, extra = {}) => {
    db.prepare(
      `INSERT INTO rfid_logs (ts, rfid_uid, student_id, student_name, trip_id, stop_id, stop_name, result, code, message, eta_min)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      now,
      rfidUid || null,
      student ? student.id : null,
      student ? student.name : null,
      extra.trip_id ?? null,
      stop ? stop.id : null,
      stop ? stop.name : null,
      result,
      code,
      message,
      extra.eta_min ?? null
    );
  };
  const deny = (code, message) => {
    log('denied', code, message);
    return { result: 'denied', code, message };
  };

  // 1. Card must belong to a student.
  if (!student) {
    return deny('unknown_card', 'This card is not registered. Visit the transport office.');
  }
  // 2. Fee check.
  if (!feeOk(student)) {
    return deny('fee_due', 'Bus fee is not paid or has expired. Visit the transport office.');
  }
  // 3. Stop + route validation.
  if (!stop) return deny('bad_stop', 'Select a boarding stop.');
  if (stop.route_id !== student.route_id) {
    return deny('wrong_route', 'This stop is not on your route.');
  }
  // 4. One active boarding per student.
  const existing = db
    .prepare('SELECT id FROM boardings WHERE student_id = ? AND alighted_at IS NULL')
    .get(student.id);
  if (existing) {
    return deny('already_onboard', 'You are already on board. Tap out before you board again.');
  }
  // 5. Find an active bus on this route that has not passed the stop yet.
  const trips = db
    .prepare("SELECT * FROM trips WHERE status = 'active' AND route_id = ? ORDER BY id")
    .all(student.route_id);
  if (trips.length === 0) {
    return deny('no_bus', 'No bus is running on this route right now.');
  }
  const candidates = [];
  for (const t of trips) {
    const dir = t.direction === 'forward' ? 1 : -1;
    const aheadM = (stop.dist_m - t.progress_m) * dir;
    if (aheadM < -30) continue; // bus already passed this stop
    const etaMin = Math.ceil(Math.max(0, aheadM) / toMps(t.speed_kmh) / 60);
    const bus = db.prepare('SELECT id, name, capacity FROM buses WHERE id = ?').get(t.bus_id);
    const onboard = db
      .prepare('SELECT COUNT(*) AS c FROM boardings WHERE trip_id = ? AND alighted_at IS NULL')
      .get(t.id).c;
    candidates.push({ trip: t, bus, etaMin, onboard });
  }
  if (candidates.length === 0) {
    return deny(
      'bus_passed',
      'The bus has already passed this stop. Pick the next stop, or wait for the next trip.'
    );
  }
  candidates.sort((a, b) => a.etaMin - b.etaMin);
  // 6. Capacity control.
  const pick = candidates.find((c) => c.onboard < c.bus.capacity);
  if (!pick) {
    const c = candidates[0];
    return deny('full', `${c.bus.name} is full (${c.onboard}/${c.bus.capacity}). Try the next trip.`);
  }

  // Approved.
  const r = db
    .prepare('INSERT INTO boardings (trip_id, student_id, stop_id, boarded_at) VALUES (?, ?, ?, ?)')
    .run(pick.trip.id, student.id, stop.id, now);
  const seatsLeft = pick.bus.capacity - pick.onboard - 1;
  const message = `Verified. ${pick.bus.name} arrives at ${stop.name} in ${pick.etaMin} min. You are on board.`;
  log('approved', 'ok', message, { trip_id: pick.trip.id, eta_min: pick.etaMin });
  return {
    result: 'approved',
    code: 'ok',
    message,
    boarding_id: Number(r.lastInsertRowid),
    trip_id: pick.trip.id,
    bus_name: pick.bus.name,
    eta_min: pick.etaMin,
    seats_left: seatsLeft,
    stop: { id: stop.id, name: stop.name },
  };
}

export function alightStudent(studentId) {
  const b = db
    .prepare(
      `SELECT b.id, b.trip_id, b.stop_id, s.name AS stop_name, bu.name AS bus_name
       FROM boardings b
       JOIN trips t ON t.id = b.trip_id
       JOIN buses bu ON bu.id = t.bus_id
       JOIN stops s ON s.id = b.stop_id
       WHERE b.student_id = ? AND b.alighted_at IS NULL`
    )
    .get(studentId);
  if (!b) return null;
  db.prepare('UPDATE boardings SET alighted_at = ? WHERE id = ?').run(nowIso(), b.id);
  return {
    ok: true,
    message: `You are off ${b.bus_name}. Tap in again for your next trip.`,
    trip_id: b.trip_id,
    stop_name: b.stop_name,
  };
}

// ---------------------------------------------------------------- overviews

export function studentOverview(userId) {
  refreshTrips();
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!row || row.role !== 'student') return null;
  const route = getRoute(row.route_id);
  const trips = db
    .prepare("SELECT * FROM trips WHERE status = 'active' AND route_id = ? ORDER BY id")
    .all(row.route_id)
    .map((t) => ({ ...tripPublic(t), etas: tripEtas(t) }));

  const myTrip =
    db
      .prepare(
        `SELECT b.id AS boarding_id, b.trip_id, b.stop_id, b.boarded_at, s.name AS stop_name, bu.name AS bus_name, t.direction, t.mode
         FROM boardings b
         JOIN trips t ON t.id = b.trip_id
         JOIN buses bu ON bu.id = t.bus_id
         JOIN stops s ON s.id = b.stop_id
         WHERE b.student_id = ? AND b.alighted_at IS NULL`
      )
      .get(row.id) || null;

  const history = db
    .prepare(
      `SELECT b.boarded_at, b.alighted_at, s.name AS stop_name, bu.name AS bus_name, t.direction
       FROM boardings b
       JOIN trips t ON t.id = b.trip_id
       JOIN buses bu ON bu.id = t.bus_id
       JOIN stops s ON s.id = b.stop_id
       WHERE b.student_id = ?
       ORDER BY b.id DESC LIMIT 6`
    )
    .all(row.id);

  return {
    user: publicUser(row),
    route: { id: route.id, name: route.name, total_m: Math.round(route.geo.length) },
    stops: stopsPublic(route),
    trips,
    my_trip: myTrip,
    history,
  };
}

export function driverOverview(userId) {
  refreshTrips();
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!row || row.role !== 'driver') return null;
  const bus =
    db
      .prepare('SELECT * FROM buses WHERE driver_id = ? AND is_active = 1 ORDER BY id LIMIT 1')
      .get(userId) || null;
  const route = bus ? getRoute(bus.route_id) : null;
  const trip = bus
    ? db.prepare("SELECT * FROM trips WHERE bus_id = ? AND status = 'active'").get(bus.id)
    : null;
  const onboardList = trip
    ? db
        .prepare(
          `SELECT b.id, b.boarded_at, u.name AS student_name, u.roll_no, s.name AS stop_name
           FROM boardings b
           JOIN users u ON u.id = b.student_id
           JOIN stops s ON s.id = b.stop_id
           WHERE b.trip_id = ? AND b.alighted_at IS NULL
           ORDER BY b.id DESC`
        )
        .all(trip.id)
    : [];
  const recent = bus
    ? db
        .prepare(
          `SELECT t.id, t.direction, t.mode, t.started_at, t.ended_at,
                  (SELECT COUNT(*) FROM boardings b WHERE b.trip_id = t.id) AS passengers
           FROM trips t WHERE t.bus_id = ? AND t.status != 'active' ORDER BY t.id DESC LIMIT 4`
        )
        .all(bus.id)
    : [];

  return {
    user: publicUser(row),
    bus: bus
      ? { id: bus.id, name: bus.name, plate_no: bus.plate_no, capacity: bus.capacity, route_id: bus.route_id }
      : null,
    route: route ? { id: route.id, name: route.name, total_m: Math.round(route.geo.length) } : null,
    stops: route ? stopsPublic(route) : [],
    trip: trip ? { ...tripPublic(trip), onboard_list: onboardList } : null,
    recent_trips: recent,
  };
}

export function adminOverview() {
  refreshTrips();
  const routeRow = db.prepare('SELECT id FROM routes ORDER BY id LIMIT 1').get();
  const route = routeRow ? getRoute(routeRow.id) : null;

  const buses = db
    .prepare('SELECT * FROM buses ORDER BY id')
    .all()
    .map((b) => {
      const activeTrip = db
        .prepare("SELECT * FROM trips WHERE bus_id = ? AND status = 'active'")
        .get(b.id);
      const driver = b.driver_id
        ? db.prepare('SELECT id, name FROM users WHERE id = ?').get(b.driver_id)
        : null;
      const tp = activeTrip ? tripPublic(activeTrip) : null;
      return {
        id: b.id,
        name: b.name,
        plate_no: b.plate_no,
        capacity: b.capacity,
        is_active: !!b.is_active,
        driver: driver || null,
        route_id: b.route_id,
        status: tp ? 'running' : 'idle',
        trip: tp,
        onboard: tp ? tp.onboard : 0,
        seats_left: Math.max(0, b.capacity - (tp ? tp.onboard : 0)),
      };
    });

  const students = db
    .prepare("SELECT * FROM users WHERE role = 'student' ORDER BY roll_no")
    .all()
    .map((u) => {
      const b = db
        .prepare(
          `SELECT b.trip_id, bu.name AS bus_name, s.name AS stop_name, b.boarded_at
           FROM boardings b
           JOIN trips t ON t.id = b.trip_id
           JOIN buses bu ON bu.id = t.bus_id
           JOIN stops s ON s.id = b.stop_id
           WHERE b.student_id = ? AND b.alighted_at IS NULL`
        )
        .get(u.id);
      return { ...publicUser(u), onboard: b || null };
    });

  const activeTrips = db
    .prepare("SELECT * FROM trips WHERE status = 'active' ORDER BY id")
    .all()
    .map(tripPublic);

  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const scansToday = db
    .prepare('SELECT COUNT(*) AS c FROM rfid_logs WHERE ts >= ?')
    .get(dayStart.toISOString()).c;
  const approvedToday = db
    .prepare("SELECT COUNT(*) AS c FROM rfid_logs WHERE ts >= ? AND result = 'approved'")
    .get(dayStart.toISOString()).c;

  const logs = db
    .prepare('SELECT * FROM rfid_logs ORDER BY id DESC LIMIT 40')
    .all()
    .map((l) => ({
      id: l.id,
      ts: l.ts,
      student_name: l.student_name,
      rfid_uid: l.rfid_uid,
      stop_name: l.stop_name,
      result: l.result,
      code: l.code,
      message: l.message,
      eta_min: l.eta_min,
    }));

  return {
    stats: {
      active_buses: activeTrips.length,
      total_buses: buses.length,
      onboard: activeTrips.reduce((sum, t) => sum + t.onboard, 0),
      seats_free: activeTrips.reduce((sum, t) => sum + t.seats_left, 0),
      fee_dues: students.filter((s) => !s.fee_ok).length,
      students: students.length,
      scans_today: scansToday,
      approved_today: approvedToday,
      denied_today: scansToday - approvedToday,
    },
    route: route
      ? { id: route.id, name: route.name, total_m: Math.round(route.geo.length) }
      : null,
    stops: route ? stopsPublic(route) : [],
    buses,
    students,
    logs,
    active_trips: activeTrips,
  };
}

// ---------------------------------------------------------------- admin actions

export function setStudentFee(studentId, status) {
  if (status !== 'paid' && status !== 'unpaid') {
    return { ok: false, status: 400, code: 'bad_request', error: 'Fee status must be paid or unpaid.' };
  }
  const row = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'student'").get(studentId);
  if (!row) return { ok: false, status: 404, code: 'not_found', error: 'Student not found.' };
  const till = status === 'paid' ? inOneYear() : row.fee_valid_till;
  db.prepare('UPDATE users SET fee_status = ?, fee_valid_till = ? WHERE id = ?').run(status, till, row.id);
  return {
    ok: true,
    student: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(row.id)),
  };
}

export function createStudent({ name, roll_no, email, rfid_uid, password, fee_status }) {
  const routeRow = db.prepare('SELECT id FROM routes ORDER BY id LIMIT 1').get();
  if (!routeRow) return { ok: false, status: 400, code: 'no_route', error: 'No route exists yet.' };
  try {
    const id = createUser({
      role: 'student',
      name,
      email,
      password,
      roll_no,
      rfid_uid,
      route_id: routeRow.id,
      fee_status,
      fee_valid_till: fee_status === 'paid' ? inOneYear() : null,
    });
    return {
      ok: true,
      student: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)),
    };
  } catch (e) {
    const msg = String(e.message || '');
    if (msg.includes('users.email')) {
      return { ok: false, status: 409, code: 'duplicate_email', error: 'A user with this email already exists.' };
    }
    if (msg.includes('users.rfid_uid')) {
      return { ok: false, status: 409, code: 'duplicate_rfid', error: 'This RFID card UID is already assigned.' };
    }
    throw e;
  }
}

export function setBusCapacity(busId, capacity) {
  const bus = db.prepare('SELECT * FROM buses WHERE id = ?').get(busId);
  if (!bus) return { ok: false, status: 404, code: 'not_found', error: 'Bus not found.' };
  const c = Number(capacity);
  if (!Number.isInteger(c) || c < 1 || c > 80) {
    return { ok: false, status: 400, code: 'bad_capacity', error: 'Capacity must be a whole number from 1 to 80.' };
  }
  const active = db.prepare("SELECT * FROM trips WHERE bus_id = ? AND status = 'active'").get(bus.id);
  if (active) {
    const onboard = db
      .prepare('SELECT COUNT(*) AS c FROM boardings WHERE trip_id = ? AND alighted_at IS NULL')
      .get(active.id).c;
    if (c < onboard) {
      return {
        ok: false,
        status: 409,
        code: 'capacity_below_onboard',
        error: `Capacity cannot be lower than the ${onboard} students already on board.`,
      };
    }
  }
  db.prepare('UPDATE buses SET capacity = ? WHERE id = ?').run(c, bus.id);
  return { ok: true, bus: { id: bus.id, name: bus.name, plate_no: bus.plate_no, capacity: c } };
}
