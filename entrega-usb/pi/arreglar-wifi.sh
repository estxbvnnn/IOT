#!/usr/bin/env bash
# arreglar-wifi.sh - diagnostica y repara el WiFi de la Raspberry Pi (Raspberry Pi OS / Debian / Ubuntu).
#
# Uso (en la Pi):
#   bash arreglar-wifi.sh                          # repara y reconecta a la red ya guardada
#   bash arreglar-wifi.sh -s "NombreRed" -p "clave" # ademas conecta (o reconecta) a esa red
#   bash arreglar-wifi.sh -e                       # conecta a la red WIFI_SSID / WIFI_PASS de entrega.env (el hotspot del PC)
#   bash arreglar-wifi.sh -c CL                    # pais del WiFi (por defecto CL = Chile)
#   WIFI_SSID=... WIFI_PASS=... bash arreglar-wifi.sh   # igual que -s / -p (la clave no queda en el historial)
#   SUDO_PASS=iot bash arreglar-wifi.sh            # si sudo pide clave
#
# Que revisa y arregla, en orden:
#   1 permisos (sudo)   2 que exista la tarjeta WiFi   3 bloqueo por software (rfkill)
#   4 pais del WiFi (sin pais, la Pi apaga el WiFi o no ve redes)   5 ahorro de energia (corta la conexion)
#   6 servicio de red (NetworkManager o wpa_supplicant/dhcpcd)   7 conectar a la red   8 IP, router, internet y DNS
# Registro: ~/florasense-wifi.log   Codigos de salida: 0 todo bien, 1 sin internet, 2 problema de la tarjeta, 3 no se pudo conectar.
# No toca nada fuera del WiFi y hace copia (.bak) de lo que modifica.

SSID="${WIFI_SSID:-}"; CLAVE="${WIFI_PASS:-}"; PAIS="CL"
USAR_ENV=0
while getopts "s:p:c:eh" o; do
  case "$o" in s) SSID="$OPTARG";; p) CLAVE="$OPTARG";; c) PAIS="$OPTARG";; e) USAR_ENV=1;; *) sed -n '2,13p' "$0"; exit 0;; esac
done

AQUI="$(cd "$(dirname "$0")" 2>/dev/null && pwd)"
if [ "$USAR_ENV" = 1 ]; then   # -e: red y clave de entrega.env (junto a este script)
  for A in "$AQUI/entrega.env" "$AQUI/.env"; do
    [ -f "$A" ] || continue
    [ -n "$SSID" ]  || SSID="$(grep -E "^WIFI_SSID=" "$A" | tail -1 | cut -d= -f2-)"
    [ -n "$CLAVE" ] || CLAVE="$(grep -E "^WIFI_PASS=" "$A" | tail -1 | cut -d= -f2-)"
  done
fi
LOG="$HOME/florasense-wifi.log"
: > "$LOG" 2>/dev/null || LOG=/tmp/florasense-wifi.log
G=$'\033[32m'; R=$'\033[31m'; Y=$'\033[33m'; N=$'\033[0m'
say()  { printf '\n== %s\n' "$*" | tee -a "$LOG"; }
ok()   { printf '  %s[OK]%s %s\n' "$G" "$N" "$*" | tee -a "$LOG"; }
warn() { printf '  %s[AVISO]%s %s\n' "$Y" "$N" "$*" | tee -a "$LOG"; }
info() { printf '       %s\n' "$*" | tee -a "$LOG"; }
fail() { printf '\n  %s[ERROR]%s %s\n' "$R" "$N" "$1" | tee -a "$LOG"; [ -n "${3:-}" ] && printf '         Que hacer: %s\n' "$3" | tee -a "$LOG"
         printf '         (registro completo: %s)\n' "$LOG"; exit "${2:-1}"; }
log()  { printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*" >> "$LOG"; }
# ejecuta y deja la salida en el registro; devuelve el codigo del comando
run()  { log "\$ $*"; "$@" >> "$LOG" 2>&1; local c=$?; log "-> codigo $c"; return $c; }

echo "FloraSense - reparacion de WiFi  ($(date '+%d-%m-%Y %H:%M'))" | tee -a "$LOG"

# ------------------------------------------------------------------ 1 permisos
say "1/8 Permisos"
# shellcheck disable=SC1091
[ -f "$AQUI/sudo-apoyo.sh" ] && . "$AQUI/sudo-apoyo.sh" 2>/dev/null || true
if [ "$(id -u)" -eq 0 ]; then SUDO=""; ok "ejecutando como root"
elif sudo -n true 2>/dev/null || { [ -n "${SUDO_PASS:-}" ] && printf '%s\n' "$SUDO_PASS" | sudo -S -p '' true 2>/dev/null; }; then
  SUDO="sudo"; ok "sudo disponible"
  # si hace falta clave, la entrega solo para esta ejecucion
  if ! sudo -n true 2>/dev/null; then sudo() { printf '%s\n' "$SUDO_PASS" | command sudo -S -p '' "$@"; }; fi
else
  fail "sudo pide clave y no la tengo" 1 "ejecute:  SUDO_PASS=<clave de la Pi> bash arreglar-wifi.sh"
fi
S() { if [ -n "$SUDO" ]; then sudo "$@"; else "$@"; fi; }

# ------------------------------------------------------------------ 2 tarjeta WiFi
say "2/8 Tarjeta WiFi"
IFACE="$(ls /sys/class/net 2>/dev/null | grep -E '^wl' | head -1)"
if [ -z "$IFACE" ]; then
  log "$(lsmod 2>/dev/null | grep -iE 'brcm|cfg80211|rtl|mt76' | tr '\n' ' ')"
  dmesg 2>/dev/null | grep -iE 'brcm|firmware|wlan|cfg80211' | tail -15 >> "$LOG"
  warn "no aparece ninguna interfaz WiFi (wlan0)"
  # intento de cargar el modulo de la Pi 3/4/5/Zero W
  S modprobe brcmfmac >> "$LOG" 2>&1; sleep 3
  IFACE="$(ls /sys/class/net 2>/dev/null | grep -E '^wl' | head -1)"
  [ -n "$IFACE" ] || fail "la Pi no tiene o no detecta tarjeta WiFi" 2 "use cable de red, o un adaptador WiFi USB; revise si el SO es Raspberry Pi OS (sudo apt install -y firmware-brcm80211 raspberrypi-sys-mods) y reinicie"
fi
ok "interfaz WiFi: $IFACE  (MAC $(cat /sys/class/net/$IFACE/address 2>/dev/null))"

# ------------------------------------------------------------------ 3 rfkill
say "3/8 Bloqueo por software (rfkill)"
if command -v rfkill >/dev/null 2>&1; then
  rfkill list >> "$LOG" 2>&1
  if rfkill list wifi 2>/dev/null | grep -qi 'blocked: yes'; then
    warn "el WiFi estaba BLOQUEADO (causa muy comun: falta el pais del WiFi)"
    S rfkill unblock wifi >> "$LOG" 2>&1 && ok "desbloqueado" || warn "no pude desbloquearlo"
  else ok "no esta bloqueado"; fi
else warn "rfkill no esta instalado (se omite)"; fi

# ------------------------------------------------------------------ 4 pais
say "4/8 Pais del WiFi ($PAIS)"
PAIS_ACTUAL="$(iw reg get 2>/dev/null | awk '/^country/{print $2; exit}' | tr -d ':')"
info "pais actual: ${PAIS_ACTUAL:-desconocido}"
if [ "$PAIS_ACTUAL" != "$PAIS" ]; then
  if command -v raspi-config >/dev/null 2>&1; then run S raspi-config nonint do_wifi_country "$PAIS"; fi
  run S iw reg set "$PAIS"
  WPA=/etc/wpa_supplicant/wpa_supplicant.conf
  if [ -f "$WPA" ]; then
    S cp -n "$WPA" "$WPA.bak" 2>/dev/null
    if grep -q '^country=' "$WPA"; then S sed -i "s/^country=.*/country=$PAIS/" "$WPA"
    else S sed -i "1i country=$PAIS" "$WPA"; fi
  fi
  S rfkill unblock wifi >> "$LOG" 2>&1
  ok "pais fijado en $PAIS"
else ok "el pais ya es $PAIS"; fi

# ------------------------------------------------------------------ 5 ahorro de energia
say "5/8 Ahorro de energia del WiFi (corta la conexion y la hace lenta)"
S ip link set "$IFACE" up >> "$LOG" 2>&1
if command -v iw >/dev/null 2>&1; then
  run S iw dev "$IFACE" set power_save off && ok "ahorro de energia apagado ahora" || warn "no pude apagarlo (algunas tarjetas no lo permiten)"
fi
if systemctl is-active --quiet NetworkManager 2>/dev/null; then
  S mkdir -p /etc/NetworkManager/conf.d
  printf '[connection]\nwifi.powersave = 2\n' | S tee /etc/NetworkManager/conf.d/99-florasense-wifi-sin-ahorro.conf >/dev/null
  ok "queda apagado tambien tras reiniciar (NetworkManager)"
else
  # sin NetworkManager: servicio simple que lo apaga al arrancar
  if [ ! -f /etc/systemd/system/florasense-wifi-powersave.service ] && command -v iw >/dev/null 2>&1; then
    printf '[Unit]\nDescription=WiFi sin ahorro de energia\nAfter=network.target\n[Service]\nType=oneshot\nExecStart=/usr/sbin/iw dev %s set power_save off\n[Install]\nWantedBy=multi-user.target\n' "$IFACE" | S tee /etc/systemd/system/florasense-wifi-powersave.service >/dev/null
    S systemctl daemon-reload >> "$LOG" 2>&1; S systemctl enable florasense-wifi-powersave.service >> "$LOG" 2>&1 && ok "queda apagado tambien tras reiniciar"
  fi
fi

# ------------------------------------------------------------------ 6 servicio de red
say "6/8 Servicio de red"
if systemctl is-active --quiet NetworkManager 2>/dev/null; then GESTOR=nm
elif systemctl list-unit-files 2>/dev/null | grep -q '^wpa_supplicant'; then GESTOR=wpa
else GESTOR=otro; fi
case "$GESTOR" in
  nm)  ok "gestor: NetworkManager"; run S nmcli radio wifi on; run S nmcli device set "$IFACE" managed yes
       run S systemctl restart NetworkManager; sleep 4;;
  wpa) ok "gestor: wpa_supplicant + dhcpcd/systemd-networkd"
       run S systemctl restart wpa_supplicant; sleep 2
       systemctl list-unit-files 2>/dev/null | grep -q '^dhcpcd' && run S systemctl restart dhcpcd
       sleep 3;;
  *)   warn "no reconozco el gestor de red; solo se reinicio la interfaz"; run S ip link set "$IFACE" down; run S ip link set "$IFACE" up;;
esac
# nombre .local (iot.local) para entrar por SSH sin saber la IP
if systemctl list-unit-files 2>/dev/null | grep -q '^avahi-daemon'; then run S systemctl enable --now avahi-daemon && ok "avahi activo (la Pi se llama $(hostname).local)"; fi

# ------------------------------------------------------------------ 7 conectar
say "7/8 Conexion a la red"
ssid_actual() { iwgetid -r 2>/dev/null; }
if [ "$GESTOR" = nm ]; then
  run S nmcli device wifi rescan; sleep 4
  nmcli -t -f SSID,SIGNAL,CHAN device wifi list 2>/dev/null | sed '/^:/d' | sort -u | head -12 | sed 's/^/       visible: /' | tee -a "$LOG"
  if [ -n "$SSID" ]; then
    if ! nmcli -t -f SSID device wifi list 2>/dev/null | grep -Fxq "$SSID"; then
      warn "la red \"$SSID\" NO aparece en el escaneo: ¿esta lejos, apagada, o es de 5 GHz? (Pi 3 y anteriores solo ven 2,4 GHz)"
    fi
    log "nmcli connect a $SSID"
    S nmcli connection delete "$SSID" >> "$LOG" 2>&1   # borra un perfil viejo con clave mala
    if [ -n "$CLAVE" ]; then S nmcli device wifi connect "$SSID" password "$CLAVE" ifname "$IFACE" >> "$LOG" 2>&1
    else S nmcli device wifi connect "$SSID" ifname "$IFACE" >> "$LOG" 2>&1; fi
    [ $? -eq 0 ] && ok "conectada a \"$SSID\"" || warn "no se pudo conectar a \"$SSID\" (¿clave incorrecta?)"
  else
    # sin datos: reactiva la red guardada que mejor este
    REDGUARDADA="$(nmcli -t -f NAME,TYPE connection show 2>/dev/null | awk -F: '$2 ~ /wireless/ {print $1; exit}')"
    if [ -n "$REDGUARDADA" ]; then run S nmcli connection up "$REDGUARDADA" && ok "reconectada a la red guardada \"$REDGUARDADA\"" || warn "la red guardada \"$REDGUARDADA\" no conecta"
    else warn "no hay ninguna red guardada: vuelva a ejecutar con  -s \"Red\" -p \"clave\""; fi
  fi
elif [ "$GESTOR" = wpa ]; then
  CONF=/etc/wpa_supplicant/wpa_supplicant.conf
  if [ -n "$SSID" ] && [ -n "$CLAVE" ] && command -v wpa_passphrase >/dev/null 2>&1; then
    S cp -n "$CONF" "$CONF.bak" 2>/dev/null
    [ -f "$CONF" ] || printf 'ctrl_interface=DIR=/var/run/wpa_supplicant GROUP=netdev\nupdate_config=1\ncountry=%s\n' "$PAIS" | S tee "$CONF" >/dev/null
    # quita el bloque anterior de esa red y agrega el nuevo
    S sed -i "/^network={/,/^}/{/ssid=\"$SSID\"/,/^}/d}" "$CONF" 2>/dev/null
    wpa_passphrase "$SSID" "$CLAVE" | grep -v '^\s*#psk' | S tee -a "$CONF" >/dev/null
    ok "red \"$SSID\" guardada en $CONF"
  fi
  run S wpa_cli -i "$IFACE" reconfigure
  run S systemctl restart wpa_supplicant; systemctl list-unit-files 2>/dev/null | grep -q '^dhcpcd' && run S systemctl restart dhcpcd
else
  info "sin gestor reconocido: configure la red a mano (raspi-config > System > Wireless LAN)"
fi

# ------------------------------------------------------------------ 8 verificar
say "8/8 Verificacion (hasta 40 s)"
IP=""
for i in $(seq 1 20); do IP="$(ip -4 -o addr show "$IFACE" 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1)"; [ -n "$IP" ] && break; sleep 2; done
[ -n "$IP" ] || fail "el WiFi no consiguio direccion IP" 3 "revise nombre y clave de la red:  bash arreglar-wifi.sh -s \"Red\" -p \"clave\"  ; si falla igual, pruebe con el hotspot del celular (2,4 GHz) o use cable"
ok "IP $IP en $IFACE · red \"$(ssid_actual)\" · señal $(awk -v i="$IFACE:" '$1==i{print int($3)}' /proc/net/wireless 2>/dev/null) (menos de 70 es debil)"
GW="$(ip route 2>/dev/null | awk '/^default/{print $3; exit}')"
if [ -n "$GW" ] && ping -c 2 -W 3 "$GW" >/dev/null 2>&1; then ok "router $GW responde"; else warn "el router ${GW:-(sin ruta)} no responde al ping (algunos routers lo bloquean)"; fi
INTERNET=0
if ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1; then ok "internet por IP (1.1.1.1) funciona"; INTERNET=1; else warn "sin salida a internet (¿la red tiene portal de acceso o bloquea?)"; fi
if getent hosts deb.debian.org >/dev/null 2>&1 || getent hosts github.com >/dev/null 2>&1; then ok "DNS funciona"
elif [ "$INTERNET" = 1 ]; then
  warn "hay internet pero el DNS falla: pongo DNS publicos (1.1.1.1 y 8.8.8.8)"
  if [ "$GESTOR" = nm ]; then ACT="$(nmcli -t -f NAME,DEVICE connection show --active | awk -F: -v d="$IFACE" '$2==d{print $1; exit}')"
    [ -n "$ACT" ] && S nmcli connection modify "$ACT" ipv4.dns "1.1.1.1 8.8.8.8" ipv4.ignore-auto-dns yes >> "$LOG" 2>&1 && S nmcli connection up "$ACT" >> "$LOG" 2>&1
  else printf 'nameserver 1.1.1.1\nnameserver 8.8.8.8\n' | S tee /etc/resolv.conf >/dev/null; fi
  sleep 2; getent hosts github.com >/dev/null 2>&1 && ok "DNS arreglado" || warn "el DNS sigue fallando"
fi

echo
if [ "$INTERNET" = 1 ]; then
  printf '%s== LISTO%s  WiFi funcionando.\n' "$G" "$N" | tee -a "$LOG"
  echo "   IP de la Pi:  $IP     (desde su PC:  ssh iot@$IP   o   ssh iot@$(hostname).local)" | tee -a "$LOG"
  echo "   Siguiente: continuar con la instalacion (desplegar-pi.ps1 desde el PC, o bash instalar-pi.sh aqui)." | tee -a "$LOG"
  exit 0
fi
printf '%s== WiFi con IP pero SIN internet%s. Pruebe el hotspot del celular:  bash arreglar-wifi.sh -s "SuHotspot" -p "clave"\n' "$Y" "$N" | tee -a "$LOG"
echo "   Registro: $LOG" | tee -a "$LOG"
exit 1
