#!/usr/bin/env bash
# Conecta el concentrador (NodeMCU por USB) al sistema: arranca el «puente» que pasa lo de la malla ESP-NOW a la pasarela de la Pi.
#   bash conectar-concentrador.sh              (detecta el puerto solo)
#   bash conectar-concentrador.sh /dev/ttyUSB1
# Repetirlo si se desenchufa la placa o se reinicia la Pi. Si algo falla dice exactamente que y que hacer.
cd "$(dirname "$0")"
. ./sudo-apoyo.sh 2>/dev/null || true   # sudo con clave (ver sudo-apoyo.sh)
if docker info >/dev/null 2>&1; then D="docker"; else D="sudo docker"; fi
DC="$D compose"
err() { printf '✗ Concentrador: %s\n  Que hacer: %s\n' "$1" "$2" >&2; exit 1; }

$D info >/dev/null 2>&1 || err "Docker no responde" "sudo systemctl start docker"
[ -n "$($DC ps -q gateway 2>/dev/null)" ] || err "el sistema no esta en marcha (no hay pasarela)" "ejecute primero  bash instalar-pi.sh"

DEV="${1:-}"
if [ -z "$DEV" ]; then
  for c in /dev/ttyUSB* /dev/ttyACM*; do [ -e "$c" ] && { DEV="$c"; break; }; done
fi
if [ -z "$DEV" ] || [ ! -e "$DEV" ]; then
  echo "! No veo ningun concentrador USB (/dev/ttyUSB* o /dev/ttyACM*)."
  echo "  Enchufe la NodeMCU con un cable USB DE DATOS (no solo de carga), pruebe otro puerto de la Pi y ejecute:  bash conectar-concentrador.sh"
  command -v lsusb >/dev/null 2>&1 && { echo "  Dispositivos USB que ve la Pi:"; lsusb | sed 's/^/    /'; }
  exit 0
fi
echo "Concentrador detectado en $DEV"
if [ ! -r "$DEV" ] || [ ! -w "$DEV" ]; then
  echo "! Este usuario no tiene permiso sobre $DEV (normal: el puente corre dentro de Docker con grupo dialout)."
fi

# grupo dueno del dispositivo (dialout o plugdev segun la Pi): el contenedor lo necesita para abrir el puerto
GID_DEV="$(stat -c %g "$DEV" 2>/dev/null || true)"
# el USB de algunas placas se reenumera un instante cuando Docker arranca contenedores: se reintenta hasta que el puerto aguante
SALIDA=""; for intento in 1 2 3 4 5 6; do
  for _ in 1 2 3 4 5 6 7 8 9 10; do [ -e "$DEV" ] && break; sleep 1; done; sleep 3
  GID_DEV="$(stat -c %g "$DEV" 2>/dev/null || true)"
  SALIDA="$(CONCENTRADOR_DEV="$DEV" CONCENTRADOR_GID="${GID_DEV:-dialout}" $DC --profile concentrador up -d --force-recreate --no-deps puente 2>&1)" && break
  echo "  intento $intento/6: el puerto se reenumero; reintento…"
done
[ -n "$SALIDA" ] && ! printf '%s' "$SALIDA" | grep -qiE "error response|no such file" || {
  printf '%s\n' "$SALIDA" | tail -12
  if printf '%s' "$SALIDA" | grep -qiE "no such file|error gathering device information"; then
    err "Docker no pudo usar $DEV (se desenchufo o cambio de nombre)" "vuelva a enchufar y repita: bash conectar-concentrador.sh"
  fi
  err "no arranco el puente" "ver el mensaje de arriba; informe completo: bash diagnostico.sh"
}
sleep 5
ESTADO="$($D inspect --format '{{.State.Status}}' "$($DC ps -q puente 2>/dev/null)" 2>/dev/null)"
if [ "$ESTADO" != "running" ]; then
  $DC logs --tail 15 puente 2>&1 | cut -c1-200
  err "el puente se detuvo (estado: ${ESTADO:-desconocido})" "mire el log de arriba; causa tipica: otro programa usa el puerto serie (cierre el Monitor Serie del Arduino) o el firmware de la placa no es el concentrador"
fi
echo "✓ Puente en marcha. Ultimas lineas:"
$DC logs --tail 6 puente 2>&1 | cut -c1-200 | sed 's/^/    /'
echo "  (si la placa es un concentrador y hay nodos encendidos, aqui apareceran lineas «@RX …»)"
