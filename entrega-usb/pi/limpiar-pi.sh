#!/usr/bin/env bash
# Apaga y ELIMINA el sistema FloraSense de esta Pi para volver a instalarlo desde cero con lo del USB.
#   bash limpiar-pi.sh --simular     solo muestra que se borraria (no borra nada)
#   bash limpiar-pi.sh               muestra lo que borra y pide confirmacion (escriba si)
#   bash limpiar-pi.sh --si          sin preguntar (lo usa  desplegar-pi.ps1 -Limpiar)
#   bash limpiar-pi.sh --si --imagenes   ademas borra las imagenes construidas (la reinstalacion tarda 5-15 min mas)
#
# Solo toca los proyectos Docker «florasense» y «invernadero-iot» (se reconocen por su etiqueta de compose).
# NO toca ningun otro contenedor, volumen, red ni imagen de la Pi (p. ej. los riego-*).
# BORRA la base de datos de FloraSense (lecturas, usuarios) y, para que la reinstalacion cree todo de nuevo,
# tambien ~/florasense/.env y ~/florasense-credenciales.txt.
set -u
SI=0; SIM=0; IMG=0
for a in "$@"; do
  case "$a" in --si) SI=1 ;; --simular) SIM=1 ;; --imagenes) IMG=1 ;; *) echo "opcion desconocida: $a"; exit 2 ;; esac
done
PROYECTOS="${PROYECTOS_LIMPIAR:-florasense invernadero-iot}"
say() { printf '\n== %s\n' "$*"; }
ok()  { printf '  ok: %s\n' "$*"; }

if docker info >/dev/null 2>&1; then D="docker"
elif sudo -n docker info >/dev/null 2>&1; then D="sudo -n docker"
elif [ -n "${SUDO_PASS:-}" ] && echo "$SUDO_PASS" | sudo -S -p '' docker info >/dev/null 2>&1; then D="sudo docker"
else echo "ERROR: no puedo usar Docker (¿esta detenido o falta permiso?). Pruebe:  sudo bash limpiar-pi.sh $*"; exit 1; fi

CONT=""; VOLS=""; REDES=""
for p in $PROYECTOS; do
  CONT="$CONT $($D ps -aq --filter "label=com.docker.compose.project=$p")"
  VOLS="$VOLS $($D volume ls -q --filter "label=com.docker.compose.project=$p")"
  REDES="$REDES $($D network ls -q --filter "label=com.docker.compose.project=$p")"
done
IMGS=""
if [ "$IMG" = 1 ]; then IMGS="$($D images --format '{{.Repository}}:{{.Tag}}' | grep -E '^(florasense|invernadero-iot)[-_/]' || true)"; fi

say "Proyectos Docker a eliminar: $PROYECTOS"
echo "  Contenedores:"; for c in $CONT; do echo "    - $($D inspect --format '{{.Name}} ({{.State.Status}})' "$c" 2>/dev/null | sed 's#^/##')"; done
[ -z "${CONT// }" ] && echo "    (ninguno)"
echo "  Volumenes (DATOS: base de datos y copias):"; for v in $VOLS; do echo "    - $v"; done
[ -z "${VOLS// }" ] && echo "    (ninguno)"
echo "  Redes:"; for n in $REDES; do echo "    - $($D network inspect --format '{{.Name}}' "$n" 2>/dev/null)"; done
[ -z "${REDES// }" ] && echo "    (ninguna)"
[ "$IMG" = 1 ] && { echo "  Imagenes:"; printf '    - %s\n' $IMGS; }
echo "  Archivos: ~/florasense/.env  ~/florasense-credenciales.txt"
echo
echo "  NO se toca (otros contenedores de la Pi):"
PAT="$(echo $PROYECTOS | tr ' ' '|')"
$D ps -a --format '    {{.Names}}' | grep -vE "^    ($PAT)[-_]" || echo "    (ninguno)"

if [ "$SIM" = 1 ]; then echo; echo "Simulacion: no se borro nada."; exit 0; fi
if [ "$SI" != 1 ]; then
  [ -t 0 ] || { echo "ERROR: sin terminal para confirmar; use --si"; exit 2; }
  printf '\nSe BORRARA la base de datos de FloraSense. ¿Seguro? Escriba si: '
  read -r R; [ "$R" = "si" ] || { echo "Cancelado, no se borro nada."; exit 1; }
fi

say "Eliminando"
[ -n "${CONT// }" ] && { $D rm -f $CONT >/dev/null && ok "contenedores eliminados"; }
[ -n "${VOLS// }" ] && { $D volume rm -f $VOLS >/dev/null && ok "volumenes eliminados"; }
[ -n "${REDES// }" ] && { $D network rm $REDES >/dev/null 2>&1 && ok "redes eliminadas" || true; }
[ -n "${IMGS// }" ] && { $D rmi -f $IMGS >/dev/null 2>&1 && ok "imagenes eliminadas" || true; }
rm -f "$HOME/florasense/.env" "$HOME/florasense-credenciales.txt" && ok "archivos de configuracion y credenciales viejos eliminados"
say "LIMPIO. Ahora instale de nuevo (desde el PC:  .\\desplegar-pi.ps1 -Destino iot@<ip> -ClaveSudo <clave>)"
exit 0
