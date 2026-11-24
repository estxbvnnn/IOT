# Revision previa a la presentacion: dice OK / AVISO / FALLA en cada punto de la cadena.
#   nodo -> malla -> concentrador (USB del PC) -> puente -> pasarela de la Pi -> base -> dashboard -> AWS
# Uso:   .\revisar-todo.ps1                       (o doble clic en revisar-todo.bat)
#        .\revisar-todo.ps1 -PiIp 192.168.137.50  (si ya sabe la IP de la Pi)
#        .\revisar-todo.ps1 -SinSsh               (no entra a la Pi por SSH: solo revisa por la red)
# No cambia nada: solo mira. Solo ASCII a proposito (Windows PowerShell 5.1).
param(
  [string]$PiIp = "",
  [string]$Usuario = "iot",
  [string]$Mac = "A4:CF:12:FE:F2:CC",
  [switch]$SinSsh
)
$ErrorActionPreference = "Continue"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }   # el texto que llega por SSH viene en UTF-8
$script:ok = 0; $script:aviso = 0; $script:falla = 0
function R-Ok($m)    { $script:ok++;    Write-Host "  [OK]    $m" -ForegroundColor Green }
function R-Aviso($m, $q = "") { $script:aviso++; Write-Host "  [AVISO] $m" -ForegroundColor Yellow; if ($q) { Write-Host "          -> $q" } }
function R-Falla($m, $q = "") { $script:falla++; Write-Host "  [FALLA] $m" -ForegroundColor Red; if ($q) { Write-Host "          -> $q" } }
function Titulo($m) { Write-Host ""; Write-Host "== $m" -ForegroundColor Cyan }
function Json($url) { try { return (Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 4).Content | ConvertFrom-Json } catch { return $null } }

Write-Host ("Revision FloraSense  {0}" -f (Get-Date -Format "dd-MM-yyyy HH:mm:ss"))

# ------------------------------------------------------------------ 1. este PC
Titulo "1/5 Este PC"
if (Get-Command node.exe -ErrorAction SilentlyContinue) { R-Ok ("Node.js " + (& node.exe --version)) } else { R-Falla "falta Node.js" "instale la version LTS de https://nodejs.org" }
$esptool = $null
foreach ($b in @("$env:LOCALAPPDATA\Arduino15\packages\esp32\tools\esptool_py", "$env:LOCALAPPDATA\Arduino15\packages\esp8266\tools\esptool")) {
  if (-not $esptool -and (Test-Path $b)) { $f = Get-ChildItem $b -Recurse -Filter "esptool*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1; if ($f) { $esptool = $f.FullName } }
}
if ($esptool) { R-Ok "esptool (para reconocer la placa por MAC)" } else { R-Aviso "no encuentro esptool" "instale el Arduino IDE con soporte ESP8266, o lance el concentrador con -Com COMx" }
try { $null = Invoke-WebRequest -Uri "https://www.google.com" -UseBasicParsing -TimeoutSec 6 -Method Head; R-Ok "el PC tiene internet" }
catch { R-Aviso "el PC no tiene internet" "la Pi no podra instalar ni mandar a AWS a traves del hotspot del PC" }
$hot = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -eq "192.168.137.1" }
if ($hot) { R-Ok "hotspot del PC activo (192.168.137.1, interfaz $($hot.InterfaceAlias))" } else { R-Aviso "el hotspot de Windows no parece activo" "solo hace falta si la Pi se conecta a la red Wifuuv2 del PC" }

# ------------------------------------------------------------------ 2. la Pi
Titulo "2/5 Raspberry Pi"
if ($PiIp -eq "") {
  $c = New-Object System.Collections.ArrayList
  [void]$c.Add("iot.local")
  try { foreach ($l in (arp -a)) { if ($l -match '^\s*(192\.168\.137\.(\d+))\s' -and $Matches[2] -ne '1' -and $Matches[2] -ne '255') { [void]$c.Add($Matches[1]) } } } catch { }
  [void]$c.Add("10.66.110.220")
  foreach ($h in ($c | Select-Object -Unique)) { if (Json "http://${h}:3100/api/health") { $PiIp = $h; break } }
}
$gw = $null
if ($PiIp -ne "") { $gw = Json "http://${PiIp}:3100/api/health" }
if (-not $gw) {
  R-Falla "no encuentro la pasarela de la Pi (puerto 3100)" "Pi encendida y en la misma red; su IP sale en la lista del hotspot de Windows; o use -PiIp <ip>"
} else {
  R-Ok "pasarela de la Pi en http://${PiIp}:3100"
  if (Json "http://${PiIp}:3000/api/health") { R-Ok "dashboard en http://${PiIp}:3000" } else { R-Falla "el dashboard (puerto 3000) no responde" "en la Pi: cd ~/florasense && docker compose ps" }
  if ($gw.ultimaTrama) {
    $edad = [int]((Get-Date).ToUniversalTime() - ([datetime]$gw.ultimaTrama).ToUniversalTime()).TotalSeconds
    if ($edad -le 30) { R-Ok "llegan tramas de los nodos (la ultima hace $edad s; $($gw.tramas) desde que arranco)" }
    else { R-Aviso "la ultima trama llego hace $edad s" "revise el concentrador (punto 3) y que los nodos esten encendidos en el canal 6" }
  } else { R-Aviso "la pasarela aun no recibe ninguna trama" "encienda el concentrador (pc\iniciar-concentrador-pc.bat) y los nodos" }
}

# ------------------------------------------------------------------ 3. concentrador en este PC
Titulo "3/5 Concentrador (USB de este PC)"
$puente = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'puente-serie|run puente' }
$puertos = [System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object
if ($puente) {
  R-Ok "el puente esta corriendo (el lanzador tiene tomado el puerto)"
} elseif (-not $puertos) {
  R-Falla "no hay ningun puerto COM" "conecte la placa concentrador con un cable de DATOS (sin hub)"
} elseif ($esptool) {
  $hallado = $null
  foreach ($p in $puertos) { $o = & $esptool --port $p --chip esp8266 read-mac 2>&1 | Out-String; if ($o -match [regex]::Escape($Mac)) { $hallado = $p; break } }
  if ($hallado) { R-Aviso "la placa concentrador esta en $hallado pero el puente NO esta corriendo" "doble clic en pc\iniciar-concentrador-pc.bat" }
  else { R-Falla "ningun puerto tiene la placa $Mac (puertos: $($puertos -join ', '))" "revise el cable; si cambio de placa use -Mac" }
} else { R-Aviso "hay puertos ($($puertos -join ', ')) pero sin esptool no puedo saber cual es" }

# ------------------------------------------------------------------ 4 y 5. dentro de la Pi (SSH)
if ($SinSsh -or -not $gw) {
  Titulo "4/5 y 5/5 Dentro de la Pi: omitido ($(if ($SinSsh) { '-SinSsh' } else { 'la Pi no responde' }))"
} else {
  Titulo "4/5 Servicios dentro de la Pi (SSH $Usuario@$PiIp)"
  $remoto = 'cd ~/florasense 2>/dev/null || exit 9; if docker info >/dev/null 2>&1; then D=docker; else D="sudo -n docker"; fi; ' +
            'echo "HORA $(date +%s)"; $D compose ps --format "{{.Service}} {{.State}} {{.Health}}" 2>/dev/null | sed "s/^/SERV /"; ' +
            'echo "UPLINK $($D compose logs --no-log-prefix --tail 60 uplink 2>/dev/null | grep -E "UPLINK_(ENVIADO|ERROR|RESTABLECIDO|DESACTIVADO)" | tail -1)"; ' +
            'echo "DISCO $(df -P / | awk "NR==2{print \$5}")"'
  $salida = & ssh -o BatchMode=yes -o ConnectTimeout=6 -o StrictHostKeyChecking=accept-new "$Usuario@$PiIp" $remoto 2>&1
  if ($LASTEXITCODE -eq 9) { R-Falla "no existe ~/florasense en la Pi" "instale con .\desplegar-pi.ps1 -Destino $Usuario@$PiIp -Limpiar" }
  elseif ($LASTEXITCODE -ne 0 -and -not ($salida -match '^HORA')) { R-Aviso "no pude entrar por SSH sin clave" "corra una vez .\desplegar-pi.ps1 -Destino $Usuario@$PiIp -SoloVerificar (instala la llave)" }
  else {
    $u = $null
    foreach ($l in $salida) {
      if ($l -match '^SERV (\S+) (\S+) ?(\S*)') {
        $s = $Matches[1]; $st = $Matches[2]; $h = $Matches[3]
        if ($st -eq 'running' -and ($h -eq '' -or $h -eq 'healthy')) { R-Ok "servicio $s corriendo $(if ($h) { "($h)" })" }
        elseif ($st -eq 'running') { R-Aviso "servicio $s corriendo pero $h" "en la Pi: docker compose logs --tail 30 $s" }
        elseif ($s -in @('migrate', 'bootstrap', 'eliminar')) { }
        else { R-Falla "servicio $s esta $st" "en la Pi: cd ~/florasense && docker compose up -d" }
      }
      if ($l -match '^HORA (\d+)') {
        $dif = [math]::Abs([int64]$Matches[1] - [int64][DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
        if ($dif -le 60) { R-Ok "hora de la Pi correcta (diferencia $dif s)" } else { R-Aviso "la hora de la Pi difiere $dif s del PC" "sin internet la Pi no ajusta la hora; AWS puede rechazar o mostrar mal las lecturas" }
      }
      if ($l -match '^DISCO (\d+)%') { if ([int]$Matches[1] -lt 90) { R-Ok "disco de la Pi al $($Matches[1])%" } else { R-Aviso "disco de la Pi al $($Matches[1])%" "sudo docker system prune -af" } }
      if ($l -match '^UPLINK (.*)') { $u = $Matches[1].Trim() }
    }
    Titulo "5/5 Nube (AWS)"
    if (-not $u) { R-Aviso "el envio a AWS aun no informa nada" "espere 10 s y repita; en la Pi: docker compose logs --tail 20 uplink" }
    elseif ($u -match 'UPLINK_ENVIADO|UPLINK_RESTABLECIDO') { R-Ok "AWS recibe: $($u -replace '^\[[^\]]*\]\s*', '')" }
    elseif ($u -match 'HTTP 5\d\d') { R-Falla "AWS responde con error: $($u -replace '^\[[^\]]*\]\s*', '')" "inicie el laboratorio de AWS Academy y revise la Lambda en CloudWatch" }
    else { R-Falla "AWS: $($u -replace '^\[[^\]]*\]\s*', '')" "revise internet de la Pi (hotspot) y AWS_UPLINK_URL en ~/florasense/.env" }
  }
}

Write-Host ""
$color = if ($script:falla -gt 0) { "Red" } elseif ($script:aviso -gt 0) { "Yellow" } else { "Green" }
Write-Host ("RESUMEN: {0} OK - {1} avisos - {2} fallas" -f $script:ok, $script:aviso, $script:falla) -ForegroundColor $color
if ($gw) { Write-Host "Dashboard: http://${PiIp}:3000   (pagina Sistema: http://${PiIp}:3000/sistema)" }
if ($script:falla -gt 0) { exit 1 } else { exit 0 }
