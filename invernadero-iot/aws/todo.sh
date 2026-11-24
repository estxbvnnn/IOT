#!/usr/bin/env bash
# =====================================================================
#  TODO DE UNA VEZ (CloudShell):  RDS  ->  tablas  ->  claves  ->  receptor (API Gateway + Lambda)  ->  prueba
#
#     unzip florasense-aws.zip && cd aws && bash todo.sh
#
#  Pide la clave de la base UNA sola vez. Es IDEMPOTENTE: lo que ya existe se reutiliza (no recrea la RDS, no cambia las claves),
#  asi que se puede repetir sin miedo, por ejemplo despues de un error o desde una sesion nueva de CloudShell (agrega su IP nueva a la RDS).
#  Pasos internos (tambien se pueden ejecutar por separado):  crear-rds.sh · cloudshell-rds.sh · 01-claves.sh · 02-desplegar-receptor.sh · 03-probar.sh
#
#  Variables opcionales: RDS_PASS (si no, la pide)  DB_ID  DB_NAME  DB_USER  ROLE_ARN (AWS Academy: arn:aws:iam::<cuenta>:role/LabRole)  RUNTIME
# =====================================================================
set -euo pipefail
cd "$(dirname "$0")"

DB_ID="${DB_ID:-florasense-db}"
export DB_ID
export RDS_DB="${DB_NAME:-florasense}" RDS_USER="${DB_USER:-florasense}"
export DB_NAME="$RDS_DB" DB_USER="$RDS_USER"
REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-$(aws configure get region 2>/dev/null || true)}}"
: "${REGION:?No se detecta la region. export AWS_REGION=us-east-1}"
export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION"
KEYS_DIR="${KEYS_DIR:-$HOME/florasense-aws}"
export KEYS_DIR
paso() { echo; echo "################  $*  ################"; }

echo "Cuenta $(aws sts get-caller-identity --query Account --output text) · region $REGION · base '$DB_ID'"

# ------------------------------------------------------------------ clave de la base (una sola vez)
if [ -z "${RDS_PASS:-}" ]; then
  read -r -s -p "Clave de la base de datos (si la RDS ya existe, la que puso al crearla): " RDS_PASS; echo
fi
export RDS_PASS

# ------------------------------------------------------------------ 1) RDS
paso "1/5  Base de datos RDS"
if aws rds describe-db-instances --db-instance-identifier "$DB_ID" >/dev/null 2>&1; then
  echo "La instancia $DB_ID ya existe: se reutiliza."
else
  echo "La instancia $DB_ID NO existe. Se creara (db.t3.micro, PostgreSQL, publica solo para la IP de este CloudShell)."
  read -r -p "Escriba SI para crearla (puede costar unos USD/mes fuera de la capa gratuita): " OK
  [ "$OK" = "SI" ] || { echo "Cancelado. No se creo nada."; exit 0; }
  ASUME_SI=1 bash crear-rds.sh
fi
echo "Esperando que la instancia este disponible..."
aws rds wait db-instance-available --db-instance-identifier "$DB_ID"

RDS_HOST="$(aws rds describe-db-instances --db-instance-identifier "$DB_ID" --query 'DBInstances[0].Endpoint.Address' --output text)"
RDS_SG="$(aws rds describe-db-instances --db-instance-identifier "$DB_ID" --query 'DBInstances[0].VpcSecurityGroups[0].VpcSecurityGroupId' --output text)"
export RDS_HOST
echo "Endpoint: $RDS_HOST"

# La IP de salida de CloudShell cambia entre sesiones: se agrega la actual (si ya estaba, no pasa nada).
MI_IP="$(curl -s --max-time 10 https://checkip.amazonaws.com | tr -d '[:space:]' || true)"
if [[ "$MI_IP" =~ ^[0-9.]+$ ]]; then
  aws ec2 authorize-security-group-ingress --group-id "$RDS_SG" --protocol tcp --port 5432 --cidr "$MI_IP/32" >/dev/null 2>&1 \
    && echo "Acceso al 5432 agregado para esta sesion ($MI_IP)." || echo "Acceso al 5432 ya permitido para $MI_IP."
fi

# ------------------------------------------------------------------ 2) tablas
paso "2/5  Tablas en la RDS"
bash cloudshell-rds.sh

# ------------------------------------------------------------------ 3) claves
paso "3/5  Claves RSA y API key"
bash 01-claves.sh >/dev/null
echo "Claves listas en $KEYS_DIR"

# ------------------------------------------------------------------ 4) receptor
paso "4/5  Receptor (API Gateway + Lambda)"
rm -f "$KEYS_DIR/url.txt"
BREVE=1 bash 02-desplegar-receptor.sh
[ -s "$KEYS_DIR/url.txt" ] || { echo "El receptor no quedo desplegado (no hay URL)."; exit 1; }
URL="$(cat "$KEYS_DIR/url.txt")"

# ------------------------------------------------------------------ 5) prueba
paso "5/5  Prueba de punta a punta"
sleep 5   # la ruta recien creada tarda unos segundos en responder
bash 03-probar.sh "$URL" || { echo "La prueba fallo. Revise el log de la Lambda:  aws logs tail /aws/lambda/florasense-receptor --since 10m"; exit 1; }

# ------------------------------------------------------------------ resumen
cat <<FIN


########################  TODO LISTO  ########################

  URL del receptor : $URL
  API key          : $(cat "$KEYS_DIR/apikey.txt")
  RDS (endpoint)   : $RDS_HOST

EN LA RASPBERRY PI (ssh iot@iot.local):

  1) Guarde la clave PUBLICA (copie desde BEGIN hasta END):
       cat > ~/invernadero-iot/secrets/aws-public.pem <<'PEM'
$(cat "$KEYS_DIR/public.pem")
PEM

  2) En ~/invernadero-iot/.env deje estas tres lineas:
       AWS_UPLINK_URL=$URL
       AWS_UPLINK_API_KEY=$(cat "$KEYS_DIR/apikey.txt")
       AWS_PUBLIC_KEY_FILE=/run/secrets/aws-public.pem

  3) Reinicie el envio:   cd ~/invernadero-iot && docker compose up -d uplink && docker compose logs -f uplink
     Debe decir «Enviadas N lecturas a la nube ... cifradas».

PARA BORRAR TODO cuando termine la evaluacion:
  aws apigatewayv2 delete-api --api-id \$(aws apigatewayv2 get-apis --query "Items[?Name=='florasense-ingest'].ApiId|[0]" --output text)
  aws lambda delete-function --function-name florasense-receptor
  aws rds delete-db-instance --db-instance-identifier $DB_ID --skip-final-snapshot --delete-automated-backups
FIN
