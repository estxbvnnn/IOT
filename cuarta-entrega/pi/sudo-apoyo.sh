# Se carga con «.» desde los demas scripts (no se ejecuta solo).
# Si sudo de esta Pi PIDE CLAVE y se dio SUDO_PASS (lo hace desplegar-pi.ps1 con -ClaveSudo), pone al principio del PATH un
# «sudo» temporal que entrega esa clave a sudo. No cambia la seguridad de la Pi (no toca /etc/sudoers) ni guarda la clave en
# disco: solo vive en el entorno de esta ejecucion. Sin SUDO_PASS, o si sudo no pide clave, no hace nada.
if [ -n "${SUDO_PASS:-}" ] && command -v sudo >/dev/null 2>&1 && ! sudo -n true 2>/dev/null; then
  SUDO_REAL="$(command -v sudo)"
  SUDO_APOYO_DIR="$(mktemp -d)"
  printf '#!/bin/sh\nprintf "%%s\n" "$SUDO_PASS" | exec "%s" -S -p "" "$@"\n' "$SUDO_REAL" > "$SUDO_APOYO_DIR/sudo"
  chmod +x "$SUDO_APOYO_DIR/sudo"
  export SUDO_PASS PATH="$SUDO_APOYO_DIR:$PATH"
  trap 'rm -rf "$SUDO_APOYO_DIR"' EXIT
fi
