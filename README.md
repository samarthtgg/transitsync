# TransitSync

**Smart bus tracking for the campus commute — RFID entry + live GPS on a real road route.**

TransitSync tracks college buses on the real **Latur → Ausa → Almala** route (VIET campus, Latur district, Maharashtra).
Students tap an RFID card to board. The server checks the **fee**, the **route** and the **seat** before it approves entry.
Drivers broadcast GPS. Admins watch the fleet. Every stop shows a live ETA.

Built with **Node.js + Express 5**, **SQLite** (`node:sqlite`, no native build), **vanilla JS**, **Leaflet + OpenStreetMap** and real **OSRM** road geometry.

---

## The problem

College transport today: no real-time tracking, overcrowded buses, manual attendance, no ETA. Students wait at stops without knowing where the bus is, and missed buses mean missed classes.

TransitSync closes the loop:

1. Student taps an RFID card at a stop.
2. Backend checks the card, the fee, the route and the seat.
3. Student sees the ETA and the live map.
4. Driver broadcasts GPS from the bus.
5. Admin monitors every bus, student and scan.

## Features

- **RFID entry with rules** — card, fee validity, stop-on-route, duplicate boarding, bus running, bus not yet passed the stop, and capacity are checked in order. Every attempt (approved or denied) is logged with a reason code.
- **Live GPS tracking** — the bus moves on a Leaflet map along the real OSRM road path (25.9 km, 340 route points, 7 stops).
- **Smart ETA per stop** — computed from the bus position along the route; stops behind the bus show *Passed*; the ETA updates every 3 seconds.
- **Capacity control** — live meter on the driver dashboard, seats-free on the student card, hard denial when the bus is full, and admin capacity editing.
- **Three role dashboards** — Student, Driver, Admin, each with its own API access rules.
- **Driver trip control** — choose direction (To Almala / To Latur), starting stop, and GPS source (**Simulated GPS ×10** for demos, or **Device GPS** from the browser location).
- **Admin controls** — live fleet map, stats, edit bus capacity, mark fees paid/unpaid, add students with a card UID, and read the RFID scan log.
- **Bilingual stops** — English + मराठी names on the list and map tooltips.
- **Real auth** — scrypt password hashes, HMAC-SHA256 signed tokens (7 days), role checks on every endpoint.
- **Dark neon UI** — responsive down to 390 px, keyboard accessible, reduced-motion friendly.

## Demo accounts

| Role | Name | Email | Password | Notes |
|------|------|-------|----------|-------|
| Admin | Transport Office | `admin@viet.edu` | `admin123` | Fleet, fees, capacity, students, logs |
| Driver | Santosh Patil | `driver1@viet.edu` | `driver123` | VIET Express 1 · 40 seats |
| Driver | Mahesh Jadhav | `driver2@viet.edu` | `driver123` | VIET Express 2 · 30 seats |
| Student | Samarth Kumbhar | `student1@viet.edu` | `student123` | Fee paid · card `TS-1001` |
| Student | Rohan Patil | `student3@viet.edu` | `student123` | **Fee due** · entry is denied |
| Students | Priya, Ananya, Yash | `student2`, `student4`, `student5` `@viet.edu` | `student123` | Fee paid |

The login page has one-click buttons for these accounts.

## Run it

Requirements: **Node.js 22.5 or newer** (uses the built-in `node:sqlite` module). Internet access for the Leaflet CDN and OpenStreetMap tiles.

```bash
npm install
npm start
# open http://localhost:3002
```

- First run creates `data/transitsync.db` and seeds the route, 2 buses, 2 drivers, 1 admin and 5 students.
- On startup, if no trip is active, a **simulated demo trip** starts on VIET Express 1 so the map is alive immediately. It ends after about 5 minutes (×10 time-lapse); start another one from the Driver dashboard.
- Reset everything by deleting `data/transitsync.db` (and `-wal` / `-shm`) and restarting.

Optional environment variables: `PORT` (default `3002`), `SESSION_SECRET`, `DB_PATH`.

### Two-minute tour

1. Sign in as **Student · fee paid** → see your ETA, stop list and the moving bus → press **Tap RFID card** → *Entry approved* → press **Tap out**.
2. Sign in as **Student · fee due** → tap → *Entry denied: fee due*.
3. Sign in as **Driver** → end the demo trip → pick direction / start stop / GPS source → **Start trip** → watch the capacity meter → tap **End trip & clear passengers**.
4. Sign in as **Admin** → watch the fleet map and stats → change a bus capacity → mark a student fee paid → add a student → read the scan log.

## How the ETA works

- The route is a polyline of **340 points** fetched once from the OSRM driving router and saved in `route-data.js` (25.9 km, saved as ~25,867 m).
- `geo.js` builds cumulative distance along the route and projects each stop (and each GPS ping) onto it. Stops sit at: Latur 0 km, Khopegaon 3.0 km, Chandeshwar 7.4 km, Umadga Kh. 14.8 km, Ausa 20.6 km, Fattepur 22.4 km, Almala 25.9 km.
- A trip stores `direction` (`forward` = Latur → Almala, `reverse` = Almala → Latur) and `progress_m`.
- For each stop ahead of the bus:

  `eta_minutes = ceil((distance_to_stop − progress_m) / (30 km/h in m/s) / 60)`

  Stops behind the bus return `null` → the UI shows **Passed**.
- **Simulated GPS** advances `progress_m` with elapsed time at 30 km/h × 10 time-lapse. It is labelled *Simulated GPS ×10* everywhere so the demo is honest.
- **Device GPS** posts the browser's coordinates; the server snaps them to the route to get `progress_m`.
- An RFID scan picks the approaching active trip with the **smallest ETA that still has a free seat**.

> ETA assumes an average speed of 30 km/h. A production system would use measured segment speeds.

## RFID decision order

`POST /api/rfid/scan` returns `{ result: "approved" | "denied", code, message, ... }` with HTTP 200 (the reader always gets a decision).

| # | Check | Denied code |
|---|-------|-------------|
| 1 | Card UID exists and belongs to a student | `unknown_card` |
| 2 | Fee is paid and not expired | `fee_due` |
| 3 | Stop exists | `bad_stop` |
| 4 | Stop is on the student's route | `wrong_route` |
| 5 | Student is not already on board | `already_onboard` |
| 6 | A bus is active on the route | `no_bus` |
| 7 | A bus has not passed the stop yet | `bus_passed` |
| 8 | The chosen bus has a free seat | `full` |
| ✓ | Approved → boarding row + log | `ok` |

Students can only scan their own card. Admins can simulate any card from the desk to test the rules.

## API

All endpoints except `/api/health` and `/api/auth/login` need `Authorization: Bearer <token>`.

| Method | Path | Role | What it does |
|--------|------|------|--------------|
| POST | `/api/auth/login` | public | `{ email, password }` → `{ token, user }` |
| GET | `/api/auth/me` | any | Current user |
| GET | `/api/route` | any | Route name, polyline, stops, speed constants |
| GET | `/api/student/overview` | student | User, fee, stops, active trips + ETA per stop, own boarding, history |
| POST | `/api/rfid/scan` | student, admin | `{ rfid_uid?, stop_id }` → decision object |
| POST | `/api/student/alight` | student | Tap out (sets `alighted_at`) |
| GET | `/api/driver/overview` | driver | Assigned bus, active trip + onboard list, recent trips |
| POST | `/api/driver/trips` | driver | `{ direction, mode, start_stop_id? }` → start trip |
| POST | `/api/driver/trips/:id/ping` | driver | `{ lat, lng }` → snap to route (Device GPS only) |
| POST | `/api/driver/trips/:id/end` | driver | End trip, clear everyone on board |
| GET | `/api/admin/overview` | admin | Stats, buses, students, active trips, last 40 scans |
| PATCH | `/api/admin/students/:id/fee` | admin | `{ fee_status: "paid" \| "unpaid" }` |
| POST | `/api/admin/students` | admin | Add a student (name, roll, email, card UID, fee, password) |
| PATCH | `/api/admin/buses/:id` | admin | `{ capacity }` (1–80, not below current passengers) |

## Project structure

```
transitsync/
├── server.js         Express API, auth, role middleware, static hosting
├── db.js             SQLite schema, seed, ETA, RFID rules, trips, admin actions
├── geo.js            haversine, route projection, point at distance
├── route-data.js     Real OSRM route (340 points) + 7 stops (en + mr)
├── public/
│   ├── index.html    Login + app shell (loads Leaflet and the client scripts)
│   ├── styles.css    Dark neon theme, responsive
│   ├── app.js        Client core: state, API helper, auth shell, polling, maps
│   ├── student.js    Student view: ETA card, stop list, RFID tap and tap out
│   ├── driver.js     Driver view: trip start/end, capacity meter, Device GPS
│   └── admin.js      Admin view: fleet map, buses, students, fees, scan log
├── data/             SQLite DB (created at run time, git-ignored)
├── package.json
└── README.md
```

## Data model

`routes` (polyline) · `stops` (distance along route, en/mr names) · `users` (admin, driver, student fields, RFID UID, fee status) · `buses` (capacity, driver, route) · `trips` (direction, mode, progress, position, status; one active trip per bus via a partial unique index) · `boardings` (trip, student, stop, boarded/alighted) · `rfid_logs` (result, code, message, ETA).

## Design notes and honest limits

- **SQLite, not MySQL.** The presentation deck mentioned MySQL. I used Node's built-in `node:sqlite` so the app runs with only `npm install` and no database service. The schema is small and plain; moving it to MySQL is a short port.
- **RFID is simulated in the app.** The Student dashboard's "Tap RFID card" button sends the logged-in student's card UID to the same API a hardware reader would call. A real deployment adds reader device auth and encrypted card UIDs (for example MIFARE DESFire).
- **Simulated GPS is a time-lapse (×10)** and is labelled in the UI. Device GPS mode uses the browser's real location and posts it every 3 seconds.
- **ETA uses an assumed 30 km/h.** Real deployment would estimate speed from recent pings.
- **Maps need internet.** Leaflet loads from unpkg (with SRI) and tiles from OpenStreetMap. Route geometry is fetched from the public OSRM demo server once and stored in `route-data.js`, so no live routing call is needed at run time.
- **Tokens live in `localStorage`** for the demo. Use httpOnly cookies in production.

## What this project shows

- REST API design with role-based authorization and input validation
- Relational data modelling with SQLite and real geospatial math (haversine, projection, ETA)
- Scheduled/derived state (time-lapse GPS, auto-completed trips) without a background worker
- Live map UI with Leaflet, polling updates and responsive dark design
- Tested behaviour: RFID rules, capacity, ETA and GPS verified by API checks and browser runs

### Resume bullets

- Built **TransitSync**, a campus bus tracking system on a real 25.9 km OSRM road route with RFID entry validation, live GPS, per-stop ETA and Student/Driver/Admin dashboards (Node.js, Express, SQLite, Leaflet).
- Designed an RFID boarding engine that rejects invalid entries for unpaid fees, wrong-route stops, passed buses and full buses, with every decision written to an audit log.
- Implemented route-progress ETA by projecting GPS positions onto a 340-point polyline and computing remaining distance per stop.
- Added HMAC-signed token auth, scrypt password hashing and role-checked APIs for three user roles.

## Future work

- Push/email notifications when the bus is 5 minutes away
- Online fee payment and receipts
- Multi-route support and a separate bus-for-each-route assignment UI
- Speed that adapts to live GPS pings
- Mobile app (Flutter) on top of the same API
