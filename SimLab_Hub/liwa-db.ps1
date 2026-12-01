<#
    LIWA 2027 - permanent SQLite store for the SimLab Hub.

    Loaded by hub.ps1 (see the "LIWA DB" blocks there). Uses the SQLite engine that ships inside
    Windows 10 / 11 (C:\Windows\System32\winsqlite3.dll), so there is still nothing to install.
    If a sqlite3.dll is placed next to hub.ps1, that one is used instead.

    Database file:  SimLab_Hub\db\liwa2027.sqlite
      * kept OUTSIDE the data\ folder on purpose: clearing data\ for a new tournament day
        never touches the permanent record.
      * people (with phone and chosen mode), every check-in, every lap of every day, every seat change.

    Extra API (all under /api/x/):
      GET  /api/x/info                         engine, file, counts                         (open)
      GET  /api/x/leaderboard?mode=&session=&day=&limit=   all-time best laps            (open, no phones)
      GET  /api/x/driver/{code}                one driver's bests per mode                  (open, no phones)
      GET  /api/x/people                       code -> mode, check-ins                       (PIN)
      POST /api/x/entry  { code, mode, seat? } records a check-in and the chosen mode        (PIN)
      GET  /api/x/export.csv?pin=              everyone, all modes, best laps                (PIN)

    Leaderboard port (default 8781): http://<PC10>:8781/ shows only the leaderboard, for the TV device.
    That port serves the leaderboard files and the open read-only API; nothing with phone numbers, nothing that changes data.
#>

# leaderboard screen: its own port (hub-config.json "leaderboard_port", default 8781, 0 = off)
$BoardPort = 8781
try { $bj = [IO.File]::ReadAllText($CfgPath) | ConvertFrom-Json; if ($null -ne $bj.leaderboard_port) { $BoardPort = [int]$bj.leaderboard_port } } catch { }
$BoardOn = $false
# analytics page PIN (hub-config.json "admin_pin"); without it the manager PIN opens the admin page too
$AdminPin = ''
try { if ($bj -and $null -ne $bj.admin_pin) { $AdminPin = [string]$bj.admin_pin } } catch { }

$DbOn = $false
$DbEngine = ''
$DbDir = Join-Path $Root 'db'
$DbPath = Join-Path $DbDir 'liwa2027.sqlite'
$DbState = @{ rev = -1; lapDay = ''; lapId = 0; lastTick = [datetime]::MinValue; boardRev = 0; lapPrint = $false }

$DbSource = @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Runtime.InteropServices;
using System.Text;

public class LiwaDb : IDisposable {
    const string LIB = "__LIB__";
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_open_v2(byte[] filename, out IntPtr db, int flags, IntPtr vfs);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_close_v2(IntPtr db);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_prepare16_v2(IntPtr db, [MarshalAs(UnmanagedType.LPWStr)] string sql, int nBytes, out IntPtr stmt, IntPtr tail);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_step(IntPtr stmt);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_finalize(IntPtr stmt);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_bind_null(IntPtr stmt, int i);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_bind_int64(IntPtr stmt, int i, long v);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_bind_double(IntPtr stmt, int i, double v);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_bind_text16(IntPtr stmt, int i, [MarshalAs(UnmanagedType.LPWStr)] string v, int n, IntPtr destructor);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_column_count(IntPtr stmt);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_column_type(IntPtr stmt, int i);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern long sqlite3_column_int64(IntPtr stmt, int i);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern double sqlite3_column_double(IntPtr stmt, int i);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern IntPtr sqlite3_column_text16(IntPtr stmt, int i);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern IntPtr sqlite3_column_name16(IntPtr stmt, int i);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern IntPtr sqlite3_errmsg16(IntPtr db);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern long sqlite3_last_insert_rowid(IntPtr db);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_changes(IntPtr db);
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern IntPtr sqlite3_libversion();
    [DllImport(LIB, CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_busy_timeout(IntPtr db, int ms);

    IntPtr db = IntPtr.Zero;
    static readonly IntPtr TRANSIENT = new IntPtr(-1);

    public LiwaDb(string path) {
        byte[] p = Encoding.UTF8.GetBytes(path + "\0");
        int rc = sqlite3_open_v2(p, out db, 0x02 | 0x04 | 0x10000, IntPtr.Zero);   // READWRITE | CREATE | FULLMUTEX
        if (rc != 0) { throw new Exception("SQLite open failed (" + rc + ") for " + path); }
        sqlite3_busy_timeout(db, 3000);
    }

    public static string Version() { return Marshal.PtrToStringAnsi(sqlite3_libversion()); }

    string Err() { return Marshal.PtrToStringUni(sqlite3_errmsg16(db)); }

    IntPtr Prepare(string sql, object[] args) {
        IntPtr st;
        int rc = sqlite3_prepare16_v2(db, sql, -1, out st, IntPtr.Zero);
        if (rc != 0) { throw new Exception("SQLite: " + Err() + " in: " + sql); }
        if (args != null) {
            for (int i = 0; i < args.Length; i++) {
                object a = args[i];
                int ix = i + 1;
                if (a == null || a is DBNull) { sqlite3_bind_null(st, ix); }
                else if (a is bool) { sqlite3_bind_int64(st, ix, ((bool)a) ? 1 : 0); }
                else if (a is int || a is long || a is short || a is byte || a is uint) { sqlite3_bind_int64(st, ix, Convert.ToInt64(a)); }
                else if (a is double || a is float || a is decimal) { sqlite3_bind_double(st, ix, Convert.ToDouble(a)); }
                else { sqlite3_bind_text16(st, ix, Convert.ToString(a, System.Globalization.CultureInfo.InvariantCulture), -1, TRANSIENT); }
            }
        }
        return st;
    }

    public int Exec(string sql, object[] args) {
        IntPtr st = Prepare(sql, args);
        try {
            int rc;
            while ((rc = sqlite3_step(st)) == 100) { }
            if (rc != 101) { throw new Exception("SQLite: " + Err()); }
            return sqlite3_changes(db);
        } finally { sqlite3_finalize(st); }
    }

    public void Script(string sql) {
        foreach (string part in sql.Split(';')) {
            if (part.Trim().Length > 0) { Exec(part, null); }
        }
    }

    public ArrayList Query(string sql, object[] args) {
        ArrayList rows = new ArrayList();
        IntPtr st = Prepare(sql, args);
        try {
            int n = sqlite3_column_count(st);
            string[] names = new string[n];
            for (int i = 0; i < n; i++) { names[i] = Marshal.PtrToStringUni(sqlite3_column_name16(st, i)); }
            int rc;
            while ((rc = sqlite3_step(st)) == 100) {
                OrderedDictionary row = new OrderedDictionary();
                for (int i = 0; i < n; i++) {
                    int t = sqlite3_column_type(st, i);
                    object v = null;
                    if (t == 1) { v = sqlite3_column_int64(st, i); }
                    else if (t == 2) { v = sqlite3_column_double(st, i); }
                    else if (t == 3) { v = Marshal.PtrToStringUni(sqlite3_column_text16(st, i)); }
                    row[names[i]] = v;
                }
                rows.Add(row);
            }
            if (rc != 101) { throw new Exception("SQLite: " + Err()); }
        } finally { sqlite3_finalize(st); }
        return rows;
    }

    public object Scalar(string sql, object[] args) {
        ArrayList r = Query(sql, args);
        if (r.Count == 0) { return null; }
        OrderedDictionary row = (OrderedDictionary)r[0];
        return row.Count > 0 ? row[0] : null;
    }

    public long LastId() { return sqlite3_last_insert_rowid(db); }

    public void Dispose() { if (db != IntPtr.Zero) { sqlite3_close_v2(db); db = IntPtr.Zero; } }
}
'@

$DbSchema = @'
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
CREATE TABLE IF NOT EXISTS people (
  code TEXT PRIMARY KEY, name TEXT, display TEXT, city TEXT, phone TEXT, consent INTEGER,
  registered_at TEXT, mode TEXT, mode_at TEXT, updated_at TEXT, removed INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, mode TEXT, seat INTEGER, at TEXT);
CREATE TABLE IF NOT EXISTS laps (
  id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT UNIQUE, hub_id INTEGER, date TEXT, time TEXT,
  session TEXT, pc INTEGER, code TEXT, name TEXT, lap INTEGER, ms INTEGER, pit INTEGER, in_server INTEGER,
  track TEXT, car TEXT, mode TEXT);
CREATE INDEX IF NOT EXISTS laps_code ON laps(code);
CREATE INDEX IF NOT EXISTS laps_mode ON laps(mode, session, ms);
CREATE TABLE IF NOT EXISTS seat_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, seat INTEGER, code TEXT);
CREATE INDEX IF NOT EXISTS seat_log_code ON seat_log(code);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)
'@

function Db-Args { return ,([object[]]$args) }

# timestamps are stored as YYYY-MM-DDTHH:mm:ss so they sort and group by hour
function Iso-Time($v) {
    if ($null -eq $v) { return '' }
    if ($v -is [datetime]) { return $v.ToString('yyyy-MM-ddTHH:mm:ss', $Inv) }
    $s = [string]$v
    if ($s -match '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}') { return $s.Substring(0, 19) }
    $d = [datetime]::MinValue
    if ([datetime]::TryParse($s, $Inv, [Globalization.DateTimeStyles]::None, [ref]$d)) { return $d.ToString('yyyy-MM-ddTHH:mm:ss', $Inv) }
    return $s
}

function Db-Init {
    try {
        New-Item -ItemType Directory -Force $DbDir | Out-Null
        $lib = 'winsqlite3.dll'
        $local = Join-Path $Root 'sqlite3.dll'
        if (Test-Path $local) { $lib = $local }
        if ($env:LIWA_SQLITE_LIB) { $lib = $env:LIWA_SQLITE_LIB }      # development on non-Windows
        if (-not ('LiwaDb' -as [type])) {
            Add-Type -TypeDefinition ($DbSource.Replace('__LIB__', $lib.Replace('\', '\\'))) -Language CSharp
        }
        $script:Db = New-Object LiwaDb($DbPath)
        $Db.Script($DbSchema)
        try { $Db.Exec('ALTER TABLE seat_log ADD COLUMN mode TEXT', $null) | Out-Null } catch { }   # added in v2; fails harmlessly when present
        # a match = a driver put in a seat (kiosk or staff); a move within 3 minutes is the same match
        $Db.Exec("DROP VIEW IF EXISTS matches", $null) | Out-Null
        $Db.Exec("CREATE VIEW matches AS SELECT s.id, s.at, s.seat, s.code, IFNULL(s.mode, '') AS mode FROM seat_log s WHERE IFNULL(s.code, '') <> ''
                  AND NOT EXISTS (SELECT 1 FROM seat_log s2 WHERE s2.code = s.code AND s2.id < s.id AND s2.at >= replace(datetime(replace(s.at, 'T', ' '), '-3 minutes'), ' ', 'T'))", $null) | Out-Null
        $script:DbEngine = 'SQLite ' + [LiwaDb]::Version() + ' (' + (Split-Path -Leaf $lib) + ')'
        $script:DbOn = $true
        Db-ImportHistory
        Db-SyncPeople
        Db-SyncLaps
        $DbState.lapPrint = $true
        $n = $Db.Scalar('SELECT COUNT(*) FROM people', $null)
        $l = $Db.Scalar('SELECT COUNT(*) FROM laps', $null)
        Write-Host ("  Database    : {0}  ({1} people, {2} laps, {3})" -f $DbPath, $n, $l, $DbEngine) -ForegroundColor Green
    } catch {
        $script:DbOn = $false
        Write-Host ("  Database    : OFF - {0}" -f $_) -ForegroundColor Red
    }
}

# first start: pull in every lap the hub has ever written to data\<day>\*_laps.csv
function Db-ImportHistory {
    if ($Db.Scalar("SELECT v FROM meta WHERE k='history_imported'", $null)) { return }
    $days = @(Get-ChildItem -Path $DataDir -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}$' })
    $Db.Exec('BEGIN', $null) | Out-Null
    try {
        foreach ($d in $days) { foreach ($l in (Load-DayLaps $d.Name)) { Db-InsertLap $l } }
        $Db.Exec("INSERT OR REPLACE INTO meta(k, v) VALUES ('history_imported', ?)", (Db-Args (NowIso))) | Out-Null
        $Db.Exec('COMMIT', $null) | Out-Null
    } catch { $Db.Exec('ROLLBACK', $null) | Out-Null; throw }
}

function Db-InsertLap($l) {
    $mode = $Db.Scalar('SELECT mode FROM people WHERE code = ?', (Db-Args ([string]$l.code)))
    $a = [object[]]@([string]$l.client_id, [int]$l.id, [string]$l.date, [string]$l.time, [string]$l.session, [int]$l.pc, [string]$l.code,
                     [string]$l.name, [int]$l.lap, [int]$l.ms, [bool]$l.pit, [bool]$l.in_server, [string]$l.track, [string]$l.car, [string]$mode)
    $n = $Db.Exec('INSERT OR IGNORE INTO laps (client_id, hub_id, date, time, session, pc, code, name, lap, ms, pit, in_server, track, car, mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', $a)
    if ($n -gt 0) { $DbState.boardRev++ }
}

function Db-SyncPeople {
    if ($DbState.rev -eq $S.rev) { return }
    $now = NowIso
    $Db.Exec('BEGIN', $null) | Out-Null
    try {
        $Db.Exec('UPDATE people SET removed = 1', $null) | Out-Null
        foreach ($p in $S.people) {
            $reg = Iso-Time $p.registered_at
            $Db.Exec('INSERT OR IGNORE INTO people (code, registered_at, removed) VALUES (?,?,0)', (Db-Args $p.code $reg)) | Out-Null
            $changed = $Db.Exec('UPDATE people SET name=?2, display=?3, city=?4, phone=?5, updated_at=?6 WHERE code=?1 AND (name IS NOT ?2 OR display IS NOT ?3 OR city IS NOT ?4 OR phone IS NOT ?5)',
                ([object[]]@($p.code, $p.name, $p.display, $p.city, $p.phone, $now)))
            $Db.Exec('UPDATE people SET consent=?, registered_at=?, removed=0 WHERE code=?', ([object[]]@([bool]$p.consent, $reg, $p.code))) | Out-Null
        }
        # seat changes
        for ($n = 1; $n -le 8; $n++) {
            $a = $S.seats[$n]
            $code = if ($a) { [string]$a.code } else { '' }
            $last = $Db.Scalar('SELECT code FROM seat_log WHERE seat = ? ORDER BY id DESC LIMIT 1', (Db-Args $n))
            if ($null -eq $last) { $last = '' }
            if ([string]$last -ne $code) {
                $md = $null
                if ($code) { $md = $Db.Scalar('SELECT mode FROM people WHERE code = ?', (Db-Args $code)) }
                $Db.Exec('INSERT INTO seat_log (at, seat, code, mode) VALUES (?,?,?,?)', (Db-Args $now $n $code $md)) | Out-Null
            }
        }
        $Db.Exec('COMMIT', $null) | Out-Null
        $DbState.rev = $S.rev
        $DbState.boardRev++
    } catch { $Db.Exec('ROLLBACK', $null) | Out-Null; throw }
}

function Db-SyncLaps {
    Ensure-Today
    if ($DbState.lapDay -ne $S.lapDay) { $DbState.lapDay = $S.lapDay; $DbState.lapId = 0 }
    $new = @($S.laps | Where-Object { $_.id -gt $DbState.lapId })
    if ($new.Count -eq 0) { return }
    $Db.Exec('BEGIN', $null) | Out-Null
    try {
        foreach ($l in $new) {
            Db-InsertLap $l
            if ($l.id -gt $DbState.lapId) { $DbState.lapId = $l.id }
            if ($DbState.lapPrint) {   # every lap shows in the hub window as it arrives
                $who = if ($l.name) { $l.name } elseif ($l.code) { $l.code } else { 'no driver' }
                Write-Host ("{0}  lap           PC {1}  {2}  {3}  {4}{5}" -f $l.time, $l.pc, $who, (Fmt-Lap $l.ms), $l.session, $(if ($l.pit) { '  (pit)' } else { '' })) -ForegroundColor Yellow
            }
        }
        $Db.Exec('COMMIT', $null) | Out-Null
    } catch { $Db.Exec('ROLLBACK', $null) | Out-Null; throw }
}

# called by the hub's main loop: keeps the database within ~1 s of the hub
function Db-Tick([bool]$now = $false) {
    if (-not $DbOn) { return }
    if (-not $now -and ((Get-Date) - $DbState.lastTick).TotalMilliseconds -lt 900) { return }
    $DbState.lastTick = Get-Date
    try { Db-SyncPeople; Db-SyncLaps } catch { Write-Host ("database sync failed: {0}" -f $_) -ForegroundColor Red }
}

# leaderboard reset: the board only counts laps from this moment on; every lap stays in the database
function Board-Since {
    $v = $Db.Scalar("SELECT v FROM meta WHERE k = 'board_since'", $null)
    if ($null -eq $v) { return '' } else { return [string]$v }
}

function Db-Board($mode, $session, $day, [int]$limit) {
    $sql = @'
WITH f AS (
  SELECT *, CASE WHEN IFNULL(code,'') <> '' THEN code ELSE 'n:' || lower(name) END AS k FROM laps
  WHERE ms > 0 AND (?1 = '' OR IFNULL(mode,'') = ?1) AND (?2 = '' OR session = ?2) AND (?3 = '' OR date = ?3) AND (?5 = '' OR date || 'T' || time >= ?5)),
agg AS (SELECT k, COUNT(*) AS laps, COALESCE(MIN(CASE WHEN pit = 0 THEN ms END), MIN(ms)) AS best FROM f GROUP BY k),
top AS (SELECT agg.k, agg.laps, agg.best,
          (SELECT id FROM f WHERE f.k = agg.k AND f.ms = agg.best ORDER BY id LIMIT 1) AS lap_id FROM agg)
SELECT f.code, COALESCE(p.display, f.name) AS display, COALESCE(p.name, f.name) AS name, IFNULL(p.city,'') AS city,
       top.best AS best_ms, top.laps, f.date || 'T' || f.time AS set_at, f.session, f.mode, f.pc, f.track, f.car, top.lap_id
FROM top JOIN f ON f.id = top.lap_id LEFT JOIN people p ON p.code = f.code
ORDER BY top.best, top.lap_id LIMIT ?4
'@
    $rows = $Db.Query($sql, (Db-Args ([string]$mode) ([string]$session) ([string]$day) $limit (Board-Since)))
    $out = New-Object System.Collections.ArrayList
    $rank = 0; $lead = 0
    foreach ($r in $rows) {
        $rank++
        if ($rank -eq 1) { $lead = [int64]$r['best_ms'] }
        $r.Insert(0, 'rank', $rank)
        $r['best'] = Fmt-Lap $r['best_ms']
        $r['gap_ms'] = [int64]$r['best_ms'] - $lead
        [void]$out.Add($r)
    }
    return ,$out
}

function Db-Api($ctx, [string]$m, [string]$p, $q, $body) {
    if (-not $DbOn) { return Send-Err $ctx 503 'DB_OFF' 'The LIWA database is not running on the hub' }
    Db-Tick $true

    if ($p -eq '/api/x/info' -and $m -eq 'GET') {
        return Send-Json $ctx 200 ([ordered]@{ ok = $true; engine = $DbEngine; file = $DbPath; board_port = $(if ($BoardOn) { $BoardPort } else { 0 })
            people = $Db.Scalar('SELECT COUNT(*) FROM people WHERE removed = 0', $null)
            laps = $Db.Scalar('SELECT COUNT(*) FROM laps', $null)
            entries = $Db.Scalar('SELECT COUNT(*) FROM entries', $null)
            days = $Db.Scalar('SELECT COUNT(DISTINCT date) FROM laps', $null) })
    }

    # cheap change check for the leaderboard screens (polled every second): newest lap id + board revision
    if ($p -eq '/api/x/rev' -and $m -eq 'GET') {
        return Send-Json $ctx 200 ([ordered]@{ last_lap = $Db.Scalar('SELECT MAX(id) FROM laps', $null); board_rev = $DbState.boardRev; board_since = (Board-Since) })
    }

    if ($p -eq '/api/x/leaderboard' -and $m -eq 'GET') {
        $limit = [int]("0" + $q['limit']); if ($limit -le 0 -or $limit -gt 200) { $limit = 50 }
        $sess = ''; if ($q['session']) { $sess = Norm-Session $q['session'] }
        $mode = [string]$q['mode']; if ($mode -eq 'all') { $mode = '' }
        $day = [string]$q['day']; if ($day -eq 'today') { $day = Today }
        $rows = Db-Board $mode $sess $day $limit
        $last = $Db.Query('SELECT l.id, l.code, COALESCE(p.display, l.name) AS display, l.ms, l.mode, l.session, l.date || ''T'' || l.time AS at FROM laps l LEFT JOIN people p ON p.code = l.code ORDER BY l.id DESC LIMIT 1', $null)
        $lastLap = $null; if ($last.Count -gt 0) { $lastLap = $last[0]; $lastLap['lap_time'] = Fmt-Lap $lastLap['ms'] }
        $modes = $Db.Query("SELECT IFNULL(mode,'') AS mode, COUNT(DISTINCT CASE WHEN IFNULL(code,'') <> '' THEN code ELSE name END) AS drivers FROM laps GROUP BY IFNULL(mode,'')", $null)
        return Send-Json $ctx 200 ([ordered]@{ board_rev = $DbState.boardRev; time = (NowIso); mode = $mode; session = $sess; day = $day; board_since = (Board-Since)
            drivers = $Db.Scalar('SELECT COUNT(*) FROM people WHERE removed = 0', $null); live_session = $S.bcSession
            last_lap = $lastLap; modes = $modes; rows = $rows })
    }

    if ($p -match '^/api/x/driver/(\d{4})$' -and $m -eq 'GET') {
        $code = $Matches[1]
        $pp = $Db.Query('SELECT code, display, city, mode FROM people WHERE code = ?', (Db-Args $code))
        if ($pp.Count -eq 0) { return Send-Err $ctx 404 'NO_PERSON' 'Unknown code' }
        $bests = $Db.Query("SELECT IFNULL(mode,'') AS mode, session, COALESCE(MIN(CASE WHEN pit = 0 THEN ms END), MIN(ms)) AS best_ms, COUNT(*) AS laps FROM laps WHERE code = ? GROUP BY IFNULL(mode,''), session", (Db-Args $code))
        foreach ($b in $bests) { $b['best'] = Fmt-Lap $b['best_ms'] }
        return Send-Json $ctx 200 ([ordered]@{ person = $pp[0]; bests = $bests })
    }

    if ($p -eq '/api/x/stats' -and $m -eq 'GET') {
        $need = if ($AdminPin) { $AdminPin } else { $Cfg.pin }
        $given = $ctx.Request.Headers['X-PIN']
        if ($need -and $given -ne $need) { return Send-Err $ctx 401 'BAD_PIN' 'Wrong admin PIN' }
        return Send-Json $ctx 200 (Db-Stats ([string]$q['day']))
    }

    # ---- manager PIN from here (the admin PIN may also download the export)
    $adminCsv = ($AdminPin -and $p -eq '/api/x/export.csv' -and $q['pin'] -eq $AdminPin)
    if (-not $adminCsv -and -not (Pin-Ok $ctx)) { return Send-Err $ctx 401 'BAD_PIN' 'Wrong or missing manager PIN (header X-PIN)' }

    if ($p -eq '/api/x/people' -and $m -eq 'GET') {
        $rows = $Db.Query('SELECT p.code, p.mode, p.mode_at, (SELECT COUNT(*) FROM entries e WHERE e.code = p.code) AS entries,
                           (SELECT COUNT(*) FROM laps l WHERE l.code = p.code) AS laps,
                           (SELECT COALESCE(MIN(CASE WHEN pit = 0 THEN ms END), MIN(ms)) FROM laps l WHERE l.code = p.code) AS best_ms
                           FROM people p WHERE p.removed = 0', $null)
        $map = [ordered]@{}
        foreach ($r in $rows) { $r['best'] = Fmt-Lap $r['best_ms']; $map[[string]$r['code']] = $r }
        return Send-Json $ctx 200 ([ordered]@{ people = $map })
    }

    if ($p -eq '/api/x/entry' -and $m -eq 'POST') {
        $code = [string](F $body 'code')
        $mode = Clean-Name (F $body 'mode') 24
        if (-not (Find-Person $code)) { return Send-Err $ctx 404 'NO_PERSON' 'Unknown code' }
        if (-not $mode -or -not (Is-Latin $mode)) { return Send-Err $ctx 400 'BAD_MODE' 'mode is required (Latin letters)' }
        $seat = [int](F $body 'seat')
        $now = NowIso
        $Db.Exec('UPDATE people SET mode = ?, mode_at = ? WHERE code = ?', (Db-Args $mode $now $code)) | Out-Null
        $Db.Exec('INSERT INTO entries (code, mode, seat, at) VALUES (?,?,?,?)', (Db-Args $code $mode $seat $now)) | Out-Null
        # the seat change may have been logged a moment before the mode arrived
        $Db.Exec("UPDATE seat_log SET mode = ? WHERE id = (SELECT MAX(id) FROM seat_log WHERE code = ?) AND at >= ?", (Db-Args $mode $code ((Get-Date).AddMinutes(-3).ToString('yyyy-MM-ddTHH:mm:ss', $Inv)))) | Out-Null
        $DbState.boardRev++
        Log-Event 'mode' ("{0} -> {1}" -f $code, $mode)
        return Send-Json $ctx 200 ([ordered]@{ ok = $true; code = $code; mode = $mode; at = $now })
    }

    # clear the leaderboard (not the data): from now on the board counts only new laps
    if ($p -eq '/api/x/board/reset' -and $m -eq 'POST') {
        $now = NowIso
        $prev = Board-Since
        $Db.Exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('board_since', ?)", (Db-Args $now)) | Out-Null
        $Db.Exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('board_since_before', ?)", (Db-Args $prev)) | Out-Null
        $DbState.boardRev++
        Log-Event 'board reset' ("leaderboard counts laps from {0}" -f $now)
        return Send-Json $ctx 200 ([ordered]@{ ok = $true; since = $now; previous = $prev })
    }
    # undo the last reset
    if ($p -eq '/api/x/board/restore' -and $m -eq 'POST') {
        $prev = $Db.Scalar("SELECT v FROM meta WHERE k = 'board_since_before'", $null)
        if ($null -eq $prev) { $prev = '' }
        $Db.Exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('board_since', ?)", (Db-Args ([string]$prev))) | Out-Null
        $DbState.boardRev++
        Log-Event 'board restore' ("leaderboard counts laps from {0}" -f $(if ($prev) { $prev } else { 'the start' }))
        return Send-Json $ctx 200 ([ordered]@{ ok = $true; since = [string]$prev })
    }

    # returning driver: find them by mobile (same rule as the hub: last 9 digits)
    if ($p -eq '/api/x/lookup' -and $m -eq 'POST') {
        $k = Phone-Key (F $body 'phone')
        if ($k.Length -lt 8) { return Send-Err $ctx 400 'BAD_PHONE' 'Type the full mobile number' }
        foreach ($x in $S.people) {
            if ((Phone-Key $x.phone) -eq $k) {
                $mode = $Db.Scalar('SELECT mode FROM people WHERE code = ?', (Db-Args $x.code))
                $n = $Db.Scalar('SELECT COUNT(*) FROM matches WHERE code = ?', (Db-Args $x.code))
                return Send-Json $ctx 200 ([ordered]@{ person = (Public-Person $x); mode = $mode; matches = $n; seat = (Seat-Of $x.code) })
            }
        }
        return Send-Err $ctx 404 'NOT_FOUND' 'No driver with this number'
    }

    if ($p -eq '/api/x/export.csv' -and $m -eq 'GET') {
        $rows = $Db.Query("SELECT p.code, p.name, p.display, p.city, p.phone, p.registered_at, IFNULL(p.mode,'') AS mode, p.removed,
                           (SELECT COUNT(*) FROM entries e WHERE e.code = p.code) AS entries,
                           (SELECT COUNT(*) FROM laps l WHERE l.code = p.code) AS laps,
                           (SELECT COALESCE(MIN(CASE WHEN pit = 0 THEN ms END), MIN(ms)) FROM laps l WHERE l.code = p.code) AS best_ms
                           FROM people p ORDER BY p.registered_at", $null)
        $text = "code,name,display,city,phone,registered_at,mode,removed,checkins,laps,best_lap,best_lap_ms`r`n"
        foreach ($r in $rows) {
            $text += (Csv-Line @($r['code'], $r['name'], $r['display'], $r['city'], $r['phone'], $r['registered_at'], $r['mode'],
                                 $(if ($r['removed'] -eq 1) { 'yes' } else { '' }), $r['entries'], $r['laps'], (Fmt-Lap $r['best_ms']), $r['best_ms'])) + "`r`n"
        }
        $ctx.Response.Headers['Content-Disposition'] = 'attachment; filename="liwa2027-drivers.csv"'
        return Send-Bytes $ctx 200 ($Utf8Bom.GetPreamble() + $Utf8.GetBytes($text)) 'text/csv; charset=utf-8'
    }

    return Send-Err $ctx 404 'NOT_FOUND' ("No API route " + $m + ' ' + $p)
}

# ------------------------------------------------------------------ the leaderboard port
# called by hub.ps1 for every request that arrives on $BoardPort
function Handle-Board($ctx, [string]$m, [string]$p, $q) {
    if ($m -ne 'GET' -and $m -ne 'HEAD') { return Send-Text $ctx 405 'Method not allowed' 'text/plain' }
    if ($p.StartsWith('/api/')) {
        if ($p -eq '/api/ping' -or $p -eq '/api/times' -or $p -eq '/api/x/leaderboard' -or $p -eq '/api/x/rev' -or $p -match '^/api/x/driver/\d{4}$') {
            return Handle-Api $ctx $m $p $q $null
        }
        return Send-Err $ctx 403 'BOARD_PORT' 'This port only shows the leaderboard'
    }
    $ext = [IO.Path]::GetExtension($p)
    if ($p -eq '/' -or $ext -eq '' -or $ext -eq '.html' -or $ext -eq '.htm') { $p = '/leaderboard.html' }
    return Serve-Static $ctx $p
}

# opens the hub's listener: the tablet port and the leaderboard port, on the LAN when allowed
function Liwa-OpenListener {
    $tries = @()
    if ($BoardPort -gt 0) { $tries += ,@('+', $true) }
    $tries += ,@('+', $false)
    if ($BoardPort -gt 0) { $tries += ,@('localhost', $true) }
    $tries += ,@('localhost', $false)
    foreach ($t in $tries) {
        $l = New-Object System.Net.HttpListener
        $l.Prefixes.Add(('http://{0}:{1}/' -f $t[0], $Cfg.port))
        if ($t[1]) { $l.Prefixes.Add(('http://{0}:{1}/' -f $t[0], $BoardPort)) }
        try {
            $l.Start()
            $script:BoardOn = $t[1]
            return @{ listener = $l; lan = ($t[0] -eq '+') }
        } catch { try { $l.Close() } catch { } }
    }
    throw "Could not open port $($Cfg.port)"
}

# ------------------------------------------------------------------ analytics for the admin page
function Db-Stats([string]$day) {
    if ($day -notmatch '^\d{4}-\d{2}-\d{2}$') { $day = '' }
    $a = Db-Args $day
    $o = [ordered]@{ time = (NowIso); day = $day }
    $o.days = $Db.Query("SELECT d FROM (SELECT substr(registered_at, 1, 10) AS d FROM people WHERE removed = 0 UNION SELECT substr(at, 1, 10) FROM seat_log UNION SELECT date FROM laps) WHERE d <> '' ORDER BY d", $null)
    $o.totals = $Db.Query("SELECT
        (SELECT COUNT(*) FROM people WHERE removed = 0 AND (?1 = '' OR substr(registered_at, 1, 10) = ?1)) AS registered,
        (SELECT COUNT(*) FROM matches WHERE ?1 = '' OR substr(at, 1, 10) = ?1) AS matches,
        (SELECT COUNT(DISTINCT code) FROM matches WHERE ?1 = '' OR substr(at, 1, 10) = ?1) AS drivers,
        (SELECT COUNT(*) FROM (SELECT code FROM matches WHERE ?1 = '' OR substr(at, 1, 10) = ?1 GROUP BY code HAVING COUNT(*) > 1)) AS repeat_drivers,
        (SELECT COUNT(*) FROM laps WHERE ?1 = '' OR date = ?1) AS laps,
        (SELECT COUNT(*) FROM people WHERE removed = 0) AS all_registered", $a)[0]
    $o.by_mode = $Db.Query("SELECT mode, COUNT(*) AS matches, COUNT(DISTINCT code) AS drivers FROM matches WHERE ?1 = '' OR substr(at, 1, 10) = ?1 GROUP BY mode", $a)
    $o.match_hours = $Db.Query("SELECT CAST(substr(at, 12, 2) AS INTEGER) AS h, mode, COUNT(*) AS n FROM matches WHERE ?1 = '' OR substr(at, 1, 10) = ?1 GROUP BY h, mode", $a)
    $o.reg_hours = $Db.Query("SELECT CAST(substr(registered_at, 12, 2) AS INTEGER) AS h, COUNT(*) AS n FROM people WHERE removed = 0 AND (?1 = '' OR substr(registered_at, 1, 10) = ?1) GROUP BY h", $a)
    $o.by_day = $Db.Query("SELECT substr(at, 1, 10) AS d, mode, COUNT(*) AS n FROM matches GROUP BY d, mode ORDER BY d", $null)
    $o.reg_day = $Db.Query("SELECT substr(registered_at, 1, 10) AS d, COUNT(*) AS n FROM people WHERE removed = 0 GROUP BY d ORDER BY d", $null)
    $o.seats = $Db.Query("SELECT seat, COUNT(*) AS n FROM matches WHERE seat > 0 AND (?1 = '' OR substr(at, 1, 10) = ?1) GROUP BY seat ORDER BY seat", $a)
    $o.best = $Db.Query("SELECT IFNULL(l.mode, '') AS mode, MIN(l.ms) AS ms FROM laps l WHERE l.pit = 0 AND (?1 = '' OR l.date = ?1) GROUP BY IFNULL(l.mode, '')", $a)
    foreach ($b in $o.best) { $b['best'] = Fmt-Lap $b['ms'] }
    $o.people = $Db.Query("SELECT p.code, p.name, p.display, p.city, p.phone, p.registered_at, IFNULL(p.mode, '') AS mode,
        (SELECT COUNT(*) FROM matches m WHERE m.code = p.code) AS matches,
        (SELECT MAX(at) FROM matches m WHERE m.code = p.code) AS last_match,
        (SELECT COUNT(*) FROM laps l WHERE l.code = p.code) AS laps,
        (SELECT COALESCE(MIN(CASE WHEN pit = 0 THEN ms END), MIN(ms)) FROM laps l WHERE l.code = p.code) AS best_ms
        FROM people p WHERE p.removed = 0 AND (?1 = '' OR substr(p.registered_at, 1, 10) = ?1
              OR EXISTS (SELECT 1 FROM matches m WHERE m.code = p.code AND substr(m.at, 1, 10) = ?1))
        ORDER BY p.registered_at DESC", $a)
    foreach ($r in $o.people) { $r['best'] = Fmt-Lap $r['best_ms'] }
    return $o
}

# ------------------------------------------------------------------ music for the tablet (byte ranges: Safari needs them to play audio)
$MediaCache = @{}
function Serve-Media($ctx, [string]$full, [string]$ext) {
    $types = @{ '.mp3' = 'audio/mpeg'; '.m4a' = 'audio/mp4'; '.ogg' = 'audio/ogg'; '.wav' = 'audio/wav' }
    $stamp = (Get-Item -LiteralPath $full).LastWriteTimeUtc.Ticks
    $c = $MediaCache[$full]
    if (-not $c -or $c.stamp -ne $stamp) { $c = @{ stamp = $stamp; bytes = [IO.File]::ReadAllBytes($full) }; $MediaCache[$full] = $c }
    $bytes = $c.bytes
    $len = [int64]$bytes.Length
    $r = $ctx.Response
    $r.ContentType = $types[$ext]
    $r.Headers['Accept-Ranges'] = 'bytes'
    $r.Headers['Cache-Control'] = 'max-age=86400'
    $from = [int64]0; $to = $len - 1
    $range = [string]$ctx.Request.Headers['Range']
    if ($range -match '^bytes=(\d*)-(\d*)$') {
        if ($Matches[1] -ne '') { $from = [int64]$Matches[1]; if ($Matches[2] -ne '') { $to = [math]::Min([int64]$Matches[2], $len - 1) } }
        elseif ($Matches[2] -ne '') { $from = [math]::Max([int64]0, $len - [int64]$Matches[2]) }
        if ($from -ge $len -or $from -gt $to) {
            $r.StatusCode = 416; $r.Headers['Content-Range'] = "bytes */$len"; $r.ContentLength64 = 0; $r.Close(); return
        }
        $r.StatusCode = 206
        $r.Headers['Content-Range'] = "bytes $from-$to/$len"
    } else { $r.StatusCode = 200 }
    $n = $to - $from + 1
    $r.ContentLength64 = $n
    try { if ($ctx.Request.HttpMethod -ne 'HEAD') { $r.OutputStream.Write($bytes, [int]$from, [int]$n) } } catch { }   # the browser may stop listening mid-file: normal for media
    try { $r.Close() } catch { }
}
