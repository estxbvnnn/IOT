#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
CUARTA ENTREGA - puente USB -> nube para la Raspberry Pi (modo RESPALDO: el concentrador va por USB a la Pi y la Pi sube a la nube).

  nodo --ESP-NOW cifrado--> concentrador (PERFIL 1, USB) --serie--> ESTE PROGRAMA (Pi) --HTTPS POST /relay/<id>--> AWS (misma nube de siempre)
                                    ^                                                       |
                                    +------------ @TX <respuesta cifrada> <------------------+

Solo biblioteca estandar de Python 3 (viene con Raspberry Pi OS): no hay que instalar nada. El puerto serie se maneja con termios.
No abre ningun mensaje: lo que sube es el texto «rsa1:...» tal como lo cifro el nodo (solo la Lambda tiene la clave privada).

Protocolo del concentrador (una linea por mensaje; lo que no empieza con '@' es depuracion y se ignora):
  concentrador -> Pi   @RX <origen-hex> <seq> <intento> <saltos> <via> <rsa1:...>
  Pi -> concentrador   @TX <origen-hex> <seq> <intento> <rsa1:...>

Configuracion (argumentos o variables de entorno o archivo cuarta.env junto al programa):
  PUENTE_URL       https://<api>.execute-api.<region>.amazonaws.com        PUENTE_API_KEY   la x-api-key de la nube
  PUENTE_PUERTO    /dev/ttyUSB0 (vacio = busca /dev/ttyUSB* y /dev/ttyACM*)
Prueba sin placa:   cat lineas.txt | python3 puente-nube.py --stdin       (lee @RX de la entrada estandar y escribe los @TX en la salida estandar)
Codigos de registro: PUENTE_INICIO, PUERTO_ABIERTO, PUERTO_PERDIDO, CONCENTRADOR_VIVO, RELAY_SUBIDO, RELAY_RECHAZADO, RELAY_SIN_RED, RELAY_DESCARTADO, RESUMEN
"""
import argparse
import glob
import os
import re
import select
import ssl
import sys
import time
import urllib.error
import urllib.request

RX = re.compile(r'^@RX ([0-9a-fA-F]{1,8}) (\d+) (\d+) (\d+) (\S+) (rsa1:\S+)$')
VIA_OK = re.compile(r'^[A-Za-z0-9_-]{1,40}$')


def cargar_env(ruta):
    cfg = {}
    try:
        with open(ruta, encoding='utf-8') as f:
            for linea in f:
                linea = linea.strip()
                if linea and not linea.startswith('#') and '=' in linea:
                    k, v = linea.split('=', 1)
                    cfg[k.strip()] = v.strip().strip('"')
    except OSError:
        pass
    return cfg


def log(codigo, msg=''):
    sys.stderr.write('%s %-18s %s\n' % (time.strftime('%F %T'), codigo, msg))
    sys.stderr.flush()


class Puente:
    def __init__(self, url, api_key, escribir_linea):
        self.url = url.rstrip('/')
        self.api_key = api_key
        self.escribir = escribir_linea            # funcion(str): manda una linea al concentrador
        self.ok = 0
        self.rechazados = 0
        self.sin_red = 0
        self.ctx = ssl.create_default_context()   # valida el certificado del API con los CA del sistema

    def subir(self, nodo_id, mensaje, via, saltos):
        """POST /relay/nodo-xxxxxx. Devuelve (codigo_http, cuerpo) o (0, error) si no hay red."""
        req = urllib.request.Request(
            '%s/relay/nodo-%06x' % (self.url, nodo_id), data=mensaje.encode('ascii'), method='POST',
            headers={'Content-Type': 'text/plain', 'x-api-key': self.api_key, 'X-Via': via, 'X-Saltos': str(saltos)})
        try:
            with urllib.request.urlopen(req, timeout=15, context=self.ctx) as r:
                return r.status, r.read().decode('utf-8', 'replace')
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode('utf-8', 'replace')[:80]
        except Exception as e:  # sin red, DNS, TLS, tiempo agotado
            return 0, '%s: %s' % (type(e).__name__, e)

    def atender(self, linea):
        linea = linea.strip()
        if linea.startswith('@HOLA'):
            log('CONCENTRADOR_VIVO', linea[5:].strip())
            return
        if not linea.startswith('@RX'):
            return
        m = RX.match(linea)
        if not m:
            log('RELAY_DESCARTADO', 'linea @RX con formato raro (%d caracteres)' % len(linea))
            return
        nodo_id, seq, intento, saltos, via, mensaje = int(m.group(1), 16), int(m.group(2)), int(m.group(3)), int(m.group(4)), m.group(5), m.group(6)
        if not VIA_OK.match(via):
            via = 'concentrador'
        t0 = time.time()
        codigo, cuerpo = 0, ''
        for intento_red in range(3):              # un fallo de red no pierde el mensaje: 3 intentos (1 s y 2 s de espera)
            codigo, cuerpo = self.subir(nodo_id, mensaje, via, saltos)
            if codigo != 0 and codigo < 500:
                break
            time.sleep(1 + intento_red)
        ms = int((time.time() - t0) * 1000)
        etiqueta = 'nodo-%06x seq %d' % (nodo_id, seq)
        if codigo == 200 and cuerpo.startswith('rsa1:'):
            self.ok += 1
            log('RELAY_SUBIDO', '%s HTTP 200 (%d ms) -> respuesta cifrada de vuelta al nodo' % (etiqueta, ms))
            self.escribir('@TX %06x %d %d %s' % (nodo_id, seq, intento, cuerpo))
        elif codigo == 0:
            self.sin_red += 1
            log('RELAY_SIN_RED', '%s %s (el nodo reintentara por radio)' % (etiqueta, cuerpo))
        else:
            self.rechazados += 1
            pistas = {403: 'api key distinta a la de la nube', 400: 'la nube no pudo abrirlo (clave publica distinta en el nodo, o mensaje danado)', 500: 'nube caida (laboratorio AWS apagado?)'}
            log('RELAY_RECHAZADO', '%s HTTP %d %s | %s' % (etiqueta, codigo, cuerpo[:40], pistas.get(codigo, '')))

    def resumen(self):
        log('RESUMEN', 'subidos %d | rechazados %d | sin red %d' % (self.ok, self.rechazados, self.sin_red))


# ---------------------------------------------------------------------------------------------- puerto serie (Linux)
def buscar_puerto(pedido):
    if pedido:
        return pedido
    c = sorted(glob.glob('/dev/ttyUSB*') + glob.glob('/dev/ttyACM*'))
    return c[0] if c else None


def abrir_serie(ruta):
    import termios
    fd = os.open(ruta, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    attr = termios.tcgetattr(fd)
    attr[0] = 0                                   # iflag
    attr[1] = 0                                   # oflag
    attr[2] = termios.CS8 | termios.CREAD | termios.CLOCAL   # cflag: 8N1, sin control de flujo
    attr[3] = 0                                   # lflag: crudo
    attr[4] = attr[5] = termios.B115200
    attr[6][termios.VMIN] = 0
    attr[6][termios.VTIME] = 0
    termios.tcsetattr(fd, termios.TCSANOW, attr)
    termios.tcflush(fd, termios.TCIOFLUSH)
    return fd


def bucle_serie(puente, ruta_pedida, parar):
    escritor = {'fd': None}

    def escribir(linea):
        fd = escritor['fd']
        if fd is None:
            return
        datos = (linea + '\n').encode('ascii')
        try:
            for i in range(0, len(datos), 256):   # en trozos: el buffer del ESP8266 es pequeno
                os.write(fd, datos[i:i + 256])
                time.sleep(0.02)
        except OSError as e:
            log('PUERTO_PERDIDO', 'no pude escribir: %s' % e)

    puente.escribir = escribir
    espera = 2
    while not parar():
        ruta = buscar_puerto(ruta_pedida)
        if not ruta or not os.path.exists(ruta):
            log('PUERTO_PERDIDO', 'no hay concentrador por USB (busco /dev/ttyUSB* y /dev/ttyACM*; ¿esta enchufado? ¿cable de datos?) | reintento en %d s' % espera)
            time.sleep(espera)
            espera = min(15, espera + 2)
            continue
        try:
            fd = abrir_serie(ruta)
        except Exception as e:
            log('PUERTO_PERDIDO', '%s: %s (¿permisos? el usuario debe estar en el grupo dialout o plugdev) | reintento en %d s' % (ruta, e, espera))
            time.sleep(espera)
            espera = min(15, espera + 2)
            continue
        espera = 2
        escritor['fd'] = fd
        log('PUERTO_ABIERTO', ruta)
        buf = b''
        try:
            while not parar():
                r, _, _ = select.select([fd], [], [], 1.0)
                if not r:
                    continue
                try:
                    datos = os.read(fd, 4096)
                except BlockingIOError:
                    continue
                if not datos:                     # el adaptador USB se fue
                    raise OSError('el puerto se cerro (placa desconectada)')
                buf += datos
                if len(buf) > 8192 and b'\n' not in buf:
                    buf = b''                     # basura sin saltos de linea: se descarta
                while b'\n' in buf:
                    linea, buf = buf.split(b'\n', 1)
                    puente.atender(linea.decode('ascii', 'replace'))
        except OSError as e:
            log('PUERTO_PERDIDO', '%s: %s | reintento en 2 s' % (ruta, e))
        finally:
            escritor['fd'] = None
            try:
                os.close(fd)
            except OSError:
                pass
        time.sleep(2)


def main():
    ap = argparse.ArgumentParser(description='Puente USB -> nube (cuarta entrega, respaldo con Raspberry Pi)')
    ap.add_argument('--url')
    ap.add_argument('--api-key')
    ap.add_argument('--puerto')
    ap.add_argument('--env', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'cuarta.env'))
    ap.add_argument('--stdin', action='store_true', help='prueba sin placa: lee @RX de stdin y escribe @TX en stdout')
    a = ap.parse_args()
    cfg = cargar_env(a.env)
    url = a.url or os.environ.get('PUENTE_URL') or cfg.get('PUENTE_URL') or cfg.get('URL_BASE')
    key = a.api_key or os.environ.get('PUENTE_API_KEY') or cfg.get('PUENTE_API_KEY') or cfg.get('API_KEY')
    puerto = a.puerto or os.environ.get('PUENTE_PUERTO') or cfg.get('PUENTE_PUERTO')
    if not url or not key:
        log('PUENTE_INICIO', 'FALTA PUENTE_URL / PUENTE_API_KEY (archivo %s o variables de entorno)' % a.env)
        return 2
    log('PUENTE_INICIO', 'nube %s | %s' % (url, 'entrada estandar (prueba)' if a.stdin else (puerto or 'puerto automatico')))
    puente = Puente(url, key, lambda l: None)
    try:
        if a.stdin:
            puente.escribir = lambda l: (sys.stdout.write(l + '\n'), sys.stdout.flush())
            for linea in sys.stdin:
                puente.atender(linea)
        else:
            bucle_serie(puente, puerto, lambda: False)
    except KeyboardInterrupt:
        pass
    puente.resumen()
    return 0


if __name__ == '__main__':
    sys.exit(main())
