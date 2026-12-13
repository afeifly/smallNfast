@echo off
setlocal
set "SIM_PORT=%~1"
if "%SIM_PORT%"=="" set "SIM_PORT=502"
set "SIM_SERIAL=%~2"
if "%SIM_SERIAL%"=="" set "SIM_SERIAL=12344321"
set "SIM_NAME=%~3"
if "%SIM_NAME%"=="" set "SIM_NAME=SUTO S331 Sim"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$sep = '#' + '__PS_START__'; $p = [IO.File]::ReadAllText('%~f0') -split $sep, 2; Invoke-Expression $p[1]"
exit /b %ERRORLEVEL%

#__PS_START__
$port   = [int]$env:SIM_PORT
$serial = [uint32]$env:SIM_SERIAL
$devName = $env:SIM_NAME
$devAddr = [byte]1
$devId   = [uint16]0x1065   # S331
$busVer  = [byte]2
$fwByte  = [byte]0xB4       # 1.80
$fwStr   = "1.80"
$hwStr   = "1.0"
$calStr  = "2025-06-15"

# 8 realistic S331 channels (matches scripts/s331-simulator.mjs 'full' profile)
$channels = @(
  @{ no = 1; desc = "Flow";        unitIdx = 14; res = 1; sensor = "SUTO SFAB";  sid = 1 },
  @{ no = 2; desc = "Velocity";    unitIdx = 10; res = 2; sensor = "SUTO SFAB";  sid = 1 },
  @{ no = 3; desc = "Consumption"; unitIdx = 24; res = 0; sensor = "SUTO SFAB";  sid = 1 },
  @{ no = 4; desc = "Temperature"; unitIdx = 1;  res = 1; sensor = "SUTO ST550"; sid = 2 },
  @{ no = 5; desc = "Pressure";    unitIdx = 38; res = 2; sensor = "SUTO SP560"; sid = 3 },
  @{ no = 6; desc = "Current A";   unitIdx = 45; res = 1; sensor = "SUTO SC3";   sid = 4 },
  @{ no = 7; desc = "Current B";   unitIdx = 45; res = 1; sensor = "SUTO SC3";   sid = 4 },
  @{ no = 8; desc = "Current C";   unitIdx = 45; res = 1; sensor = "SUTO SC3";   sid = 4 }
)
$consumptionUnits = @(24, 25, 26, 27, 28, 47)

function Get-Checksum([byte[]]$data, [int]$len) {
  $sum = 0
  for ($i = 0; $i -lt $len; $i++) { $sum = ($sum + $data[$i]) -band 0xFF }
  return [byte]((($sum -bxor 0xFF) + 1) -band 0xFF)
}

function Pack-Single([byte]$addr, [byte[]]$payload) {
  $total = $payload.Length + 4
  $pkt = New-Object byte[] $total
  $pkt[0] = $addr
  $pkt[1] = [byte]$total
  if ($payload.Length -gt 0) { [Array]::Copy($payload, 0, $pkt, 2, $payload.Length) }
  $pkt[$total - 2] = Get-Checksum $pkt ($total - 2)
  $pkt[$total - 1] = 0
  return ,$pkt
}

function Pack-Frames([byte]$addr, [byte[]]$payload) {
  $ms = New-Object System.IO.MemoryStream
  $idx = 0
  $first = $true
  while ($true) {
    $cap = if ($first) { 187 } else { 188 }
    $rem = $payload.Length - $idx
    $take = [Math]::Min($rem, $cap)
    if (($rem - $take) -eq 0 -and $take -eq $cap -and $take -gt 1) { $take -= 1 }
    $fLen = 4 + $take + $(if ($first) { 1 } else { 0 })
    $frame = New-Object byte[] $fLen
    $frame[0] = $addr
    $frame[1] = [byte]$fLen
    $off = 2
    if ($first) { $frame[2] = 0x3E; $off = 3 }
    if ($take -gt 0) { [Array]::Copy($payload, $idx, $frame, $off, $take) }
    $frame[$fLen - 2] = Get-Checksum $frame ($fLen - 2)
    $frame[$fLen - 1] = 0
    $ms.Write($frame, 0, $fLen)
    $first = $false
    $idx += $take
    if ($idx -ge $payload.Length) { break }
  }
  return ,$ms.ToArray()
}

function Put-Str([byte[]]$buf, [int]$off, [int]$maxLen, [string]$text) {
  $b = [Text.Encoding]::UTF8.GetBytes($text)
  $n = [Math]::Min($maxLen - 1, $b.Length)
  if ($n -gt 0) { [Array]::Copy($b, 0, $buf, $off, $n) }
}

function Put-Int32([byte[]]$buf, [int]$off, [int]$val) {
  $b = [BitConverter]::GetBytes([int]$val)
  [Array]::Copy($b, 0, $buf, $off, 4)
}

function Put-UInt32([byte[]]$buf, [int]$off, [uint32]$val) {
  $b = [BitConverter]::GetBytes([uint32]$val)
  [Array]::Copy($b, 0, $buf, $off, 4)
}

# Prebuild 204-byte channel structs
$channelStructs = @{}
foreach ($ch in $channels) {
  $s = New-Object byte[] 204
  $s[0] = [byte]$ch.no
  Put-Str $s 1  21 $devName
  Put-Str $s 22 21 "MP001"
  Put-Str $s 43 21 $ch.sensor
  Put-Str $s 64 21 $ch.desc
  $s[85] = [byte]$ch.res
  $s[86] = [byte]$ch.unitIdx
  Put-Int32 $s 99  1
  Put-Int32 $s 103 1
  Put-Int32 $s 107 $ch.sid
  Put-Int32 $s 111 $ch.no
  $s[115] = 1
  $s[116] = 1
  $channelStructs[$ch.no] = $s
}

$startEpoch = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - (7 * 86400)

function Get-ChannelValue($ch, [double]$t) {
  switch ($ch.desc) {
    "Flow"        { return 118.4 + 35.0 * [Math]::Sin($t / 300.0) + 4.5 * [Math]::Sin($t / 37.0) }
    "Velocity"    { return 4.12 + 1.15 * [Math]::Sin($t / 300.0 + 0.8) + 0.18 * [Math]::Sin($t / 23.0) }
    "Consumption" { return 184320.0 + ($t - $startEpoch) * 0.0327 }
    "Temperature" { return 23.5 + 2.5 * [Math]::Sin($t / 1800.0) + 0.3 * [Math]::Sin($t / 331.0) }
    "Pressure"    { return 6.75 + 0.45 * [Math]::Sin($t / 600.0 + 2.1) + 0.05 * [Math]::Sin($t / 53.0) }
    "Current A"   { return 10.5 + 2.8 * [Math]::Sin($t / 240.0) + 0.4 * [Math]::Sin($t / 17.0) }
    "Current B"   { return 10.2 + 2.6 * [Math]::Sin($t / 240.0 + 2.094) + 0.3 * [Math]::Sin($t / 19.0) }
    "Current C"   { return 10.4 + 2.7 * [Math]::Sin($t / 240.0 + 4.188) + 0.35 * [Math]::Sin($t / 23.0) }
    default       { return 20.0 + 5.0 * [Math]::Sin($t / 300.0) }
  }
}

function Handle-Payload([byte[]]$p) {
  # Discovery 'A' (0x41)
  if ($p.Length -eq 1 -and $p[0] -eq 0x41) {
    $out = New-Object byte[] 8
    $out[0] = $busVer
    $out[1] = [byte]($devId -band 0xFF)
    $out[2] = [byte](($devId -shr 8) -band 0xFF)
    $out[3] = $fwByte
    Put-UInt32 $out 4 $serial
    return ,$out
  }

  # System Info [01 FF act]
  if ($p.Length -ge 3 -and $p[0] -eq 0x01 -and $p[1] -eq 0xFF) {
    switch ($p[2]) {
      0x03 { return ,[BitConverter]::GetBytes($serial) }
      0x07 { return ,[BitConverter]::GetBytes($devId) }
      0x09 { return ,[Text.Encoding]::UTF8.GetBytes($hwStr) }
      0x0B { return ,[Text.Encoding]::UTF8.GetBytes($calStr) }
      0x23 { return ,[byte[]]@([byte]$channels.Count) }
      0x39 { return ,[Text.Encoding]::UTF8.GetBytes($fwStr) }
      0x51 { return ,[Text.Encoding]::UTF8.GetBytes($devName) }
    }
  }

  # Channel Settings [04 02 02/0B start count]
  if ($p.Length -ge 5 -and $p[0] -eq 0x04 -and $p[1] -eq 0x02 -and ($p[2] -eq 0x02 -or $p[2] -eq 0x0B)) {
    $start = [int]$p[3]; $count = [int]$p[4]
    $ms = New-Object System.IO.MemoryStream
    for ($no = $start; $no -lt ($start + $count); $no++) {
      if ($channelStructs.ContainsKey($no)) {
        $ms.Write($channelStructs[$no], 0, 204)
      } else {
        $empty = New-Object byte[] 204
        $empty[0] = 0xFF
        $ms.Write($empty, 0, 204)
      }
    }
    return ,$ms.ToArray()
  }

  # Online Values [04 01 01 start count]
  if ($p.Length -ge 5 -and $p[0] -eq 0x04 -and $p[1] -eq 0x01 -and $p[2] -eq 0x01) {
    $start = [int]$p[3]; $count = [int]$p[4]
    $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() / 1000.0
    $out = New-Object byte[] ($count * 7)
    for ($i = 0; $i -lt $count; $i++) {
      $no = $start + $i
      $off = $i * 7
      $ch = $channels | Where-Object { $_.no -eq $no } | Select-Object -First 1
      if (-not $ch) { $out[$off + 6] = 0x04; continue }
      $v = Get-ChannelValue $ch $t
      if ($consumptionUnits -contains $ch.unitIdx) {
        $vb = [BitConverter]::GetBytes([uint32][Math]::Max(0, [Math]::Floor($v)))
      } else {
        $vb = [BitConverter]::GetBytes([single]$v)
      }
      [Array]::Copy($vb, 0, $out, $off, 4)
      $out[$off + 4] = [byte]$ch.res
      $out[$off + 5] = [byte]$ch.unitIdx
      $out[$off + 6] = 0x00
    }
    return ,$out
  }

  # Logger Status [03 01 act]
  if ($p.Length -ge 3 -and $p[0] -eq 0x03 -and $p[1] -eq 0x01) {
    $nowSec = [uint32][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    switch ($p[2]) {
      0x01 { return ,[byte[]]@(1) }
      0x02 { return ,[BitConverter]::GetBytes([uint32]10080) }
      0x03 {
        $b = New-Object byte[] 8
        Put-UInt32 $b 0 ([uint32]$startEpoch)
        Put-UInt32 $b 4 $nowSec
        return ,$b
      }
      0x0C { return ,[BitConverter]::GetBytes([uint32]60) }
    }
  }

  # Logger File Access [03 FF act]
  if ($p.Length -ge 3 -and $p[0] -eq 0x03 -and $p[1] -eq 0xFF) {
    switch ($p[2]) {
      0x04 { return ,[byte[]]@(0x5A, 0xA5) }
      0x12 { return ,[BitConverter]::GetBytes([uint32]0) }
      0x07 { return ,[byte[]]@(0) }
      0x0C { return ,(New-Object byte[] 0) }
    }
  }

  # Screenshots [09 08 0D] -> 0 screenshots
  if ($p.Length -ge 3 -and $p[0] -eq 0x09 -and $p[1] -eq 0x08 -and $p[2] -eq 0x0D) {
    return ,[BitConverter]::GetBytes([uint32]0)
  }

  return $null
}

$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $port)
try {
  $listener.Start()
} catch {
  Write-Host ("[ERROR] Failed to listen on port $port : " + $_.Exception.Message) -ForegroundColor Red
  Write-Host "Try another port, e.g.: .\sim_s331.bat 1502" -ForegroundColor Yellow
  exit 1
}

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  SUTO S331 PowerShell TCP Simulator (Zero Dependencies)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host ("  Listening : 0.0.0.0:{0} (Connect S4A to 127.0.0.1:{0})" -f $port) -ForegroundColor Green
Write-Host ("  Device    : {0} | ID=0x{1:X4} | FW={2} | SN={3} | 8 Ch" -f $devName, $devId, $fwStr, $serial)
Write-Host "  Press Ctrl+C to stop." -ForegroundColor DarkGray
Write-Host ""

$clients = New-Object System.Collections.ArrayList
$rxBuf = New-Object byte[] 2048

try {
  while ($true) {
    # Accept new incoming TCP connections (non-blocking)
    while ($listener.Pending()) {
      $tcp = $listener.AcceptTcpClient()
      $tcp.NoDelay = $true
      $ep = $tcp.Client.RemoteEndPoint.ToString()
      Write-Host ("[{0}] + Client connected: {1}" -f (Get-Date -Format "HH:mm:ss"), $ep) -ForegroundColor Green
      [void]$clients.Add(@{ Tcp = $tcp; Stream = $tcp.GetStream(); Ep = $ep; Buf = (New-Object byte[] 0) })
    }

    # Poll active clients
    for ($ci = $clients.Count - 1; $ci -ge 0; $ci--) {
      $cl = $clients[$ci]
      $tcp = $cl.Tcp
      $stream = $cl.Stream

      # Detect remote disconnect
      $disconnected = $false
      try {
        if (-not $tcp.Connected -or ($tcp.Client.Poll(0, [System.Net.Sockets.SelectMode]::SelectRead) -and $tcp.Client.Available -eq 0)) {
          $disconnected = $true
        }
      } catch { $disconnected = $true }

      if ($disconnected) {
        Write-Host ("[{0}] - Client disconnected: {1}" -f (Get-Date -Format "HH:mm:ss"), $cl.Ep) -ForegroundColor DarkGray
        try { $tcp.Close() } catch {}
        $clients.RemoveAt($ci)
        continue
      }

      if ($stream.DataAvailable) {
        $n = $stream.Read($rxBuf, 0, $rxBuf.Length)
        if ($n -le 0) { continue }

        # Append incoming bytes to client buffer
        $merged = New-Object byte[] ($cl.Buf.Length + $n)
        if ($cl.Buf.Length -gt 0) { [Array]::Copy($cl.Buf, 0, $merged, 0, $cl.Buf.Length) }
        [Array]::Copy($rxBuf, 0, $merged, $cl.Buf.Length, $n)

        # Extract & process complete SUTO CS-Bus frames
        $off = 0
        while (($off + 4) -le $merged.Length) {
          $fLen = [int]$merged[$off + 1]
          if ($fLen -lt 4) {
            # Non-SUTO bytes (e.g. Modbus TCP probe) -> drop buffer cleanly
            $off = $merged.Length
            break
          }
          if (($off + $fLen) -gt $merged.Length) { break }

          $frame = New-Object byte[] $fLen
          [Array]::Copy($merged, $off, $frame, 0, $fLen)
          $off += $fLen

          $expCk = Get-Checksum $frame ($fLen - 2)
          if ($frame[$fLen - 2] -ne $expCk) {
            $errPkt = Pack-Single $devAddr ([byte[]]@(0x01))
            $stream.Write($errPkt, 0, $errPkt.Length)
            continue
          }

          $pLen = $fLen - 4
          $payload = New-Object byte[] $pLen
          if ($pLen -gt 0) { [Array]::Copy($frame, 2, $payload, 0, $pLen) }

          $resp = Handle-Payload $payload
          if ($null -eq $resp) {
            $errPkt = Pack-Single $devAddr ([byte[]]@(0x3F))
            $stream.Write($errPkt, 0, $errPkt.Length)
          } else {
            $wire = Pack-Frames $devAddr $resp
            $stream.Write($wire, 0, $wire.Length)
          }
        }

        $remLen = $merged.Length - $off
        $rest = New-Object byte[] $remLen
        if ($remLen -gt 0) { [Array]::Copy($merged, $off, $rest, 0, $remLen) }
        $cl.Buf = $rest
      }
    }

    Start-Sleep -Milliseconds 15
  }
} finally {
  foreach ($cl in $clients) { try { $cl.Tcp.Close() } catch {} }
  $listener.Stop()
  Write-Host "`nSimulator stopped." -ForegroundColor Yellow
}
