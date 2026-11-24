<#
  Instala la Pi DESDE ESTE PC (Windows) usando lo que hay en el USB: copia pi/ por SSH y ejecuta instalar-pi.sh en la Pi.

    .\desplegar-pi.ps1 -Destino usuario@IP-de-la-Pi
    .\desplegar-pi.ps1 -Destino iot@iot.local
    .\desplegar-pi.ps1 -Destino iot@192.168.1.50 -SoloVerificar      # no instala: solo muestra el estado
    .\desplegar-pi.ps1 -Destino iot@IP -Limpiar -ClaveSudo clave      # apaga y ELIMINA FloraSense de la Pi (con su base de datos) y lo instala de cero; no toca otros contenedores

  La clave de la Pi se pide UNA sola vez (se instala una llave SSH para no volver a pedirla). Despues todo corre sin preguntas.
  Requisitos: Windows 10/11 con OpenSSH y tar (vienen incluidos), la Pi encendida, con internet y en la misma red que este PC.
  Si algo falla dice en que paso, por que y que hacer; todo queda ademas en %TEMP%\florasense-desplegar.log
  (Texto sin tildes a proposito: Windows PowerShell 5.1 lee mal los .ps1 sin BOM.)
#>
param(
  [Parameter(Mandatory = $true)][string]$Destino,
  [int]$Puerto = 22,
  [string]$ClaveSudo = '',      # clave de sudo de la Pi (si pide clave); si no la da, se pregunta
  [switch]$SoloVerificar,
  [switch]$Limpiar              # antes de instalar: apaga y elimina el FloraSense que haya en la Pi (borra su base de datos)
)
$ErrorActionPreference = 'Stop'
# La Pi responde en UTF-8 (tildes, marcas de visto bueno): sin esto Windows PowerShell 5.1 las muestra como garabatos.
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$log =Join-Path $env:TEMP 'florasense-desplegar.log'
"=== desplegar-pi $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') destino=$Destino puerto=$Puerto" | Set-Content $log -Encoding utf8
function Log([string]$m) { "$(Get-Date -Format 'HH:mm:ss') $m" | Add-Content $log -Encoding utf8 }
function Paso([int]$n, [string]$t) { $script:paso = "$n/4 $t"; Write-Host "== $n/4 $t" -ForegroundColor Cyan; Log "PASO $n/4 $t" }
function Aviso([string]$m) { Write-Host "  ! $m" -ForegroundColor Yellow; Log "AVISO $m" }

# Ejecuta un comando nativo (ssh, scp, tar). Sus avisos por stderr (p. ej. "Permanently added...") NO cortan el script:
# solo cuenta el codigo de salida, que queda en $script:rc, y el texto en $script:salida. -Mudo = no mostrarlo.
function Nativo([scriptblock]$Cmd, [switch]$Mudo) {
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $script:salida = ''; $lineas = New-Object System.Collections.Generic.List[string]
  try {
    & $Cmd 2>&1 | ForEach-Object { $t = "$_"; $lineas.Add($t); Log $t; if (-not $Mudo) { Write-Host $t } }
    $script:rc = $LASTEXITCODE
  } finally { $ErrorActionPreference = $old }
  $script:salida = ($lineas -join "`n")
}

function Fallar([string]$que, [string]$hacer) {
  Write-Host ""
  Write-Host "ERROR en el paso $script:paso" -ForegroundColor Red
  Write-Host "  $que" -ForegroundColor Red
  Write-Host "  Que hacer: $hacer" -ForegroundColor Yellow
  Write-Host "  Registro completo: $log" -ForegroundColor DarkGray
  Log "ERROR $que | $hacer"
  exit 1
}

try {
  $script:paso = '0/4 Revisando este PC'
  foreach ($c in 'ssh', 'scp', 'tar') {
    if (-not (Get-Command $c -ErrorAction SilentlyContinue)) {
      Fallar "Falta el comando '$c' en este PC." "Instale 'Cliente OpenSSH' (Configuracion > Aplicaciones > Caracteristicas opcionales); tar viene con Windows 10/11."
    }
  }
  $raiz = $PSScriptRoot
  $pi = Join-Path $raiz 'pi'
  if (-not (Test-Path (Join-Path $pi 'instalar-pi.sh'))) { Fallar "No encuentro $pi\instalar-pi.sh." "Ejecute este script desde la carpeta ENTREGA-USB completa (con la subcarpeta pi)." }
  $hostPi = ($Destino -split '@')[-1]
  $opc = @('-o', 'ConnectTimeout=15', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'LogLevel=ERROR')
  $sshP = @('-p', "$Puerto"); $scpP = @('-P', "$Puerto")

  Paso 1 "Comprobando que la Pi responde (${hostPi}:$Puerto)..."
  $r = Test-NetConnection $hostPi -Port $Puerto -WarningAction SilentlyContinue
  if (-not $r.TcpTestSucceeded) {
    Fallar "La Pi no responde en ${hostPi}:$Puerto." "Revise que este encendida y en la misma red que este PC, la IP (en la Pi: hostname -I; o pruebe iot.local) y que SSH este activo (sudo systemctl enable --now ssh)."
  }

  Paso 2 "Llave SSH (la clave de la Pi se pide solo si aun no esta instalada)..."
  $llave = Join-Path $HOME '.ssh\id_ed25519'
  if (-not (Test-Path $llave)) {
    New-Item -ItemType Directory -Force (Split-Path $llave) | Out-Null
    Nativo { ssh-keygen -t ed25519 -N '""' -f $llave -q } -Mudo
    if ($script:rc -ne 0 -or -not (Test-Path $llave)) { Fallar "No se pudo crear la llave SSH de este PC." "Ejecute a mano: ssh-keygen -t ed25519   (Enter a todo) y repita." }
  }
  Nativo { ssh @opc @sshP -o BatchMode=yes $Destino 'true' } -Mudo
  if ($script:rc -ne 0) {
    if ($script:salida -match 'REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed') {
      Fallar "La huella SSH de la Pi cambio (se reinstalo o es otra Pi con la misma IP)." "Ejecute:  ssh-keygen -R $hostPi   y repita este script."
    }
    Write-Host "  Escriba la clave de la Pi cuando la pida (solo esta vez)." -ForegroundColor Yellow
    # La llave se pasa como ARGUMENTO limpio (sin BOM, sin CR, sin el comentario con el correo): al pasarla por tuberia, Windows PowerShell 5.1
    # le agrega un BOM y un CR y la Pi la rechaza.
    $quitar = '[' + [char]0xFEFF + '\r\n]'
    $pub = ((Get-Content "$llave.pub" -Raw) -replace $quitar, '').Trim()
    if ($pub -notmatch '^(ssh-\S+)\s+(\S+)') { Fallar "El archivo $llave.pub no parece una llave publica SSH." "Borre $llave y $llave.pub y repita (se crea una nueva)." }
    $clave = "$($Matches[1]) $($Matches[2]) florasense-pc"
    $remoto = "umask 077; mkdir -p ~/.ssh; touch ~/.ssh/authorized_keys; grep -qxF '$clave' ~/.ssh/authorized_keys || echo '$clave' >> ~/.ssh/authorized_keys; chmod 700 ~/.ssh; chmod 600 ~/.ssh/authorized_keys"
    Nativo { ssh @opc @sshP $Destino $remoto }
    if ($script:rc -ne 0) {
      if ($script:salida -match 'REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed') { Fallar "La huella SSH de la Pi cambio." "Ejecute:  ssh-keygen -R $hostPi   y repita." }
      Fallar "No se pudo instalar la llave SSH en la Pi (clave incorrecta o usuario sin permiso)." "Revise usuario y clave (el usuario de la Pi suele ser iot) y repita; prueba directa:  ssh $Destino"
    }
    Nativo { ssh @opc @sshP -o BatchMode=yes $Destino 'true' } -Mudo
    if ($script:rc -ne 0) { Fallar "La llave se copio pero la Pi sigue pidiendo clave." "En la Pi revise permisos:  chmod 700 ~/.ssh ; chmod 600 ~/.ssh/authorized_keys ; y que su home no sea escribible por otros." }
  }
  Write-Host "  ok: acceso por llave" -ForegroundColor Green
  $ssh = @('-o', 'BatchMode=yes') + $opc

  # sudo: si Docker ya se puede usar directo, o sudo no pide clave, no hace falta nada. Si pide clave, se le entrega al instalador SOLO
  # durante esta ejecucion (variable de entorno remota; no se guarda ni se toca /etc/sudoers).
  Nativo { ssh @ssh @sshP $Destino 'docker info >/dev/null 2>&1 || sudo -n true 2>/dev/null' } -Mudo
  $prefijo = ''
  if ($script:rc -ne 0) {
    if (-not $ClaveSudo -and [Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
      try { $sec = Read-Host 'La Pi pide clave para sudo. Escribala (queda oculta)' -AsSecureString
            $ClaveSudo = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)) } catch { $ClaveSudo = '' }
    }
    if ($ClaveSudo) {
      if ($ClaveSudo.Contains('"')) { Fallar "La clave de sudo contiene comillas dobles y no se puede pasar por SSH." "Use otra clave temporal, o ejecute el instalador directamente en la Pi." }
      $prefijo = "export SUDO_PASS='" + ($ClaveSudo.Replace("'", "'\''")) + "'; "
      Nativo { ssh @ssh @sshP $Destino ($prefijo + "sudo -S -p '' true <<<`$SUDO_PASS") } -Mudo
      if ($script:rc -ne 0) { Fallar "La clave de sudo no es correcta, o el usuario no tiene permiso de sudo." "Compruebe en la Pi:  sudo -v   y repita con  -ClaveSudo <clave>." }
      Write-Host "  ok: sudo con clave" -ForegroundColor Green
    } else { Aviso "sudo pide clave y no se dio: el instalador lo dira si la necesita (use -ClaveSudo <clave>)" }
  }

  if ($SoloVerificar) {
    $script:paso = 'Verificando el estado de la Pi'
    Nativo { ssh @ssh @sshP $Destino ($prefijo + 'cd ~/florasense && . ./sudo-apoyo.sh; (docker compose ps || sudo docker compose ps)') }
    if ($script:rc -ne 0) { Fallar "No pude leer el estado (aun no instalada o Docker detenido)." "Ejecute este script sin -SoloVerificar para instalar." }
    return
  }

  Paso 3 "Copiando pi/ a la Pi (~/florasense)..."
  $tar = Join-Path $env:TEMP 'florasense-pi.tar'
  Nativo { tar -cf $tar -C $pi . } -Mudo
  if ($script:rc -ne 0) { Fallar "No se pudo empaquetar la carpeta pi ($($script:salida))." "Revise espacio libre en C: y que el USB este bien conectado." }
  Nativo { scp -o BatchMode=yes @opc @scpP $tar "${Destino}:/tmp/florasense-pi.tar" } -Mudo
  if ($script:rc -ne 0) { Fallar "No se pudo copiar el paquete a la Pi (scp): $($script:salida)" "Revise la red y que la Pi tenga espacio en /tmp (df -h /tmp)." }
  Nativo { ssh @ssh @sshP $Destino 'mkdir -p ~/florasense && tar -xf /tmp/florasense-pi.tar -C ~/florasense && rm -f /tmp/florasense-pi.tar && chmod +x ~/florasense/*.sh && test -f ~/florasense/instalar-pi.sh' } -Mudo
  if ($script:rc -ne 0) { Fallar "No se pudo descomprimir el paquete en la Pi: $($script:salida)" "En la Pi revise espacio (df -h ~) y que ~/florasense sea escribible." }
  Remove-Item $tar -Force -ErrorAction SilentlyContinue
  Write-Host "  ok: paquete en ~/florasense" -ForegroundColor Green

  if ($Limpiar) {
    Write-Host "  Limpiando la Pi: se apagan y eliminan los servicios FloraSense y su base de datos (otros contenedores no se tocan)..." -ForegroundColor Yellow
    Nativo { ssh @ssh @sshP $Destino ($prefijo + 'cd ~/florasense && bash limpiar-pi.sh --si') }
    if ($script:rc -ne 0) { Fallar "La limpieza de la Pi termino con error (detalle arriba)." "Repita, o en la Pi:  cd ~/florasense && bash limpiar-pi.sh" }
  }

  Paso 4 "Instalando en la Pi (5-15 min la primera vez; necesita internet en la Pi)..."
  Nativo { ssh @ssh @sshP $Destino ($prefijo + 'cd ~/florasense && bash instalar-pi.sh') }
  if ($script:rc -ne 0) {
    Fallar "La instalacion en la Pi termino con error (el detalle esta justo arriba)." "Corrija lo que indica y vuelva a ejecutar este script: retoma sin borrar nada. Informe: ssh $Destino 'cd ~/florasense && bash diagnostico.sh'"
  }
  Write-Host ""
  Write-Host "Listo. Estado:  .\desplegar-pi.ps1 -Destino $Destino -SoloVerificar" -ForegroundColor Green
  Write-Host "Eventos en vivo (nodos, ordenes, AWS):  ssh $Destino 'cd ~/florasense && bash eventos.sh'" -ForegroundColor Green
  Log "FIN OK"
}
catch {
  Fallar "Error inesperado: $($_.Exception.Message)" "Mande el archivo de registro; normalmente basta repetir el script."
}
