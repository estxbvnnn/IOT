# =====================================================================
#  CUARTA ENTREGA - arma los DOS paquetes para compilar y cargar (el suyo y el de su companero): mismo firmware nodo.ino, cada uno con su
#  nombre de invernadero. Cada carpeta se abre en el Arduino IDE (nodo\nodo.ino) y se carga sin tocar nada.        [solo ASCII: PowerShell 5.1]
#
#    .\armar-paquete-parejas.ps1 -Ssid "NombreWiFi" -Clave "clave"
#    .\armar-paquete-parejas.ps1 -Ssid "WiFi" -Clave "clave" -NombreOtro INVERNADERO_2 -MacMia AA:.. -MacOtro BB:..
#
#  Salida: paquete-parejas\mio\nodo\   y   paquete-parejas\otro\nodo\   (+ paquete-parejas\otro.zip para mandar por WhatsApp/pendrive)
#  OJO: los paquetes llevan la API key de la nube y la clave del WiFi: NO suba esa carpeta a git (esta ignorada) ni la publique.
#  Las MAC son opcionales: sin ellas las placas se hablan por broadcast, que tambien funciona (ambas deben estar en el MISMO WiFi).
# =====================================================================
param(
  [Parameter(Mandatory = $true)][string]$Ssid,
  [Parameter(Mandatory = $true)][string]$Clave,
  [string]$NombreMio = 'INVERNADERO_3',
  [string]$NombreOtro = 'INVERNADERO_2',
  [string]$MacMia,
  [string]$MacOtro
)
$ErrorActionPreference = 'Continue'
$raiz = Split-Path -Parent $MyInvocation.MyCommand.Path
function Info($m) { Write-Host "[paquete] $m" -ForegroundColor Cyan }
function Falla($m) { Write-Host "[ERROR] $m" -ForegroundColor Red; exit 1 }
foreach ($n in $NombreMio, $NombreOtro) { if ($n -notmatch '^[A-Za-z0-9_-]{1,24}$') { Falla "Nombre invalido '$n' (letras, numeros, _ y -, maximo 24)." } }
if ($NombreMio -eq $NombreOtro) { Falla "Los dos invernaderos necesitan nombres distintos." }
foreach ($m in $MacMia, $MacOtro) { if ($m -and $m -notmatch '^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$') { Falla "MAC invalida '$m' (formato AA:BB:CC:DD:EE:FF)." } }
if ($Ssid.Contains('"') -or $Clave.Contains('"') -or $Ssid.Contains('\') -or $Clave.Contains('\')) { Falla "El nombre y la clave del WiFi no pueden llevar comillas dobles ni barras invertidas." }

$envFile = Join-Path $raiz '.nube.env'
if (-not (Test-Path $envFile)) { Falla "Falta $envFile (API_KEY y URL_BASE de la nube)." }
$cfg = @{}
foreach ($l in Get-Content $envFile) { $i = $l.IndexOf('='); if ($i -gt 0) { $cfg[$l.Substring(0, $i).Trim()] = $l.Substring($i + 1).Trim() } }
if (-not $cfg['API_KEY'] -or -not $cfg['URL_BASE']) { Falla "$envFile debe traer API_KEY= y URL_BASE=" }
$nubeHost = ([uri]$cfg['URL_BASE']).Host
$fw = Join-Path $raiz 'firmware\nodo'
foreach ($f in 'nodo.ino', 'ca_amazon.h') { if (-not (Test-Path (Join-Path $fw $f))) { Falla "Falta firmware\nodo\$f" } }

$utf8 = New-Object System.Text.UTF8Encoding($false)
function MacC([string]$m) { return '{' + ((($m.Split(':')) | ForEach-Object { '0x' + $_.ToUpper() }) -join ', ') + '}' }
$salida = Join-Path $raiz 'paquete-parejas'
if (Test-Path $salida) { Remove-Item $salida -Recurse -Force }

function Armar([string]$quien, [string]$nombre, [string]$macPareja) {
  $dir = Join-Path $salida "$quien\nodo"
  New-Item -ItemType Directory -Path $dir -Force | Out-Null
  foreach ($f in 'nodo.ino', 'ca_amazon.h') { Copy-Item (Join-Path $fw $f) (Join-Path $dir $f) }
  $l = @('// Generado por armar-paquete-parejas.ps1 (lleva la API key y el WiFi: no lo comparta ni lo suba a git)', '#pragma once',
    ('#define WIFI_SSID      "{0}"' -f $Ssid), ('#define WIFI_PASS      "{0}"' -f $Clave),
    ('#define NUBE_HOST      "{0}"' -f $nubeHost), ('#define NUBE_API_KEY   "{0}"' -f $cfg['API_KEY']),
    ('#define NOMBRE_NODO    "{0}"' -f $nombre))
  if ($macPareja) { $l += ('#define PEER_MAC       {0}' -f (MacC $macPareja)) }
  [System.IO.File]::WriteAllText((Join-Path $dir 'config_local.h'), (($l -join "`r`n") + "`r`n"), $utf8)
  Info "$quien -> $nombre   ($dir)"
}
Armar 'mio' $NombreMio $MacOtro
Armar 'otro' $NombreOtro $MacMia

$leeme = @"
FLORASENSE - 4.a ENTREGA - nodo a nodo (instrucciones para cargar tu placa)

TU INVERNADERO: $NombreOtro      WiFi: $Ssid      Nube: https://$nubeHost/

1) Arduino IDE 2.x. Preferencias > "URLs adicionales": https://arduino.esp8266.com/stable/package_esp8266com_index.json
   Gestor de placas: instalar "esp8266 by ESP8266 Community" version 3.1.2.
   Gestor de bibliotecas: instalar "DHT sensor library" (Adafruit) y "Adafruit Unified Sensor".
2) Abrir  nodo\nodo.ino   (la carpeta DEBE llamarse "nodo"; junto al .ino estan config_local.h y ca_amazon.h: no los muevas).
3) Placa: "NodeMCU 1.0 (ESP-12E Module)". Puerto: el COM de tu placa. Subir.
4) Monitor serie a 115200. Debe verse, cada ~10 s:
     WiFi OK, IP ..., canal N
     >> envio N ... json: {...}
     << respuesta recibida (servidor, directo): HTTP 200 0
     PAREJA >> broadcast 202 B (enviado)
     << PAREJA AA:BB:..: {"id":"$NombreMio",...} -> nube HTTP 200      (cuando oye a la otra placa)
5) Cableado (como el invernadero de Matias): DHT22 DATA en D2 · suelo YL-38: VCC en D7 y AO en A0 · rele de la bomba en D1 (opcional).
   Sin sensores conectados igual envia (el estado sale con falla de sensor).
6) IMPORTANTE: las dos placas deben estar en el MISMO WiFi (mismo router/hotspot). Si cambias de WiFi, edita WIFI_SSID y WIFI_PASS en config_local.h.
7) Para mejorar la comunicacion entre las dos placas, mandale a Matias la MAC de tu placa: sale en el monitor serie ("MAC de esta placa: ...").
"@
[System.IO.File]::WriteAllText((Join-Path $salida 'otro\LEEME-CARGAR.txt'), ($leeme -replace "`r?`n", "`r`n"), $utf8)
try { Compress-Archive -Path (Join-Path $salida 'otro\*') -DestinationPath (Join-Path $salida 'otro.zip') -Force; Info "ZIP para mandar: $salida\otro.zip" } catch { Info "No pude crear el zip (copie la carpeta 'otro')." }
Info "Listo. Suyo: paquete-parejas\mio\nodo\nodo.ino   |   De su companero: paquete-parejas\otro.zip"
