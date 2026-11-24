# FloraSense · paquete de entrega (USB)

```
multigrupo/    firmware de las placas (concentrador y nodo), siempre con el directorio de MAC de los grupos → ver multigrupo/LEEME.md
leer-mac/      sketch que SOLO muestra la MAC de la placa (para armar el directorio entre grupos en la sala)
pc/            concentrador en el PC Windows, revision previa (revisar-todo) y demo de ataques
pi/            lo que se instala en la Raspberry Pi (Docker)
desplegar-pi.ps1     instala la Pi desde un PC Windows por SSH
aws-consultas.md     consultas para comprobar los datos en AWS
PLAN-DE-ENTREGA.md   guion del día
```
**Este USB tiene claves y la API key de AWS: no lo dejes ni lo subas a ningún lado.** Usa SOLO los `.ino` de aquí con esta Pi: llevan su clave pública.

## Qué firmware usar
Todo es **multigrupo**: canal 6, mismo directorio de claves (`directorio_publico.h` + `clave_privada_nodo.h`, generados con las MAC de todos; ver `leer-mac/`) y formato de Víctor.
- `multigrupo/concentrador/` → la placa USB (en el PC o en la Pi).
- `multigrupo/Invernadero_3_adaptado/` → el nodo con nuestros pines y el directorio actual (el que se usa hoy).
- `multigrupo/nodo/` → nodo genérico, si hace falta otro.

## La Pi (dos formas)
**1. Desde un PC Windows** (PC y Pi en la misma red; la Pi con internet):
```powershell
cd <USB>\ENTREGA-USB
.\desplegar-pi.ps1 -Destino iot@iot.local -ClaveSudo iot
```
Pide la clave de la Pi una vez (para instalar la llave SSH), copia `pi/` y ejecuta la instalación. Si `sudo` de la Pi pide clave, `-ClaveSudo` se la entrega al instalador solo durante esa ejecución (no cambia ni guarda nada en la Pi); si la omites, la pregunta.

**2. Directo en la Pi** (USB enchufado a la Pi):
```bash
cp -r /media/*/*/ENTREGA-USB/pi ~/florasense
cd ~/florasense && bash instalar-pi.sh      # si sudo pide clave, la pregunta; o:  SUDO_PASS=iot bash instalar-pi.sh
```
Al final muestra la dirección del dashboard (`http://<ip-de-la-pi>:3000`) y el administrador (`superadmin@invernadero.local`; contraseña en `~/florasense-credenciales.txt`).
Si la Pi tenía el sistema anterior (`~/invernadero-iot`), el instalador lo respalda y lo detiene solo, sin borrar datos.

La Pi lleva **todo menos el concentrador**: PostgreSQL local + dashboard + pasarela (puerto 3100) + copia a Supabase + envío a AWS cada 5 s (origen `pi-entrega`), con el modo abierto activado. **El concentrador NO se conecta a la Pi** (el USB de la Pi no le da energía estable): va en el PC (sección siguiente) y manda los datos a la pasarela de la Pi por la red. `entrega.env` lleva `CONCENTRADOR_EN_PC=1`; con `0` el instalador intentaría conectarlo a la Pi (`bash conectar-concentrador.sh`).

## Internet desde el PC (hotspot de Windows)
Hotspot del PC (Configuración → Red e internet → Zona con cobertura inalámbrica móvil, **banda 2,4 GHz**): nombre `Wifuuv2`, clave `<clave de WIFI_PASS en pi/entrega.env>` (guardados en `pi/entrega.env`).
- **Pi a esa red** (con cable o SSH a la Pi): `bash arreglar-wifi.sh -e` (o `-s Wifuuv2 -p <clave de WIFI_PASS en pi/entrega.env>`). Desde el USB sin entrar a la Pi: poner la red en `wpa_supplicant.conf` de la partición `boot`.
- **IP de la Pi:** con el hotspot es `192.168.137.x` (se ve en la misma pantalla de Windows, lista de dispositivos). Esa IP va en `desplegar-pi.ps1 -Destino iot@192.168.137.x`. `iot.local` también suele funcionar.
- **El lanzador del concentrador ya no necesita la IP:** busca la Pi solo (`iot.local`, dispositivos del hotspot `192.168.137.x`, IP antigua). Si no la encuentra usa el stack local; `-PiIp 192.168.137.x` la fuerza.

## Empezar de cero (orden del día)
1. **Pi:** desde el PC, con el USB puesto:
   ```powershell
   cd <USB>\ENTREGA-USB
   .\desplegar-pi.ps1 -Destino iot@<ip-de-la-pi> -Limpiar -ClaveSudo <clave>
   ```
   `-Limpiar` apaga y **elimina** el FloraSense que hubiera en la Pi (contenedores, base de datos, `.env` y credenciales viejas) y lo instala de nuevo. **No toca otros contenedores** (los `riego-*`). Para ver qué borraría sin borrar: en la Pi, `bash ~/florasense/limpiar-pi.sh --simular` (con `--imagenes` también borra las imágenes y la reinstalación tarda más).
2. **Concentrador:** a un puerto USB del PC → `pc\iniciar-concentrador-pc.bat`.
3. **Nodo propio:** alimentado (cargador USB o PC) con `multigrupo/Invernadero_3_adaptado`.
4. **Víctor:** que encienda su nodo y su concentrador (canal 6, mismo directorio). En el dashboard de la Pi aparecen `INVERNADERO_3` (nuestro) e `INVERNADERO_1` (Víctor).

## Concentrador en el PC (es la forma de uso)
La placa concentrador va por USB al **PC Windows** (misma red que la Pi) y el puente corre ahí; los datos se suben por red a la pasarela de la Pi (`http://<ip-de-la-pi>:3100`, puerto ya abierto) y la Pi los guarda, los muestra y los envía a AWS. Si la Pi no responde, el lanzador usa el stack local del PC. El PC debe quedar encendido con el lanzador abierto mientras dure la demostración.
```powershell
cd <USB>\ENTREGA-USB\pc
.\iniciar-concentrador-pc.ps1                 # o doble clic en iniciar-concentrador-pc.bat
.\iniciar-concentrador-pc.ps1 -Pasarela pi    # fuerza la Pi (-Pasarela local = stack Docker del PC)
```
- Reconoce la placa **por MAC** (`A4:CF:12:FE:F2:CC`, cambia con `-Mac`), porque el número COM cambia en cada reconexión. Si el cable se cae, vuelve a buscarla solo.
- Necesita Node.js y el Arduino IDE con soporte ESP8266 (usa su `esptool`). La primera vez instala las dependencias del puente (internet, 1-3 min).
- Si no hay Pi ni stack local, avisa y sale; el stack local se levanta con `docker compose up -d` dentro de `pi\`.
- El puente hace un pulso de reset al abrir el puerto: con los adaptadores FTDI las placas quedaban mudas sin él.
- **Datos de otros grupos (formato de Víctor):** el concentrador convierte su mensaje a la trama del dashboard. El suelo que manda Víctor ya es un porcentaje; se guarda como lectura equivalente (`1023 − % × 10,23`) para que el dashboard muestre **el mismo %**. Su lectura cruda no es real (queda cerca de 0).
- **Órdenes a nodos de otros grupos: DESACTIVADAS** (acordado con Víctor: sus nodos son solo lectura; las órdenes del dashboard valen únicamente para nuestro nodo). Está en `multigrupo/concentrador/concentrador.ino` → `ORDENES_A_OTROS_GRUPOS 0`; con `1` se reenviarían por radio (formato de Víctor, sin probar con su hardware). **Reflashea el concentrador** con este sketch (la placa que está puesta aún lleva la versión que sí las reenvía).

## Comprobación rápida
1. Dashboard abierto → el invernadero del nodo aparece solo en ~10 s.
2. «Regar ahora» (20 s) → llega a *Ejecutada* y la bomba gira.
3. AWS (CloudShell): consultas en `aws-consultas.md` (en esta misma carpeta). Antes de presentar: `truncate iot_lecturas, iot_lotes;`.

## Antes de presentar (2 comandos, desde el PC)
```powershell
cd <USB>\ENTREGA-USB\pc
.\revisar-todo.bat      # OK / AVISO / FALLA de toda la cadena: PC, Pi, concentrador, servicios de la Pi, hora, disco y AWS
.\demo-ataques.bat      # manda 6 ataques a la Pi y muestra que los 6 se bloquean (luego: Sistema → Registros → Avisos)
```
Ambos buscan la Pi solos (o `-PiIp 192.168.137.x`). `revisar-todo` entra a la Pi por SSH con la llave que instaló `desplegar-pi.ps1` (sin clave); `-SinSsh` lo omite. `demo-ataques` necesita haber abierto una vez el lanzador del concentrador (instala las dependencias).

**Cifrado obligatorio:** la Pi solo acepta mensajes `rsa1:` (`MQTT_CIFRADO=exigir-rsa`, lo escribe el instalador). Antes aceptaba también texto claro y Base64: un intruso podía crear invernaderos falsos (comprobado con `demo-ataques`). Nuestro nodo y los datos de otros grupos llegan siempre como `rsa1:`, no les afecta. Si la Pi ya estaba instalada sin `-Limpiar`, cambie esa línea en `~/florasense/.env` y `docker compose up -d gateway`.

## Página «Sistema» del dashboard (cifrado, conexiones y registros)
Menú **Sistema** (mismo permiso que la Bitácora). Se actualiza sola cada 5 s y tiene tres vistas:
- **Cifrado y datos:** por cada mensaje REAL que llega de un nodo (nuestro o de otro grupo): lo que viajó cifrado (RSA-2048 + AES-256-GCM), las 4 partes del sobre (clave envuelta, nonce, texto cifrado, etiqueta), la clave de sesión recuperada (solo su huella), la verificación de la etiqueta, el **mensaje final** con sus campos y la respuesta que vuelve cifrada. Nunca muestra claves ni tokens.
  Para los nodos de **otro grupo** (Víctor) aparece además el **tramo de radio**: su paquete de 221 bytes (RSA-1024 + AES-256-CBC), cómo lo abre nuestro concentrador con nuestra clave privada, los 64 bytes descifrados y la conversión a nuestra trama. Lo informa el concentrador (línea `@CIFRA` por USB) → **requiere el concentrador reflasheado con el sketch de este USB**.
- **Conexiones:** diagrama en vivo de la cadena (nodos → malla → concentrador → pasarela → base → AWS / Supabase) con una luz por tramo, y la actividad de cada sistema y de cada nodo en las últimas 24 h.
- **Registros:** todos los eventos de todos los sistemas, con filtros por sistema, nivel y nodo. El puente del PC manda sus líneas a la pasarela (`POST /evento`), así que también salen aquí. Se guardan ≈5 000 eventos (se recorta solo).

## Ver qué pasa (logs y diagnóstico)
Todo deja registro con un código al principio de cada línea, para ver en qué punto de la cadena se cortó (nodo → malla → concentrador → pasarela → base → AWS):
```bash
bash eventos.sh          # en vivo: nodos que se conectan/desconectan, tramas reenviadas por otro nodo, órdenes, concentrador, AWS
bash eventos.sh 30m      # lo ocurrido en los últimos 30 min
bash eventos.sh -p       # solo problemas
bash diagnostico.sh      # informe completo (estado, puertos, USB, logs); queda en ~/florasense-diagnostico.txt
```
Registros fijos: `~/florasense-instalacion.log` (la instalación) y `docker compose logs <servicio>`.
Códigos: `NODO_CONECTADO/RECONECTADO/DESCONECTADO` · `TRAMA_RETRANSMITIDA` (llegó por varios saltos) · `TRAMA_RECHAZADA/DESCARTADA` (con el motivo y qué hacer) · `ORDEN_ENVIADA/CONFIRMADA` · `CFG_ENVIADA` ·
`CONCENTRADOR_CONECTADO/DESCONECTADO` · `PUERTO_ABIERTO/ERROR` · `UPLINK_ENVIADO/ERROR/RESTABLECIDO` · `BASE_NO_RESPONDE/RESTABLECIDA` · `RESUMEN` (cada minuto).
Un nodo se da por desconectado a los 90 s sin tramas (`NODO_SIN_SENAL_S` en `.env`).

## Si algo no va
| Síntoma | Qué hacer |
|---|---|
| La instalación falla al construir | Revisa internet y repite el comando (reanuda sin borrar nada). |
| El nodo no aparece | ¿El lanzador del PC (`pc\iniciar-concentrador-pc.bat`) está abierto y dice «Concentrador en COMx»? En la Pi: `bash eventos.sh`. Mismo CANAL (6) en todas las placas. |
| `descifrado_fallido` en el gateway | La placa lleva otra clave pública: usa SOLO los `.ino` de este USB. |
| `UPLINK_ERROR … HTTP 500 «Internal Server Error»` | AWS no responde (Lambda caída o laboratorio de AWS Academy detenido): inicia el laboratorio y revisa la función Lambda en CloudWatch. La Pi sigue funcionando y manda lo acumulado cuando AWS vuelva. |
| La Pi no conecta al WiFi o no tiene internet | En la Pi: `bash arreglar-wifi.sh` (o `-s "Red" -p "clave"` para conectar). Arregla pais, bloqueo, ahorro de energia, servicio y DNS; registro en `~/florasense-wifi.log`. |
| Dos placas con el mismo nombre | Se mezclan en un invernadero: `NOMBRE_NODO` distinto en cada una. |
| Invernaderos viejos en el dashboard | `docker compose --profile tools run --rm eliminar` (lista); con códigos + `--yes` los borra. |
