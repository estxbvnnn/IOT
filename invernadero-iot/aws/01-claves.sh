#!/usr/bin/env bash
# =====================================================================
#  PASO 1 (CloudShell): genera las CLAVES del receptor de AWS
#    - private.pem : clave PRIVADA RSA-2048. Se queda en AWS (la Lambda la usa para abrir los lotes). NUNCA la copie a la Pi.
#    - public.pem  : clave PUBLICA. Esta SI va a la Raspberry Pi (AWS_PUBLIC_KEY_FILE): con ella la Pi cifra cada lote.
#    - apikey.txt  : clave de acceso que la Pi manda en la cabecera x-api-key (AWS_UPLINK_API_KEY).
#  Se guardan en ~/florasense-aws. Es IDEMPOTENTE: si ya existen, NO las reemplaza (cambiarlas obligaria a actualizar la Pi y la Lambda).
# =====================================================================
set -euo pipefail

DIR="${KEYS_DIR:-$HOME/florasense-aws}"
mkdir -p "$DIR"
chmod 700 "$DIR"

if [ -f "$DIR/private.pem" ]; then
  echo "Ya existen las claves en $DIR: no se reemplazan."
else
  command -v openssl >/dev/null || { echo "Falta openssl"; exit 1; }
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$DIR/private.pem" 2>/dev/null
  chmod 600 "$DIR/private.pem"
  openssl pkey -in "$DIR/private.pem" -pubout -out "$DIR/public.pem"
  echo "Clave RSA-2048 generada."
fi
[ -f "$DIR/apikey.txt" ] || { openssl rand -hex 24 > "$DIR/apikey.txt"; chmod 600 "$DIR/apikey.txt"; echo "API key generada."; }

FP="$(openssl pkey -in "$DIR/private.pem" -pubout -outform DER 2>/dev/null | openssl dgst -sha256 | awk '{print substr($NF,1,16)}')"

cat <<FIN

== LISTO ==
  carpeta           : $DIR
  huella publica    : $FP     (la Pi debe tener la misma clave publica: compare con la huella que imprima el paso 3)
  API key           : $(cat "$DIR/apikey.txt")

CLAVE PUBLICA (para la Pi). Copie desde -----BEGIN hasta -----END y guardela en la Pi como  ~/invernadero-iot/secrets/aws-public.pem :

$(cat "$DIR/public.pem")

Siguiente:  bash 02-desplegar-receptor.sh
FIN
