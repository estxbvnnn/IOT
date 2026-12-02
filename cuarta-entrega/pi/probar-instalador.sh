#!/usr/bin/env bash
# Prueba del instalador SIN tocar el sistema: HOME temporal y «sudo»/«systemctl»/«journalctl»/«usermod» de mentira que solo registran lo que harian.
# Uso (Linux/WSL, desde cuarta-entrega/pi/):  bash probar-instalador.sh
set -euo pipefail
AQUI="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/home" "$T/etc" "$T/pkg"
cp "$AQUI"/puente-nube.py "$AQUI"/instalar-puente.sh "$AQUI"/sudo-apoyo.sh "$T/pkg/"
grep -E '^(API_KEY|URL_BASE)=' "$AQUI/../.nube.env" | sed 's/^API_KEY=/PUENTE_API_KEY=/; s/^URL_BASE=/PUENTE_URL=/' > "$T/pkg/cuarta.env"
cat > "$T/bin/sudo" <<EOF
#!/usr/bin/env bash
case "\$1" in
  tee) shift; f="\$1"; case "\$f" in /etc/systemd/system/*) cat > "$T/etc/\$(basename "\$f")" ;; *) cat >/dev/null ;; esac ;;
  true) exit 0 ;;
  *) echo "[sudo simulado] \$*" >> "$T/llamadas.log" ;;
esac
EOF
for c in systemctl journalctl usermod; do printf '#!/usr/bin/env bash\necho "[%s simulado] $*" >> "%s/llamadas.log"\n[ "%s" = systemctl ] && [ "${1:-}" = is-active ] && exit 0\nexit 0\n' "$c" "$T" "$c" > "$T/bin/$c"; done
chmod +x "$T/bin/"*
export HOME="$T/home" PATH="$T/bin:$PATH"
cd "$T/pkg"
bash instalar-puente.sh > "$T/salida.txt" 2>&1 || { cat "$T/salida.txt"; echo "FALLO el instalador"; exit 1; }
cut -c1-170 "$T/salida.txt" | grep -E "^==|OK|!  |LISTO"
echo "--- archivos instalados:"; ls -l "$T/home/florasense-cuarta/" | awk 'NR>1{print $1, $NF}'
echo "--- servicio generado:"; cat "$T/etc/florasense-cuarta.service" | sed 's/^/   /'
echo "--- llamadas al sistema:"; cat "$T/llamadas.log" | cut -c1-120 | sed 's/^/   /'
grep -q "ExecStart=/usr/bin/python3 -u $T/home/florasense-cuarta/puente-nube.py" "$T/etc/florasense-cuarta.service"
[ "$(stat -c %a "$T/home/florasense-cuarta/cuarta.env")" = 600 ]
echo "--- reinstalar (idempotente):"; bash instalar-puente.sh >/dev/null 2>&1 && echo "OK segunda ejecucion"
echo "--- desinstalar:"; bash instalar-puente.sh --desinstalar 2>&1 | grep -E "OK|servicio"
echo "OK: instalador probado (simulado)"
