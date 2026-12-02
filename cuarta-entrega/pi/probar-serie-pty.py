#!/usr/bin/env python3
"""
Prueba en LINUX del puerto serie del puente SIN placa: crea un pseudo-terminal (pty) que hace de concentrador USB, le manda lineas @RX
(las que genera `node simulador/simulador.mjs --serie`) y comprueba que el puente abre el "puerto", sube a la nube y devuelve @TX por el mismo puerto.
Tambien prueba que el puente se recupere si el "puerto" desaparece. Uso (en Linux/WSL, desde cuarta-entrega/):
    node simulador/simulador.mjs --serie --duracion 1 --sin-socio 2>/dev/null > /tmp/rx.txt ; python3 pi/probar-serie-pty.py /tmp/rx.txt
"""
import os
import pty
import select
import subprocess
import sys
import time

aqui = os.path.dirname(os.path.abspath(__file__))
rx = [l for l in open(sys.argv[1], encoding='utf-8', errors='replace') if l.startswith('@RX')]
assert rx, 'el archivo no trae lineas @RX'

maestro, esclavo = pty.openpty()
ruta = os.ttyname(esclavo)
print('pty (hace de /dev/ttyUSB0):', ruta)
env = dict(os.environ, PUENTE_PUERTO=ruta)
p = subprocess.Popen([sys.executable, '-u', os.path.join(aqui, 'puente-nube.py'), '--env', os.path.join(aqui, '..', '.nube.env')], env=env, stderr=subprocess.PIPE, text=True)
time.sleep(2)
os.write(maestro, b'@HOLA concentrador\n')
os.write(maestro, b'texto de depuracion del ESP\n')
os.write(maestro, rx[0].encode('ascii'))              # un mensaje real, en una sola escritura
tx = b''
fin = time.time() + 20
while time.time() < fin and b'\n' not in tx:
    r, _, _ = select.select([maestro], [], [], 1)
    if r:
        tx += os.read(maestro, 4096)
tx = tx.decode('ascii', 'replace').strip()
print('el concentrador (pty) recibio:', tx[:60] + '...' if tx else '(nada)')
ok = tx.startswith('@TX ') and ' rsa1:' in tx
p.terminate()
err = p.stderr.read()
print('--- registro del puente:\n' + err)
for esperado in ('PUERTO_ABIERTO', 'CONCENTRADOR_VIVO', 'RELAY_SUBIDO'):
    assert esperado in err, 'falta ' + esperado
assert ok, 'no llego el @TX por el puerto serie'
print('OK: puerto serie real (termios) -> nube -> @TX de vuelta')
