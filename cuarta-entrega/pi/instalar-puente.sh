#!/usr/bin/env bash
# =====================================================================
# CUARTA ENTREGA - instala en la Raspberry Pi el puente USB -> nube (respaldo: concentrador por USB a la Pi, la Pi sube a AWS).
#
#     bash instalar-puente.sh                 (junto a puente-nube.py y cuarta.env; lo deja como servicio que arranca solo)
#     bash instalar-puente.sh --desinstalar
#
# No usa Docker ni instala paquetes: solo Python 3 (ya viene con Raspberry Pi OS). Se puede repetir: actualiza el programa y la configuracion.
# Si algo falla dice en que paso, por que y que hacer; todo queda en ~/florasense-cuarta/instalacion.log
# =====================================================================
set -Eeuo pipefail
cd "$(dirname "$0")"
. ./sudo-apoyo.sh 2>/dev/null || true          # sudo con clave si se dio SUDO_PASS (ver sudo-apoyo.sh)

DEST="$HOME/florasense-cuarta"
SERVICIO="florasense-cuarta"
mkdir -p "$DEST"
LOG="$DEST/instalacion.log"
{ echo; echo "################ $(date '+%F %T') · instalar-puente.sh $* ################"; } >> "$LOG"
exec > >(tee -a "$LOG") 2>&1

PASO="inicio"
say()  { PASO="$*"; printf '\n== %s\n' "$*"; }
ok()   { printf '  OK  %s\n' "$*"; }
warn() { printf '  !   %s\n' "$*"; }
trap 'printf "\nERROR en el paso «%s» (linea %s). Registro: %s\nLo ya instalado se conserva; se puede volver a ejecutar.\n" "$PASO" "$LINENO" "$LOG"' ERR

if [ "${1:-}" = "--desinstalar" ]; then
  say "Desinstalando"
  sudo systemctl disable --now "$SERVICIO" 2>/dev/null || true
  sudo rm -f "/etc/systemd/system/$SERVICIO.service"
  sudo systemctl daemon-reload
  ok "servicio quitado (los archivos de $DEST se conservan)"
  exit 0
fi

say "1/6 Revisando la Pi"
command -v python3 >/dev/null 2>&1 || { echo "  Falta python3: sudo apt-get install -y python3"; exit 1; }
ok "python3 $(python3 --version 2>&1 | cut -d' ' -f2)"
python3 -c 'import termios, ssl, urllib.request' || { echo "  A este Python le faltan modulos estandar (termios/ssl)."; exit 1; }
ok "modulos estandar presentes"
sudo -n true 2>/dev/null || sudo true || { echo "  sudo no funciona: ejecute con la clave del usuario (en PowerShell: -ClaveSudo)."; exit 1; }
ok "sudo disponible"

say "2/6 Archivos"
[ -f puente-nube.py ] || { echo "  Falta puente-nube.py junto a este script."; exit 1; }
[ -f cuarta.env ] || { echo "  Falta cuarta.env (PUENTE_URL y PUENTE_API_KEY); lo crea desplegar-pi-cuarta.ps1 desde .nube.env."; exit 1; }
install -m 755 puente-nube.py "$DEST/puente-nube.py"
install -m 600 cuarta.env "$DEST/cuarta.env"
ok "instalado en $DEST (cuarta.env con permiso 600)"

say "3/6 Conexion con la nube"
URL="$(grep -E '^(PUENTE_URL|URL_BASE)=' "$DEST/cuarta.env" | head -1 | cut -d= -f2-)"
[ -n "$URL" ] || { echo "  cuarta.env no trae PUENTE_URL."; exit 1; }
HTTP="$(python3 - "$URL" <<'PY'
import sys, urllib.request
try:
    print(urllib.request.urlopen(sys.argv[1].rstrip('/') + '/api/nodos', timeout=15).status)
except Exception as e:
    print('ERR ' + type(e).__name__ + ': ' + str(e)[:80])
PY
)"
if [ "$HTTP" = "200" ]; then ok "la nube responde (GET /api/nodos = 200)"
else warn "la nube NO responde bien ($HTTP). ¿Pi sin internet? ¿laboratorio de AWS apagado? El servicio igual se instala y reintenta."; fi

say "4/6 Permisos del puerto USB"
for g in dialout plugdev; do
  if getent group "$g" >/dev/null && ! id -nG "$(id -un)" | tr ' ' '\n' | grep -qx "$g"; then sudo usermod -aG "$g" "$(id -un)"; warn "usuario agregado al grupo $g (el servicio ya lo usa; para probar a mano en esta sesion: cierre y abra la sesion)"; fi
done
GRUPOS=""
for g in dialout plugdev; do getent group "$g" >/dev/null && GRUPOS="$GRUPOS $g"; done
ok "grupos del servicio:${GRUPOS:- (ninguno)}"
if systemctl is-active --quiet ModemManager 2>/dev/null; then warn "ModemManager esta activo y puede agarrar el puerto USB; si el puente no abre el puerto:  sudo systemctl disable --now ModemManager"; fi
if command -v docker >/dev/null 2>&1 && (docker ps --format '{{.Names}}' 2>/dev/null || sudo docker ps --format '{{.Names}}' 2>/dev/null) | grep -qi 'puente\|bridge'; then
  warn "hay un contenedor del puente ANTERIOR (Docker) que puede estar usando el USB. Para liberarlo:  cd ~/florasense && docker compose stop bridge   (o el servicio que lo tenga)"
fi

say "5/6 Servicio systemd"
sudo tee "/etc/systemd/system/$SERVICIO.service" >/dev/null <<EOF
[Unit]
Description=FloraSense cuarta entrega: puente USB (concentrador) a la nube
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$(id -un)
SupplementaryGroups=$GRUPOS
WorkingDirectory=$DEST
ExecStart=/usr/bin/python3 -u $DEST/puente-nube.py --env $DEST/cuarta.env
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable "$SERVICIO" >/dev/null 2>&1
sudo systemctl restart "$SERVICIO"
sleep 3
systemctl is-active --quiet "$SERVICIO" && ok "servicio activo (arranca solo con la Pi)" || { echo "  El servicio no quedo activo:"; sudo journalctl -u "$SERVICIO" -n 15 --no-pager | cut -c1-200; exit 1; }

say "6/6 Estado"
sudo journalctl -u "$SERVICIO" -n 8 --no-pager | cut -c1-200
cat <<FIN

== LISTO ==
  Ver en vivo lo que pasa :  journalctl -u $SERVICIO -f          (o:  bash estado.sh)
  Esperado con el concentrador enchufado:  PUERTO_ABIERTO /dev/ttyUSB0, CONCENTRADOR_VIVO y, al llegar nodos, RELAY_SUBIDO ... HTTP 200
  Sin concentrador:                        PUERTO_PERDIDO (reintenta solo cada pocos segundos; enchufarlo y listo)
  Pagina del dashboard    :  ${URL%/}/
  Reiniciar / parar       :  sudo systemctl restart $SERVICIO   /   sudo systemctl stop $SERVICIO
FIN
