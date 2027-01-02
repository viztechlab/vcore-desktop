$ErrorActionPreference = "Stop"
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Open-Connection($src) {
    if ($src.kind -eq 'sqlserver') {
        $b = [System.Data.SqlClient.SqlConnectionStringBuilder]::new()
        $b['Data Source'] = "tcp:$($src.host),$($src.port)"
        $b['Initial Catalog'] = $src.database
        $b['Integrated Security'] = [bool]$src.integrated
        $b['Encrypt'] = $src.tls -ne $false
        $b['Pooling'] = $true
        $b['Connect Timeout'] = 10
        if (!$src.integrated) { $b['User ID'] = $src.user; $b['Password'] = $src.password }
        $c = [System.Data.SqlClient.SqlConnection]::new($b.ConnectionString)
        $c.Open()
        return $c
    }
    if ($src.kind -eq 'access') {
        $p = [string]$src.path
        if ([string]::IsNullOrWhiteSpace($p) -or !(Test-Path -LiteralPath $p)) {
            throw "Microsoft Access file not found: $p"
        }
        $lastErr = $null
        # 1. Prefer 64-bit Microsoft Access ODBC driver (DSN-less)
        $accessDrv = $null
        try {
            $accessDrv = @(Get-OdbcDriver -Platform '64-bit' -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -like '*Access Driver*' } |
                Sort-Object { if ($_.Name -like '*accdb*') { 0 } else { 1 } }) | Select-Object -First 1
        } catch {}
        if ($accessDrv) {
            try {
                $b = [System.Data.Odbc.OdbcConnectionStringBuilder]::new()
                $b['Driver'] = "{$($accessDrv.Name)}"
                $b['Dbq'] = $p
                $b['ReadOnly'] = if ($src.writable -eq $true) { 0 } else { 1 }
                if ($src.password) { $b['Pwd'] = $src.password }
                $c = [System.Data.Odbc.OdbcConnection]::new($b.ConnectionString)
                $c.Open()
                return $c
            } catch {
                $lastErr = $_.Exception.Message
            }
        }
        # 2. Fallback to 64-bit Microsoft ACE OLE DB provider (16.0 or 12.0)
        foreach ($prov in @('Microsoft.ACE.OLEDB.16.0', 'Microsoft.ACE.OLEDB.12.0')) {
            try {
                $b = [System.Data.OleDb.OleDbConnectionStringBuilder]::new()
                $b['Provider'] = $prov
                $b['Data Source'] = $p
                $b['Mode'] = if ($src.writable -eq $true) { 'Share Deny None' } else { 'Read' }
                if ($src.password) { $b['Jet OLEDB:Database Password'] = $src.password }
                $c = [System.Data.OleDb.OleDbConnection]::new($b.ConnectionString)
                $c.Open()
                return $c
            } catch {
                $lastErr = $_.Exception.Message
            }
        }
        throw "Microsoft Access 64-bit driver not found or failed to open '$p'. Install Microsoft Access Database Engine 2016 Redistributable (64-bit) or 64-bit Microsoft 365 Access Runtime. Details: $lastErr"
    }
    $b = [System.Data.Odbc.OdbcConnectionStringBuilder]::new()
    $b['Dsn'] = $src.dsn
    if ($src.user) { $b['UID'] = $src.user; $b['PWD'] = $src.password }
    $c = [System.Data.Odbc.OdbcConnection]::new($b.ConnectionString)
    $c.Open()
    return $c
}

function Format-AccessType($row) {
    $tn = $null
    if ($row.Table.Columns.Contains('TYPE_NAME') -and $row['TYPE_NAME'] -isnot [DBNull]) {
        $tn = [string]$row['TYPE_NAME']
    }
    if ([string]::IsNullOrWhiteSpace($tn) -and $row.Table.Columns.Contains('DATA_TYPE') -and $row['DATA_TYPE'] -isnot [DBNull]) {
        $code = [int]$row['DATA_TYPE']
        $tn = switch ($code) {
            2 { 'SMALLINT' }
            3 { 'INTEGER' }
            4 { 'SINGLE' }
            5 { 'DOUBLE' }
            6 { 'CURRENCY' }
            7 { 'DATETIME' }
            11 { 'YESNO' }
            17 { 'BYTE' }
            72 { 'GUID' }
            128 { 'BINARY' }
            129 { 'TEXT' }
            130 { 'TEXT' }
            131 { 'DECIMAL' }
            200 { 'TEXT' }
            201 { 'MEMO' }
            202 { 'TEXT' }
            203 { 'MEMO' }
            204 { 'BINARY' }
            205 { 'OLEOBJECT' }
            default { "TYPE($code)" }
        }
    }
    if ([string]::IsNullOrWhiteSpace($tn)) { $tn = 'TEXT' }
    if ($tn -match '^(TEXT|VARCHAR|CHAR)$') {
        $len = $null
        if ($row.Table.Columns.Contains('COLUMN_SIZE') -and $row['COLUMN_SIZE'] -isnot [DBNull]) { $len = [int]$row['COLUMN_SIZE'] }
        elseif ($row.Table.Columns.Contains('CHARACTER_MAXIMUM_LENGTH') -and $row['CHARACTER_MAXIMUM_LENGTH'] -isnot [DBNull]) { $len = [int]$row['CHARACTER_MAXIMUM_LENGTH'] }
        if ($len -and $len -gt 0 -and $len -le 255) { $tn = "$tn($len)" }
        elseif ($len -and $len -gt 255) { $tn = 'MEMO' }
    }
    return $tn
}

function Split-AccessStatements($sql) {
    $out = [Collections.Generic.List[string]]::new()
    if ([string]::IsNullOrWhiteSpace($sql)) { return ,$out.ToArray() }
    $sb = [System.Text.StringBuilder]::new()
    $inSingle = $false
    $inBracket = $false
    for ($i = 0; $i -lt $sql.Length; $i++) {
        $ch = $sql[$i]
        if ($ch -eq "'" -and !$inBracket) {
            $inSingle = !$inSingle
            $null = $sb.Append($ch)
            continue
        }
        if ($ch -eq '[' -and !$inSingle) { $inBracket = $true; $null = $sb.Append($ch); continue }
        if ($ch -eq ']' -and !$inSingle) { $inBracket = $false; $null = $sb.Append($ch); continue }
        if ($ch -eq ';' -and !$inSingle -and !$inBracket) {
            $piece = $sb.ToString().Trim()
            if ($piece.Length -gt 0) { $out.Add($piece) }
            $null = $sb.Clear()
            continue
        }
        $null = $sb.Append($ch)
    }
    $tail = $sb.ToString().Trim()
    if ($tail.Length -gt 0) { $out.Add($tail) }
    return ,$out.ToArray()
}

function Read-Results($reader, $limit, $maxBytes, $cellCap) {
    $results = [Collections.Generic.List[object]]::new()
    $bytes = 0
    do {
        $cols = [Collections.Generic.List[string]]::new()
        for ($i=0; $i -lt $reader.FieldCount; $i++) { $cols.Add([string]$reader.GetName($i)) }
        $rows = [Collections.Generic.List[object]]::new()
        $cut = $false
        while ($reader.Read()) {
            if ($limit -le 0) { $cut = $true; break }
            $row = [Collections.Generic.List[object]]::new()
            for ($i=0; $i -lt $reader.FieldCount; $i++) {
                $v = $reader.GetValue($i)
                if ($v -is [DBNull]) { $v = $null }
                elseif ($v -is [byte[]]) { $v = @{blob=$v.Length} }
                elseif ($v -is [datetime]) { $v = $v.ToString('o') }
                elseif ($v -isnot [int] -and $v -isnot [long] -and $v -isnot [double] -and $v -isnot [decimal] -and $v -isnot [bool]) { $v = [string]$v }
                if ($cellCap -gt 0 -and $v -is [string] -and $v.Length -gt $cellCap) {
                    $v = $v.Substring(0, $cellCap) + "... [truncated $($v.Length) chars]"
                }
                $bytes += ([string]$v).Length + 1
                if ($bytes -gt $maxBytes) { throw 'Result too large. Narrow the query.' }
                $row.Add($v)
            }
            $rows.Add($row.ToArray())
            $limit--
        }
        $results.Add(@{columns=$cols.ToArray();rows=$rows.ToArray();truncated=$cut;affected=$reader.RecordsAffected})
        if ($results.Count -gt 64) { throw 'Too many result sets.' }
    } while ($reader.NextResult())
    return ,$results.ToArray()
}

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $conn = $null
    $cmd = $null
    $reader = $null
    $src = $null
    try {
        $req = $line | ConvertFrom-Json
        $src = $req.src
        if ($req.op -eq 'drivers') {
            $dsns = @(Get-OdbcDsn -Platform '64-bit' | ForEach-Object { @{name=$_.Name;driver=$_.DriverName} })
            [Console]::Out.WriteLine((@{dsns=$dsns} | ConvertTo-Json -Compress))
            [Console]::Out.Flush()
            continue
        }
        $conn = Open-Connection $src
        if ($src.kind -eq 'access' -and $req.op -in 'schema','test') {
            $rows = [Collections.Generic.List[object]]::new()
            $idxRows = [Collections.Generic.List[object]]::new()
            if ($req.op -eq 'schema') {
                $tablesMap = @{}
                foreach ($table in $conn.GetSchema('Tables').Rows) {
                    $ttype = [string]$table['TABLE_TYPE']
                    $tname = [string]$table['TABLE_NAME']
                    if ([string]::IsNullOrWhiteSpace($tname)) { continue }
                    if ($ttype -like '*SYSTEM*' -or $ttype -eq 'ACCESS TABLE' -or $tname -like 'MSys*' -or $tname -like '~TMP*') { continue }
                    $tablesMap[$tname] = if ($ttype -like '*VIEW*' -or $ttype -eq 'QUERY') { 'VIEW' } else { 'BASE TABLE' }
                }
                $pkSet = @{}
                try {
                    $idxTable = $conn.GetSchema('Indexes')
                    $seenIdx = @{}
                    foreach ($ix in $idxTable.Rows) {
                        $tn = [string]$ix['TABLE_NAME']
                        if (!$tablesMap.ContainsKey($tn)) { continue }
                        $cn = [string]$ix['COLUMN_NAME']
                        $inm = [string]$ix['INDEX_NAME']
                        $isPk = $false
                        if ($idxTable.Columns.Contains('PRIMARY_KEY') -and $ix['PRIMARY_KEY'] -isnot [DBNull]) {
                            $isPk = [bool]$ix['PRIMARY_KEY']
                        }
                        if ($isPk -and $cn) { $pkSet["$tn|$cn"] = $true }
                        if ($inm -and !$seenIdx.ContainsKey("$tn|$inm")) {
                            $seenIdx["$tn|$inm"] = $true
                            $uniq = $false
                            if ($idxTable.Columns.Contains('UNIQUE') -and $ix['UNIQUE'] -isnot [DBNull]) { $uniq = [bool]$ix['UNIQUE'] }
                            $ddl = "$(if ($uniq) { 'UNIQUE ' } else { '' })INDEX [$inm] ON [$tn] ([$cn])"
                            $idxRows.Add(@('', $tn, $inm, $ddl))
                        }
                    }
                } catch {}
                $seenTables = @{}
                try {
                    $colsTable = $conn.GetSchema('Columns')
                    $sortedCols = @($colsTable.Rows | Sort-Object { [string]$_['TABLE_NAME'] }, {
                        if ($colsTable.Columns.Contains('ORDINAL_POSITION') -and $_['ORDINAL_POSITION'] -isnot [DBNull]) { [int]$_['ORDINAL_POSITION'] } else { 0 }
                    })
                    foreach ($c in $sortedCols) {
                        $tn = [string]$c['TABLE_NAME']
                        if (!$tablesMap.ContainsKey($tn)) { continue }
                        $cn = [string]$c['COLUMN_NAME']
                        $seenTables[$tn] = $true
                        $dtype = Format-AccessType $c
                        $isPkInt = if ($pkSet.ContainsKey("$tn|$cn")) { 1 } else { 0 }
                        $nullable = 1
                        if ($colsTable.Columns.Contains('IS_NULLABLE') -and $c['IS_NULLABLE'] -isnot [DBNull]) {
                            $iv = [string]$c['IS_NULLABLE']
                            $nullable = if ($iv -eq 'NO' -or $iv -eq 'False' -or $iv -eq '0') { 0 } else { 1 }
                        } elseif ($colsTable.Columns.Contains('NULLABLE') -and $c['NULLABLE'] -isnot [DBNull]) {
                            $nullable = if ([int]$c['NULLABLE'] -eq 0) { 0 } else { 1 }
                        }
                        $defVal = $null
                        if ($colsTable.Columns.Contains('COLUMN_DEFAULT') -and $c['COLUMN_DEFAULT'] -isnot [DBNull]) {
                            $defVal = [string]$c['COLUMN_DEFAULT']
                        }
                        $rows.Add(@('', $tn, $cn, $dtype, $tablesMap[$tn], $isPkInt, $nullable, $defVal))
                        if ($rows.Count -ge 20000) { break }
                    }
                } catch {}
                foreach ($tn in ($tablesMap.Keys | Sort-Object)) {
                    if (!$seenTables.ContainsKey($tn)) {
                        $rows.Add(@('', $tn, $null, $null, $tablesMap[$tn], 0, 1, $null))
                    }
                }
            }
            [Console]::Out.WriteLine((@{results=@(
                @{columns=@();rows=$rows.ToArray();truncated=$false;affected=0},
                @{columns=@();rows=$idxRows.ToArray();truncated=$false;affected=0}
            )} | ConvertTo-Json -Depth 8 -Compress))
            [Console]::Out.Flush()
            continue
        }
        if ($src.kind -eq 'odbc' -and $req.op -in 'schema','test') {
            $rows = [Collections.Generic.List[object]]::new()
            if ($req.op -eq 'schema') {
                foreach ($table in $conn.GetSchema('Tables').Rows) {
                    $rows.Add(@([string]$table.TABLE_SCHEM,[string]$table.TABLE_NAME,$null,$null,[string]$table.TABLE_TYPE,0,1,$null))
                    if ($rows.Count -ge 2000) { break }
                }
            }
            [Console]::Out.WriteLine((@{results=@(@{columns=@();rows=$rows.ToArray();truncated=$false;affected=0})} | ConvertTo-Json -Depth 8 -Compress))
            [Console]::Out.Flush()
            continue
        }
        if ($src.kind -eq 'sqlserver' -and $req.op -eq 'explain') {
            $onCmd = $conn.CreateCommand()
            $onCmd.CommandText = 'SET SHOWPLAN_TEXT ON'
            $null = $onCmd.ExecuteNonQuery()
            $onCmd.Dispose()
            try {
                $cmd = $conn.CreateCommand()
                $cmd.CommandText = $req.sql
                $cmd.CommandTimeout = 55
                $reader = $cmd.ExecuteReader()
                $results = Read-Results $reader 500 16000000 32768
                [Console]::Out.WriteLine((@{results=$results} | ConvertTo-Json -Compress -Depth 9))
                [Console]::Out.Flush()
            } finally {
                if ($reader) { try { $reader.Dispose() } catch {}; $reader = $null }
                if ($cmd) { try { $cmd.Dispose() } catch {}; $cmd = $null }
                try {
                    $offCmd = $conn.CreateCommand()
                    $offCmd.CommandText = 'SET SHOWPLAN_TEXT OFF'
                    $null = $offCmd.ExecuteNonQuery()
                    $offCmd.Dispose()
                } catch {}
            }
            continue
        }
        if ($src.kind -eq 'sqlserver' -and $req.op -eq 'backup_download') {
            $remotePath = [string]$req.filePath
            $targetPath = [string]$req.targetPath
            $escaped = $remotePath.Replace("'", "''")
            $sizeCmd = $conn.CreateCommand()
            $sizeCmd.CommandText = "SELECT DATALENGTH(f.BulkColumn) AS n FROM OPENROWSET(BULK N'$escaped', SINGLE_BLOB) AS f;"
            $sizeCmd.CommandTimeout = 120
            $sizeObj = $sizeCmd.ExecuteScalar()
            $sizeCmd.Dispose()
            if ($null -eq $sizeObj -or $sizeObj -is [DBNull]) {
                throw "Backup file '$remotePath' could not be read through SQL Server."
            }
            $totalSize = [int64]$sizeObj
            if ($totalSize -le 0) {
                throw "Backup file '$remotePath' is empty."
            }
            $parentDir = [System.IO.Path]::GetDirectoryName($targetPath)
            if ($parentDir -and !(Test-Path $parentDir)) {
                $null = New-Item -ItemType Directory -Path $parentDir -Force
            }
            $partPath = "$targetPath.vcore-part"
            $slice = [int64][Math]::Min(16777216, [Math]::Max(2097152, [Math]::Ceiling($totalSize / 16.0)))
            $fs = [System.IO.File]::Create($partPath)
            $written = [int64]0
            try {
                while ($written -lt $totalSize) {
                    $c = $conn.CreateCommand()
                    $c.CommandText = "SELECT SUBSTRING(f.BulkColumn, $($written + 1), $slice) FROM OPENROWSET(BULK N'$escaped', SINGLE_BLOB) AS f;"
                    $c.CommandTimeout = 300
                    $chunk = $c.ExecuteScalar()
                    $c.Dispose()
                    if ($null -eq $chunk -or $chunk -is [DBNull] -or $chunk.Length -eq 0) {
                        throw "Download stopped unexpectedly at $written of $totalSize bytes."
                    }
                    $fs.Write($chunk, 0, $chunk.Length)
                    $written += $chunk.Length
                }
                $fs.Flush()
                $fs.Dispose()
                $fs = $null
                if (Test-Path $targetPath) { Remove-Item -LiteralPath $targetPath -Force }
                Move-Item -LiteralPath $partPath -Destination $targetPath -Force
            } finally {
                if ($fs) { try { $fs.Dispose() } catch {} }
                if (Test-Path $partPath) { try { Remove-Item -LiteralPath $partPath -Force } catch {} }
            }
            [Console]::Out.WriteLine((@{path=$targetPath;bytes=$written} | ConvertTo-Json -Compress))
            [Console]::Out.Flush()
            continue
        }
        if ($src.kind -eq 'access' -and $req.op -in 'query','export_rows') {
            $stmts = Split-AccessStatements ([string]$req.sql)
            $reqLimit = if ($req.maxRows -and [int]$req.maxRows -gt 0) { [Math]::Min(50000, [Math]::Max(100, [int]$req.maxRows)) } else { 10000 }
            $limit = if ($req.op -eq 'export_rows') { 100000 } else { $reqLimit }
            $maxBytes = if ($req.op -eq 'export_rows') { 64000000 } else { 48000000 }
            $cellCap = if ($req.op -eq 'query') { 32768 } else { 0 }
            $allRes = [Collections.Generic.List[object]]::new()
            foreach ($st in $stmts) {
                $c = $conn.CreateCommand()
                $c.CommandText = $st
                $c.CommandTimeout = if ($req.op -eq 'export_rows') { 120 } else { 55 }
                $r = $null
                try {
                    $r = $c.ExecuteReader()
                    $part = Read-Results $r $limit $maxBytes $cellCap
                    foreach ($item in $part) { $allRes.Add($item) }
                } finally {
                    if ($r) { try { $r.Dispose() } catch {} }
                    $c.Dispose()
                }
            }
            [Console]::Out.WriteLine((@{results=$allRes.ToArray()} | ConvertTo-Json -Compress -Depth 9))
            [Console]::Out.Flush()
            continue
        }
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = $req.sql
        $cmd.CommandTimeout = if ($req.op -in 'backup_run','restore_run') { 600 } elseif ($req.op -eq 'export_rows') { 120 } else { 55 }
        if ($req.op -in 'backup_run','restore_run') {
            $null = $cmd.ExecuteNonQuery()
            [Console]::Out.WriteLine((@{results=@(@{columns=@();rows=@();truncated=$false;affected=0})} | ConvertTo-Json -Compress -Depth 6))
            [Console]::Out.Flush()
            continue
        }
        $reader = $cmd.ExecuteReader()
        $reqLimit = if ($req.maxRows -and [int]$req.maxRows -gt 0) { [Math]::Min(50000, [Math]::Max(100, [int]$req.maxRows)) } else { 10000 }
        $limit = if ($req.op -eq 'schema') { 25000 } elseif ($req.op -eq 'export_rows') { 100000 } else { $reqLimit }
        $maxBytes = if ($req.op -eq 'export_rows') { 64000000 } else { 48000000 }
        $cellCap = if ($req.op -eq 'query') { 32768 } else { 0 }
        $results = Read-Results $reader $limit $maxBytes $cellCap
        [Console]::Out.WriteLine((@{results=$results} | ConvertTo-Json -Compress -Depth 9))
        [Console]::Out.Flush()
    } catch {
        $message = $_.Exception.Message
        if ($src -and $src.password) { $message = $message.Replace($src.password,'[redacted]') }
        [Console]::Out.WriteLine((@{error=$message} | ConvertTo-Json -Compress))
        [Console]::Out.Flush()
    } finally {
        if ($reader) { try { $reader.Dispose() } catch {} }
        if ($cmd) { try { $cmd.Dispose() } catch {} }
        if ($conn) { try { $conn.Dispose() } catch {} }
    }
}
