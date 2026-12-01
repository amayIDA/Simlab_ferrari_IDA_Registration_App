# LIWA 2027: tablet app, database and leaderboard

Everything runs from this folder on PC10. Nothing to install and no internet needed.

## Start
1. Double-click `start-hub.bat` as before. The window now also shows a **Database** line, for example
   `Database : ...\db\liwa2027.sqlite (37 people, 512 laps, SQLite 3.x (winsqlite3.dll))`.
   If that line is red, the hub still works, but modes and the all-time leaderboard are off. Tell us what it says.
2. **Tablet:** open `http://<PC10 IP>:8780/` (the address the hub window prints). The first time, type the staff PIN
   from `hub-config.json` and tap **Enter**. The tablet remembers it.
   Tip: in Safari use Share > Add to Home Screen, so it opens full screen like an app.
3. **Leaderboard (its own port, for the TV device):** once, right-click `setup-leaderboard-port.bat` > Run as administrator,
   then restart the hub. The hub window prints `Leaderboard : http://<PC10 IP>:8781/`. On the TV device open that address
   in a browser, full screen (F11). That port only shows the leaderboard: no phone numbers, no changes possible.
   Another port: add `"leaderboard_port": 8790` to `hub-config.json` (and change 8781 in the .bat).

## The tablet
- **Kiosk (what drivers see):** two tabs on the start screen, **Hot lap** (selected by default) and **Tournament**.
  - Hot lap: Start > name > mobile > pick a free seat > start lights > their 4-digit code.
  - Tournament: Start > pick a free seat > name > mobile > **Start** > start lights > code.
  - **Raced before? Use your mobile** (under Start): mobile > "Welcome back" > pick a seat > lights.
    An unknown number gets "not registered yet" and a **Register instead** button.
  A number typed again in the normal flow is also welcomed back instead of registered twice.
  Once the tablet seats a driver, the car switches to them by itself: the last screen shows the seat and
  "Your car is ready" as soon as that PC has picked them up. The 4-digit code is shown only as a backup.
- **Staff console:** press and hold the **Ferrari World logo** (the big one on the start screen, or top left on the others) for about one second, then type the PIN.
  Tabs: **Seats** (assign, move, clear PCs 1 to 8, race-lock override), **Drivers** (search, edit, change mode, delete,
  CSV exports), **Director** (every TV director control from the broadcast PC), **Times** (Hot lap, Tournament, all, today's server laps).
  **Kiosk** goes back to the driver screens.

## Hidden staff gestures on the tablet
A thin bar at the top fills while you hold, with a label saying what will happen. Every action asks to confirm.
- **Invisible button, top-left corner of every screen** (on the start screen, the big Ferrari World logo too):
  - hold about 1 second, then let go: staff console (PIN).
  - keep holding 3 seconds: **Seats panel**. All 8 seats with the driver, code and PC status. Tap **Kick**, then
    tap again to confirm: that PC goes back to "enter your code". During a race lock the button asks for a third tap
    to force it. **Clear all seats** empties every seat at once. Registrations and lap times are always kept.
- **LIWA logo (top right, from the second screen on), hold 5 seconds:** clear the leaderboard. The TV and the
  "To beat" line start empty and fill with new laps. Nothing is deleted: all drivers and laps stay in the database
  and in Analytics. Right after clearing there is an **Undo** button.

## Music on the tablet
`www\assets\music.mp3` plays in a loop at 20 % on the tablet. Tablets only allow sound after a touch, so it starts
on the first tap (PIN pad or Start). Staff console: the **Music on / off** button (remembered on that tablet).
Another track or level: replace `music.mp3`, or edit `"music": { "src": ..., "volume": 0.2 }` in `www\config.json`.
The leaderboard and the admin page stay silent.

## Background animation
`"background"` in `www\config.json` (tablet and admin page) and `"leaderboard": { "background" }` (TV):
- `"drift"`: the sand lines are drawn once and drift slowly. No per-frame work, smooth on any tablet. Tablet default.
- `"full"`: drift plus blown-sand streaks along the lines, redrawn every frame. Use on a strong device only.
- `"auto"`: like full, but drops the streaks if the device can't keep up. Leaderboard default.
- `"still"`: nothing moves.

## Broadcast: choose who the TV shows, by PC
Open `http://<PC10 IP>:8780/broadcast` on any tablet, phone or PC on the network (staff PIN once; a tablet that already
runs the kiosk is not asked again). Eight tiles, PC 1 to PC 8, each with the driver on that PC, their race position and
gap. **Tap a PC to put that driver on the TV.** The tile blinks until the TV PC confirms (about 1 s), then turns red
("On air"). The strip on top shows who is on air, the camera and AUTO/MANUAL. Camera buttons put that camera on the
current driver, **Next camera** cycles, **Back to auto** hands control back to the auto director (and switches it on if
it was off). Tiles are grey when that PC's driver isn't in the running session; everything greys out when the TV PC
(SimLab Broadcast) is offline.

## Analytics (admin page)
Open `http://<PC10 IP>:8780/admin` (any browser on the network, or the Analytics button in the staff Times tab) and type the PIN.
It shows registered drivers, matches played, repeat drivers, laps, the peak hour, matches by hour (peak times),
registrations by hour, matches by seat, matches per day, Hot lap vs Tournament, and every driver with the date and time
they registered, their last match and best lap. Filter by day at the top. It refreshes itself every 15 seconds.
- A **match** = a driver put in a seat (from the kiosk or the staff Seats tab). Moving the same driver to another
  seat within 3 minutes counts once.
- Separate admin PIN: add `"admin_pin": "9999"` to `hub-config.json` and restart the hub. Without it, the staff PIN opens it.

## Leaderboard layout
Four full boards, shown as tabs at the top: **Hot lap**, **Tournament**, **Practice**, **Qualifying**. The one on screen
is red; a bar under it fills until the next board (every 15 s). Each board: P1 on the left, P2 to P10 on the right.
- Hot lap / Tournament: everyone's best lap in that race type (the type chosen on the tablet).
- Practice / Qualifying: everyone's best lap in that server session, whatever race type they chose.
- **Live:** the screen asks the hub every second whether a lap has come in, so a finished lap shows within about a
  second. A driver who improves flashes yellow; if the lap changes a board that isn't on screen, the screen jumps to
  it (at most every 8 s); a new P1 gets the full-screen "New fastest lap".
- Boards, their order and the rotation time: `"leaderboard"` in `www\config.json`.

## Change names and boards: `www\config.json`
Edit with Notepad and refresh the tablet. `modes`: the two tabs (`id` is what is saved, `label` is what people see;
the first one is Hot lap's flow, the second Tournament's). `defaultMode`: the tab selected at start.
`defaultCity`: the hub needs a city per driver; the kiosk sends this one and the screens hide it (staff can edit it).
`leaderboard.boards` lists the boards the TV rotates through (`"mode": "all"` = everyone); `"day": "today"` shows today only.
One board on one screen: `/leaderboard.html?mode=SINGLE`. Today only: `?day=today`.

Logos: `www\assets\ferrari-world.png` (top left: Ferrari shield + FERRARI WORLD, for dark backgrounds) and
`www\assets\liwa2027.svg` (top right, and large on the start screen). Replace either file with a newer version under the same name.

## Where the data lives (keep it forever)
- `db\liwa2027.sqlite`: the permanent record. Every driver (name, TV name, city, mobile, consent), every mode they chose,
  every lap of every day, every car change. It sits **outside** `data\`, so clearing `data\` for a new tournament never
  deletes it. Back up the `db` folder after each day (copy it while the hub is closed, or copy all three files
  `liwa2027.sqlite`, `-wal`, `-shm` together).
- Full export from the tablet: Drivers > **Full export** (CSV with mode, laps and best lap per driver).
- Any SQLite viewer (for example "DB Browser for SQLite") opens the file.

## What was changed in the hub
- `liwa-db.ps1` is new: the database. It uses the SQLite engine built into Windows 10/11 (`winsqlite3.dll`).
- `hub.ps1` has four small blocks marked `LIWA DB`: load the database, extra routes under `/api/x/`, and two lines that keep
  the database in sync every second. The untouched original is `hub.original.ps1`.
- If a future SimLab hub update replaces `hub.ps1`, copy those four `LIWA DB` blocks back in (or ask us).

Extra API (same PIN rules as HUB_API.md):
`GET /api/x/leaderboard?mode=&session=&day=&limit=`, `GET /api/x/driver/{code}`, `GET /api/x/info` (open);
`POST /api/x/entry {code, mode, seat}`, `GET /api/x/people`, `GET /api/x/export.csv?pin=` (PIN).

## Laps not showing on the leaderboard?
The leaderboard shows what the hub has received. Every lap the hub receives prints a yellow line in the hub window
(`lap  PC 1  AHMED M  1:24.402  practice`), and the staff console's top bar shows "Last lap ..." or "No laps received yet".
If no lap lines appear while someone is driving, the racing PC isn't reaching the hub:
1. Staff console > Seats: that PC's dot must be **green**. Grey = its SimLab Driver Name app can't reach the hub.
2. On the racing PC, SimLab Driver Name must point at PC10's address and port 8780 (the address the hub window prints),
   not localhost, unless it runs on PC10 itself.
3. On PC10, `setup-network.bat` must have been run once as administrator (LAN access + firewall).
4. A lap is sent when it is completed (crossing the line); the first lap after leaving the pits counts as a pit lap.
5. Hot lap / Tournament boards only list drivers who chose a race type on the tablet; Practice / Qualifying list all.

