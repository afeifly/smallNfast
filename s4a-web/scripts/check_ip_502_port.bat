@echo off
setlocal
if "%~1"=="" (
  echo Usage: %~nx0 ^<IP^> [PORT]
  echo Example: %~nx0 10.20.30.36
  echo Example: %~nx0 192.168.100.3 502
  exit /b 1
)
set "TARGET_IP=%~1"
set "TARGET_PORT=%~2"
if "%TARGET_PORT%"=="" set "TARGET_PORT=502"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$sep = '#' + '__PS_START__'; $p = [IO.File]::ReadAllText('%~f0') -split $sep, 2; Invoke-Expression $p[1]"
exit /b %ERRORLEVEL%

#__PS_START__
$ip   = $env:TARGET_IP
$port = [int]$env:TARGET_PORT

function Pack-Suto([byte]$a, [byte[]]$p) {
  $len = [byte]($p.Length + 4)
  $f = @($a, $len) + $p
  $sum = 0
  foreach ($x in $f) { $sum = ($sum + $x) -band 0xFF }
  $ck = [byte]((($sum -bxor 0xFF) + 1) -band 0xFF)
  return [byte[]]($f + @($ck, 0))
}

function Send-Raw($s, [byte[]]$req) {
  $s.Write($req, 0, $req.Length)
  $b = New-Object byte[] 512
  $n = $s.Read($b, 0, 512)
  if ($n -le 0) { throw "Connection closed (0 bytes)" }
  return ,$b[0..($n - 1)]
}

function Test-TcpPort($hostIp, $tcpPort, $timeoutMs = 1500) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $c = New-Object System.Net.Sockets.TcpClient
  try {
    $ok = $c.ConnectAsync($hostIp, $tcpPort).Wait($timeoutMs)
    $sw.Stop()
    if ($ok -and $c.Connected) {
      return @{ Ok = $true; Ms = $sw.ElapsedMilliseconds; Err = "" }
    }
    return @{ Ok = $false; Ms = $sw.ElapsedMilliseconds; Err = "Connect timeout (${timeoutMs}ms)" }
  } catch {
    $sw.Stop()
    $msg = if ($_.Exception.InnerException) { $_.Exception.InnerException.Message } else { $_.Exception.Message }
    return @{ Ok = $false; Ms = $sw.ElapsedMilliseconds; Err = $msg }
  } finally {
    $c.Close()
  }
}

$rows = @()
$totalSteps = 9

function Show-StepProgress($doneSteps, $label) {
  $pct = [Math]::Floor(($doneSteps / $totalSteps) * 100)
  $barLen = 24
  $filled = [Math]::Round(($doneSteps / $totalSteps) * $barLen)
  $bar = ("#" * $filled) + ("-" * ($barLen - $filled))
  $msg = ("`r[{0}] {1,3}% ({2}/{3}) {4}" -f $bar, $pct, $doneSteps, $totalSteps, $label)
  [Console]::ForegroundColor = [ConsoleColor]::Cyan
  [Console]::Write($msg.PadRight(74))
  [Console]::ResetColor()
}

# 1. Local Source IP (which NIC/IP Windows uses to reach target — handy for firewall whitelist checks)
Show-StepProgress 0 "Checking Local Source IP..."
try {
  $u = New-Object System.Net.Sockets.UdpClient
  $u.Connect($ip, $port)
  $localEp = $u.Client.LocalEndPoint.ToString()
  $u.Close()
  $localIp = ($localEp -split ":")[0]
  $rows += [pscustomobject]@{ Item = "Local Src IP"; Status = "INFO"; Detail = "$localIp -> $ip`:$port"; Color = "Cyan" }
} catch {
  $rows += [pscustomobject]@{ Item = "Local Src IP"; Status = "FAIL"; Detail = $_.Exception.Message; Color = "Yellow" }
}

# 2. ICMP Ping (3 packets, updating progress per packet)
try {
  $ping = New-Object System.Net.NetworkInformation.Ping
  $okCnt = 0; $rtts = @(); $ttl = ""
  for ($i = 0; $i -lt 3; $i++) {
    Show-StepProgress (1 + $i) ("Pinging $ip (" + ($i + 1) + "/3)...")
    $rep = $ping.Send($ip, 1000)
    if ($rep.Status -eq "Success") {
      $okCnt++
      $rtts += $rep.RoundtripTime
      if ($rep.Options) { $ttl = " TTL=" + $rep.Options.Ttl }
    }
  }
  if ($okCnt -gt 0) {
    $avg = [Math]::Round(($rtts | Measure-Object -Average).Average, 1)
    $min = ($rtts | Measure-Object -Minimum).Minimum
    $max = ($rtts | Measure-Object -Maximum).Maximum
    $rows += [pscustomobject]@{ Item = "ICMP Ping"; Status = "SUCCESS"; Detail = "$okCnt/3 OK, RTT min/avg/max=${min}/${avg}/${max}ms$ttl"; Color = "Green" }
  } else {
    $rows += [pscustomobject]@{ Item = "ICMP Ping"; Status = "FAIL"; Detail = "0/3 replies (host unreachable or ICMP blocked)"; Color = "Yellow" }
  }
} catch {
  $rows += [pscustomobject]@{ Item = "ICMP Ping"; Status = "FAIL"; Detail = $_.Exception.Message; Color = "Yellow" }
}

# 3. TCP Port 80 (HTTP Web UI check)
Show-StepProgress 4 "Checking TCP :80 (HTTP)..."
$p80 = Test-TcpPort $ip 80 1500
if ($p80.Ok) {
  $rows += [pscustomobject]@{ Item = "TCP :80 HTTP"; Status = "SUCCESS"; Detail = "Port 80 open ($($p80.Ms)ms)"; Color = "Green" }
} else {
  $rows += [pscustomobject]@{ Item = "TCP :80 HTTP"; Status = "FAIL"; Detail = "Port 80 closed/blocked ($($p80.Err))"; Color = "Yellow" }
}

# 4. Target TCP Port (default 502)
Show-StepProgress 5 "Checking TCP :$port..."
$pTarget = Test-TcpPort $ip $port 2000
if ($pTarget.Ok) {
  $rows += [pscustomobject]@{ Item = "TCP :$port"; Status = "SUCCESS"; Detail = "Port $port open ($($pTarget.Ms)ms)"; Color = "Green" }
} else {
  $rows += [pscustomobject]@{ Item = "TCP :$port"; Status = "FAIL"; Detail = "Port $port closed/blocked ($($pTarget.Err))"; Color = "Yellow" }
}

# 5. SUTO CS-Bus Protocol on target port
Show-StepProgress 6 "Testing SUTO Bus protocol..."
$suStatus = "FAIL"; $suDetail = "Skipped (TCP :$port unreachable)"
if ($pTarget.Ok) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $c = New-Object System.Net.Sockets.TcpClient
  try {
    if (-not $c.ConnectAsync($ip, $port).Wait(2000)) { throw "TCP connect timeout" }
    $s = $c.GetStream(); $s.ReadTimeout = 2000
    $r = Send-Raw $s (Pack-Suto 0 @(0x41))
    if ($r.Length -lt 11 -or $r[2] -ne 0x3E) {
      throw ("Bad status=" + $r[2] + " Raw=" + [BitConverter]::ToString($r))
    }
    $addr  = $r[0]
    $busV  = $r[3]
    $devId = ([int]$r[5] -shl 8) -bor $r[4]
    $swV   = $r[6]
    $info  = ("Addr={0} BusVer={1} ID=0x{2:X4} SW={3}" -f $addr, $busV, $devId, $swV)

    try {
      $snR = Send-Raw $s (Pack-Suto $addr @(1, 0xFF, 3))
      if ($snR.Length -ge 9 -and $snR[2] -eq 0x3E) {
        $sn = [BitConverter]::ToUInt32($snR, 3)
        $info += " SN=$sn"
      }
    } catch {}

    try {
      $nmR = Send-Raw $s (Pack-Suto $addr @(1, 0xFF, 0x51))
      if ($nmR.Length -gt 5 -and $nmR[2] -eq 0x3E) {
        $nm = [Text.Encoding]::UTF8.GetString($nmR, 3, $nmR.Length - 5).Trim([char]0)
        if ($nm) { $info += " Name=$nm" }
      }
    } catch {}

    $sw.Stop()
    $suStatus = "SUCCESS"
    $suDetail = "$info ($($sw.ElapsedMilliseconds)ms)"
  } catch {
    $suStatus = "FAIL"
    $suDetail = $_.Exception.Message
  } finally {
    $c.Close()
  }
}
$rows += [pscustomobject]@{ Item = "SUTO Bus"; Status = $suStatus; Detail = $suDetail; Color = $(if ($suStatus -eq "SUCCESS") { "Green" } else { "Yellow" }) }

# 6. Modbus TCP Protocol on target port (tries UID=1, fallback UID=255)
Show-StepProgress 7 "Testing Modbus TCP protocol..."
$mbStatus = "FAIL"; $mbDetail = "Skipped (TCP :$port unreachable)"
if ($pTarget.Ok) {
  foreach ($uid in @(1, 255)) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $c = New-Object System.Net.Sockets.TcpClient
    try {
      if (-not $c.ConnectAsync($ip, $port).Wait(2000)) { throw "TCP connect timeout" }
      $s = $c.GetStream(); $s.ReadTimeout = 1800
      $r = Send-Raw $s ([byte[]](0,1,0,0,0,6,[byte]$uid,3,0,0,0,2))
      $sw.Stop()
      $mbStatus = "SUCCESS"
      if ($r.Length -ge 9 -and ($r[7] -band 0x80)) {
        $mbDetail = ("UID={0} Modbus Exc=0x{1:X2} ({2}ms)" -f $uid, $r[8], $sw.ElapsedMilliseconds)
      } elseif ($r.Length -ge 13) {
        $v0 = ([int]$r[9] -shl 8) -bor $r[10]
        $v1 = ([int]$r[11] -shl 8) -bor $r[12]
        $mbDetail = ("UID={0} Reg[0..1]={1}, {2} ({3}ms)" -f $uid, $v0, $v1, $sw.ElapsedMilliseconds)
      } else {
        $mbDetail = ("UID={0} Raw={1} ({2}ms)" -f $uid, [BitConverter]::ToString($r), $sw.ElapsedMilliseconds)
      }
      $c.Close()
      break
    } catch {
      $mbStatus = "FAIL"
      $mbDetail = "UID=1,255 no reply: " + $_.Exception.Message
      $c.Close()
    }
  }
}
$rows += [pscustomobject]@{ Item = "Modbus TCP"; Status = $mbStatus; Detail = $mbDetail; Color = $(if ($mbStatus -eq "SUCCESS") { "Green" } else { "Yellow" }) }

# 7. SUTO UDP 8800 Discovery (optional device MAC / DevNum query)
Show-StepProgress 8 "Testing SUTO UDP 8800 discovery..."
try {
  $udp = New-Object System.Net.Sockets.UdpClient
  $udp.Client.ReceiveTimeout = 1200
  $cmd = [byte[]](0xA1, 0x15, 0x02, 0x00, 0x00, 0xFF)
  [void]$udp.Send($cmd, $cmd.Length, $ip, 8800)
  $ep = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
  $ur = $udp.Receive([ref]$ep)
  $udp.Close()
  $mac = if ($ur.Length -ge 10) { "{0:X2}:{1:X2}:{2:X2}:{3:X2}:{4:X2}:{5:X2}" -f $ur[4],$ur[5],$ur[6],$ur[7],$ur[8],$ur[9] } else { "N/A" }
  $devNo = if ($ur.Length -gt 14) { $ur[14] } else { "?" }
  $rows += [pscustomobject]@{ Item = "SUTO UDP8800"; Status = "SUCCESS"; Detail = "MAC=$mac DevNo=$devNo ($($ur.Length) B)"; Color = "Green" }
} catch {
  $rows += [pscustomobject]@{ Item = "SUTO UDP8800"; Status = "FAIL"; Detail = "No UDP 8800 reply (timeout or blocked)"; Color = "Yellow" }
}

Show-StepProgress 9 "Done!"
Start-Sleep -Milliseconds 120
# Clear progress bar line before rendering final table
[Console]::Write("`r" + (" " * 76) + "`r")

# Render auto-fitting colored ASCII table
$w3 = 54
try {
  $conW = $Host.UI.RawUI.WindowSize.Width
  if ($conW -ge 65) { $w3 = [Math]::Min(76, $conW - 29) }
} catch {}

function Write-Row($col1, $col2, $text, $maxW, $statusColor = $null) {
  $clean = ([string]$text) -replace "[\r\n]+", " "
  $chunks = @()
  while ($clean.Length -gt $maxW) {
    $cut = $clean.LastIndexOf(" ", $maxW)
    if ($cut -lt [Math]::Floor($maxW * 0.4)) { $cut = $maxW }
    $chunks += $clean.Substring(0, $cut).TrimEnd()
    $clean = $clean.Substring($cut).TrimStart()
  }
  $chunks += $clean
  for ($i = 0; $i -lt $chunks.Count; $i++) {
    $c1 = if ($i -eq 0) { $col1 } else { "" }
    $c2 = if ($i -eq 0) { $col2 } else { "" }
    Write-Host ("| {0,-12} | " -f $c1) -NoNewline
    if ($i -eq 0 -and $statusColor) {
      Write-Host ("{0,-7}" -f $c2) -ForegroundColor $statusColor -NoNewline
    } else {
      Write-Host ("{0,-7}" -f $c2) -NoNewline
    }
    Write-Host (" | {0,-$maxW} |" -f $chunks[$i])
  }
}

$line = "+--------------+---------+-" + ("-" * $w3) + "-+"
Write-Host ""
Write-Host "Device Network & Protocol Check: $ip`:$port" -ForegroundColor Cyan
Write-Host $line -ForegroundColor DarkGray
Write-Row "Check" "Status" "Details" $w3 "Cyan"
Write-Host $line -ForegroundColor DarkGray
foreach ($row in $rows) {
  Write-Row $row.Item $row.Status $row.Detail $w3 $row.Color
  Write-Host $line -ForegroundColor DarkGray
}
