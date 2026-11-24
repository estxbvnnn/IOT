# Concentrador en el PC (Windows): une la placa concentrador (USB) con la pasarela (la Pi o el stack local).
# Uso:   .\iniciar-concentrador-pc.ps1                      (o doble clic en iniciar-concentrador-pc.bat)
#        .\iniciar-concentrador-pc.ps1 -Pasarela pi         (busca la Pi sola: iot.local, hotspot de Windows 192.168.137.x, IP vieja)
#        .\iniciar-concentrador-pc.ps1 -PiIp 192.168.137.50 (si ya sabe la IP de la Pi)
#        .\iniciar-concentrador-pc.ps1 -Pasarela local      (fuerza http://localhost:3100, stack Docker del PC)
#        .\iniciar-concentrador-pc.ps1 -Com COM4            (si no quiere buscar por MAC)
# Solo ASCII a proposito (Windows PowerShell 5.1).
param(
  [string]$Mac = "A4:CF:12:FE:F2:CC",       # MAC de la placa concentrador (CONC_GRUPO2)
  [string]$Pasarela = "auto",               # auto | pi | local | http://host:3100
  [string]$PiIp = "",                       # vacio = buscarla sola
  [string]$Com = ""
)
$ErrorActionPreference = "Continue"
function Log($m) { Write-Host ("[{0}] {1}" -f (Get-Date -Format "HH:mm:ss"), $m) }

# --- 1. Pasarela destino
function Responde($url) { try { $r = Invoke-WebRequest -Uri ($url + "/api/health") -UseBasicParsing -TimeoutSec 4; return ($r.StatusCode -eq 200) } catch { return $false } }
$urlLocal = "http://localhost:3100"
# La IP de la Pi cambia segun la red (con el hotspot de Windows es 192.168.137.x): si no se indica, se busca.
function BuscarPi {
  $c = New-Object System.Collections.ArrayList
  [void]$c.Add("iot.local")
  try { foreach ($l in (arp -a)) { if ($l -match '^\s*(192\.168\.137\.(\d+))\s' -and $Matches[2] -ne '1' -and $Matches[2] -ne '255') { [void]$c.Add($Matches[1]) } } } catch { }
  [void]$c.Add("10.66.110.220")
  foreach ($h in ($c | Select-Object -Unique)) { if (Responde "http://${h}:3100") { return $h } }
  return $null
}
if ($PiIp -eq "" -and $Pasarela -notmatch '^(local|http)') { $PiIp = BuscarPi; if ($PiIp) { Log "Pi encontrada en $PiIp" } else { $PiIp = "iot.local" } }
$urlPi = "http://${PiIp}:3100"
switch -Regex ($Pasarela) {
  "^pi$"    { $GW = $urlPi }
  "^local$" { $GW = $urlLocal }
  "^http"   { $GW = $Pasarela }
  default   { if (Responde $urlPi) { $GW = $urlPi } elseif (Responde $urlLocal) { $GW = $urlLocal } else { $GW = $null } }
}
if (-not $GW) {
  Log "ERROR: ni la Pi ($urlPi) ni el stack local ($urlLocal) responden."
  Log "  - Pi: compruebe que esta encendida y en la misma red (ping $PiIp)."
  Log "  - Local: abra Docker Desktop y ejecute 'docker compose up -d' en la carpeta pi\ (o use -Pasarela pi)."
  exit 1
}
Log "Pasarela: $GW"

# --- 2. Carpeta del dashboard (contiene el puente) y Node
$raiz = Split-Path -Parent $PSScriptRoot
$cands = @((Join-Path $raiz "pi\dashboard"), (Join-Path (Split-Path -Parent $raiz) "IOT-main\invernadero-iot\dashboard"))
$validas = @($cands | Where-Object { Test-Path (Join-Path $_ "scripts\puente-serie.ts") })
# se prefiere la carpeta que YA tiene las dependencias (asi no se instala nada dentro del paquete USB)
$dash = $validas | Where-Object { Test-Path (Join-Path $_ "node_modules\serialport") } | Select-Object -First 1
if (-not $dash) { $dash = $validas | Select-Object -First 1 }
if (-not $dash) { Log "ERROR: no encuentro scripts\puente-serie.ts (busque en: $($cands -join ' | '))"; exit 2 }
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { Log "ERROR: falta Node.js (https://nodejs.org). Instale la version LTS y repita."; exit 2 }
if (-not (Test-Path (Join-Path $dash "node_modules\serialport"))) {
  Log "Primera vez: instalando dependencias en $dash (necesita internet, 1-3 min)..."
  Push-Location $dash; & npm.cmd install --no-audit --no-fund 2>&1 | Select-Object -Last 3; Pop-Location
  if (-not (Test-Path (Join-Path $dash "node_modules\serialport"))) { Log "ERROR: npm install no dejo 'serialport'. Revise internet y repita."; exit 2 }
}
Log "Puente: $dash"

# --- 3. esptool (para reconocer la placa por MAC; el numero COM cambia en cada reconexion)
$esptool = $null
if ($Com -eq "") {
  $buscar = @("$env:LOCALAPPDATA\Arduino15\packages\esp32\tools\esptool_py", "$env:LOCALAPPDATA\Arduino15\packages\esp8266\tools\esptool")
  foreach ($b in $buscar) { if (Test-Path $b) { $f = Get-ChildItem $b -Recurse -Filter "esptool*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1; if ($f) { $esptool = $f.FullName; break } } }
  if (-not $esptool) { Log "AVISO: no encuentro esptool (Arduino IDE con soporte ESP8266). Use -Com COMx o instale el IDE."; exit 3 }
}

function Buscar-Concentrador {
  if ($Com -ne "") { if ([System.IO.Ports.SerialPort]::GetPortNames() -contains $Com) { return $Com } else { return $null } }
  foreach ($p in ([System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object)) {
    $out = & $esptool --port $p --chip esp8266 read-mac 2>&1 | Out-String
    if ($out -match [regex]::Escape($Mac)) { return $p }
    if ($out -match "(?i)mac:\s*([0-9a-f:]{17})") { Log "  $p es otra placa ($($Matches[1].ToUpper()))" }
  }
  return $null
}

# --- 4. Bucle: busca la placa, lanza el puente, y si el COM desaparece lo relanza
$env:GATEWAY_URL = $GW
$espera = 0
while ($true) {
  $port = Buscar-Concentrador
  if (-not $port) {
    if ($espera % 6 -eq 0) { Log "No encuentro la placa $Mac. Conectela (cable de datos, sin hub) y espere..." }
    $espera++; Start-Sleep -Seconds 5; continue
  }
  $espera = 0
  Log "Concentrador en $port -> lanzando el puente (Ctrl+C para salir)"
  $proc = Start-Process -FilePath "npm.cmd" -ArgumentList @("run", "puente", "--", $port) -WorkingDirectory $dash -NoNewWindow -PassThru
  $ausente = 0
  while (-not $proc.HasExited) {
    Start-Sleep -Seconds 2
    if ([System.IO.Ports.SerialPort]::GetPortNames() -contains $port) { $ausente = 0 } else { $ausente += 2 }
    if ($ausente -ge 10) { Log "El puerto $port desaparecio (cable/adaptador). Reinicio la busqueda."; break }
  }
  & taskkill.exe /PID $proc.Id /T /F 2>&1 | Out-Null
  Start-Sleep -Seconds 3
}
