#!/bin/sh
# Prueba en el PC (sin placa) de la región ORDENES de nodopruebasinyl69.ino: extrae el mismo código del sketch y lo ejecuta con gcc en Docker.
# Uso (desde esta carpeta):  sh probar-ordenes.sh
set -e
cd "$(dirname "$0")"
awk '/\/\* >>> ORDENES/{f=1} f{print} /\/\* <<< ORDENES/{f=0}' ../nodopruebasinyl69/nodopruebasinyl69.ino > region.inc
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W 2>/dev/null || pwd):/w" -w /w gcc:13 sh -c "g++ -std=c++17 -Wall -Wno-unused-function -Wno-unused-variable -o /tmp/po probar-ordenes.cpp && /tmp/po"
rm -f region.inc
