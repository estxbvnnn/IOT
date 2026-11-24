# Demo de ataques para la presentacion: manda a la pasarela de la Pi mensajes que podria inyectar un intruso
# (bit alterado, mensaje reenviado a otro nodo, otra clave, basura, sin cifrar, Base64) y muestra que la Pi los bloquea.
# Despues se ven en el dashboard: Sistema -> Registros (nivel Avisos).
# Uso:   .\demo-ataques.ps1                       (o doble clic en demo-ataques.bat; busca la Pi sola)
#        .\demo-ataques.ps1 -PiIp 192.168.137.50
# Solo ASCII a proposito (Windows PowerShell 5.1).
param([string]$PiIp = "")
$ErrorActionPreference = "Continue"
function Log($m) { Write-Host ("[{0}] {1}" -f (Get-Date -Format "HH:mm:ss"), $m) }
function Responde($url) { try { $r = Invoke-WebRequest -Uri ($url + "/api/health") -UseBasicParsing -TimeoutSec 4; return ($r.StatusCode -eq 200) } catch { return $false } }

if ($PiIp -eq "") {
  $c = New-Object System.Collections.ArrayList
  [void]$c.Add("iot.local")
  try { foreach ($l in (arp -a)) { if ($l -match '^\s*(192\.168\.137\.(\d+))\s' -and $Matches[2] -ne '1' -and $Matches[2] -ne '255') { [void]$c.Add($Matches[1]) } } } catch { }
  [void]$c.Add("10.66.110.220"); [void]$c.Add("localhost")
  foreach ($h in ($c | Select-Object -Unique)) { if (Responde "http://${h}:3100") { $PiIp = $h; break } }
}
if ($PiIp -eq "" -or -not (Responde "http://${PiIp}:3100")) { Log "ERROR: no encuentro la pasarela (puerto 3100). Use -PiIp <ip-de-la-Pi>."; exit 1 }

$raiz = Split-Path -Parent $PSScriptRoot
$clave = Join-Path $raiz "pi\secrets\mqtt-rsa-public.pem"
if (-not (Test-Path $clave)) { Log "ERROR: falta $clave (la clave PUBLICA de la Pi, viene en el USB)."; exit 2 }
$cands = @((Join-Path $raiz "pi\dashboard"), (Join-Path (Split-Path -Parent $raiz) "IOT-main\invernadero-iot\dashboard"))
$dash = $cands | Where-Object { Test-Path (Join-Path $_ "node_modules\tsx") } | Select-Object -First 1
if (-not $dash) { Log "ERROR: no hay una carpeta del dashboard con dependencias instaladas (ejecute antes pc\iniciar-concentrador-pc.bat una vez)."; exit 2 }
if (-not (Test-Path (Join-Path $dash "scripts\simular-ataques.ts"))) { Log "ERROR: $dash no tiene scripts\simular-ataques.ts (version antigua)."; exit 2 }

Log "Pasarela: http://${PiIp}:3100  (los mensajes de control y de ataque usan solo la clave PUBLICA)"
Push-Location $dash
& npx.cmd tsx scripts/simular-ataques.ts --gateway "http://${PiIp}:3100" --clave $clave
$codigo = $LASTEXITCODE
Pop-Location
Log "Dashboard: http://${PiIp}:3000/sistema?vista=registros&nivel=aviso"
exit $codigo
