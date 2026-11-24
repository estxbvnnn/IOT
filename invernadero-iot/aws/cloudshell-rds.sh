#!/usr/bin/env bash
# =====================================================================
#  RDS (PostgreSQL) para el envio Raspberry Pi -> AWS  -  se ejecuta en AWS CloudShell
#
#  Crea (si no existen) las tablas donde AWS guarda lo que la Pi manda cada 5 s (servicio «uplink»):
#     iot_lecturas : una fila por lectura. Misma forma que el lote de la Pi (dashboard/scripts/lib/uplink-core.ts, UplinkReading).
#                    Clave primaria (origen, id): si la Pi reintenta un lote, la fila repetida se ignora (INSERT ... ON CONFLICT DO NOTHING).
#     iot_lotes    : bitacora de cada lote recibido (cuando, de que Pi, cuantas lecturas).
#     v_ultima_lectura : la lectura mas reciente de cada nodo.
#  Es IDEMPOTENTE: se puede correr varias veces sin perder datos.
#
#  USO
#    1) CloudShell > Actions > Upload file > elija este archivo.
#    2) Defina sus datos (la clave NO se escribe en el archivo ni se guarda en el historial si usa read -s):
#         export RDS_HOST="mi-bd.xxxxxxxx.us-east-1.rds.amazonaws.com"
#         export RDS_USER="postgres"
#         export RDS_DB="postgres"                 # opcional (por defecto: postgres)
#         read -s -p "Clave de RDS: " RDS_PASS; export RDS_PASS; echo
#    3) bash cloudshell-rds.sh
#
#  REQUISITO DE RED (lo que mas falla): CloudShell tiene que poder llegar al puerto 5432 de la RDS.
#     - Lo mas limpio: CloudShell > Actions > Create VPC environment, y elegir la MISMA VPC, una subred y un grupo de seguridad
#       que la RDS permita (regla de entrada TCP 5432 desde ese grupo).
#     - Si la RDS es «publicly accessible», su grupo de seguridad debe permitir 5432 desde la IP de salida de CloudShell
#       (curl -s https://checkip.amazonaws.com). Esa IP cambia entre sesiones: no la deje abierta a todo el mundo (0.0.0.0/0).
# =====================================================================
set -euo pipefail

: "${RDS_HOST:?Falta RDS_HOST (endpoint de la RDS)}"
: "${RDS_USER:?Falta RDS_USER}"
: "${RDS_PASS:?Falta RDS_PASS (use: read -s -p 'Clave: ' RDS_PASS; export RDS_PASS)}"
RDS_DB="${RDS_DB:-postgres}"
RDS_PORT="${RDS_PORT:-5432}"

# CloudShell no trae psql: se instala una vez (Amazon Linux 2023).
if ! command -v psql >/dev/null 2>&1; then
  echo "== Instalando el cliente de PostgreSQL (psql)..."
  sudo dnf install -y postgresql15 >/dev/null 2>&1 || sudo dnf install -y postgresql16 >/dev/null 2>&1 \
    || { echo "No pude instalar psql. Pruebe: sudo dnf install -y postgresql15"; exit 1; }
fi

export PGPASSWORD="$RDS_PASS"
export PGSSLMODE="${PGSSLMODE:-require}"          # RDS acepta TLS: la clave y los datos no viajan en claro
PSQL=(psql -v ON_ERROR_STOP=1 -h "$RDS_HOST" -p "$RDS_PORT" -U "$RDS_USER" -d "$RDS_DB" -X -q)

echo "== Probando conexion a $RDS_HOST:$RDS_PORT (base '$RDS_DB')..."
if ! timeout 20 "${PSQL[@]}" -c "select version();" >/dev/null 2>&1; then
  echo "ERROR: no se pudo conectar. Revise, en este orden:"
  echo "  1) El grupo de seguridad de la RDS permite TCP $RDS_PORT desde CloudShell (vea 'REQUISITO DE RED' arriba)."
  echo "  2) RDS_HOST es el ENDPOINT de la instancia y RDS_USER / RDS_PASS son correctos."
  echo "  3) La instancia esta en estado 'Available'."
  exit 1
fi
echo "   conexion OK"

echo "== Creando tablas..."
"${PSQL[@]}" <<'SQL'
create table if not exists iot_lecturas (
  origen        text             not null,                 -- nombre de la Pi que envia (campo "origen" del lote)
  id            bigint           not null,                 -- id de la lectura en la Pi (iot.readings.id)
  ts            timestamptz      not null,                 -- momento de la lectura
  invernadero   text,
  nodo          text             not null,
  temp_c        double precision,
  hum_aire      double precision,
  suelo_raw     integer,
  suelo_pct     double precision,
  flujo_lmin    double precision,
  bomba         boolean,
  rssi          integer,
  seq           bigint,
  boot          bigint,
  transporte    text,
  via           text,
  saltos        integer,
  recibido_at   timestamptz      not null default now(),   -- cuando la guardo AWS
  primary key (origen, id)
);

create index if not exists iot_lecturas_nodo_ts_idx        on iot_lecturas (nodo, ts desc);
create index if not exists iot_lecturas_invernadero_ts_idx on iot_lecturas (invernadero, ts desc);
create index if not exists iot_lecturas_ts_idx             on iot_lecturas (ts desc);

create table if not exists iot_lotes (
  id          bigserial   primary key,
  origen      text        not null,
  enviado     timestamptz,                                 -- campo "enviado" del lote (hora de la Pi)
  lecturas    integer     not null,
  recibido_at timestamptz not null default now()
);
create index if not exists iot_lotes_recibido_idx on iot_lotes (recibido_at desc);

create or replace view v_ultima_lectura as
  select distinct on (origen, nodo) origen, nodo, invernadero, ts, temp_c, hum_aire, suelo_raw, suelo_pct, flujo_lmin, bomba, rssi
    from iot_lecturas
   order by origen, nodo, ts desc;
SQL
echo "   tablas listas"

echo "== Verificando..."
"${PSQL[@]}" -c "\dt iot_*" -c "select count(*) as lecturas_guardadas from iot_lecturas;"

cat <<'FIN'

LISTO. La base esta preparada, pero esta RDS aun NO recibe datos por si sola:
la Pi manda sus lotes por HTTPS a una URL (AWS_UPLINK_URL en el .env de la Pi). Falta el receptor entre esa URL y la RDS:
  API Gateway  ->  Lambda (abre el lote «rsa1:» con la clave PRIVADA y hace INSERT ... ON CONFLICT (origen, id) DO NOTHING en iot_lecturas)
Para probar a mano que la tabla funciona:
  psql ... -c "insert into iot_lecturas (origen,id,ts,nodo,temp_c) values ('prueba',1,now(),'nodo-x',22.5) on conflict do nothing;"
FIN
