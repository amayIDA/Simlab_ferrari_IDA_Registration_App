@echo off
rem LIWA 2027 - one-time setup on PC10 for the leaderboard screen. Right-click > Run as administrator.
rem Lets the hub also listen on port 8781 (the leaderboard) for the whole LAN and opens it in the Windows Firewall.
net session >nul 2>&1
if errorlevel 1 (
  echo Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
netsh http add urlacl url=http://+:8781/ sddl=D:(A;;GX;;;WD)
netsh advfirewall firewall delete rule name="LIWA Leaderboard 8781" >nul 2>&1
netsh advfirewall firewall add rule name="LIWA Leaderboard 8781" dir=in action=allow protocol=TCP localport=8781
echo.
echo Done. Restart the hub (start-hub.bat). The TV opens http://^<PC10 IP^>:8781/
pause
