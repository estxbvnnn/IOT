#!/usr/bin/env bash
# =====================================================================
#  Despliega la CUARTA ENTREGA en la Lambda que ya existe («florasense-receptor», con la RDS y su VPC) sin tocar su configuracion:
#    - baja el paquete actual (trae pg, la clave de la Pi para /ingest) y le agrega el router nuevo, la pagina y la clave de la nube,
#    - sube el codigo y crea las rutas nuevas en el API Gateway que ya existe (POST /relay/{id}, POST /socio/{id}, GET /api/nodos, GET /).
#  Requisitos: credenciales de AWS Academy en el entorno (o AWS_SHARED_CREDENTIALS_FILE), aws CLI, node, unzip.  Region: AWS_REGION (us-east-1).
#  Es idempotente: repetirlo solo actualiza el codigo.   Uso (desde esta carpeta):   bash desplegar-nube.sh
# =====================================================================
set -euo pipefail
cd "$(dirname "$0")"
export AWS_DEFAULT_REGION="${AWS_REGION:-us-east-1}" AWS_PAGER=""
FN="${FN:-florasense-receptor}"
API_NAME="${API_NAME:-florasense-ingest}"
[ -f private.pem ] || { echo "Falta private.pem (la clave de la nube; se genera con: openssl genrsa -out private.pem 2048)"; exit 1; }
node construir-dashboard.mjs >/dev/null

ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
echo "== Cuenta $ACCOUNT · region $AWS_DEFAULT_REGION · funcion $FN"
BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT

URL="$(aws lambda get-function --function-name "$FN" --query Code.Location --output text)"
curl -sS -o "$BUILD/actual.zip" "$URL"
mkdir "$BUILD/paq"
unzip -q "$BUILD/actual.zip" -d "$BUILD/paq"
# El index.mjs que habia (receptor de la Pi) pasa a ingest.mjs; si ya se desplego antes, ingest.mjs ya existe y se conserva.
if [ ! -f "$BUILD/paq/ingest.mjs" ]; then mv "$BUILD/paq/index.mjs" "$BUILD/paq/ingest.mjs"; fi
cp index.mjs telemetria.mjs dashboard.html "$BUILD/paq/"
cp private.pem "$BUILD/paq/nube_private.pem"
[ -d "$BUILD/paq/node_modules/pg" ] || { echo "El paquete actual no trae node_modules/pg: algo no es lo esperado."; exit 1; }

if command -v zip >/dev/null 2>&1; then ( cd "$BUILD/paq" && zip -qr ../nuevo.zip . )
else ( cd "$BUILD/paq" && "/c/Windows/System32/tar.exe" -a -c -f ../nuevo.zip * ); fi
echo "== Paquete nuevo: $(du -h "$BUILD/nuevo.zip" | cut -f1)"
ZIPPATH="$BUILD/nuevo.zip"
case "$(uname -s)" in MINGW*|MSYS*) ZIPPATH="$(cygpath -m "$ZIPPATH")";; esac

aws lambda update-function-code --function-name "$FN" --zip-file "fileb://$ZIPPATH" >/dev/null
aws lambda wait function-updated --function-name "$FN"
echo "== Codigo subido"

API_ID="$(aws apigatewayv2 get-apis --query "Items[?Name=='$API_NAME'].ApiId | [0]" --output text)"
[ -n "$API_ID" ] && [ "$API_ID" != "None" ] || { echo "No encuentro el API $API_NAME"; exit 1; }
INT_ID="$(aws apigatewayv2 get-integrations --api-id "$API_ID" --query 'Items[0].IntegrationId' --output text)"
EXIST="$(aws apigatewayv2 get-routes --api-id "$API_ID" --query 'Items[].RouteKey' --output text)"
for R in 'POST /relay/{id}' 'POST /socio/{id}' 'GET /api/nodos' 'GET /'; do
  case "$EXIST" in *"$R"*) echo "   ruta ya existe: $R";; *) aws apigatewayv2 create-route --api-id "$API_ID" --route-key "$R" --target "integrations/$INT_ID" >/dev/null; echo "   ruta creada: $R";; esac
done
aws lambda add-permission --function-name "$FN" --statement-id apigw-cuarta --action lambda:InvokeFunction --principal apigateway.amazonaws.com \
  --source-arn "arn:aws:execute-api:$AWS_DEFAULT_REGION:$ACCOUNT:$API_ID/*/*/*" >/dev/null 2>&1 || true
echo
echo "== LISTO"
echo "   Pagina : https://$API_ID.execute-api.$AWS_DEFAULT_REGION.amazonaws.com/"
echo "   API    : https://$API_ID.execute-api.$AWS_DEFAULT_REGION.amazonaws.com/api/nodos"
