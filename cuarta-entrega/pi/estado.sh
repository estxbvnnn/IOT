#!/usr/bin/env bash
# CUARTA ENTREGA - estado del puente en la Pi:  bash estado.sh   (opcional: bash estado.sh 30m  = ultimos 30 min)
S=florasense-cuarta
DESDE="${1:-15m}"
echo "== servicio: $(systemctl is-active $S 2>&1) · arranca solo: $(systemctl is-enabled $S 2>&1)"
echo "== puertos USB: $(ls /dev/ttyUSB* /dev/ttyACM* 2>/dev/null | tr '\n' ' ' || true)"
[ -n "$(ls /dev/ttyUSB* /dev/ttyACM* 2>/dev/null)" ] || echo "   (no hay concentrador enchufado: cable de DATOS, otro puerto USB de la Pi)"
URL="$(grep -E '^(PUENTE_URL|URL_BASE)=' "$HOME/florasense-cuarta/cuarta.env" 2>/dev/null | head -1 | cut -d= -f2-)"
echo "== nube: $(python3 -c "import sys,urllib.request;print(urllib.request.urlopen(sys.argv[1].rstrip('/')+'/api/nodos',timeout=15).status)" "$URL" 2>&1 | tail -1 | cut -c1-100)  ($URL)"
echo "== ultimos eventos ($DESDE):"
sudo journalctl -u $S --since "-$DESDE" --no-pager 2>/dev/null | grep -E "RELAY_|PUERTO_|CONCENTRADOR_|PUENTE_|RESUMEN" | tail -25 | cut -c1-200
echo "== conteo: subidos $(sudo journalctl -u $S --since "-$DESDE" --no-pager 2>/dev/null | grep -c RELAY_SUBIDO) · rechazados $(sudo journalctl -u $S --since "-$DESDE" --no-pager 2>/dev/null | grep -c RELAY_RECHAZADO) · sin red $(sudo journalctl -u $S --since "-$DESDE" --no-pager 2>/dev/null | grep -c RELAY_SIN_RED)"
