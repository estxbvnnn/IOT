# =====================================================================
#  CUARTA ENTREGA - cargar el firmware en las placas (concentrador y nodo)        [archivo solo ASCII a proposito: PowerShell 5.1]
#
#  Uso (desde esta carpeta, con UNA placa conectada por USB a la vez):
#    .\cargar-placas.ps1 -Ssid "NombreWiFi" -Clave "clave"      (NODO DIRECTO, el de la 4.a entrega: una placa por invernadero, sube a la nube por WiFi y habla con la pareja)
#    .\cargar-placas.ps1 -Ssid "WiFi" -Clave "clave" -Nombre INVERNADERO_2 -MacPareja AA:BB:CC:DD:EE:FF
#    (modo anterior con 2 placas)  .\cargar-placas.ps1 -Placa Concentrador -Ssid "NombreWiFi" -Clave "clave"
#    .\cargar-placas.ps1 -Placa ConcentradorUSB          (RESPALDO con la Raspberry Pi: el concentrador no usa WiFi, sube por USB a la Pi; ver desplegar-pi-cuarta.ps1)
#    .\cargar-placas.ps1 -Placa Concentrador -Monitor     (despues de grabar muestra la salida serie 60 s)
#    .\cargar-placas.ps1 -Placa Ambas -SoloCompilar       (compila sin grabar: sirve para comprobar que todo esta bien)
#
#  Lo que hace: (1) lee el canal del WiFi (el concentrador usa el del router y el nodo DEBE usar el mismo), (2) escribe config_local.h con la
#  red y la API key de la nube (.nube.env), (3) compila con el arduino-cli del Arduino IDE, (4) lee la MAC de la placa conectada y avisa si
#  no es la esperada, (5) graba. Si el COM no se detecta solo, use -Puerto COM6.
# =====================================================================
param(
  [ValidateSet('Nodo', 'Concentrador', 'ConcentradorUSB', 'Ambas')][string]$Placa = 'Nodo',
  [string]$Nombre,                 # nombre de este invernadero en la pagina (ej. INVERNADERO_2); por defecto INVERNADERO_3
  [string]$MacPareja,              # MAC de la placa pareja (AA:BB:CC:DD:EE:FF); sin ella se manda por broadcast (tambien funciona)
  [string]$Ssid,
  [string]$Clave,
  [string]$Puerto,
  [int]$Canal = 0,                 # 0 = detectarlo; 6 = el del directorio de Victor
  [switch]$SoloCompilar,
  [switch]$Monitor
)
$nombreInv = $Nombre                    # copia: las funciones tienen su propio $nombre y PowerShell no distingue mayusculas
$macPar = $MacPareja
$ErrorActionPreference = 'Continue'      # con 'Stop' PowerShell 5.1 trata el stderr de arduino-cli como error
$raiz = Split-Path -Parent $MyInvocation.MyCommand.Path
$fw = Join-Path $raiz 'firmware'
$MAC_ESPERADA = @{ Concentrador = 'A4:CF:12:FE:F2:CC'; Nodo = '' }      # el nodo directo usa la MAC real de su placa

function Info($m) { Write-Host "[cargar] $m" -ForegroundColor Cyan }
function Aviso($m) { Write-Host "[AVISO] $m" -ForegroundColor Yellow }
function Falla($m) { Write-Host "[ERROR] $m" -ForegroundColor Red; exit 1 }

# ---------- herramientas
$cli = @("$env:LOCALAPPDATA\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe", "$env:ProgramFiles\Arduino CLI\arduino-cli.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $cli) { $c = Get-Command arduino-cli -ErrorAction SilentlyContinue; if ($c) { $cli = $c.Source } }
if (-not $cli) { Falla "No encuentro arduino-cli (instale el Arduino IDE 2.x con el soporte 'esp8266 by ESP8266 Community' 3.1.2)." }
$esptool = $null
foreach ($b in @("$env:LOCALAPPDATA\Arduino15\packages\esp32\tools\esptool_py", "$env:LOCALAPPDATA\Arduino15\packages\esp8266\tools\esptool")) {
  if (Test-Path $b) { $f = Get-ChildItem $b -Recurse -Filter 'esptool*.exe' -ErrorAction SilentlyContinue | Select-Object -First 1; if ($f) { $esptool = $f.FullName; break } }
}
if (-not $esptool) { Aviso "No encuentro esptool: no podre comprobar la MAC de la placa (igual se graba)." }

# ---------- configuracion de la nube (API key)
$envFile = Join-Path $raiz '.nube.env'
if (-not (Test-Path $envFile)) { Falla "Falta $envFile (API_KEY y URL_BASE de la nube)." }
$cfgNube = @{}
foreach ($l in Get-Content $envFile) { $i = $l.IndexOf('='); if ($i -gt 0) { $cfgNube[$l.Substring(0, $i).Trim()] = $l.Substring($i + 1).Trim() } }
if (-not $cfgNube['API_KEY'] -or -not $cfgNube['URL_BASE']) { Falla "$envFile debe traer API_KEY= y URL_BASE=" }
$nubeHost = ([uri]$cfgNube['URL_BASE']).Host

# ---------- WiFi y canal
$necesitaWifi = ($Placa -eq 'Concentrador' -or $Placa -eq 'Ambas' -or $Placa -eq 'Nodo')
if ($Nombre -and $Nombre -notmatch '^[A-Za-z0-9_-]{1,24}$') { Falla "-Nombre solo admite letras, numeros, _ y - (maximo 24: el JSON a la pareja debe caber en 250 B)." }
if ($MacPareja -and $MacPareja -notmatch '^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$') { Falla "-MacPareja debe ser AA:BB:CC:DD:EE:FF" }
if ($necesitaWifi -and -not $SoloCompilar -and -not $Ssid) { $Ssid = Read-Host 'Nombre del WiFi (red de 2,4 GHz)' }
if ($necesitaWifi -and -not $SoloCompilar -and -not $Clave) { $Clave = Read-Host 'Clave del WiFi' }
if (-not $Ssid) { $Ssid = 'TU_WIFI'; $Clave = 'TU_CLAVE' }
if ($Canal -eq 0) {
  $Canal = 6; $detectado = $false
  try {
    $txt = (netsh wlan show networks mode=bssid) -join "`n"
    $bloques = [regex]::Split($txt, '(?m)^SSID \d+ : ') | Where-Object { $_ -match '^\s*\S' }
    foreach ($bl in $bloques) {
      if ($bl.StartsWith($Ssid)) {
        $m = [regex]::Match($bl, '(?:Canal|Channel)\s*:\s*(\d+)')
        if ($m.Success) { $Canal = [int]$m.Groups[1].Value; Info "La red '$Ssid' esta en el canal $Canal (detectado desde este PC)."; $detectado = $true; break }
      }
    }
  } catch { }
  if (-not $detectado) { Aviso "No pude leer el canal del WiFi (Windows pide permiso de ubicacion para netsh). Uso el 6. El canal REAL aparece en el monitor serie del concentrador ('WiFi OK ... canal N'): si no es 6, recargue el NODO con  -Placa Nodo -Canal N  (y el concentrador con el mismo -Canal)." }
}
if ($Canal -lt 1 -or $Canal -gt 13) { Falla "Canal invalido: $Canal" }
if ($Canal -ne 6) { Aviso "El canal no es 6: el nodo y el concentrador de ESTA entrega usaran el canal $Canal, pero los nodos de OTROS grupos (fijos en 6) no se oiran." }

function Escribir-Config([string]$dir) {
  $lineas = @(
    '// Generado por cargar-placas.ps1 (NO se sube a git)',
    '#pragma once',
    ('#define WIFI_SSID      "{0}"' -f $Ssid.Replace('"', '\"')),
    ('#define WIFI_PASS      "{0}"' -f $Clave.Replace('"', '\"')),
    ('#define NUBE_HOST      "{0}"' -f $nubeHost),
    ('#define NUBE_API_KEY   "{0}"' -f $cfgNube['API_KEY'])
  )
  if ($Canal -ne 6) { $lineas += ('#define CANAL_MALLA    {0}' -f $Canal) }
  if ($nombreInv -and $dir -like '*nodo*') { $lineas += ('#define NOMBRE_NODO    "{0}"' -f $nombreInv) }
  if ($macPar -and $dir -like '*nodo*') { $lineas += ('#define PEER_MAC       {{{0}}}' -f ((($macPar.Split(':')) | ForEach-Object { '0x' + $_.ToUpper() }) -join ', ')) }
  [System.IO.File]::WriteAllText((Join-Path $dir 'config_local.h'), (($lineas -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
}

$FQBN = 'esp8266:esp8266:nodemcuv2'
function Compilar([string]$nombre) {
  $usb = ($nombre -eq 'concentrador-usb')
  $dir = Join-Path $fw $(if ($usb) { 'concentrador' } else { $nombre })
  Escribir-Config $dir
  $out = Join-Path $fw "bin\$nombre"
  Info "Compilando $nombre ..."
  $extra = if ($usb) { @('--build-property', 'build.extra_flags=-DESP8266 -DPERFIL=1') } else { @() }       # PERFIL 1 = concentrador por USB (sin WiFi ni nube directa)
  & $cli compile --fqbn $FQBN @extra --output-dir $out $dir 2>&1 | ForEach-Object { if ($_ -match 'error|Sketch|Code in flash|RAM \(global') { Write-Host "   $_" } }
  if ($LASTEXITCODE -ne 0) { Falla "No compila $nombre (vea el detalle: $cli compile --fqbn $FQBN $dir)" }
}

function Leer-Mac([string]$com) {
  if (-not $esptool) { return $null }
  $o = & $esptool --port $com read_mac 2>&1 | Out-String
  $m = [regex]::Match($o, '(?i)MAC:\s*([0-9a-f]{2}(:[0-9a-f]{2}){5})')
  if ($m.Success) { return $m.Groups[1].Value.ToUpper() } else { return $null }
}

function Elegir-Puerto {
  if ($Puerto) { return $Puerto }
  $puertos = [System.IO.Ports.SerialPort]::GetPortNames()
  if ($puertos.Count -eq 0) { Falla "No hay ningun puerto COM. Conecte la placa por USB (cable de DATOS) y reintente, o use -SoloCompilar." }
  if ($puertos.Count -gt 1) { Aviso "Hay varios puertos: $($puertos -join ', '). Uso el ultimo; si no es la placa, indique -Puerto COMx."; }
  return ($puertos | Sort-Object { [int]($_ -replace '\D', '') } | Select-Object -Last 1)
}

function Cargar([string]$nombre, [string]$esperada) {
  $bin = Join-Path $fw "bin\$nombre"
  $com = Elegir-Puerto
  Info "Placa en $com : leyendo la MAC ..."
  $mac = Leer-Mac $com
  if ($mac) {
    Info "MAC de la placa: $mac"
    if ($esperada -and $mac -ne $esperada) { Aviso "Se esperaba $esperada para el $nombre. Si esta placa es otra, el directorio de Victor no la reconocera (la comunicacion con otros grupos se apaga; con la nube igual funciona)." }
  } else { Aviso "No pude leer la MAC (monitor serie del IDE abierto? placa sin energia? cable solo de carga?)." }
  Info "Grabando $nombre en $com (no desconecte, ~30 s) ..."
  & $cli upload --fqbn "$FQBN`:baud=115200" -p $com --input-dir $bin 2>&1 | ForEach-Object { if ($_ -match 'rror|Writing|Hash|Leaving|Hard reset|%') { Write-Host "   $_" } }
  if ($LASTEXITCODE -ne 0) { Falla "No se pudo grabar. Cierre el Monitor Serie del IDE, pruebe otro cable/puerto USB y reintente." }
  Info "$nombre grabado."
  if ($Monitor) { Monitor-Serie $com }
}

function Monitor-Serie([string]$com) {
  Info "Salida serie de $com durante 60 s (Ctrl+C para salir) ..."
  $sp = New-Object System.IO.Ports.SerialPort $com, 115200
  $sp.DtrEnable = $false
  $sp.Open()
  $sp.RtsEnable = $true; Start-Sleep -Milliseconds 150; $sp.RtsEnable = $false      # reinicia la placa (sin esto el adaptador FTDI la deja muda)
  $fin = (Get-Date).AddSeconds(60)
  try { while ((Get-Date) -lt $fin) { if ($sp.BytesToRead -gt 0) { Write-Host -NoNewline $sp.ReadExisting() } else { Start-Sleep -Milliseconds 100 } } } finally { $sp.Close() }
}

# ---------- ejecucion
$lista = if ($Placa -eq 'Ambas') { @('concentrador', 'nodo') } elseif ($Placa -eq 'ConcentradorUSB') { @('concentrador-usb') } else { @($Placa.ToLower()) }
foreach ($p in $lista) { Compilar $p }
if ($SoloCompilar) { Info "Compilado en $fw\bin (no se grabo nada)."; exit 0 }
foreach ($p in $lista) {
  if ($lista.Count -gt 1) { Read-Host "Conecte SOLO la placa del $p y presione Enter" | Out-Null }
  $rol = if ($p -like 'concentrador*') { 'Concentrador' } else { 'Nodo' }
  Cargar $p $MAC_ESPERADA[$rol]
}
Info ("Listo. Pagina: " + $cfgNube['URL_BASE'] + '/')
