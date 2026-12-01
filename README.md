# LIWA 2027 · SimLab Ferrari registration, leaderboard and broadcast apps

Driver registration kiosk, live leaderboard, broadcast remote and analytics for the Ferrari World sim-racing
area at LIWA 2027. Everything runs on one Windows PC (PC10) next to the race server, on the local network,
with no internet and nothing to install.

```
 Tablet ── :8780/            registration kiosk + staff console
 Any device ── :8780/broadcast  choose who the TV shows, by PC number
 Any device ── :8780/admin      analytics (PIN)
 TV device ── :8781/            leaderboard (read-only port)
        │
        ▼
 PC10: SimLab Hub (hub.ps1) + LIWA database add-on (liwa-db.ps1) ◄── racing PCs 1–8 (SimLab Driver Name)
                                                                 ◄── TV PC 9 (SimLab Broadcast)
```

## What's in it

| Path | What it is |
|---|---|
| `SimLab_Hub/hub.ps1` | SimLab Hub 1.0.0 with four small `LIWA DB` hooks. The untouched original is `hub.original.ps1`. |
| `SimLab_Hub/liwa-db.ps1` | The add-on: permanent SQLite store (Windows' built-in `winsqlite3.dll`), leaderboards per race type and session, analytics, returning-driver lookup, leaderboard reset, the leaderboard port, music streaming. |
| `SimLab_Hub/www/` | The web apps (plain HTML/CSS/JS, no build step): `index.html` kiosk + staff, `leaderboard.html`, `broadcast.html`, `admin.html`, `config.json`. |
| `SimLab_Hub/HUB_API.md` | SimLab's API guide for the hub. |
| `SimLab_Hub/LIWA_README.md` | **Operator guide**: setup, gestures, config, troubleshooting. Start here. |
| `dev/` | Simulators for testing without Assetto Corsa: `simulate.py` (drivers and laps) and `fake-broadcast.py` (the TV PC). |

## Set up PC10

1. Copy the `SimLab_Hub` folder to PC10.
2. Copy `hub-config.example.json` to `hub-config.json` and **set your own PIN** (`admin_pin` optional).
3. Right-click `setup-network.bat` and `setup-leaderboard-port.bat` > **Run as administrator** (once each).
4. Double-click `start-hub.bat`. The window prints the tablet and leaderboard addresses, a green **Database** line,
   and a yellow line for every lap the racing PCs send.

Registrations, laps and the database are written to `SimLab_Hub/data/` and `SimLab_Hub/db/` on PC10.
Both are in `.gitignore`: they contain names and phone numbers and must not be committed.

## Main features

- **Kiosk:** Hot lap (name > mobile > seat > start lights) or Tournament (seat > name > mobile > start);
  returning drivers sign in with their mobile; the seated driver's car switches by itself, no code to type.
- **Staff console** (hold the top-left corner 1 s): seats, drivers, TV director, times. Hold 3 s: seats panel with Kick.
  Hold the LIWA logo 5 s: clear the leaderboard (data is kept, with Undo).
- **Leaderboard:** Hot lap, Tournament, Practice and Qualifying boards; one row per driver with their best
  non-pit lap; updates within about a second of every lap; full-screen "New fastest lap".
- **Broadcast remote:** tap PC 1–8 to put that driver on the TV; cameras; back to auto.
- **Analytics:** registrations, matches, repeat drivers, peak hours, per-seat and per-day use, every driver with timestamps, CSV export.
- Music on the tablet at 20 %, Ferrari-red design with Liwa dune lines, Saira typeface (OFL, bundled).

## Develop and test without the racing PCs

The hub needs Windows PowerShell 5.1 (Windows 10/11). With the hub running on `localhost:8780`:

```
python dev/simulate.py people        # 12 test drivers, 8 seated
python dev/simulate.py laps 30       # 30 laps, as the racing PCs would send them
python dev/fake-broadcast.py         # pretend to be the TV PC (for /broadcast and the Director tab)
```

## Credits and third-party material

SimLab Hub, `HUB_API.md` and the in-game apps are by SimLab. The Ferrari World and LIWA 2027 logos are the
property of their owners. The Saira font is under the SIL Open Font License (`www/assets/fonts/OFL-Saira.txt`).
