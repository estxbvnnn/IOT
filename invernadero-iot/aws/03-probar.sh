#!/usr/bin/env bash
# =====================================================================
#  PASO 3 (CloudShell): prueba el receptor de punta a punta SIN la Raspberry Pi
#     bash 03-probar.sh <URL>        (la URL que imprimio el paso 2, termina en /ingest)
#  Manda un lote cifrado de prueba, comprueba que rechaza una API key mala y un lote sin cifrar,
#  y (si RDS_* estan definidas) cuenta las filas guardadas en la RDS.
# =====================================================================
set -euo pipefail
cd "$(dirname "$0")"
KEYS_DIR="${KEYS_DIR:-$HOME/florasense-aws}"
URL="${1:-$(cat "$KEYS_DIR/url.txt" 2>/dev/null || true)}"
[ -n "$URL" ] || { echo "Uso: bash 03-probar.sh <URL del receptor>   (o ejecute antes el paso 2)"; exit 1; }
command -v node >/dev/null || { echo "Falta node (CloudShell lo trae)."; exit 1; }

echo "== Enviando lotes de prueba a $URL"
node probar.mjs "$URL" "$(cat "$KEYS_DIR/apikey.txt")" "$KEYS_DIR/public.pem"
echo

if [ -n "${RDS_HOST:-}" ] && [ -n "${RDS_PASS:-}" ] && command -v psql >/dev/null 2>&1; then
  echo "== Lo que quedo en la RDS:"
  PGPASSWORD="$RDS_PASS" PGSSLMODE=require psql -h "$RDS_HOST" -U "${RDS_USER:-florasense}" -d "${RDS_DB:-florasense}" -X -q \
    -c "select origen, nodo, ts, temp_c, suelo_raw, flujo_lmin from iot_lecturas order by recibido_at desc limit 5;" \
    -c "select count(*) as total_lecturas from iot_lecturas;" \
    -c "select origen, lecturas, recibido_at from iot_lotes order by id desc limit 3;"
else
  echo "(Para ver las filas en la RDS defina RDS_HOST, RDS_USER, RDS_DB y RDS_PASS y repita.)"
fi
