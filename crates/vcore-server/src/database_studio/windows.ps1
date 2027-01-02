$ErrorActionPreference = "Stop"
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Build-Connection($src) {
    if ($src.kind -eq 'sqlserver') {
        $b = [System.Data.SqlClient.SqlConnectionStringBuilder]::new()
        $b['Data Source'] = "tcp:$($src.host),$($src.port)"
        $b['Initial Catalog'] = $src.database
        $b['Integrated Security'] = [bool]$src.integrated
        $b['Encrypt'] = $src.tls -ne $false
        $b['Pooling'] = $true
        $b['Connect Timeout'] = 10
        if (!$src.integrated) { $b['User ID'] = $src.user; $b['Password'] = $src.password }
        return [System.Data.SqlClient.SqlConnection]::new($b.ConnectionString)
    } else {
        $b = [System.Data.Odbc.OdbcConnectionStringBuilder]::new()
        $b['Dsn'] = $src.dsn
        if ($src.user) { $b['UID'] = $src.user; $b['PWD'] = $src.password }
        return [System.Data.Odbc.OdbcConnection]::new($b.ConnectionString)
    }
}

function Read-Results($reader, $limit, $maxBytes) {
    $results = [Collections.Generic.List[object]]::new()
    $bytes = 0
    do {
        $cols = @(for ($i=0; $i -lt $reader.FieldCount; $i++) { $reader.GetName($i) })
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
                elseif ($v -isnot [int] -and $v -isnot [double] -and $v -isnot [bool]) { $v = [string]$v }
                $bytes += ([string]$v).Length + 1
                if ($bytes -gt $maxBytes) { throw 'Result too large. Narrow the query.' }
                $row.Add($v)
            }
            $rows.Add($row)
            $limit--
        }
        $results.Add(@{columns=$cols;rows=$rows;truncated=$cut;affected=$reader.RecordsAffected})
        if ($results.Count -gt 64) { throw 'Too many result sets.' }
    } while ($reader.NextResult())
    return $results
}

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $conn = $null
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
        $conn = Build-Connection $src
        $conn.Open()
        if ($src.kind -eq 'odbc' -and $req.op -in 'schema','test') {
            $rows = [Collections.Generic.List[object]]::new()
            if ($req.op -eq 'schema') {
                foreach ($table in $conn.GetSchema('Tables').Rows) {
                    $rows.Add(@([string]$table.TABLE_SCHEM,[string]$table.TABLE_NAME,$null,$null,[string]$table.TABLE_TYPE,0,1,$null))
                    if ($rows.Count -ge 2000) { break }
                }
            }
            [Console]::Out.WriteLine((@{results=@(@{rows=$rows})} | ConvertTo-Json -Depth 8 -Compress))
            [Console]::Out.Flush()
            continue
        }
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = $req.sql
        $cmd.CommandTimeout = if ($req.op -eq 'export_rows') { 120 } else { 25 }
        $reader = $cmd.ExecuteReader()
        $limit = if ($req.op -eq 'schema') { 25000 } elseif ($req.op -eq 'export_rows') { 100000 } else { 1000 }
        $maxBytes = if ($req.op -eq 'export_rows') { 64000000 } else { 5000000 }
        $results = Read-Results $reader $limit $maxBytes
        $reader.Dispose()
        [Console]::Out.WriteLine((@{results=$results} | ConvertTo-Json -Compress -Depth 9))
        [Console]::Out.Flush()
    } catch {
        $message = $_.Exception.Message
        if ($src -and $src.password) { $message = $message.Replace($src.password,'[redacted]') }
        [Console]::Out.WriteLine((@{error=$message} | ConvertTo-Json -Compress))
        [Console]::Out.Flush()
    } finally {
        if ($conn) { $conn.Dispose() }
    }
}
