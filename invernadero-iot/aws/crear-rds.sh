#!/usr/bin/env bash
# =====================================================================
#  CREA la base PostgreSQL en Amazon RDS  -  se ejecuta en AWS CloudShell
#
#  Crea, en la VPC por defecto de la region actual:
#    - un grupo de seguridad «florasense-rds-sg» que abre el puerto 5432 SOLO a la IP de salida de este CloudShell (/32)
#    - una instancia db.t3.micro de PostgreSQL (20 GB gp3, cifrada, sin Multi-AZ, 1 dia de respaldo)
#  y al terminar imprime el endpoint, el usuario y la base listos para  cloudshell-rds.sh
#
#  COSTO: db.t3.micro entra en la capa gratuita de RDS de las cuentas que la tienen (750 h/mes el primer ano); en otra cuenta
#  cuesta unos pocos USD al mes. Para no pagar, borre la instancia al terminar (comando al final de este script).
#  La instancia es «publicly accessible» para que CloudShell llegue a ella; la protege el grupo de seguridad (solo su IP) y la clave.
#  Es una base de PRUEBAS/entrega: para produccion use subredes privadas y una Lambda dentro de la VPC.
#
#  USO
#    1) CloudShell > Actions > Upload file > este archivo.
#    2) bash crear-rds.sh            (pide una clave por teclado: NO use admin123; minimo 12 caracteres)
#       Variables opcionales:  DB_ID  DB_NAME  DB_USER  DB_CLASS  PERMITIR_CIDR="1.2.3.4/32"
# =====================================================================
set -euo pipefail

REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-$(aws configure get region 2>/dev/null || true)}}"
: "${REGION:?No se pudo detectar la region. Defina:  export AWS_REGION=us-east-1}"
export AWS_DEFAULT_REGION="$REGION"
DB_ID="${DB_ID:-florasense-db}"
DB_NAME="${DB_NAME:-florasense}"
DB_USER="${DB_USER:-florasense}"          # 'admin' esta reservado en RDS PostgreSQL
DB_CLASS="${DB_CLASS:-db.t3.micro}"
SG_NAME="${SG_NAME:-florasense-rds-sg}"

echo "== Cuenta: $(aws sts get-caller-identity --query Account --output text)   Region: $REGION"

# Si ya existe, no se crea otra: se muestra y se sale.
if aws rds describe-db-instances --db-instance-identifier "$DB_ID" >/dev/null 2>&1; then
  echo "La instancia '$DB_ID' YA existe:"
  aws rds describe-db-instances --db-instance-identifier "$DB_ID" \
    --query 'DBInstances[0].[DBInstanceIdentifier,DBInstanceStatus,Endpoint.Address,MasterUsername,DBName]' --output table
  exit 0
fi

# IP desde la que se podra entrar (la de este CloudShell, o la que usted indique)
if [ -z "${PERMITIR_CIDR:-}" ]; then
  MI_IP="$(curl -s --max-time 10 https://checkip.amazonaws.com | tr -d '[:space:]')"
  [[ "$MI_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "No pude obtener la IP de salida. Defina PERMITIR_CIDR=\"x.x.x.x/32\""; exit 1; }
  PERMITIR_CIDR="$MI_IP/32"
fi

# Clave (no se muestra ni se guarda). RDS no admite / @ " ni espacios.
if [ -n "${RDS_PASS:-}" ]; then            # lo usa todo.sh: la clave ya se pidio una vez
  DB_PASS="$RDS_PASS"
else
  read -r -s -p "Clave de la base (12+ caracteres, sin / @ \" ni espacios): " DB_PASS; echo
  read -r -s -p "Repita la clave: " DB_PASS2; echo
  [ "$DB_PASS" = "$DB_PASS2" ] || { echo "Las claves no coinciden."; exit 1; }
fi
[ "${#DB_PASS}" -ge 12 ] || { echo "La clave debe tener al menos 12 caracteres."; exit 1; }
[[ "$DB_PASS" =~ [/@\"[:space:]] ]] && { echo "La clave no puede llevar / @ \" ni espacios."; exit 1; }

cat <<RESUMEN

Se va a crear en $REGION:
  instancia      : $DB_ID  ($DB_CLASS, PostgreSQL, 20 GB, cifrada, publica)
  base / usuario : $DB_NAME / $DB_USER
  acceso 5432    : solo desde $PERMITIR_CIDR
RESUMEN
if [ "${ASUME_SI:-}" = "1" ]; then OK="SI"; else read -r -p "Escriba SI para crear (cualquier otra cosa cancela): " OK; fi
[ "$OK" = "SI" ] || { echo "Cancelado. No se creo nada."; exit 0; }

VPC_ID="$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text)"
[ "$VPC_ID" != "None" ] && [ -n "$VPC_ID" ] || { echo "No hay VPC por defecto en $REGION. Cree una o use otra region."; exit 1; }

echo "== Grupo de seguridad..."
SG_ID="$(aws ec2 describe-security-groups --filters Name=group-name,Values="$SG_NAME" Name=vpc-id,Values="$VPC_ID" \
          --query 'SecurityGroups[0].GroupId' --output text 2>/dev/null || true)"
if [ -z "$SG_ID" ] || [ "$SG_ID" = "None" ]; then
  SG_ID="$(aws ec2 create-security-group --group-name "$SG_NAME" --description "FloraSense RDS PostgreSQL" --vpc-id "$VPC_ID" \
            --query GroupId --output text)"
fi
aws ec2 authorize-security-group-ingress --group-id "$SG_ID" --protocol tcp --port 5432 --cidr "$PERMITIR_CIDR" >/dev/null 2>&1 \
  || echo "   (la regla para $PERMITIR_CIDR ya existia)"
echo "   $SG_ID  ->  5432 desde $PERMITIR_CIDR"

echo "== Creando la instancia (tarda unos 5-10 minutos)..."
aws rds create-db-instance \
  --db-instance-identifier "$DB_ID" \
  --db-instance-class "$DB_CLASS" \
  --engine postgres \
  --allocated-storage 20 --storage-type gp3 --storage-encrypted \
  --master-username "$DB_USER" --master-user-password "$DB_PASS" \
  --db-name "$DB_NAME" \
  --vpc-security-group-ids "$SG_ID" \
  --publicly-accessible \
  --no-multi-az \
  --backup-retention-period 1 \
  --no-auto-minor-version-upgrade \
  --tags Key=proyecto,Value=florasense \
  --query 'DBInstance.[DBInstanceIdentifier,DBInstanceStatus]' --output text

aws rds wait db-instance-available --db-instance-identifier "$DB_ID"
HOST="$(aws rds describe-db-instances --db-instance-identifier "$DB_ID" --query 'DBInstances[0].Endpoint.Address' --output text)"

cat <<FIN

== LISTA. Ahora cree las tablas con el otro script:

  export RDS_HOST="$HOST"
  export RDS_USER="$DB_USER"
  export RDS_DB="$DB_NAME"
  read -s -p "Clave de RDS: " RDS_PASS; export RDS_PASS; echo
  bash cloudshell-rds.sh

Si cambia de sesion de CloudShell, su IP de salida cambia y dejara de entrar: agregue la nueva con
  aws ec2 authorize-security-group-ingress --group-id $SG_ID --protocol tcp --port 5432 --cidr \$(curl -s https://checkip.amazonaws.com)/32

PARA BORRARLO TODO cuando termine (deja de cobrar):
  aws rds delete-db-instance --db-instance-identifier $DB_ID --skip-final-snapshot --delete-automated-backups
  aws ec2 delete-security-group --group-id $SG_ID          # despues de que la instancia desaparezca
FIN
