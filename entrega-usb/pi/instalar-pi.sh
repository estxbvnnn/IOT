#!/usr/bin/env bash
# =====================================================================
# FloraSense · instalacion completa en la Raspberry Pi (solo Docker). UN SOLO COMANDO:
#
#     bash instalar-pi.sh
#
# Hace: revisa el equipo -> Docker (si falta) -> .env con claves aleatorias -> construye y arranca todo (PostgreSQL local,
#       dashboard, pasarela, uplink a AWS) -> crea el administrador -> conecta el concentrador USB si esta enchufado.
# Se puede repetir cuantas veces quiera: no borra datos ni cambia claves ya creadas.
# Funciona SIN internet una vez construido (guarda todo en local y manda a AWS cuando vuelve la red).
#
# Si algo falla NO se queda mudo: dice en que paso, por que y que hacer, muestra el estado y los logs del servicio afectado,
# y deja todo en  ~/florasense-instalacion.log  (para un informe completo:  bash diagnostico.sh).
# =====================================================================
set -Eeuo pipefail
cd "$(dirname "$0")"
. ./sudo-apoyo.sh 2>/dev/null || true   # sudo con clave (ver sudo-apoyo.sh)

LOG="$HOME/florasense-instalacion.log"
{ echo; echo "################ $(date '+%F %T') · instalar-pi.sh ################"; } >> "$LOG"
exec > >(tee -a "$LOG") 2>&1

PASO="inicio"; DC=""; D=""
say()  { PASO="$*"; printf '\n== %s\n' "$*"; }
ok()   { printf '  ✓ %s\n' "$*"; }
warn() { printf '  ! %s\n' "$*"; }

# ---- estado y logs de lo que no esta sano (se usa al fallar) ----
diagnostico_breve() {
  [ -n "$DC" ] || return 0
  echo "--- contenedores:"
  $DC ps -a 2>&1 | cut -c1-170 | head -20 || true
  local s
  for s in $($DC ps -a --format '{{.Service}}	{{.Status}}' 2>/dev/null | awk -F'\t' '($2 !~ /^Up/ || $2 ~ /unhealthy|starting/) && $2 !~ /Exited \(0\)/ {print $1}' | head -4 || true); do
    echo "--- ultimas lineas de «$s»:"
    $DC logs --tail 15 "$s" 2>&1 | cut -c1-220 || true
  done
}
pie_de_error() {
  printf '\nRegistro completo: %s\nInforme detallado (para mandarlo/mirarlo):  bash diagnostico.sh\nLo ya instalado se conserva: puede volver a ejecutar  bash instalar-pi.sh\n' "$LOG" >&2
}
# Error CONTROLADO: que paso, por que y que hacer.
fail() {
  printf '\n✗ ERROR en «%s»\n  %s\n' "$PASO" "$1" >&2
  [ -n "${2:-}" ] && printf '  Que hacer: %s\n' "$2" >&2
  diagnostico_breve >&2 || true
  pie_de_error
  exit 1
}
# Error INESPERADO (cualquier comando que falle sin que lo hayamos previsto): se dice cual y donde.
trap 'rc=$?; printf "\n✗ ERROR INESPERADO (codigo %s) en «%s», linea %s:\n  %s\n" "$rc" "$PASO" "$LINENO" "$BASH_COMMAND" >&2; diagnostico_breve >&2 || true; pie_de_error' ERR

# ---------------------------------------------------------------- 1) revision del equipo
say "1/7 Revisando el equipo"
for f in secrets/mqtt-rsa-private.pem secrets/mqtt-rsa-public.pem secrets/aws-public.pem entrega.env docker-compose.yml conectar-concentrador.sh; do
  [ -f "$f" ] || fail "falta el archivo $f en $(pwd)" "copie TODO el contenido de la carpeta pi/ del USB (no solo algunos archivos) y repita"
done
ok "archivos del paquete completos"

# Si el usuario no puede usar docker directamente (Docker sin instalar, o sin el grupo «docker»), se necesitara sudo: se comprueba YA.
if ! docker info >/dev/null 2>&1; then
  if sudo true 2>/dev/null; then ok "sudo disponible (se usara para Docker)"
  else fail "sudo pide clave y no se la pude dar (sin ella no se puede instalar ni usar Docker)" "desde el PC:  .\desplegar-pi.ps1 -Destino $USER@<ip> -ClaveSudo <clave>   ·   en la Pi:  sudo -v   (escriba la clave) y repita  bash instalar-pi.sh   ·   o  sudo bash instalar-pi.sh"
  fi
fi

ARQ="$(uname -m 2>/dev/null || echo desconocida)"
case "$ARQ" in
  x86_64|aarch64|arm64) ok "arquitectura $ARQ" ;;
  armv7l|armv6l) warn "Raspberry Pi OS de 32 bits ($ARQ): PostgreSQL y Node pueden no tener imagen para esta arquitectura. Recomendado: Raspberry Pi OS de 64 bits." ;;
  *) warn "arquitectura rara: $ARQ" ;;
esac
if [ -r /proc/meminfo ]; then
  MB="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
  if [ "$MB" -lt 900 ]; then warn "poca memoria RAM ($MB MB): la construccion puede fallar (probar: sudo dphys-swapfile swapoff && sudo sed -i 's/^CONF_SWAPSIZE=.*/CONF_SWAPSIZE=1024/' /etc/dphys-swapfile && sudo dphys-swapfile setup && sudo dphys-swapfile swapon)"; else ok "memoria $MB MB"; fi
fi
LIBRE="$(df -Pm . 2>/dev/null | awk 'NR==2 {print $4}')"
if [ -n "$LIBRE" ]; then
  [ "$LIBRE" -ge 3000 ] || fail "poco espacio en disco: quedan $LIBRE MB y hacen falta unos 3000 MB para construir" "libere espacio (sudo docker system prune -af; borrar descargas) y repita"
  ok "disco libre $LIBRE MB"
fi
if [ "$(date +%Y)" -lt 2026 ]; then warn "la hora de la Pi es incorrecta ($(date)): las conexiones seguras (Docker, AWS) pueden fallar. Corrija con:  sudo timedatectl set-ntp true"; else ok "hora $(date '+%F %T')"; fi

# claves: la privada de la Pi debe corresponder a la publica que llevan las placas
if command -v openssl >/dev/null 2>&1; then
  M1="$(openssl rsa -in secrets/mqtt-rsa-private.pem -noout -modulus 2>/dev/null || true)"
  M2="$(openssl rsa -pubin -in secrets/mqtt-rsa-public.pem -noout -modulus 2>/dev/null || true)"
  [ -n "$M1" ] || fail "secrets/mqtt-rsa-private.pem no es una clave RSA valida (archivo danado)" "vuelva a copiar la carpeta pi/ desde el USB"
  [ "$M1" = "$M2" ] || fail "la clave privada y la publica de secrets/ no son pareja" "copie de nuevo secrets/ desde el USB (las dos juntas); las placas llevan la publica de este USB"
  ok "par de claves RSA coherente"
else
  warn "no hay openssl: no se pudo comprobar el par de claves (se instala con: sudo apt-get install -y openssl)"
fi

# ---------------------------------------------------------------- 2) Docker
say "2/7 Docker"
if ! command -v docker >/dev/null 2>&1; then
  warn "Docker no esta instalado: instalandolo (necesita internet, ~2 min)"
  curl -fsSL https://get.docker.com | sh || fail "no se pudo instalar Docker (el motivo esta en las lineas de arriba)" "si dice «Unsupported distribution»: la Pi debe tener Raspberry Pi OS / Debian / Ubuntu (o instale Docker a mano: https://docs.docker.com/engine/install/). Si no, revise internet (ping -c 2 1.1.1.1) y repita"
  sudo usermod -aG docker "$USER" || true
fi
if docker info >/dev/null 2>&1; then D="docker"; else D="sudo docker"; fi
DC="$D compose"
$D info >/dev/null 2>&1 || fail "Docker no responde" "arranquelo con  sudo systemctl start docker  (o revise  sudo systemctl status docker)"
$DC version >/dev/null 2>&1 || fail "falta el plugin «docker compose»" "sudo apt-get update && sudo apt-get install -y docker-compose-plugin"
ok "Docker $($D version --format '{{.Server.Version}}' 2>/dev/null || echo ok) · $($DC version --short 2>/dev/null || echo compose)"

HAY_NET=0
CODIGO="$(curl -sS -m 8 -o /dev/null -w '%{http_code}' https://registry-1.docker.io/v2/ 2>/dev/null || true)"
case "$CODIGO" in 200|401) HAY_NET=1; ok "internet disponible" ;; *) warn "sin internet (o Docker Hub no responde)" ;; esac

# ---------------------------------------------------------------- 3) sistema anterior en esta misma Pi
say "3/7 Sistema anterior"
# El sistema viejo (~/invernadero-iot) usa los mismos puertos (3000, 1883, 3100): se deja un respaldo y se DETIENE (sin borrar datos ni volumenes).
VIEJO="$HOME/invernadero-iot"
if [ -f "$VIEJO/docker-compose.yml" ] && [ -n "$(cd "$VIEJO" && $DC ps -q 2>/dev/null || true)" ]; then
  warn "hay un sistema anterior en $VIEJO: respaldo y detenido (sus datos no se borran)"
  [ -d "$VIEJO.bak-antes-florasense" ] || cp -a "$VIEJO" "$VIEJO.bak-antes-florasense"
  (cd "$VIEJO" && $DC down) || fail "no se pudo detener el sistema anterior" "detengalo a mano:  cd $VIEJO && $DC down  y repita"
  ok "sistema anterior detenido (respaldo en $VIEJO.bak-antes-florasense)"
else
  ok "no hay sistema anterior en marcha"
fi
# puertos que necesita este sistema (si no es nuestro propio sistema ya corriendo)
if [ -z "$($DC ps -q 2>/dev/null || true)" ] && command -v ss >/dev/null 2>&1; then
  for P in 3000 1883 3100; do
    if ss -ltn 2>/dev/null | awk '{print $4}' | grep -qE "[:.]$P\$"; then
      QUIEN="$($D ps --format '{{.Names}} ({{.Ports}})' 2>/dev/null | grep -E ":$P->" | head -1 || true)"
      fail "el puerto $P ya esta ocupado${QUIEN:+ por el contenedor $QUIEN}" "detenga lo que lo usa (sudo docker ps; sudo docker stop <nombre>) y repita"
    fi
  done
  ok "puertos 3000, 1883 y 3100 libres"
fi

# ---------------------------------------------------------------- 4) .env (solo si no existe)
say "4/7 Configuracion (.env)"
gen() { openssl rand -base64 24 | tr -d '/+=\n'; }
if [ ! -f .env ]; then
  command -v openssl >/dev/null 2>&1 || fail "falta openssl para generar las claves" "sudo apt-get install -y openssl y repita"
  {
    echo "MQTT_USER=nodo"
    echo "MQTT_PASS=$(gen)"
    echo "MQTT_AES_KEY=$(openssl rand -hex 32)"
    echo "MQTT_CIFRADO=exigir-rsa"   # solo mensajes rsa1: (un mensaje sin cifrar o en Base64 se descarta: ver npm run simular-ataques)
    echo "POSTGRES_PASSWORD=$(gen)"
    echo "IOT_APP_PASSWORD=$(gen)"
    echo "APP_SECRET=$(openssl rand -base64 48 | tr -d '/+=\n')"
    echo "MFA_REQUIRED_ROLES="
    cat entrega.env
  } > .env
  chmod 600 .env
  ok ".env creado con claves aleatorias"
else
  ok ".env ya existe: se conserva (no se cambian claves)"
fi
valor() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- || true; }
for K in MQTT_USER MQTT_PASS POSTGRES_PASSWORD IOT_APP_PASSWORD APP_SECRET; do
  [ -n "$(valor $K)" ] || fail "en .env falta $K (o esta vacia)" "borre .env y repita (se genera de nuevo; si ya habia datos, la base conserva la clave anterior: use  $DC down -v  solo si no importan)"
done
[ "$(valor APP_SECRET | wc -c)" -ge 33 ] || fail "APP_SECRET de .env es demasiado corta" "borre .env y repita"
AWS_URL="$(valor AWS_UPLINK_URL)"
if [ -n "$AWS_URL" ]; then
  H="$(printf '%s' "$AWS_URL" | sed -E 's#^https?://([^/:]+).*#\1#')"
  if [ "$HAY_NET" = 1 ] && command -v getent >/dev/null 2>&1 && ! getent hosts "$H" >/dev/null 2>&1; then warn "no resuelve el nombre de AWS ($H): revise el DNS; el sistema local funcionara igual y reintentara"; fi
  ok "envio a AWS configurado (origen: $(valor UPLINK_ORIGEN))"
else
  warn "envio a AWS desactivado (AWS_UPLINK_URL vacio en .env)"
fi

# ---------------------------------------------------------------- 5) construir y arrancar
say "5/7 Construyendo y arrancando (la 1.a vez 5-15 min en una Pi y necesita internet)"
SALIDA_UP="$(mktemp)"
if ! $DC up -d --build 2>&1 | tee "$SALIDA_UP"; then
  if grep -qiE "port is already allocated|address already in use" "$SALIDA_UP"; then
    PUERTO="$(grep -oiE 'Bind for [^ ]+' "$SALIDA_UP" | head -1 || true)"
    fail "un puerto necesario ya esta ocupado (${PUERTO:-ver mensaje de arriba})" "averigue quien:  sudo docker ps  /  sudo ss -ltnp ; detengalo y repita"
  elif grep -qiE "no space left" "$SALIDA_UP"; then
    fail "se acabo el espacio en disco" "libere espacio (sudo docker system prune -af) y repita"
  elif grep -qiE "no such host|i/o timeout|dial tcp|TLS handshake|failed to resolve|connection refused|temporary failure in name resolution|EAI_AGAIN|network is unreachable|could not resolve" "$SALIDA_UP"; then
    fail "la construccion necesita internet y no pudo descargar (sin conexion o DNS)" "conecte la Pi a internet y repita (hotspot del PC:  bash arreglar-wifi.sh -e   -> red Wifuuv2, clave en entrega.env)"
  elif grep -qiE "exec format error|no matching manifest|platform" "$SALIDA_UP"; then
    fail "una imagen no es compatible con la arquitectura de esta Pi ($ARQ)" "use Raspberry Pi OS de 64 bits"
  elif grep -qiE "permission denied" "$SALIDA_UP"; then
    fail "Docker rechazo el permiso" "use  sudo bash instalar-pi.sh  o agregue el usuario al grupo:  sudo usermod -aG docker \$USER  (y vuelva a entrar)"
  else
    fail "la construccion o el arranque fallaron (ultimas lineas arriba)" "revise el mensaje; si es de red, repita; si persiste, mande el registro $LOG"
  fi
fi
rm -f "$SALIDA_UP"

say "6/7 Esperando a que todo este sano"
espera() { # espera <servicio> <segundos>
  local s="$1" n="$2" i cid est
  for i in $(seq 1 "$n"); do
    cid="$($DC ps -q "$s" 2>/dev/null || true)"
    est=""
    [ -n "$cid" ] && est="$($D inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || true)"
    case "$est" in healthy|running) ok "$s: $est"; return 0 ;; esac
    if [ $((i % 10)) -eq 0 ]; then printf '  … %s: %s (%ss)\n' "$s" "${est:-sin contenedor}" "$((i*3))"; fi
    sleep 3
  done
  return 1
}
for S in postgres gateway dashboard; do
  espera "$S" 100 || fail "«$S» no quedo sano en 5 min" "mire el log de abajo; si dice algo de la base de datos o de una clave, mande el registro $LOG"
done
# el dashboard responde de verdad
puerto_web() { $DC port dashboard 3000 2>/dev/null | head -1 | sed 's/.*://' || true; }
PUERTO_WEB="$(puerto_web)"
case "$PUERTO_WEB" in
  ""|*[!0-9]*|0)
    # Pasa si antes un puerto estaba ocupado: el contenedor quedo creado pero SIN el puerto publicado. Se recrea una vez.
    warn "el dashboard quedo sin puerto publicado: recreandolo"
    $DC up -d --force-recreate dashboard >/dev/null 2>&1 || true
    espera dashboard 60 || true
    PUERTO_WEB="$(puerto_web)"
    case "$PUERTO_WEB" in ""|*[!0-9]*|0) fail "el dashboard no publica su puerto (3000)" "mire si otro programa usa el puerto 3000:  sudo ss -ltnp | grep 3000  ; libere el puerto y repita" ;; esac ;;
esac
CODIGO_WEB="000"
for i in $(seq 1 20); do CODIGO_WEB="$(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://localhost:$PUERTO_WEB/login" 2>/dev/null)" || true; [ "$CODIGO_WEB" = 200 ] && break; sleep 3; done
[ "$CODIGO_WEB" = 200 ] && ok "dashboard responde en el puerto $PUERTO_WEB (HTTP 200)" || fail "el dashboard no responde en localhost:$PUERTO_WEB (HTTP ${CODIGO_WEB:-000})" "$DC logs --tail 50 dashboard"

# ---------------------------------------------------------------- administrador
say "7/7 Administrador y concentrador"
CRED="$HOME/florasense-credenciales.txt"
if [ ! -f "$CRED" ]; then
  SALIDA="$($DC --profile tools run --rm --entrypoint node eliminar --import tsx scripts/db-superadmin.ts --reset 2>&1 || true)"
  PASS="$(printf '%s\n' "$SALIDA" | sed -n 's/.*contraseña: *//p' | head -1)"
  [ -n "$PASS" ] || { printf '%s\n' "$SALIDA" | tail -15; fail "no se pudo crear el administrador (salida arriba)" "repita; si falla igual, mande el registro $LOG"; }
  { echo "FloraSense - administrador"; echo "correo:     superadmin@invernadero.local"; echo "contraseña: $PASS"; } > "$CRED"
  chmod 600 "$CRED"
  ok "administrador creado"
else
  ok "administrador ya creado ($CRED)"
fi

# concentrador USB: por defecto va en el PC (la Pi no le da energia estable); con CONCENTRADOR_EN_PC=0 se conecta aqui
if [ "$(valor CONCENTRADOR_EN_PC)" = "0" ]; then
  bash ./conectar-concentrador.sh || warn "el concentrador no quedo conectado (ver arriba); puede conectarlo despues con  bash conectar-concentrador.sh"
else
  ok "concentrador: va en el PC (no se conecta a esta Pi); el PC manda los datos a http://$( (hostname -I 2>/dev/null || true) | awk '{print $1}'):3100"
fi

# AWS: se mira el estado del envio
sleep 6
ESTADO_AWS="$($DC logs --tail 40 uplink 2>&1 | grep -E "uplink|AWS|HTTP|error|Error|inactivo" | tail -3 | cut -c1-200 || true)"
[ -n "$ESTADO_AWS" ] && printf '  AWS (uplink):\n%s\n' "$(printf '%s\n' "$ESTADO_AWS" | sed 's/^/    /')"

IP="$( (hostname -I 2>/dev/null || true) | awk '{print $1}' || true)"
say "LISTO"
cat <<EOF
  Dashboard:   http://${IP:-<ip-de-la-pi>}:${PUERTO_WEB:-3000}
  $(sed -n '2p' "$CRED")
  $(sed -n '3p' "$CRED")        (guardados en $CRED)
  Estado:      $DC ps
  Ver que pasa:     bash eventos.sh          (conexiones, desconexiones, ordenes, AWS…; -p = solo problemas)
  Si algo no anda:  bash diagnostico.sh     (informe en ~/florasense-diagnostico.txt)
  Concentrador: en el PC Windows (carpeta pc\ del USB: iniciar-concentrador-pc.bat); manda los datos a esta Pi por la red (puerto 3100)
EOF
