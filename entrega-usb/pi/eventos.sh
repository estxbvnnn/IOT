#!/usr/bin/env bash
# Muestra los EVENTOS del sistema (nodos que se conectan/desconectan, tramas reenviadas por otro nodo, ordenes, concentrador, AWS…)
# filtrando el ruido. Sirve para ver DONDE se corto la cadena:  nodo -> malla -> concentrador -> pasarela -> base -> AWS
#
#   bash eventos.sh            en vivo (Ctrl+C para salir)
#   bash eventos.sh 30m        lo ocurrido en los ultimos 30 minutos y termina   (10m, 2h, …)
#   bash eventos.sh -p         solo PROBLEMAS (en vivo);  tambien:  bash eventos.sh 1h -p
#
# Codigos:  NODO_CONECTADO / NODO_RECONECTADO / NODO_DESCONECTADO · TRAMA_RETRANSMITIDA (la subio otro nodo) · TRAMA_RECHAZADA / TRAMA_DESCARTADA
#           CFG_ENVIADA · ORDEN_ENVIADA / ORDEN_CONFIRMADA · CONCENTRADOR_CONECTADO / DESCONECTADO · PUERTO_ABIERTO / PUERTO_ERROR
#           TRAMA_RX / RESPUESTA_TX / SIN_RESPUESTA (puente) · UPLINK_ENVIADO / UPLINK_ERROR / UPLINK_RESTABLECIDO · RESUMEN (cada minuto)
cd "$(dirname "$0")"
. ./sudo-apoyo.sh 2>/dev/null || true   # sudo con clave (ver sudo-apoyo.sh)
if docker info >/dev/null 2>&1; then D="docker"; else D="sudo docker"; fi
DC="$D compose"
SINCE=""; SOLO_PROBLEMAS=0
for a in "$@"; do
  case "$a" in
    -p|--problemas) SOLO_PROBLEMAS=1 ;;
    [0-9]*) SINCE="$a" ;;
    *) echo "uso: bash eventos.sh [10m|2h|…] [-p]"; exit 2 ;;
  esac
done
TODOS='NODO_|TRAMA_|CFG_ENVIADA|ORDEN_|CONCENTRADOR_|PUERTO_|RESPUESTA_TX|SIN_RESPUESTA|PUENTE_ERROR|UPLINK_|RESUMEN|MODO ABIERTO|BASE_|BASE:|MQTT:|RELAY:|BARRIDO:|error'
PROBLEMAS='NODO_DESCONECTADO|TRAMA_RECHAZADA|TRAMA_DESCARTADA|SIN_RESPUESTA|PUERTO_ERROR|CONCENTRADOR_DESCONECTADO|PUENTE_ERROR|UPLINK_ERROR|UPLINK_DESACTIVADO|BASE_NO_RESPONDE|BASE:|BARRIDO:|rror'
FILTRO="$TODOS"; [ "$SOLO_PROBLEMAS" = 1 ] && FILTRO="$PROBLEMAS"
ARGS=(--no-color)
if [ -n "$SINCE" ]; then ARGS+=(--since "$SINCE"); else ARGS+=(-f --since 10m); fi
if [ -n "$SINCE" ]; then CAB="de los ultimos $SINCE"; else CAB="en vivo (ultimos 10 min y lo nuevo; Ctrl+C para salir)"; fi
[ "$SOLO_PROBLEMAS" = 1 ] && CAB="$CAB · solo problemas"
echo "Eventos $CAB"
$DC logs "${ARGS[@]}" gateway puente uplink sync 2>&1 | grep --line-buffered -E "$FILTRO" | cut -c1-230
