<#
    SimLab Hub - the small LAN server that links the tablet web app to the SimLab apps.
    Runs on PC10 (next to AssettoServer). Windows PowerShell 5.1, nothing to install.

      * serves the tablet web app (built by the client) from the  www\  folder      http://<PC10>:8780/
      * JSON API under /api/ (see HUB_API.md)
      * keeps its data in  data\  (people, seats, laps; practice / qualifying / race laps in separate files)

    The SimLab apps can only make outgoing requests, so everything goes through here:
      tablet --(people, seats, camera commands)--> hub <--(polls every 0.5 to 2 s)-- Driver apps, Broadcast app
#>
param([int]$Port = 0)

$ErrorActionPreference = 'Stop'
$HubVersion = '1.0.0'   # + LIWA 2027 database add-on
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Inv = [Globalization.CultureInfo]::InvariantCulture
$Utf8 = New-Object System.Text.UTF8Encoding($false)
$Utf8Bom = New-Object System.Text.UTF8Encoding($true)

# ------------------------------------------------------------------ config
$Cfg = @{ port = 8780; pin = '1234' }
$CfgPath = Join-Path $Root 'hub-config.json'
if (Test-Path $CfgPath) {
    $j = [IO.File]::ReadAllText($CfgPath) | ConvertFrom-Json
    if ($j.port) { $Cfg.port = [int]$j.port }
    if ($null -ne $j.pin) { $Cfg.pin = [string]$j.pin }
}
if ($Port -gt 0) { $Cfg.port = $Port }

$DataDir = Join-Path $Root 'data'
$WwwDir  = Join-Path $Root 'www'
New-Item -ItemType Directory -Force $DataDir | Out-Null
$DataPath = Join-Path $DataDir 'hub-data.json'

$PC_ONLINE_SECS = 10      # a PC is "online" when it asked within this many seconds
$BC_ONLINE_SECS = 30      # the Broadcast PC is "online" when it reported within this many seconds
$CMD_MAX_AGE    = 10      # camera commands older than this are never delivered (no surprise cuts later)
$SESSIONS = @('practice', 'qualify', 'race')
$SESSION_FILE = @{ practice = 'practice'; qualify = 'qualifying'; race = 'race' }
$ACTIONS = @('auto', 'driver', 'position', 'next_driver', 'prev_driver', 'next_camera', 'camera', 'camera_auto',
             'camera_hand', 'auto_director', 'min_shot', 'auto_return', 'overlay', 'results', 'results_next', 'unlock', 'lock')
$CAMERAS = @('track', 'chase', 'bonnet', 'chase2', 'bumper', 'heli', 'cockpit')
$OVERLAYS = @('tower', 'racecontrol', 'caption', 'camlabel', 'minimap')

# ------------------------------------------------------------------ small helpers
function Today { (Get-Date).ToString('yyyy-MM-dd', $Inv) }
function NowIso { (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss', $Inv) }
function NowTime { (Get-Date).ToString('HH:mm:ss', $Inv) }

function To-Json($o) {
    $s = ConvertTo-Json -InputObject $o -Depth 12 -Compress
    # Windows PowerShell escapes these; plain characters are easier for every client
    $u = '\' + 'u00'
    return $s.Replace($u + '27', "'").Replace($u + '26', '&').Replace($u + '3c', '<').Replace($u + '3e', '>')
}

function F($b, [string]$name) {
    if ($null -eq $b) { return $null }
    $p = $b.PSObject.Properties[$name]
    if ($p) { return $p.Value }
    return $null
}

function Csv-Cell($v) {
    if ($null -eq $v) { return '' }
    if ($v -is [bool]) { if ($v) { return '1' } else { return '0' } }
    $s = [string]::Format($Inv, '{0}', $v)
    if ($s -match '[",\r\n]') { return '"' + $s.Replace('"', '""') + '"' }
    return $s
}
function Csv-Line($values) { ($values | ForEach-Object { Csv-Cell $_ }) -join ',' }

function Append-Csv([string]$path, [string]$header, [string]$line) {
    $dir = Split-Path -Parent $path
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
    if (-not (Test-Path $path)) { [IO.File]::WriteAllText($path, $header + "`r`n", $Utf8Bom) }
    [IO.File]::AppendAllText($path, $line + "`r`n", $Utf8)
}

function Write-CsvFile([string]$path, [string]$header, $lines) {
    $dir = Split-Path -Parent $path
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
    $text = $header + "`r`n"
    foreach ($l in $lines) { $text += $l + "`r`n" }
    [IO.File]::WriteAllText($path, $text, $Utf8Bom)
}

function Fmt-Lap($ms) {
    if (-not $ms -or $ms -le 0) { return '' }
    $t = [int64]$ms
    $m = [math]::Floor($t / 60000)
    $s = ($t % 60000) / 1000.0
    return [string]::Format($Inv, '{0}:{1:00.000}', $m, $s)
}

function Log-Event([string]$event, [string]$detail) {
    try {
        Append-Csv (Join-Path $DataDir ((Today) + '\hub_log.csv')) 'time,event,detail' (Csv-Line @((NowTime), $event, $detail))
    } catch { }
    Write-Host ("{0}  {1,-14} {2}" -f (NowTime), $event, $detail)
}

# names: Latin letters only (the game cannot draw other scripts)
function Clean-Name($v, [int]$max) {
    if ($null -eq $v) { return '' }
    $s = ([string]$v).Trim() -replace '\s+', ' '
    if ($s.Length -gt $max) { $s = $s.Substring(0, $max).Trim() }
    return $s
}
function Is-Latin([string]$s) { return $s -match "^[A-Za-z0-9 .'\-]+$" }
function Phone-Key($phone) {
    $d = ([string]$phone) -replace '\D', ''
    if ($d.Length -gt 9) { $d = $d.Substring($d.Length - 9) }
    return $d
}
function Check-Digit([int]$a, [int]$b, [int]$c) { return ($a * 3 + $b * 7 + $c * 9) % 10 }
function Valid-Code($code) {
    $c = [string]$code
    if ($c -notmatch '^\d{4}$') { return $false }
    return (Check-Digit ([int][string]$c[0]) ([int][string]$c[1]) ([int][string]$c[2])) -eq [int][string]$c[3]
}

# ------------------------------------------------------------------ state
$S = @{
    rev = 0; cmdSeq = 0; lapSeq = 0
    people = New-Object System.Collections.ArrayList
    seats = @{}                                    # [int seat] = @{ code; assigned_at }
    commands = New-Object System.Collections.ArrayList
    lapDay = ''; laps = New-Object System.Collections.ArrayList
    lapIds = New-Object 'System.Collections.Generic.HashSet[string]'
    pcs = @{}                                      # [int seat] = @{ last; code; in_server; version }
    bc = $null; bcSeen = [datetime]::MinValue; bcLocked = $false; bcSession = ''
    dirty = $false
}
for ($n = 1; $n -le 8; $n++) { $S.seats[$n] = $null }

function Person-Hash($o) {
    $consent = $false
    $cv = F $o 'consent'
    if ($cv -eq $true -or [string]$cv -eq 'yes' -or [string]$cv -eq 'True') { $consent = $true }
    return [ordered]@{
        code = [string](F $o 'code'); name = [string](F $o 'name'); display = [string](F $o 'display')
        city = [string](F $o 'city'); phone = [string](F $o 'phone'); consent = $consent
        registered_at = [string](F $o 'registered_at')
    }
}

function Save-Data {
    $seats = @()
    for ($n = 1; $n -le 8; $n++) {
        $a = $S.seats[$n]
        if ($a) { $seats += [ordered]@{ seat = $n; code = $a.code; assigned_at = $a.assigned_at } }
    }
    $o = [ordered]@{ hub = $HubVersion; rev = $S.rev; cmdSeq = $S.cmdSeq; lapSeq = $S.lapSeq; people = $S.people; seats = $seats }
    $tmp = $DataPath + '.tmp'
    [IO.File]::WriteAllText($tmp, (To-Json $o), $Utf8)
    Move-Item -Force $tmp $DataPath
    $S.dirty = $false
}

function Load-Data {
    if (-not (Test-Path $DataPath)) { return }
    $o = [IO.File]::ReadAllText($DataPath) | ConvertFrom-Json
    $S.rev = [int](F $o 'rev'); $S.cmdSeq = [int](F $o 'cmdSeq'); $S.lapSeq = [int](F $o 'lapSeq')
    foreach ($p in @(F $o 'people')) { if ($p) { [void]$S.people.Add((Person-Hash $p)) } }
    foreach ($a in @(F $o 'seats')) {
        if ($a) {
            $n = [int](F $a 'seat')
            if ($n -ge 1 -and $n -le 8) { $S.seats[$n] = @{ code = [string](F $a 'code'); assigned_at = [string](F $a 'assigned_at') } }
        }
    }
}

function Bump { $S.rev++; $S.dirty = $true }

function Find-Person($code) {
    foreach ($p in $S.people) { if ($p.code -eq [string]$code) { return $p } }
    return $null
}
function Public-Person($p) {
    if (-not $p) { return $null }
    return [ordered]@{ code = $p.code; name = $p.name; display = $p.display; city = $p.city }
}
function Seat-Of($code) {
    for ($n = 1; $n -le 8; $n++) { $a = $S.seats[$n]; if ($a -and $a.code -eq [string]$code) { return $n } }
    return 0
}
function New-Code {
    $rnd = New-Object System.Random
    for ($i = 0; $i -lt 2000; $i++) {
        $x = $rnd.Next(0, 1000)
        $a = [math]::Floor($x / 100); $b = [math]::Floor($x / 10) % 10; $c = $x % 10
        $code = '{0}{1}{2}{3}' -f $a, $b, $c, (Check-Digit $a $b $c)
        if (-not (Find-Person $code)) { return $code }
    }
    return $null
}

function Bc-Online { return ((Get-Date) - $S.bcSeen).TotalSeconds -lt $BC_ONLINE_SECS }
function Is-Locked { return (Bc-Online) -and $S.bcLocked }

function Seat-View([int]$n, [bool]$withPc) {
    $a = $S.seats[$n]
    $p = $null
    if ($a) { $p = Find-Person $a.code }
    $v = [ordered]@{ seat = $n; code = $null; display = $null; name = $null; city = $null; assigned_at = $null }
    if ($p) { $v.code = $p.code; $v.display = $p.display; $v.name = $p.name; $v.city = $p.city; $v.assigned_at = $a.assigned_at }
    if ($withPc) {
        $pc = $S.pcs[$n]
        $v.pc_online = $false; $v.pc_last_seen = $null; $v.pc_code = $null; $v.pc_in_server = $false; $v.pc_version = $null
        if ($pc) {
            $v.pc_online = ((Get-Date) - $pc.last).TotalSeconds -lt $PC_ONLINE_SECS
            $v.pc_last_seen = $pc.last.ToString('yyyy-MM-ddTHH:mm:ss', $Inv)
            $v.pc_code = $pc.code; $v.pc_in_server = $pc.in_server; $v.pc_version = $pc.version
        }
    }
    return $v
}
function Seats-View([bool]$withPc) {
    $list = New-Object System.Collections.ArrayList
    for ($n = 1; $n -le 8; $n++) { [void]$list.Add((Seat-View $n $withPc)) }
    return ,$list
}

# ------------------------------------------------------------------ laps
$LAP_HEADER = 'id,client_id,date,time,session,pc,player_code,name,lap,lap_ms,lap_time,pit,in_server,track,car'
function Lap-File([string]$day, [string]$session) { Join-Path $DataDir ($day + '\' + $SESSION_FILE[$session] + '_laps.csv') }
function Best-File([string]$day, [string]$session) { Join-Path $DataDir ($day + '\' + $SESSION_FILE[$session] + '_best.csv') }

function Lap-FromRow($r) {
    return @{
        id = [int]$r.id; client_id = [string]$r.client_id; date = [string]$r.date; time = [string]$r.time
        session = [string]$r.session; pc = [int]("0" + $r.pc); code = [string]$r.player_code; name = [string]$r.name
        lap = [int]("0" + $r.lap); ms = [int]("0" + $r.lap_ms); pit = ([string]$r.pit -eq '1'); in_server = ([string]$r.in_server -eq '1')
        track = [string]$r.track; car = [string]$r.car
    }
}

function Load-DayLaps([string]$day) {
    $list = New-Object System.Collections.ArrayList
    foreach ($sess in $SESSIONS) {
        $f = Lap-File $day $sess
        if (Test-Path $f) { foreach ($r in (Import-Csv -Path $f -Encoding UTF8)) { [void]$list.Add((Lap-FromRow $r)) } }
    }
    $sorted = New-Object System.Collections.ArrayList
    foreach ($l in ($list | Sort-Object { $_.id })) { [void]$sorted.Add($l) }
    return ,$sorted
}

function Ensure-Today {
    $d = Today
    if ($S.lapDay -ne $d) {
        $S.lapDay = $d
        $S.laps = Load-DayLaps $d
        $S.lapIds.Clear()
        foreach ($l in $S.laps) { [void]$S.lapIds.Add($l.client_id); if ($l.id -gt $S.lapSeq) { $S.lapSeq = $l.id } }
    }
}

function Day-Laps([string]$day) {
    Ensure-Today
    if (-not $day -or $day -eq $S.lapDay) { return ,$S.laps }
    if ($day -notmatch '^\d{4}-\d{2}-\d{2}$') { return ,(New-Object System.Collections.ArrayList) }
    return Load-DayLaps $day
}

# best lap per person for one session type; pit laps only count when a person has nothing else
function Compute-Times($laps, [string]$session) {
    $by = @{}
    foreach ($l in $laps) {
        if ($l.session -ne $session) { continue }
        $k = if ($l.code) { $l.code } else { 'name:' + ([string]$l.name).ToLower() }
        $e = $by[$k]
        if (-not $e) { $e = @{ code = $l.code; name = $l.name; laps = 0; best = 0; pitBest = 0; pc = $l.pc; at = '' }; $by[$k] = $e }
        $e.laps++
        if ($l.name) { $e.name = $l.name }
        if ($l.pit) {
            if ($e.pitBest -eq 0 -or $l.ms -lt $e.pitBest) { $e.pitBest = $l.ms }
        } elseif ($e.best -eq 0 -or $l.ms -lt $e.best) { $e.best = $l.ms; $e.pc = $l.pc; $e.at = $l.time }
    }
    $rows = @()
    foreach ($e in $by.Values) {
        $b = if ($e.best -gt 0) { $e.best } else { $e.pitBest }
        if ($b -gt 0) { $rows += @{ code = $e.code; name = $e.name; best_ms = $b; laps = $e.laps; pc = $e.pc; at = $e.at } }
    }
    $rows = @($rows | Sort-Object { $_.best_ms })
    $out = New-Object System.Collections.ArrayList
    $rank = 0
    $lead = 0
    foreach ($r in $rows) {
        $rank++
        if ($rank -eq 1) { $lead = $r.best_ms }
        $p = Find-Person $r.code
        [void]$out.Add([ordered]@{
            rank = $rank; code = $r.code; name = $r.name; display = $(if ($p) { $p.display } else { $r.name })
            city = $(if ($p) { $p.city } else { '' }); best_ms = $r.best_ms; best = (Fmt-Lap $r.best_ms)
            gap_ms = $r.best_ms - $lead; laps = $r.laps; pc = $r.pc; set_at = $r.at
        })
    }
    return ,$out
}

function Write-BestFile([string]$day, [string]$session) {
    $rows = Compute-Times (Day-Laps $day) $session
    $lines = @()
    foreach ($r in $rows) { $lines += (Csv-Line @($r.rank, $r.code, $r.name, $r.city, $r.best, $r.best_ms, $r.gap_ms, $r.laps, $r.pc, $r.set_at)) }
    Write-CsvFile (Best-File $day $session) 'rank,player_code,name,city,best_lap,best_lap_ms,gap_ms,laps,pc,set_at' $lines
}

function Norm-Session($v) {
    $s = ([string]$v).ToLower()
    if ($s -like 'qual*' -or $s -eq 'hotlap') { return 'qualify' }
    if ($s -eq 'race') { return 'race' }
    return 'practice'
}

function Add-Lap($l) {
    Ensure-Today
    $cid = [string](F $l 'client_id')
    if (-not $cid) { $cid = 'hub-' + [guid]::NewGuid().ToString('N') }
    if ($S.lapIds.Contains($cid)) { return $null }          # already have it (a retry after a lost answer)
    $ms = [int](F $l 'ms')
    if ($ms -lt 1000) { return $null }
    $S.lapSeq++
    $code = [string](F $l 'code')
    $name = Clean-Name (F $l 'name') 40
    $p = $null
    if ($code) { $p = Find-Person $code }
    if ($p) { $name = $p.display }
    $lap = @{
        id = $S.lapSeq; client_id = $cid; date = $S.lapDay; time = (NowTime); session = (Norm-Session (F $l 'session'))
        pc = [int](F $l 'pc'); code = $code; name = $name; lap = [int](F $l 'lap'); ms = $ms
        pit = ((F $l 'pit') -eq $true); in_server = ((F $l 'in_server') -eq $true)
        track = [string](F $l 'track'); car = [string](F $l 'car')
    }
    [void]$S.laps.Add($lap)
    [void]$S.lapIds.Add($cid)
    Append-Csv (Lap-File $lap.date $lap.session) $LAP_HEADER (Csv-Line @($lap.id, $lap.client_id, $lap.date, $lap.time, $lap.session,
        $lap.pc, $lap.code, $lap.name, $lap.lap, $lap.ms, (Fmt-Lap $lap.ms), $lap.pit, $lap.in_server, $lap.track, $lap.car))
    $S.dirty = $true
    return $lap
}

function Lap-View($l) {
    return [ordered]@{ id = $l.id; date = $l.date; time = $l.time; session = $l.session; pc = $l.pc; code = $l.code; name = $l.name
                       lap = $l.lap; ms = $l.ms; lap_time = (Fmt-Lap $l.ms); pit = $l.pit; in_server = $l.in_server; track = $l.track; car = $l.car }
}

# ------------------------------------------------------------------ HTTP plumbing
function Send-Bytes($ctx, [int]$code, [byte[]]$bytes, [string]$type) {
    $r = $ctx.Response
    $r.StatusCode = $code
    $r.ContentType = $type
    $r.Headers['Access-Control-Allow-Origin'] = '*'
    $r.Headers['Access-Control-Allow-Headers'] = 'Content-Type, X-PIN'
    $r.Headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS'
    $r.Headers['Cache-Control'] = 'no-store'
    $r.ContentLength64 = $bytes.Length
    if ($bytes.Length -gt 0) { $r.OutputStream.Write($bytes, 0, $bytes.Length) }
    $r.Close()
}
function Send-Text($ctx, [int]$code, [string]$text, [string]$type) { Send-Bytes $ctx $code ($Utf8.GetBytes($text)) $type }
function Send-Json($ctx, [int]$code, $obj) { Send-Text $ctx $code (To-Json $obj) 'application/json; charset=utf-8' }
function Send-Err($ctx, [int]$code, [string]$err, [string]$msg) {
    Send-Json $ctx $code ([ordered]@{ error = $err; message = $msg; rev = $S.rev })
}

function Pin-Ok($ctx) {
    if (-not $Cfg.pin) { return $true }
    $pin = $ctx.Request.Headers['X-PIN']
    if (-not $pin) { $pin = $ctx.Request.QueryString['pin'] }
    return ($pin -eq $Cfg.pin)
}

$MIME = @{ '.html' = 'text/html; charset=utf-8'; '.htm' = 'text/html; charset=utf-8'; '.js' = 'application/javascript; charset=utf-8'
           '.mjs' = 'application/javascript; charset=utf-8'; '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json; charset=utf-8'
           '.png' = 'image/png'; '.jpg' = 'image/jpeg'; '.jpeg' = 'image/jpeg'; '.gif' = 'image/gif'; '.svg' = 'image/svg+xml'
           '.ico' = 'image/x-icon'; '.webp' = 'image/webp'; '.woff' = 'font/woff'; '.woff2' = 'font/woff2'; '.ttf' = 'font/ttf'
           '.webmanifest' = 'application/manifest+json'; '.txt' = 'text/plain; charset=utf-8'; '.map' = 'application/json' }

function Serve-Static($ctx, [string]$path) {
    $base = $WwwDir
    $rel = [Uri]::UnescapeDataString($path).TrimStart('/').Replace('/', '\')
    if ($rel -eq '') { $rel = 'index.html' }
    $baseFull = [IO.Path]::GetFullPath($base)
    $full = [IO.Path]::GetFullPath((Join-Path $baseFull $rel))
    if (-not $full.StartsWith($baseFull, [StringComparison]::OrdinalIgnoreCase)) { Send-Text $ctx 403 'Forbidden' 'text/plain'; return }
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
        # single-page apps: unknown paths without an extension get index.html
        if ([IO.Path]::GetExtension($full) -eq '') { $full = Join-Path $baseFull 'index.html' }
    }
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { Send-Text $ctx 404 'Not found' 'text/plain'; return }
    $ext = [IO.Path]::GetExtension($full).ToLower()
    if (@('.mp3', '.m4a', '.ogg', '.wav') -contains $ext -and (Get-Command Serve-Media -ErrorAction SilentlyContinue)) { return Serve-Media $ctx $full $ext }   # LIWA DB: tablet music
    $type = $MIME[$ext]
    if (-not $type) { $type = 'application/octet-stream' }
    Send-Bytes $ctx 200 ([IO.File]::ReadAllBytes($full)) $type
}

# ------------------------------------------------------------------ API
function Handle-Api($ctx, [string]$m, [string]$p, $q, $body) {

    # >>> LIWA DB: permanent SQLite store and leaderboard (liwa-db.ps1)
    if ($p.StartsWith('/api/x/')) {
        if (Get-Command Db-Api -ErrorAction SilentlyContinue) { return Db-Api $ctx $m $p $q $body }
        return Send-Err $ctx 503 'DB_OFF' 'liwa-db.ps1 is missing next to hub.ps1'
    }
    # <<< LIWA DB

    # ---------------- info
    if ($p -eq '/api/ping') {
        return Send-Json $ctx 200 ([ordered]@{ ok = $true; hub = 'SimLab Hub'; version = $HubVersion; time = (NowIso); rev = $S.rev })
    }

    # ---------------- racer PC (Driver app): seat assignment + heartbeat
    if ($p -match '^/api/pc/(\d+)$' -and $m -eq 'GET') {
        $n = [int]$Matches[1]
        if ($n -lt 1 -or $n -gt 8) { return Send-Err $ctx 404 'NO_SEAT' 'Seats are 1 to 8' }
        $S.pcs[$n] = @{ last = (Get-Date); code = $q['code']; in_server = ($q['online'] -eq '1'); version = $q['v'] }
        $v = Seat-View $n $false
        $v.rev = $S.rev
        $v.locked = (Is-Locked)
        return Send-Json $ctx 200 $v
    }

    # ---------------- laps (Driver apps send every lap; anyone may read)
    if ($p -eq '/api/laps' -and $m -eq 'POST') {
        $items = @(F $body 'laps')
        if ($items.Count -eq 0 -and (F $body 'ms')) { $items = @($body) }
        $added = 0
        $touched = @{}
        foreach ($l in $items) { if ($l) { $x = Add-Lap $l; if ($x) { $added++; $touched[$x.session] = $true } } }
        foreach ($sess in $touched.Keys) { try { Write-BestFile $S.lapDay $sess } catch { } }
        if ($added -gt 0) { Log-Event 'laps' ("{0} lap(s) received" -f $added) }
        return Send-Json $ctx 200 ([ordered]@{ ok = $true; received = $items.Count; added = $added; last_id = $S.lapSeq })
    }
    if ($p -eq '/api/laps' -and $m -eq 'GET') {
        $after = [int]("0" + $q['after'])
        $list = New-Object System.Collections.ArrayList
        foreach ($l in (Day-Laps $q['day'])) {
            if ($l.id -le $after) { continue }
            if ($q['session'] -and $l.session -ne (Norm-Session $q['session'])) { continue }
            if ($q['code'] -and $l.code -ne $q['code']) { continue }
            if ($q['online'] -eq '0' -and $l.in_server) { continue }
            if ($q['online'] -eq '1' -and -not $l.in_server) { continue }
            [void]$list.Add((Lap-View $l))
            if ($list.Count -ge 500) { break }
        }
        return Send-Json $ctx 200 ([ordered]@{ last_id = $S.lapSeq; laps = $list })
    }
    if ($p -eq '/api/times' -and $m -eq 'GET') {
        $sess = Norm-Session $q['session']
        $day = $q['day']; if (-not $day) { Ensure-Today; $day = $S.lapDay }
        return Send-Json $ctx 200 ([ordered]@{ day = $day; session = $sess; rows = (Compute-Times (Day-Laps $day) $sess) })
    }

    # ---------------- Broadcast PC
    if ($p -eq '/api/bc/poll' -and $m -eq 'GET') {
        $since = $q['since']
        $o = [ordered]@{ rev = $S.rev; changed = ($since -ne [string]$S.rev); last_cmd = $S.cmdSeq }
        if ($o.changed) {
            $pp = New-Object System.Collections.ArrayList
            foreach ($x in $S.people) { [void]$pp.Add((Public-Person $x)) }
            $o.people = $pp
            $o.seats = Seats-View $false
        }
        $cmds = New-Object System.Collections.ArrayList
        if ($null -ne $q['after'] -and $q['after'] -ne '') {
            $after = [int]$q['after']
            foreach ($c in $S.commands) {
                if ($c.id -gt $after -and ((Get-Date) - $c.t).TotalSeconds -lt $CMD_MAX_AGE) { [void]$cmds.Add($c.cmd) }
            }
        }
        $o.commands = $cmds
        return Send-Json $ctx 200 $o
    }
    if ($p -eq '/api/bc/status' -and $m -eq 'POST') {
        if ($null -eq $body) { return Send-Err $ctx 400 'NO_BODY' 'JSON body expected' }
        # an empty Lua table can arrive as {} instead of []: lists are always lists for the tablet
        foreach ($k in @('drivers', 'cameras', 'overlays')) {
            $pp = $body.PSObject.Properties[$k]
            if ($pp -and -not ($pp.Value -is [array])) { $pp.Value = @() }
        }
        $S.bc = $body
        $S.bcSeen = Get-Date
        $S.bcLocked = ((F $body 'locked') -eq $true)
        $S.bcSession = [string](F $body 'session')
        return Send-Json $ctx 200 ([ordered]@{ ok = $true; rev = $S.rev })
    }

    # ---------------- tablet: overall state in one call (no phone numbers)
    if ($p -eq '/api/status' -and $m -eq 'GET') {
        return Send-Json $ctx 200 ([ordered]@{
            rev = $S.rev; time = (NowIso); locked = (Is-Locked); session = $S.bcSession
            broadcast_online = (Bc-Online); seats = (Seats-View $true); people_count = $S.people.Count; last_lap_id = $S.lapSeq })
    }
    if ($p -eq '/api/broadcast' -and $m -eq 'GET') {
        $age = $null
        if ($S.bcSeen -ne [datetime]::MinValue) { $age = [math]::Round(((Get-Date) - $S.bcSeen).TotalSeconds, 1) }
        return Send-Json $ctx 200 ([ordered]@{ online = (Bc-Online); age_s = $age; status = $S.bc })
    }

    # ---------------- everything below changes data or shows phone numbers: manager PIN
    if (-not (Pin-Ok $ctx)) { return Send-Err $ctx 401 'BAD_PIN' 'Wrong or missing manager PIN (header X-PIN)' }

    if ($p -eq '/api/broadcast/command' -and $m -eq 'POST') {
        $action = [string](F $body 'action')
        if ($ACTIONS -notcontains $action) { return Send-Err $ctx 400 'BAD_ACTION' ('Unknown action "' + $action + '"') }
        $cmd = [ordered]@{ id = 0; action = $action }
        foreach ($k in @('car', 'pos', 'camera', 'on', 'seconds', 'overlay', 'show')) {
            $v = F $body $k
            if ($null -ne $v) { $cmd[$k] = $v }
        }
        if (@('camera', 'camera_auto', 'camera_hand') -contains $action -and $CAMERAS -notcontains [string]$cmd.camera) {
            return Send-Err $ctx 400 'BAD_CAMERA' ('camera must be one of: ' + ($CAMERAS -join ', '))
        }
        if ($action -eq 'overlay' -and $OVERLAYS -notcontains [string]$cmd.overlay) {
            return Send-Err $ctx 400 'BAD_OVERLAY' ('overlay must be one of: ' + ($OVERLAYS -join ', '))
        }
        if ($action -eq 'driver' -and $null -eq $cmd.car) { return Send-Err $ctx 400 'NO_CAR' 'driver needs "car" (the car index from /api/broadcast)' }
        if ($action -eq 'position' -and $null -eq $cmd.pos) { return Send-Err $ctx 400 'NO_POS' 'position needs "pos" (1-based)' }
        $S.cmdSeq++
        $cmd.id = $S.cmdSeq
        [void]$S.commands.Add(@{ id = $S.cmdSeq; t = (Get-Date); cmd = $cmd })
        while ($S.commands.Count -gt 200) { $S.commands.RemoveAt(0) }
        $S.dirty = $true
        return Send-Json $ctx 200 ([ordered]@{ ok = $true; id = $cmd.id; broadcast_online = (Bc-Online) })
    }

    if ($p -eq '/api/people' -and $m -eq 'GET') {
        $qs = ([string]$q['q']).ToLower()
        $list = New-Object System.Collections.ArrayList
        foreach ($x in $S.people) {
            $hay = ($x.name + ' ' + $x.display + ' ' + $x.city + ' ' + $x.code + ' ' + $x.phone).ToLower()
            if (-not $qs -or $hay.Contains($qs)) {
                $v = [ordered]@{}
                foreach ($k in $x.Keys) { $v[$k] = $x[$k] }
                $v.seat = Seat-Of $x.code
                [void]$list.Add($v)
            }
        }
        return Send-Json $ctx 200 ([ordered]@{ rev = $S.rev; people = $list })
    }
    if ($p -eq '/api/people.csv' -and $m -eq 'GET') {
        $text = "code,name,display,city,phone,consent,registered_at`r`n"
        foreach ($x in $S.people) { $text += (Csv-Line @($x.code, $x.name, $x.display, $x.city, $x.phone, $(if ($x.consent) { 'yes' } else { 'no' }), $x.registered_at)) + "`r`n" }
        $bytes = $Utf8Bom.GetPreamble() + $Utf8.GetBytes($text)
        $ctx.Response.Headers['Content-Disposition'] = 'attachment; filename="people.csv"'
        return Send-Bytes $ctx 200 $bytes 'text/csv; charset=utf-8'
    }
    if ($p -eq '/api/people' -and $m -eq 'POST') {
        $name = Clean-Name (F $body 'name') 40
        $display = Clean-Name (F $body 'display') 18
        if (-not $display) { $display = Clean-Name $name 18 }
        $city = Clean-Name (F $body 'city') 30
        $phone = ([string](F $body 'phone')) -replace '[^\d\+\s\-]', ''
        if (-not $name) { return Send-Err $ctx 400 'NO_NAME' 'Name is required' }
        if (-not (Is-Latin $name) -or -not (Is-Latin $display)) { return Send-Err $ctx 400 'BAD_NAME' 'Latin letters only (A-Z, digits, space, - . '')' }
        if (-not $city) { return Send-Err $ctx 400 'NO_CITY' 'City is required' }
        if (-not (Is-Latin $city)) { return Send-Err $ctx 400 'BAD_CITY' 'City: Latin letters only' }
        if ((Phone-Key $phone).Length -lt 8) { return Send-Err $ctx 400 'BAD_PHONE' 'A valid phone number is required' }
        if ((F $body 'consent') -ne $true) { return Send-Err $ctx 400 'NO_CONSENT' 'The participant must agree (consent: true)' }
        foreach ($x in $S.people) {
            if ((Phone-Key $x.phone) -eq (Phone-Key $phone)) {
                return Send-Json $ctx 409 ([ordered]@{ error = 'PHONE_EXISTS'; message = ('Already registered: ' + $x.name + ', code ' + $x.code); person = $x; rev = $S.rev })
            }
        }
        $code = New-Code
        if (-not $code) { return Send-Err $ctx 409 'NO_CODE' 'No free code left' }
        $person = [ordered]@{ code = $code; name = $name; display = $display; city = $city; phone = $phone.Trim(); consent = $true; registered_at = (NowIso) }
        [void]$S.people.Add($person)
        Bump
        Log-Event 'register' ("{0} {1} ({2})" -f $code, $name, $city)
        return Send-Json $ctx 201 ([ordered]@{ rev = $S.rev; person = $person })
    }
    if ($p -match '^/api/people/(\d{4})$') {
        $x = Find-Person $Matches[1]
        if (-not $x) { return Send-Err $ctx 404 'NO_PERSON' 'Unknown code' }
        if ($m -eq 'GET') { return Send-Json $ctx 200 ([ordered]@{ rev = $S.rev; person = $x; seat = (Seat-Of $x.code) }) }
        if ($m -eq 'PUT') {
            foreach ($k in @('name', 'display', 'city')) {
                $v = F $body $k
                if ($null -ne $v -and [string]$v -ne '') {
                    $maxes = @{ name = 40; display = 18; city = 30 }
                    $c = Clean-Name $v $maxes[$k]
                    if (-not (Is-Latin $c)) { return Send-Err $ctx 400 'BAD_NAME' ($k + ': Latin letters only') }
                    $x[$k] = $c
                }
            }
            $ph = F $body 'phone'
            if ($ph) {
                $ph = ([string]$ph) -replace '[^\d\+\s\-]', ''
                if ((Phone-Key $ph).Length -lt 8) { return Send-Err $ctx 400 'BAD_PHONE' 'A valid phone number is required' }
                foreach ($y in $S.people) { if ($y.code -ne $x.code -and (Phone-Key $y.phone) -eq (Phone-Key $ph)) { return Send-Err $ctx 409 'PHONE_EXISTS' ('Phone already used by ' + $y.name) } }
                $x.phone = $ph.Trim()
            }
            Bump
            Log-Event 'edit' ("{0} {1}" -f $x.code, $x.name)
            return Send-Json $ctx 200 ([ordered]@{ rev = $S.rev; person = $x })
        }
        if ($m -eq 'DELETE') {
            if ((Seat-Of $x.code) -gt 0) { return Send-Err $ctx 409 'IN_SEAT' ('Clear PC ' + (Seat-Of $x.code) + ' first') }
            [void]$S.people.Remove($x)
            Bump
            Log-Event 'delete' ("{0} {1}" -f $x.code, $x.name)
            return Send-Json $ctx 200 ([ordered]@{ rev = $S.rev; ok = $true })
        }
    }

    if ($p -eq '/api/seats' -and $m -eq 'GET') {
        return Send-Json $ctx 200 ([ordered]@{ rev = $S.rev; locked = (Is-Locked); session = $S.bcSession; seats = (Seats-View $true) })
    }
    if ($p -match '^/api/seats/(\d+)$') {
        $n = [int]$Matches[1]
        if ($n -lt 1 -or $n -gt 8) { return Send-Err $ctx 404 'NO_SEAT' 'Seats are 1 to 8' }
        $force = ((F $body 'force') -eq $true) -or ($q['force'] -eq '1')
        if ((Is-Locked) -and -not $force) { return Send-Err $ctx 423 'SEAT_LOCKED' 'Race running - seats locked (send force: true to override)' }
        if ($m -eq 'PUT') {
            $code = [string](F $body 'code')
            $x = Find-Person $code
            if (-not $x) { return Send-Err $ctx 404 'NO_PERSON' 'Unknown code' }
            $old = Seat-Of $code
            if ($old -gt 0 -and $old -ne $n) { $S.seats[$old] = $null }
            $S.seats[$n] = @{ code = $code; assigned_at = (NowIso) }
            Bump
            if ((Is-Locked) -and $force) { Add-UnlockCommand }
            Log-Event 'assign' ("PC {0} <- {1} {2}{3}" -f $n, $code, $x.display, $(if ($old -gt 0 -and $old -ne $n) { " (moved from PC $old)" } else { '' }))
            return Send-Json $ctx 200 ([ordered]@{ rev = $S.rev; seat = (Seat-View $n $true); moved_from = $old })
        }
        if ($m -eq 'DELETE') {
            $S.seats[$n] = $null
            Bump
            if ((Is-Locked) -and $force) { Add-UnlockCommand }
            Log-Event 'clear' ("PC {0}" -f $n)
            return Send-Json $ctx 200 ([ordered]@{ rev = $S.rev; seat = (Seat-View $n $true) })
        }
    }

    return Send-Err $ctx 404 'NOT_FOUND' ("No API route " + $m + ' ' + $p)
}

function Add-UnlockCommand {
    $S.cmdSeq++
    [void]$S.commands.Add(@{ id = $S.cmdSeq; t = (Get-Date); cmd = [ordered]@{ id = $S.cmdSeq; action = 'unlock' } })
}

function Handle($ctx) {
    $req = $ctx.Request
    $m = $req.HttpMethod.ToUpper()
    $p = $req.Url.AbsolutePath
    if ($p.Length -gt 1) { $p = $p.TrimEnd('/') }
    if ($m -eq 'OPTIONS') { return Send-Text $ctx 204 '' 'text/plain' }
    if ($BoardOn -and $req.LocalEndPoint.Port -eq $BoardPort) { return Handle-Board $ctx $m $p $req.QueryString }   # LIWA DB
    if (-not $p.StartsWith('/api/')) {
        if ($m -ne 'GET' -and $m -ne 'HEAD') { return Send-Text $ctx 405 'Method not allowed' 'text/plain' }
        return Serve-Static $ctx $p
    }
    $body = $null
    if ($req.HasEntityBody) {
        $sr = New-Object IO.StreamReader($req.InputStream, $Utf8)
        $raw = $sr.ReadToEnd()
        $sr.Close()
        if ($raw.Trim()) {
            try { $body = $raw | ConvertFrom-Json } catch { return Send-Err $ctx 400 'BAD_JSON' 'The body is not valid JSON' }
        }
    }
    Handle-Api $ctx $m $p $req.QueryString $body
}

# ------------------------------------------------------------------ start
Load-Data
Ensure-Today

# >>> LIWA DB
$LiwaDbFile = Join-Path $Root 'liwa-db.ps1'
if (Test-Path $LiwaDbFile) { . $LiwaDbFile }
# <<< LIWA DB

# >>> LIWA DB: the tablet port plus a second port for the leaderboard screen
if (Get-Command Liwa-OpenListener -ErrorAction SilentlyContinue) {
    $open = Liwa-OpenListener
    $listener = $open.listener
    $lanOk = $open.lan
} else {
# <<< LIWA DB
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://+:$($Cfg.port)/")
$lanOk = $true
try { $listener.Start() } catch {
    $lanOk = $false
    $listener = New-Object System.Net.HttpListener
    $listener.Prefixes.Add("http://localhost:$($Cfg.port)/")
    $listener.Start()
}
}   # LIWA DB

$ips = @()
try { $ips = @([Net.Dns]::GetHostAddresses([Net.Dns]::GetHostName()) | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | ForEach-Object { $_.ToString() }) } catch { }
Write-Host ''
Write-Host "  SIMLAB HUB $HubVersion" -ForegroundColor Yellow
Write-Host "  Data folder : $DataDir"
if ($lanOk) {
    foreach ($ip in $ips) { Write-Host ("  Tablet      : http://{0}:{1}/" -f $ip, $Cfg.port) -ForegroundColor Green }
    foreach ($ip in $ips) { Write-Host ("  Apps (hub)  : {0}" -f $ip) }
    # >>> LIWA DB
    if ($BoardOn) { foreach ($ip in $ips) { Write-Host ("  Leaderboard : http://{0}:{1}/" -f $ip, $BoardPort) -ForegroundColor Green } }
    elseif ($BoardPort -gt 0) { Write-Host ("  Leaderboard : port {0} is closed. Run setup-leaderboard-port.bat once as administrator." -f $BoardPort) -ForegroundColor Red }
    # <<< LIWA DB
} else {
    Write-Host ("  ONLY THIS PC: http://localhost:{0}/   (run setup-network.bat once as administrator for the LAN)" -f $Cfg.port) -ForegroundColor Red
}
if ($Cfg.pin) { Write-Host "  Manager PIN is set (hub-config.json)." } else { Write-Host "  No manager PIN (hub-config.json)." -ForegroundColor Red }
Write-Host '  Close this window (or Ctrl+C) to stop the hub.'
Write-Host ''
if (Get-Command Db-Init -ErrorAction SilentlyContinue) { Db-Init }   # LIWA DB
Log-Event 'start' ("hub {0} port {1}{2}" -f $HubVersion, $Cfg.port, $(if ($lanOk) { '' } else { ' (localhost only)' }))

$lastSave = Get-Date
try {
    while ($listener.IsListening) {
        $async = $listener.BeginGetContext($null, $null)
        while (-not $async.AsyncWaitHandle.WaitOne(500)) {
            if ($S.dirty -and ((Get-Date) - $lastSave).TotalSeconds -ge 1) { try { Save-Data } catch { Write-Host "save failed: $_" -ForegroundColor Red }; $lastSave = Get-Date }
            if ($DbOn) { Db-Tick }   # LIWA DB
        }
        $ctx = $listener.EndGetContext($async)
        try { Handle $ctx } catch {
            Write-Host ("error: {0}" -f $_) -ForegroundColor Red
            try { Send-Err $ctx 500 'HUB_ERROR' ([string]$_) } catch { }
        }
        if ($S.dirty -and ((Get-Date) - $lastSave).TotalSeconds -ge 1) { try { Save-Data } catch { }; $lastSave = Get-Date }
        if ($DbOn) { Db-Tick }   # LIWA DB
    }
} finally {
    if ($S.dirty) { try { Save-Data } catch { } }
    $listener.Stop()
}
