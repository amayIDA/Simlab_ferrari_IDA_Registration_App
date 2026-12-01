# SimLab Hub API: building the tablet web app

Version 1.0, 1 December 2026. Hub 1.0.0, SimLab Broadcast 0.7.0, SimLab Driver Name 0.6.0.

This document is everything needed to build the **tablet web app** for SimLab tournaments. You can hand it to Claude (or any developer) as-is. SimLab supplies the in-game apps and the hub. **You build only the web app.**

---

## 1. How the system fits together

```
                        Router / LAN (no internet needed)
   ┌──────────────┬───────────────────────────────┬─────────────────────┬────────────────────┐
 Tablet         PC10                             PC1 … PC8              PC9
 browser   ──►  SimLab Hub  (port 8780)    ◄──   SimLab Driver Name     SimLab Broadcast
 (your app)     + AssettoServer (the race)       (one per racing seat)  (TV / director)
```

- **PC10** runs the **SimLab Hub** (`start-hub.bat`), next to the AssettoServer game server. The hub stores people, seat assignments and lap times, and relays commands to the broadcast PC.
- **Your web app** is a set of static files (HTML/JS/CSS) placed in the hub's `www\` folder. The tablet opens `http://<PC10 IP>:8780/` and the hub serves your app from there. **There is no other server, no cloud, and no internet.**
- **PC1 to PC8** (racing seats) run *SimLab Driver Name*. Each PC asks the hub every 2 seconds who is assigned to it. When you assign a driver on the tablet, that PC switches to the new driver by itself. **Drivers never type anything.**
- **PC9** runs *SimLab Broadcast* (TV overlays and auto camera director). It reads the people list from the hub, reports its live state every second, and runs your camera commands within about a second.

The in-game apps can only *send* requests, never receive them, so **everything goes through the hub**. Your app talks only to the hub.

### Rules for the web app

1. **It is only a web app.** Static files in `www\`, no backend of your own. Any framework works, but you must ship the **built** files (for example the `dist/` output).
2. **It has no internet.** Bundle every script, font and icon. Don't use CDNs, Google Fonts or analytics.
3. **Use relative URLs** for the API, such as `fetch('/api/status')`, so the app works whatever the PC10 IP is.
4. **Single-page apps are supported.** Any unknown path without a file extension returns `www/index.html`.
5. **Tablet first.** Touch-sized buttons, readable at arm's length, and it must work in Safari (iPad) and Chrome (Android).

---

## 2. Running the hub (for development and at the venue)

The `SimLab_Hub` folder contains:

| File | What it is |
|---|---|
| `start-hub.bat` | Starts the hub. Keep the window open while the event runs. |
| `setup-network.bat` | Run **once as administrator** on PC10. It lets the hub listen on the LAN and opens port 8780 in the Windows Firewall. |
| `hub.ps1` | The hub itself (Windows PowerShell 5.1, nothing to install). |
| `hub-config.json` | `{ "port": 8780, "pin": "1234" }`. **Change the PIN** before the event. |
| `www\` | **Your web app goes here.** It contains a placeholder page until then. |
| `data\` | Everything the hub saves (see section 9). |

Without `setup-network.bat`, the hub only answers on `http://localhost:8780` on its own PC, which is fine for development on one Windows PC.

**CORS is open** (`Access-Control-Allow-Origin: *`, headers `Content-Type, X-PIN`), so during development your dev server, for example on `localhost:5173`, can call `http://<hub>:8780/api/...` directly. In production, use relative URLs.

**Working without Assetto Corsa:** you can pretend to be the broadcast PC by POSTing a status body (section 6.4) to `/api/bc/status` every few seconds, and pretend to be a racing PC with `GET /api/pc/3?code=1234&online=1&v=dev`. With Assetto Corsa installed, the Broadcast app's **TEST tab > Demo mode** gives 8 fake racers and a working director.

---

## 3. Conventions

- **Base URL:** `http://<PC10 IP>:8780`. All API paths start with `/api/`.
- Requests and responses are JSON in UTF-8. Send `Content-Type: application/json` with every body.
- **Manager PIN:** the endpoints marked 🔒 need the header `X-PIN: <pin>`. Your app should ask for the PIN once, check it with `GET /api/seats`, and send it on every request. A wrong PIN returns **401 `BAD_PIN`**.
- **Errors** always look like this:
  ```json
  { "error": "SEAT_LOCKED", "message": "Race running - seats locked (send force: true to override)", "rev": 12 }
  ```
  Show `message` to the manager and branch on `error`.
- **`rev`** is a number that goes up on every change to people or seats. If it hasn't changed, you don't need to re-fetch those lists.
- Times are local, as `YYYY-MM-DDTHH:mm:ss`. Lap times are integers in milliseconds (`ms`), with a ready-made text version (`"1:28.267"`).
- **Session names** are `practice`, `qualify` (qualifying) and `race`.

---

## 4. People (registration) 🔒

Every participant gets a **4-digit code** from the hub. The code never changes. It is also a backup: if the tablet or hub fails, the driver can type the code on the racing PC. **Show the code clearly after registration.**

### Rules (checked by the hub)

| Field | Rule |
|---|---|
| `name` | Required. Up to 40 characters, **Latin letters only**: `A-Z a-z 0-9 space - . '` (the game can't draw Arabic or accents). |
| `display` | The name shown on TV and in-car. Up to 18 characters, Latin only. Optional: defaults to `name` cut to 18 characters. |
| `city` | Required. Up to 30 characters, Latin only. |
| `phone` | Required and unique. At least 8 digits. `+971 50 123 4567` and `050 123 4567` count as the **same** number (the last 9 digits are compared). |
| `consent` | Must be `true`. The participant agreed to the use of their data. |

**Phone numbers stay on PC10.** They appear only in the 🔒 people endpoints. They never go to the racing PCs or the TV.

### Person object

```json
{ "code": "9584", "name": "Ahmed Al Mansoori", "display": "AHMED M", "city": "Dubai",
  "phone": "050 123 4567", "consent": true, "registered_at": "2026-12-01T10:55:02", "seat": 3 }
```
`seat` is the PC the person is assigned to right now (1 to 8), or `0`. It is only in list results.

### Endpoints

| Method and path | Body | Answer |
|---|---|---|
| `GET /api/people?q=text` 🔒 | – | `{ rev, people: [Person…] }`. Searches name, TV name, city, code and phone. Without `q`, returns everyone. |
| `GET /api/people/{code}` 🔒 | – | `{ rev, person, seat }` |
| `POST /api/people` 🔒 | `{ name, display?, city, phone, consent: true }` | **201** `{ rev, person }` |
| `PUT /api/people/{code}` 🔒 | any of `name, display, city, phone` | `{ rev, person }` (the code never changes) |
| `DELETE /api/people/{code}` 🔒 | – | `{ rev, ok }`. **409 `IN_SEAT`** while the person is assigned to a PC. |
| `GET /api/people.csv?pin=…` 🔒 | – | A CSV download of everyone, phones included. The PIN can be in the URL so a plain link works. |

**Errors:** `NO_NAME`, `BAD_NAME`, `NO_CITY`, `BAD_CITY`, `BAD_PHONE`, `NO_CONSENT` (400); `PHONE_EXISTS` (409, returns the existing `person`, so you can offer "already registered: assign them?"); `NO_PERSON` (404); `NO_CODE` (409, codes are used up).

---

## 5. Seats: who drives on which PC

There are always **8 seats**, PC 1 to PC 8. The manager sets each PC's number once in the Driver app. One person is in one seat at a time.

### Seat object (with live PC status)

```json
{ "seat": 3, "code": "9584", "display": "AHMED M", "name": "Ahmed Al Mansoori", "city": "Dubai",
  "assigned_at": "2026-12-01T11:02:10",
  "pc_online": true, "pc_last_seen": "2026-12-01T11:05:41", "pc_code": "9584",
  "pc_in_server": true, "pc_version": "0.6.0" }
```

| Field | Meaning |
|---|---|
| `code` … `assigned_at` | The assignment made on the tablet. `null` = seat empty. |
| `pc_online` | The PC's Driver app answered in the last 10 s. Show a green or red dot. |
| `pc_code` | The code the PC is **actually** using now. Normally it matches `code` within about 2 s. If it doesn't match after a few seconds, show a warning. |
| `pc_in_server` | The PC is connected to the race server. `false` means solo or offline practice. |
| `pc_version` | Version of the Driver app on that PC. |

### Endpoints

| Method and path | Body | Answer |
|---|---|---|
| `GET /api/seats` 🔒 | – | `{ rev, locked, session, seats: [Seat×8] }` |
| `PUT /api/seats/{n}` 🔒 | `{ code, force? }` | Assigns the person to PC n. **If they were on another PC, they are moved** (the old seat is emptied); the answer says `moved_from` (0 = no move). If someone else was on PC n, they are replaced. Returns `{ rev, seat, moved_from }`. |
| `DELETE /api/seats/{n}?force=1` 🔒 | – | Empties PC n, and that PC goes back to "enter your code". `force=1` is only needed during a race (see below). |

### Practice, qualifying and race

- **Practice:** many drivers take turns on the same PC. Just assign the next driver to that PC. Each driver's laps and best time are kept apart, so nobody inherits the previous driver's time.
- **Qualifying and race:** 8 drivers, one per PC.
- **Race lock:** while a **race** session is running, the broadcast PC reports `locked: true`. Seat changes then fail with **423 `SEAT_LOCKED`**. Show "Race running: seats locked" and offer an **override** that resends with `force: true`, after a confirmation. A forced change also unlocks driver changes on the broadcast PC.

---

## 6. Broadcast control (the TV director)

Everything the broadcast PC's **DIRECTOR tab** and its **key and button-box binds** can do, the tablet can do too.

### 6.1 Read the live state: `GET /api/broadcast`

No PIN needed. Poll it every 1 s while the control screen is open.

```json
{
  "online": true,
  "age_s": 0.6,
  "status": {
    "app": "broadcast", "version": "0.7.0",
    "source": "live",
    "session": "race", "session_title": "RACE",
    "locked": true,
    "director": {
      "mode": "auto", "active": true,
      "car": 4, "driver": "AHMED M",
      "camera": "chase", "camera_label": "CHASE", "reason": "battle",
      "auto_director": true, "min_shot": 10, "auto_return": 10, "hand_camera": "track"
    },
    "cameras": [
      { "id": "track", "label": "TV CAM", "auto": true, "hand": true, "on_air": false },
      { "id": "chase", "label": "CHASE",  "auto": true, "hand": false, "on_air": true }
    ],
    "overlays": [
      { "id": "tower", "label": "Timing tower", "on": true },
      { "id": "racecontrol", "label": "Race control", "on": true }
    ],
    "drivers": [
      { "pos": 1, "car": 4, "name": "AHMED M", "code": "9584", "seat": 3, "value": "LEADER",
        "value_kind": "leader", "dnf": false, "offline": false, "on_air": true },
      { "pos": 2, "car": 1, "name": "OMAR H", "code": "7083", "seat": 5, "value": "+0.7",
        "value_kind": "gap", "dnf": false, "offline": false, "on_air": false }
    ],
    "driver_count": 8,
    "results": { "visible": false },
    "last_command": 20
  }
}
```

| Field | Meaning |
|---|---|
| `online` | The broadcast PC reported in the last 30 s. If `false`, show "Broadcast PC offline" and grey out the controls. `status` may then be `null` or old. |
| `status.source` | `live` (on the server), `demo` (test mode with fake drivers) or `offline`. |
| `status.director.mode` | `auto` or `manual` ("AUTO" / "MANUAL" in the NOW ON AIR card). |
| `status.director.active` | `false` means the director is idle: not live, or the auto director is switched off. In that case **no camera command has any effect**. Show the "Director idle" note. |
| `director.car` / `driver` | The car on air (`-1` = none) and its display name. |
| `director.camera` / `camera_label` | The camera on air (`camera` is `""` when none). |
| `director.reason` | Why AUTO chose this shot (`battle`, `overtake`, `fastest`, `leader`, `manual`…). Optional to show. |
| `cameras[]` | Always these 7, in this order: `track` (TV CAM), `chase`, `bonnet`, `chase2`, `bumper`, `heli`, `cockpit`. `auto` = the AUTO director may use it (the toggle in the AUTO column). `hand` = the camera used when a driver is picked by hand (only one is `true`, the BY HAND column). `on_air` = live now. |
| `overlays[]` | The TV windows: `tower`, `racecontrol`, `caption`, `camlabel`, `minimap`, with `on` = visible. |
| `drivers[]` | The running order. `car` is the number to send in a `driver` command. `value` is the text shown on the timing tower (gap, interval or best lap). `on_air` marks the driver on screen. **It can be an empty list** (no session). |
| `results.visible` | The results board is on the TV. |
| `last_command` | The id of the last command the broadcast PC ran. Use it to confirm your command (section 6.3). |

### 6.2 Send a command: `POST /api/broadcast/command` 🔒

Body: `{ "action": "...", ...fields }`. Answer: `{ "ok": true, "id": 21, "broadcast_online": true }`.

| Action | Fields | What it does | Button in the DIRECTOR tab |
|---|---|---|---|
| `auto` | – | Back to AUTO: the director picks driver and camera again | **RESET TO AUTO** |
| `driver` | `car` (from `drivers[].car`) | Show this driver (→ MANUAL) | any driver in the list |
| `position` | `pos` (1-based) | Show the driver running in that position (→ MANUAL) | **P1 … P8** |
| `next_driver` | – | Next driver in the running order (→ MANUAL) | **NEXT DRIVER** |
| `prev_driver` | – | Previous driver (→ MANUAL) | **PREVIOUS DRIVER** |
| `next_camera` | – | Next enabled camera on the current driver (→ MANUAL) | **NEXT CAMERA** |
| `camera` | `camera` (camera id) | This camera on the current driver (→ MANUAL) | binds "Camera: …" |
| `camera_auto` | `camera`, `on` (`true`/`false`; leave it out to toggle) | Allow or forbid this camera for AUTO | AUTO toggles |
| `camera_hand` | `camera` | The camera used when picking a driver by hand | BY HAND "USE"/"ON" |
| `auto_director` | `on` (leave it out to toggle) | Master switch of the auto director | **Auto director enabled** |
| `min_shot` | `seconds` (3 to 30) | Minimum time on one shot in AUTO | **Minimum shot time** slider |
| `auto_return` | `seconds` (0 to 180, 0 = never) | Go back to AUTO after this long in MANUAL | **Auto-return to AUTO** slider |
| `overlay` | `overlay` (`tower`, `racecontrol`, `caption`, `camlabel`, `minimap`), `on` (leave it out to toggle) | Show or hide a TV overlay | binds "Toggle …" |
| `results` | `show` (`true`/`false`; leave it out to toggle) | Results board on the TV | binds "Show / hide results" |
| `results_next` | – | Next page of the results board | binds "Results next page" |
| `unlock` | – | Allow driver changes during the race | (the forced seat change does this for you) |
| `lock` | – | Block driver changes again | |

**MANUAL** means the director holds your choice until **RESET TO AUTO**, or until the auto-return time runs out (if it isn't 0). Values out of range are clamped, for example `auto_return: 500` becomes 180.

**Errors:** `BAD_ACTION`, `BAD_CAMERA`, `BAD_OVERLAY`, `NO_CAR`, `NO_POS` (400).

### 6.3 Timing and confirmation

- The broadcast PC asks for commands every 0.5 s, so a command is on screen in about 1 s.
- **A command not picked up within 10 s is thrown away** (for example while the broadcast PC is off), so an old camera cut never happens later by surprise. The answer's `broadcast_online: false` warns you about this up front.
- To confirm, keep polling `GET /api/broadcast` until `status.last_command >= id`, then update the screen from the new `status`. Don't assume the change happened.
- Sliders: send the value when the finger lifts, not on every move.

### 6.4 (Broadcast PC only) `POST /api/bc/status` and `GET /api/bc/poll`

These are used by SimLab Broadcast, **not by the tablet**. They are listed only so you can simulate the broadcast PC during development: POST the `status` object above (without `online`/`age_s`) to `/api/bc/status` every 1 to 2 s.

---

## 7. Lap times

Every lap driven on PC1 to PC8 reaches the hub, **including solo practice on a PC that is not connected to the race server**. Practice, qualifying and race laps are kept separately.

| Method and path | Answer |
|---|---|
| `GET /api/times?session=practice` (or `qualify`, `race`) `&day=YYYY-MM-DD` (default today) | The ranking for that session type: `{ day, session, rows: [Row…] }` |
| `GET /api/laps?after=<id>&session=&code=&day=&online=0\|1` | Single laps, oldest first, at most 500 per call: `{ last_id, laps: [Lap…] }`. To page through, pass the last `id` you received as `after`. |

```json
Row = { "rank": 1, "code": "7083", "name": "OMAR H", "display": "OMAR H", "city": "Abu Dhabi",
        "best_ms": 86000, "best": "1:26.000", "gap_ms": 0, "laps": 2, "pc": 3, "set_at": "11:20:05" }

Lap = { "id": 41, "date": "2026-12-01", "time": "11:20:05", "session": "practice", "pc": 3,
        "code": "7083", "name": "OMAR H", "lap": 4, "ms": 86000, "lap_time": "1:26.000",
        "pit": false, "in_server": false, "track": "ks_vallelunga", "car": "ks_mazda_mx5_cup" }
```

- **Best lap** is the fastest lap that didn't touch the pit lane. A pit lap (out-lap or in-lap) only counts if the person has no other lap.
- A person's practice best and qualifying best are separate lists. On the broadcast PC, the final "official time" uses the qualifying lap when the person drove in qualifying, and their practice lap otherwise. The tablet can simply show the two lists side by side.
- `in_server: false` marks a lap driven offline (solo practice).
- Suggested polling: every 5 s while a times screen is open.

---

## 8. Overview: `GET /api/status`

No PIN needed. This is one call for a dashboard. Poll it every 2 s.

```json
{ "rev": 14, "time": "2026-12-01T11:05:42", "locked": false, "session": "practice",
  "broadcast_online": true, "seats": [Seat×8], "people_count": 37, "last_lap_id": 41 }
```

`GET /api/ping` returns `{ ok, hub, version, time, rev }`. Use it to check that the hub is reachable.

---

## 9. What the hub saves on PC10 (`SimLab_Hub\data\`)

| File | Content |
|---|---|
| `hub-data.json` | People (with phones), seats, counters |
| `<date>\practice_laps.csv`, `qualifying_laps.csv`, `race_laps.csv` | Every lap, **one file per session type** |
| `<date>\practice_best.csv`, `qualifying_best.csv`, `race_best.csv` | The best-lap ranking of each session type, rewritten after every lap |
| `<date>\hub_log.csv` | Who was assigned to which PC, and when; registrations; edits |

---

## 10. Screens the tablet app needs (functional; the design is yours)

1. **PIN entry** at start, checked with `GET /api/seats`.
2. **Register:** name, TV name, city, phone, consent checkbox. After saving, show the **code** in large type. Handle `PHONE_EXISTS` by offering to use the existing person.
3. **People:** search, edit, delete, CSV export.
4. **Seats (PC 1–8):** a card per PC showing the assigned driver, the online dot, whether the PC is on the server, and a warning if `pc_code` ≠ `code`. Actions: **assign** (pick a person), **move**, **clear**. Handle the race lock (423) with a confirmation that resends with `force: true`.
5. **Broadcast control:** the same controls as the DIRECTOR tab (section 6.2 table): NOW ON AIR (mode, driver, camera); RESET TO AUTO; PREVIOUS/NEXT DRIVER; NEXT CAMERA; P1–P8; a **tap-a-driver list** from `drivers[]`; camera buttons (put on air) plus the AUTO toggles and the BY HAND choice; the auto-director switch; the two sliders; overlay toggles; results show/hide and next page. Grey everything out when `online` is false or `director.active` is false.
6. **Times:** practice and qualifying rankings (and race laps if wanted) from `/api/times`.

Keep the tablet's own state small. Re-read from the hub after every change, so two tablets stay in sync.

---

## 11. Brief to give Claude

> Build a tablet web app (static files only, no backend, no internet, no CDNs) for a sim-racing tournament. It is served by an existing local server ("SimLab Hub") from its `www` folder, and talks only to that server's JSON API using relative URLs. The full API is in `HUB_API.md` (attached): registration of participants (Latin-letter names, phone, consent, 4-digit codes), assigning people to racing PCs 1–8 with a race lock and a forced override, a broadcast-director remote control (cameras, drivers, overlays, results) and lap-time rankings for practice and qualifying. Tablet-first and touch-friendly, works in Safari and Chrome. Ask the manager for the PIN and send it as `X-PIN` on every request. Poll `/api/status` every 2 s, `/api/broadcast` every 1 s on the control screen and `/api/times` every 5 s on the times screen. Show the API's error `message` to the user. Deliver the production build to copy into `SimLab_Hub\www\`.
