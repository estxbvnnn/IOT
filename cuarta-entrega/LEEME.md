# Cuarta entrega — Invernaderos IoT: nodo a nodo y a la nube, sin Raspberry

> **MODO PRINCIPAL (nodo a nodo, igual que el compañero que ya presentó):** una sola placa por invernadero (`firmware/nodo/nodo.ino`, perfil 3 «nodo directo»).
> Cada placa mide, **sube sola a la nube por WiFi/HTTPS** y **se habla con la placa pareja por ESP-NOW** (JSON plano corto, formato del profe: `id,t,h,s,v,i,p,fh,hf,cpu,up,seq,ch,nb,fw,rssi,b,ver`).
> Lo que oye de la pareja lo sube también a la nube. **No hay concentrador ni Raspberry.** Lo de «concentrador» más abajo es el modo anterior (2 placas), que sigue compilando.
>
> ```
> placa A (invernadero, sensores + WiFi) <--ESP-NOW JSON plano--> placa B (otro invernadero / compañero)
>       | HTTPS POST /relay (cifrado rsa1)                              | HTTPS POST /relay
>       +-----------> AWS API Gateway -> Lambda -> RDS <----------------+      (y cada una sube lo de su pareja a /socio/pareja)
> ```
> Cargar: `.\cargar-placas.ps1 -Ssid "WiFi" -Clave "clave" [-Nombre INVERNADERO_2] [-MacPareja AA:BB:CC:DD:EE:FF]` · Paquetes para compilar a mano (el tuyo y el del compañero):
> `.\armar-paquete-parejas.ps1 -Ssid "WiFi" -Clave "clave"` → `paquete-parejas\mio\nodo` y `paquete-parejas\otro.zip`.
> **Las dos placas deben estar en el MISMO WiFi** (ESP-NOW usa el canal del router). Sin `-MacPareja` se hablan por broadcast (también funciona).
> **Pendiente de la nube (2-dic noche):** el dominio de la API dejó de existir (el lab de AWS Academy se reinició): hay que recrear/desplegar la nube con credenciales nuevas
> (`invernadero-iot/aws/todo.sh` y luego `bash nube/desplegar-nube.sh`), actualizar `.nube.env` (URL y API key) y regenerar los paquetes.

El profe pidió: un solo coordinador que arme la red y se conecte directo a la nube; datos por invernadero según la infografía
(`node_id, mac, boot_id, firmware, temperature, humidity, status, last_seen, voltage, current_ma, power_mw, free_heap,
heap_fragmentation, cpu_mhz, uptime, sequence, channel, neighbor_count, forwarded_messages, rssi`) y un dashboard como su prototipo.

```
nodo (ESP8266, sensores)  --ESP-NOW cifrado (rsa1)-->  CONCENTRADOR (ESP8266 + WiFi)  --HTTPS POST /relay-->  AWS API Gateway -> Lambda -> RDS
nodo de otro grupo (INVERNADERO_1) --ESP-NOW (RSA-1024)--> el concentrador lo abre --HTTPS POST /socio-->  (misma Lambda)
                                                              Página del profe, con datos reales:  GET /   (lee GET /api/nodos cada 3 s)
```

- **Página (dashboard):** https://9mlppczpl5.execute-api.us-east-1.amazonaws.com/
- **Seguridad:** el mensaje del nodo viaja cifrado de extremo a extremo (RSA-2048 OAEP + AES-256-GCM, formato `rsa1:` de la práctica; solo la Lambda tiene la clave privada).
  El concentrador **no lo abre**, solo lo reenvía. Tramo WiFi→AWS por HTTPS con el certificado validado contra Amazon Root CA 1 (hora por NTP) y cabecera `x-api-key`.
  La respuesta vuelve cifrada con la clave de sesión de esa petición. La Lambda rechaza: sin api key (403), texto en claro, mensaje alterado, otra clave, tema/ID distinto (reinyección), JSON inválido (400).
- **Voltaje / corriente / potencia son una ESTIMACIÓN** del firmware (3,30 V · 72 mA base + 68 mA con el relé de la bomba encendido). El ESP8266 no mide corriente; la página lo dice en el pie.

## Qué se probó y qué NO

| Probado | Cómo |
|---|---|
| Nube completa en AWS real (HTTPS → Lambda → RDS → página) | `node simulador/simulador.mjs` (nodo + concentrador simulados) y `node nube/probar-nube.mjs`: HTTP 200, respuesta cifrada abierta, datos en `/api/nodos` |
| Rechazos de seguridad | `node nube/probar-local.mjs` |
| El JSON que arma el firmware lo entiende la nube (22 campos, 4 fragmentos ESP-NOW de 6 posibles) y el JSON corto de la pareja (195 B de 250, 18 claves del formato del profe) | `node nube/probar-formato-firmware.mjs`, `node nube/probar-local.mjs` |
| Ruta de la Pi (`/ingest`) sigue viva | `invernadero-iot/aws/probar.mjs` → 200 / 403 / 400 |
| Los firmwares compilan (nodo directo 61 % RAM estática; modo 2 placas: concentrador 64 %, ConcentradorUSB 67 %) y el paquete del compañero compila tal cual se entrega | `.\cargar-placas.ps1 -SoloCompilar`, `-Placa Ambas -SoloCompilar` |
| **NO probado en hardware** | no había placas: el TLS del ESP8266 (memoria libre ~28 KB, buffer 6 KB), el canal WiFi y el alcance ESP-NOW se verifican al cargar (ver «Si algo falla») |

## Día de la entrega — nodo a nodo (en orden)

1. Nube arriba (ver «Pendiente de la nube») y `.nube.env` al día. Encender el lab de AWS Academy.
2. `.\armar-paquete-parejas.ps1 -Ssid "WiFiDeLaSala" -Clave "clave" [-NombreOtro INVERNADERO_2]` y mandar `paquete-parejas\otro.zip` al compañero (lleva su `LEEME-CARGAR.txt`).
3. Cada uno carga su placa (Arduino IDE → `nodo
odo.ino`, o `.\cargar-placas.ps1 -Ssid ... -Clave ...`). Monitor serie 115200: `WiFi OK`, `>> envio`, `<< respuesta recibida (servidor, directo): HTTP 200`, `PAREJA >> ...`, `<< PAREJA aa:bb..: {...} -> nube HTTP 200`.
4. En la página deben verse los dos invernaderos. Con el compañero del otro grupo (Víctor): su placa debe tener nuestra MAC en `PEER_MAC` (o broadcast) y estar en el mismo WiFi.
5. Ensayo sin placas: `node simulador/simulador.mjs` (nuestro nodo por `/relay` + la pareja en formato corto por `/socio/pareja`).

## Modo anterior de 2 placas (concentrador) — día de la entrega

1. **Encender el laboratorio de AWS Academy** (Start Lab) y esperar el punto verde. Con el lab apagado todo responde HTTP 500.
   Comprobar: abrir la página (debe verse con 0 invernaderos) o `node nube/probar-nube.mjs` (borrar después, ver «Mantenimiento»).
2. **Ensayo sin placas:** `node simulador/simulador.mjs` → en la página aparecen INVERNADERO_3 (nuestro, con corriente/potencia/RAM…) e INVERNADERO_1 (de otro grupo). Opciones: `--caer INVERNADERO_1:60` (sale «Sin comunicación»), `--bomba INVERNADERO_3:30` (sube la corriente).
3. **Cargar el concentrador** (una placa por USB, Monitor Serie del IDE cerrado, cable de datos):
   `.\cargar-placas.ps1 -Placa Concentrador -Ssid "RedDeLaSala" -Clave "clave" -Monitor`
   Debe mostrar `WiFi OK ... canal N`, `hora sincronizada` y `[NUBE] ... subidas ok`.
4. **Cargar el nodo:** `.\cargar-placas.ps1 -Placa Nodo` (y alimentarlo). El WiFi debe ser de **2,4 GHz**.
   **El canal del router debe ser el 6**, o cargar *ambas* placas con `-Canal N` (N = el que dice el concentrador). Con N ≠ 6 los nodos de otros grupos (fijos en 6) no se oyen.
5. En la serie del concentrador: `<< datos de nodo-xxxxxx (seq …): los subo yo` → `>> subido via mi … respuesta difundida`. En la página: la tarjeta con **ACTIVO · RECIBIENDO TELEMETRÍA**.
6. Segundo invernadero: el nodo del otro grupo debe mandar a la MAC del concentrador `A4:CF:12:FE:F2:CC` (directorio de Victor); aparece como INVERNADERO_1 con los campos que ellos mandan (los demás en «—»).

MAC esperadas: concentrador `A4:CF:12:FE:F2:CC`, nodo `FC:F5:C4:AA:64:90` (el script avisa si la placa conectada es otra).

## Si algo falla

| Síntoma | Causa probable |
|---|---|
| Serie: `NUBE: error -1 … TLS: …` o `heap libre` bajo | memoria para TLS: bajar `NUBE_RX_BUF` a 4096 en `concentrador.ino`, o `NUBE_VALIDAR_TLS 0` (el mensaje sigue cifrado de extremo a extremo) |
| `HTTP 403` | API key distinta: la correcta está en `.nube.env`; `cargar-placas.ps1` la pone sola |
| `HTTP 500` / página sin datos | lab de AWS apagado o caducado; iniciarlo |
| `HTTP 400` | clave pública distinta (nodo cargado con otra clave) → recargar con `cargar-placas.ps1` |
| `WiFi: no conecta (estado 1)` | red de 5 GHz o nombre mal escrito; estado 4 = clave mala |
| Concentrador conecta pero no llegan nodos | canal distinto (ver paso 4) o nodo demasiado lejos |
| El nodo repite «sin respuesta … reintento por radio» | el concentrador no alcanzó a subir; ver su serie |
| Página en blanco / «No se pudo leer la API» | la API respondió error; abrir `/api/nodos` |

## Mantenimiento de datos (solo con credenciales AWS; por HTTP no se puede)

```bash
aws lambda invoke --function-name florasense-receptor --region us-east-1 --cli-binary-format raw-in-base64-out \
  --payload '{"mantenimiento":"vaciar"}' salida.json            # borra toda la telemetría (también: "borrar" + "node_id", "resumen", "borrar_pruebas_pi")
```

Redesplegar la nube (cambios en `nube/`): con las credenciales del lab en el entorno, `bash nube/desplegar-nube.sh` (necesita `nube/private.pem`, que NO está en git: respaldarlo).
Credenciales de AWS Academy: caducan; se pegan de nuevo desde *AWS Details* del lab. Región de los recursos: **us-east-1**.

## Raspberry Pi (modo respaldo, listo para instalar)

El profe dijo «sin Raspberry», así que el camino principal no la usa. Pero la Pi queda **lista como respaldo** con la misma nube y los mismos nodos
(sirve si el WiFi de la sala no deja salir al ESP, o si piden mostrar la Pi): el concentrador va por **USB** a la Pi y la Pi sube a AWS.

```
nodo --ESP-NOW cifrado--> concentrador (firmware ConcentradorUSB) --USB--> Pi: servicio florasense-cuarta (pi/puente-nube.py) --HTTPS /relay--> AWS (misma página)
```

Instalar (la Pi encendida, con SSH y en la misma red que el PC; sin Docker, solo Python 3 que ya trae Raspberry Pi OS):
1. `.\desplegar-pi-cuarta.ps1 -Destino iot@<ip-de-la-Pi>` (con `-ClaveSudo clave` si sudo la pide; SSH pide la clave de la Pi y la escribe usted). Copia el programa, deja la API key en la Pi con permiso 600 y crea el servicio `florasense-cuarta` que arranca solo.
2. `.\cargar-placas.ps1 -Placa ConcentradorUSB` y enchufar esa placa a la Pi con cable de **datos**. **No** cargar el concentrador de WiFi en este modo.
3. En la Pi: `bash ~/florasense-cuarta-pkg/estado.sh` (o `journalctl -u florasense-cuarta -f`). Esperado: `PUERTO_ABIERTO /dev/ttyUSB0`, `CONCENTRADOR_VIVO`, y por cada mensaje `RELAY_SUBIDO nodo-xxxxxx seq N HTTP 200`.
   Fallas con causa en el propio registro: `RELAY_RECHAZADO` (403 api key · 400 clave del nodo distinta · 500 lab AWS apagado), `RELAY_SIN_RED`, `PUERTO_PERDIDO` (sin concentrador / sin permiso; reintenta solo).

Probado sin la Pi: puente contra la nube real con el simulador (`node simulador/simulador.mjs --serie | python3 pi/puente-nube.py --stdin`), **puerto serie real en Linux con un pseudo-terminal**
(`pi/probar-serie-pty.py`, en WSL: `@RX` → nube → `@TX` de vuelta por el mismo puerto), recuperación de errores (api key mala, sin red, líneas raras), el instalador con `sudo`/`systemctl` simulados
(`pi/probar-instalador.sh`: instala, es repetible, desinstala; el servicio generado se revisó) y el paquete de despliegue (`-SoloPreparar`, saltos de línea Linux).
**No probado:** la Pi real (servicio systemd real, permisos del USB, `ModemManager`) ni el firmware ConcentradorUSB en una placa. En el Pi 5 el USB se reinició con pendrive+mouse+teclado a la vez (visto el 18-nov): probar con la placa sola.
Con la Pi la tarjeta no trae «RSSI gateway» (no hay WiFi en el concentrador) y los nodos de otros grupos aparecen sin MAC.
El flujo **anterior** completo de la Pi (Docker, dashboard propio, página «Sistema») sigue en `entrega-usb/` y sube a `/ingest` de la misma nube (verificado el 2-dic: 200/403/400); su firmware lleva la clave de la Pi, no la de la nube: no mezclar con el de esta carpeta.

## Archivos

- `nube/` Lambda (`index.mjs` router, `telemetria.mjs` lógica, `dashboard.html` página) · `desplegar-nube.sh` · pruebas `probar-*.mjs` · `private.pem` (secreto, fuera de git) / `public.pem`
- `firmware/concentrador`, `firmware/nodo` (`.ino` + directorio de Victor; `config_local.h` y `clave_privada_nodo.h` quedan fuera de git) · `cargar-placas.ps1`
- `pi/` puente para la Raspberry (`puente-nube.py`, `instalar-puente.sh`, `estado.sh`) + pruebas · `desplegar-pi-cuarta.ps1`
- `simulador/simulador.mjs` · `.nube.env` (API key y URL; fuera de git)
