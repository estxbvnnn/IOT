#!/usr/bin/env bash
# =====================================================================
#  PASO 2 (CloudShell): despliega el RECEPTOR  API Gateway (HTTP API)  ->  Lambda  ->  RDS PostgreSQL
#
#    Pi --HTTPS POST /ingest (x-api-key, cuerpo «rsa1:...»)--> API Gateway --> Lambda "florasense-receptor" --INSERT--> RDS (iot_lecturas)
#
#  Crea (o actualiza si ya existen):
#    - grupo de seguridad «florasense-lambda-sg» y una regla en el grupo de la RDS: 5432 SOLO desde ese grupo
#    - rol IAM «florasense-receptor-role» (o use uno existente: ROLE_ARN=arn:aws:iam::<cuenta>:role/LabRole  en AWS Academy / Learner Lab)
#    - funcion Lambda «florasense-receptor» (Node.js, DENTRO de la VPC de la RDS, con la clave privada empaquetada)
#    - HTTP API «florasense-ingest» con la ruta  POST /ingest
#  La Lambda en la VPC NO tiene salida a internet (no la necesita: solo habla con la RDS) y no usa NAT: sin costo extra.
#
#  REQUISITOS: haber corrido 01-claves.sh y 'bash cloudshell-rds.sh' (tablas creadas), y estas variables:
#     export RDS_HOST=...  RDS_USER=...  RDS_DB=...  RDS_PASS=...
#  Se ejecuta desde la carpeta aws/ (junto a receptor/index.mjs). Es IDEMPOTENTE: repetirlo actualiza el codigo y la configuracion.
# =====================================================================
set -euo pipefail
cd "$(dirname "$0")"

: "${RDS_HOST:?Falta RDS_HOST}"; : "${RDS_USER:?Falta RDS_USER}"; : "${RDS_DB:?Falta RDS_DB}"; : "${RDS_PASS:?Falta RDS_PASS}"
REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-$(aws configure get region 2>/dev/null || true)}}"
: "${REGION:?No se detecta la region. export AWS_REGION=us-east-1}"
export AWS_DEFAULT_REGION="$REGION"
KEYS_DIR="${KEYS_DIR:-$HOME/florasense-aws}"
FN="${FN:-florasense-receptor}"
API_NAME="${API_NAME:-florasense-ingest}"
LSG_NAME="${LSG_NAME:-florasense-lambda-sg}"
ROLE_NAME="${ROLE_NAME:-florasense-receptor-role}"
RUNTIME="${RUNTIME:-nodejs22.x}"

[ -f "$KEYS_DIR/private.pem" ] && [ -f "$KEYS_DIR/apikey.txt" ] || { echo "Faltan las claves en $KEYS_DIR. Ejecute primero: bash 01-claves.sh"; exit 1; }
[ -f receptor/index.mjs ] || { echo "No encuentro receptor/index.mjs (ejecute este script desde la carpeta aws/ completa)."; exit 1; }
for c in jq npm zip; do
  command -v "$c" >/dev/null 2>&1 || { echo "Instalando $c..."; sudo dnf install -y "$c" >/dev/null 2>&1 || { echo "Falta '$c' y no pude instalarlo."; exit 1; }; }
done
API_KEY="$(cat "$KEYS_DIR/apikey.txt")"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
echo "== Cuenta $ACCOUNT · region $REGION"

# ---------------------------------------------------------------- 1) datos de la RDS (VPC y grupo de seguridad)
DB_ID="${RDS_HOST%%.*}"
read -r VPC_ID RDS_SG <<<"$(aws rds describe-db-instances --db-instance-identifier "$DB_ID" \
    --query 'DBInstances[0].[DBSubnetGroup.VpcId,VpcSecurityGroups[0].VpcSecurityGroupId]' --output text)"
[ -n "${VPC_ID:-}" ] && [ "$VPC_ID" != "None" ] || { echo "No encuentro la instancia RDS '$DB_ID' en $REGION (¿RDS_HOST correcto?)."; exit 1; }
echo "== RDS $DB_ID · VPC $VPC_ID · grupo de seguridad $RDS_SG"

# ---------------------------------------------------------------- 2) paquete de la funcion (codigo + pg + clave privada)
echo "== Empaquetando la funcion..."
BUILD="$(mktemp -d)"
cp receptor/index.mjs receptor/package.json "$BUILD/"
cp "$KEYS_DIR/private.pem" "$BUILD/private.pem"
( cd "$BUILD" && npm install --omit=dev --no-audit --no-fund --loglevel=error && zip -qr function.zip . -x "package-lock.json" )
ZIP="$BUILD/function.zip"
echo "   $(du -h "$ZIP" | cut -f1) listos"

# ---------------------------------------------------------------- 3) grupo de seguridad de la Lambda + acceso a la RDS
echo "== Grupo de seguridad de la Lambda..."
LSG="$(aws ec2 describe-security-groups --filters Name=group-name,Values="$LSG_NAME" Name=vpc-id,Values="$VPC_ID" --query 'SecurityGroups[0].GroupId' --output text 2>/dev/null || true)"
if [ -z "$LSG" ] || [ "$LSG" = "None" ]; then
  LSG="$(aws ec2 create-security-group --group-name "$LSG_NAME" --description "FloraSense Lambda receptor" --vpc-id "$VPC_ID" --query GroupId --output text)"
fi
aws ec2 authorize-security-group-ingress --group-id "$RDS_SG" --protocol tcp --port 5432 --source-group "$LSG" >/dev/null 2>&1 \
  || echo "   (la RDS ya aceptaba a la Lambda)"
echo "   Lambda SG $LSG  ->  RDS $RDS_SG :5432"

# ---------------------------------------------------------------- 4) rol IAM
# AWS Academy / Learner Lab: no deja crear roles; la cuenta trae «LabRole». Se detecta solo.
if [ -z "${ROLE_ARN:-}" ]; then
  if aws sts get-caller-identity --query Arn --output text 2>/dev/null | grep -q "voclabs"; then
    ROLE_ARN="arn:aws:iam::$ACCOUNT:role/LabRole"
  elif aws iam get-role --role-name LabRole >/dev/null 2>&1; then
    ROLE_ARN="$(aws iam get-role --role-name LabRole --query Role.Arn --output text)"
  fi
  [ -n "${ROLE_ARN:-}" ] && echo "== AWS Academy detectado: uso el rol LabRole"
fi
if [ -n "${ROLE_ARN:-}" ]; then
  echo "== Usando el rol existente $ROLE_ARN"
else
  echo "== Rol IAM $ROLE_NAME..."
  if ! aws iam get-role --role-name "$ROLE_NAME" >/dev/null 2>&1; then
    aws iam create-role --role-name "$ROLE_NAME" \
      --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null \
      || { echo "No pude crear el rol (¿AWS Academy / Learner Lab?). Reintente con:  export ROLE_ARN=arn:aws:iam::$ACCOUNT:role/LabRole"; exit 1; }
    aws iam attach-role-policy --role-name "$ROLE_NAME" --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole
    echo "   esperando que el rol se propague..."; sleep 12
  fi
  ROLE_ARN="$(aws iam get-role --role-name "$ROLE_NAME" --query Role.Arn --output text)"
fi

# ---------------------------------------------------------------- 5) funcion Lambda (en la VPC)
SUBNETS="$(aws ec2 describe-subnets --filters Name=vpc-id,Values="$VPC_ID" --query 'Subnets[].SubnetId' --output text | tr '\t' '\n' | head -3 | paste -sd, -)"
[ -n "$SUBNETS" ] || { echo "No hay subredes en $VPC_ID"; exit 1; }
VARS="$(jq -nc --arg k "$API_KEY" --arg h "$RDS_HOST" --arg d "$RDS_DB" --arg u "$RDS_USER" --arg p "$RDS_PASS" \
        '{Variables:{API_KEY:$k,DB_HOST:$h,DB_PORT:"5432",DB_NAME:$d,DB_USER:$u,DB_PASS:$p}}')"

if aws lambda get-function --function-name "$FN" >/dev/null 2>&1; then
  echo "== Actualizando la funcion $FN..."
  aws lambda update-function-code --function-name "$FN" --zip-file "fileb://$ZIP" >/dev/null
  aws lambda wait function-updated --function-name "$FN"
  aws lambda update-function-configuration --function-name "$FN" --environment "$VARS" --timeout 20 --memory-size 256 \
      --vpc-config "SubnetIds=$SUBNETS,SecurityGroupIds=$LSG" >/dev/null
else
  echo "== Creando la funcion $FN ($RUNTIME)..."
  for i in 1 2 3 4 5 6; do
    if aws lambda create-function --function-name "$FN" --runtime "$RUNTIME" --handler index.handler --role "$ROLE_ARN" \
         --zip-file "fileb://$ZIP" --timeout 20 --memory-size 256 --environment "$VARS" \
         --vpc-config "SubnetIds=$SUBNETS,SecurityGroupIds=$LSG" >/dev/null 2>"$BUILD/err.txt"; then break; fi
    if grep -q "cannot be assumed" "$BUILD/err.txt" && [ "$i" -lt 6 ]; then echo "   el rol aun no esta listo, reintento ($i/6)..."; sleep 8; continue; fi
    cat "$BUILD/err.txt"; echo "Si el error es de runtime, pruebe:  export RUNTIME=nodejs24.x"; exit 1
  done
fi
echo "   esperando que la funcion este activa (al estar en una VPC tarda un poco)..."
aws lambda wait function-active-v2 --function-name "$FN" 2>/dev/null || aws lambda wait function-active --function-name "$FN"
aws lambda wait function-updated --function-name "$FN" 2>/dev/null || true
FN_ARN="$(aws lambda get-function --function-name "$FN" --query Configuration.FunctionArn --output text)"

# ---------------------------------------------------------------- 6) API Gateway (HTTP API): POST /ingest -> Lambda
API_ID="$(aws apigatewayv2 get-apis --query "Items[?Name=='$API_NAME'].ApiId | [0]" --output text)"
if [ -z "$API_ID" ] || [ "$API_ID" = "None" ]; then
  echo "== Creando la API $API_NAME..."
  API_ID="$(aws apigatewayv2 create-api --name "$API_NAME" --protocol-type HTTP --query ApiId --output text)"
  INT_ID="$(aws apigatewayv2 create-integration --api-id "$API_ID" --integration-type AWS_PROXY --integration-uri "$FN_ARN" \
              --payload-format-version 2.0 --query IntegrationId --output text)"
  aws apigatewayv2 create-route --api-id "$API_ID" --route-key 'POST /ingest' --target "integrations/$INT_ID" >/dev/null
  aws apigatewayv2 create-stage --api-id "$API_ID" --stage-name '$default' --auto-deploy >/dev/null
else
  echo "== La API $API_NAME ya existe ($API_ID): se conserva su URL."
fi
aws lambda add-permission --function-name "$FN" --statement-id apigw-ingest --action lambda:InvokeFunction \
  --principal apigateway.amazonaws.com --source-arn "arn:aws:execute-api:$REGION:$ACCOUNT:$API_ID/*/*/ingest" >/dev/null 2>&1 || true

URL="https://$API_ID.execute-api.$REGION.amazonaws.com/ingest"
echo "$URL" > "$KEYS_DIR/url.txt"                      # lo leen 03-probar.sh y todo.sh
rm -rf "$BUILD"
[ "${BREVE:-}" = "1" ] && { echo "== Receptor desplegado: $URL"; exit 0; }     # desde todo.sh: el resumen final lo imprime el
cat <<FIN

== RECEPTOR LISTO ==
  URL del receptor : $URL
  API key          : $API_KEY

Pruebelo AHORA (sin la Pi):   bash 03-probar.sh "$URL"

Luego, en la Raspberry Pi (~/invernadero-iot/.env):
  AWS_UPLINK_URL=$URL
  AWS_UPLINK_API_KEY=$API_KEY
  AWS_PUBLIC_KEY_FILE=/run/secrets/aws-public.pem        # y guarde la clave publica en ~/invernadero-iot/secrets/aws-public.pem
  y reinicie el envio:  docker compose up -d uplink

Para borrar todo (deja de cobrar / ordena la cuenta):
  aws apigatewayv2 delete-api --api-id $API_ID
  aws lambda delete-function --function-name $FN
  (grupo de seguridad $LSG y rol $ROLE_NAME despues, si ya no los usa)
FIN
