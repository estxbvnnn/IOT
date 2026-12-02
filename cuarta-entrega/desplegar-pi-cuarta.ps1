# =====================================================================
#  CUARTA ENTREGA - deja la Raspberry Pi lista como RESPALDO: concentrador por USB a la Pi, la Pi sube a la misma nube de AWS.   [solo ASCII: PowerShell 5.1]
#
#    .\desplegar-pi-cuarta.ps1 -Destino iot@192.168.137.50 [-ClaveSudo clave]     (la Pi encendida, en la misma red que este PC, con SSH)
#    .\desplegar-pi-cuarta.ps1 -SoloPreparar                                     (solo arma el paquete en %TEMP%\cuarta-pi, sin tocar la Pi)
#
#  Copia pi\puente-nube.py + instalar-puente.sh a la Pi (con la API key de .nube.env en cuarta.env, permiso 600) y ejecuta el instalador:
#  queda un servicio systemd que arranca solo y sube a la nube lo que oiga el concentrador enchufado por USB. SSH le pedira la clave de la Pi (la escribe usted).
#  El firmware del concentrador para este modo:  .\cargar-placas.ps1 -Placa ConcentradorUSB
# =====================================================================
param(
  [string]$Destino,
  [int]$Puerto = 22,
  [string]$ClaveSudo,
  [switch]$SoloPreparar
)
$ErrorActionPreference = 'Continue'     # con 'Stop' PowerShell 5.1 trata el stderr de ssh/scp como error
$raiz = Split-Path -Parent $MyInvocation.MyCommand.Path
function Info($m) { Write-Host "[pi] $m" -ForegroundColor Cyan }
function Falla($m) { Write-Host "[ERROR] $m" -ForegroundColor Red; exit 1 }

$envFile = Join-Path $raiz '.nube.env'
if (-not (Test-Path $envFile)) { Falla "Falta $envFile (API_KEY y URL_BASE de la nube)." }
$cfg = @{}
foreach ($l in Get-Content $envFile) { $i = $l.IndexOf('='); if ($i -gt 0) { $cfg[$l.Substring(0, $i).Trim()] = $l.Substring($i + 1).Trim() } }
if (-not $cfg['API_KEY'] -or -not $cfg['URL_BASE']) { Falla "$envFile debe traer API_KEY= y URL_BASE=" }

# ---- paquete en una carpeta temporal (los .sh y .py con saltos de linea Linux: con CRLF bash falla)
$pkg = Join-Path $env:TEMP 'cuarta-pi'
if (Test-Path $pkg) { Remove-Item $pkg -Recurse -Force }
New-Item -ItemType Directory -Path $pkg | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($false)
foreach ($f in 'puente-nube.py', 'instalar-puente.sh', 'estado.sh', 'sudo-apoyo.sh') {
  $txt = [System.IO.File]::ReadAllText((Join-Path $raiz "pi\$f")) -replace "`r`n", "`n"
  [System.IO.File]::WriteAllText((Join-Path $pkg $f), $txt, $utf8)
}
$envTxt = "PUENTE_URL=$($cfg['URL_BASE'])`nPUENTE_API_KEY=$($cfg['API_KEY'])`n"
[System.IO.File]::WriteAllText((Join-Path $pkg 'cuarta.env'), $envTxt, $utf8)
Info "Paquete listo en $pkg"
if ($SoloPreparar) { Get-ChildItem $pkg | ForEach-Object { Write-Host ("   {0,8} {1}" -f $_.Length, $_.Name) }; exit 0 }

if (-not $Destino) { Falla "Indique la Pi:  -Destino usuario@ip   (ej.  iot@192.168.137.50 ; con el hotspot de Windows la Pi suele ser 192.168.137.x)" }
if ($ClaveSudo -and $ClaveSudo.Contains("'")) { Falla "La clave de sudo no puede llevar comilla simple (').  Use sudo interactivo (sin -ClaveSudo)." }
foreach ($c in 'ssh', 'scp') { if (-not (Get-Command $c -ErrorAction SilentlyContinue)) { Falla "Falta '$c' (Windows: Configuracion > Aplicaciones > Caracteristicas opcionales > Cliente OpenSSH)." } }
$hostPi = $Destino.Substring($Destino.IndexOf('@') + 1)
Info "Comprobando que la Pi responde en ${hostPi}:$Puerto ..."
$ok = $false
try { $t = New-Object System.Net.Sockets.TcpClient; $r = $t.BeginConnect($hostPi, $Puerto, $null, $null); $ok = $r.AsyncWaitHandle.WaitOne(4000) -and $t.Connected; $t.Close() } catch { }
if (-not $ok) { Falla "La Pi no responde en ${hostPi}:$Puerto. Revise que este encendida, en la misma red que este PC, la IP (en la Pi: hostname -I) y que SSH este activo (sudo raspi-config > Interface > SSH)." }

Info "Copiando el paquete (SSH le pedira la clave de la Pi) ..."
& ssh -p $Puerto -o StrictHostKeyChecking=accept-new $Destino 'mkdir -p ~/florasense-cuarta-pkg'
if ($LASTEXITCODE -ne 0) { Falla "No pude entrar por SSH a $Destino (clave mal? huella cambiada: ssh-keygen -R $hostPi)." }
& scp -P $Puerto -r "$pkg\*" "${Destino}:florasense-cuarta-pkg/"
if ($LASTEXITCODE -ne 0) { Falla "Fallo la copia (scp)." }

Info "Instalando en la Pi (puede pedir la clave de sudo) ..."
$remoto = if ($ClaveSudo) { "cd ~/florasense-cuarta-pkg && SUDO_PASS='$ClaveSudo' bash instalar-puente.sh" } else { "cd ~/florasense-cuarta-pkg && bash instalar-puente.sh" }
& ssh -t -p $Puerto $Destino $remoto
if ($LASTEXITCODE -ne 0) { Falla "El instalador termino con error (el detalle esta arriba y en ~/florasense-cuarta/instalacion.log en la Pi)." }
& ssh -p $Puerto $Destino 'rm -rf ~/florasense-cuarta-pkg/cuarta.env'      # la clave ya esta (con permiso 600) en ~/florasense-cuarta
Info "Listo. Enchufe el concentrador (firmware ConcentradorUSB) a la Pi con cable de DATOS y mire:  ssh $Destino 'bash ~/florasense-cuarta-pkg/estado.sh'"
