@echo off
rem SimLab Hub - one-time network setup on PC10. Right-click > Run as administrator.
rem Allows the hub to listen on port 8780 for the whole LAN and opens that port in the Windows Firewall.
net session >nul 2>&1
if errorlevel 1 (
  echo Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
netsh http add urlacl url=http://+:8780/ sddl=D:(A;;GX;;;WD)
netsh advfirewall firewall delete rule name="SimLab Hub 8780" >nul 2>&1
netsh advfirewall firewall add rule name="SimLab Hub 8780" dir=in action=allow protocol=TCP localport=8780
echo.
echo Done. Start the hub with start-hub.bat (no administrator needed).
pause
