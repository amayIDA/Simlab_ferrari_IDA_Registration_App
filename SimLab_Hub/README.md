# SimLab Hub 1.0.0 (PC10)

The small LAN server that links the client's **tablet web app** to the SimLab apps. It needs nothing installed (Windows PowerShell 5.1, built into Windows 10/11).

## Setup on PC10 (once)
1. Copy this whole folder to PC10, for example `C:\SimLab_Hub`.
2. Right-click `setup-network.bat` and choose **Run as administrator**. This lets the hub listen on the LAN (port 8780) and opens the firewall.
3. Edit `hub-config.json` and **change the PIN** (the manager types it on the tablet).
4. Give PC10 a **fixed IP** in the router (a DHCP reservation).

## Every event day
1. Double-click `start-hub.bat`. The window shows the address for the tablet (`http://<PC10 IP>:8780/`). Keep it open.
2. Racing PCs 1–8: in the Driver app, **MENU > PC NUMBER**, enter the PC10 IP and press SAVE (only once; it is remembered).
3. PC9: in Broadcast, **SETTINGS > GENERAL > TABLET HUB**, enter the PC10 IP and press SAVE (only once).
4. Tablet: open `http://<PC10 IP>:8780/`. The tablet must be on the **same network** as the PCs; guest Wi-Fi and phone hotspots often block devices from seeing each other.

## The tablet app
The client builds it with `HUB_API.md` and puts the built files in `www\`. Until then, `www\index.html` is a placeholder page.

## Data (`data\`)
`hub-data.json` (people with phone numbers, seats). For each day: `practice_laps.csv`, `qualifying_laps.csv`, `race_laps.csv`, `*_best.csv` rankings, and `hub_log.csv` (assignments, registrations). Back up this folder after the event. Delete it to start a new tournament from zero.

## If the hub is down
Racing continues: each PC keeps its current driver, and a driver can still type their 4-digit code on the PC. Laps wait on the PC and are sent when the hub is back, as long as AC was not closed meanwhile (each PC also keeps its own lap files).
