#!/usr/bin/env bash
# Informe de diagnostico de FloraSense: estado de la Pi, de Docker, de cada servicio y los ultimos logs. No cambia nada.
#   bash diagnostico.sh            -> lo muestra y lo guarda en ~/florasense-diagnostico.txt (se puede copiar o mandar tal cual)
# Nunca imprime claves: del .env solo muestra los NOMBRES de las variables.
cd "$(dirname "$0")"
OUT="$HOME/florasense-diagnostico.txt"
exec > >(tee "$OUT") 2>&1

. ./sudo-apoyo.sh 2>/dev/null || true   # sudo con clave (ver sudo-apoyo.sh)
if docker info >/dev/null 2>&1; then D="docker"; else D="sudo docker"; fi
DC="$D compose"
h() { printf '\n######## %s\n' "$*"; }
q() { "$@" 2>&1 || echo "(fallo: $*)"; }   # ejecuta sin cortar el informe si algo falla

echo "FloraSense · diagnostico · $(date '+%F %T')"
h "Equipo"
q uname -a
[ -r /proc/device-tree/model ] && { tr -d '\0' < /proc/device-tree/model; echo; }
[ -r /proc/meminfo ] && grep -E 'MemTotal|MemAvailable' /proc/meminfo
q df -h .
echo "IP: $( (hostname -I 2>/dev/null || true) | awk '{print $1}')"

h "Internet"
echo "Docker Hub: HTTP $(curl -sS -m 8 -o /dev/null -w '%{http_code}' https://registry-1.docker.io/v2/ 2>&1)  (401 = llega bien)"
AWS_URL="$(grep -E '^AWS_UPLINK_URL=' .env 2>/dev/null | cut -d= -f2-)"
[ -n "$AWS_URL" ] && echo "AWS ($AWS_URL): HTTP $(curl -sS -m 8 -o /dev/null -w '%{http_code}' "$AWS_URL" 2>&1)  (cualquier numero = llega; 000 = no llega)"

h "Docker"
q $D --version
q $DC version --short
q $DC ps -a

h "Salud de cada servicio"
for s in $($DC ps -a --services 2>/dev/null); do
  cid="$($DC ps -aq "$s" 2>/dev/null | head -1)"
  if [ -n "$cid" ]; then
    estado="$($D inspect --format '{{.State.Status}}|{{.State.ExitCode}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}n/a{{end}}|{{.RestartCount}}' "$cid" 2>&1)"
    IFS='|' read -r st code salud reinicios <<< "$estado"
    if [ "$st" = exited ] && [ "$code" = 0 ]; then printf '%-12s %s
' "$s" "termino bien (normal: solo prepara la base y se detiene)"
    else printf '%-12s %s
' "$s" "$st · salud: $salud · reinicios: $reinicios · codigo de salida: $code"; fi
  fi
done

h "Puertos en uso (3000 dashboard · 1883 MQTT · 3100 pasarela)"
if command -v ss >/dev/null 2>&1; then ss -ltn 2>/dev/null | grep -E ':(3000|1883|3100) ' || echo "(ninguno escuchando)"; else echo "(ss no disponible)"; fi

h "Concentrador USB"
ls -l /dev/ttyUSB* /dev/ttyACM* 2>/dev/null || echo "No hay /dev/ttyUSB* ni /dev/ttyACM*: concentrador NO detectado (cable de datos, otro puerto)"
echo "usuario en grupo dialout: $(id -nG 2>/dev/null | grep -qw dialout && echo si || echo no)"

h ".env (solo nombres, sin valores)"
[ -f .env ] && sed -E 's/=.*/=…/' .env | grep -v '^#' | grep -v '^$' || echo "(no existe .env)"

h "Claves"
ls -l secrets 2>&1 | sed 's/^/  /'

h "Ultimas lineas de cada servicio"
for s in $($DC ps -a --services 2>/dev/null); do
  printf '\n--- %s\n' "$s"
  $DC logs --tail 12 "$s" 2>&1 | cut -c1-220
done

h "Datos (si la base responde)"
$DC exec -T postgres sh -c 'psql -U postgres -d iot -Atc "select count(*) || '"'"' invernaderos'"'"' from iot.greenhouses; select count(*) || '"'"' lecturas'"'"' from iot.readings;"' 2>&1 | head -4

printf '\nInforme guardado en %s\n' "$OUT"
