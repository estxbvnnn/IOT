# Plan de entrega en la Raspberry Pi

Supuesto: la placa real es el **concentrador** (CANAL 6), ya programada desde un PC antes de salir. **Firmware: `multigrupo/concentrador/concentrador.ino`** (con el directorio de MAC de los tres grupos; el concentrador va en el PC o en la Pi). Los nodos propios son simulados; los de otros grupos llegan por ESP-NOW si ya acordamos el directorio.

## En la sala, con los otros grupos (multigrupo)
1. Cada grupo sube `leer-mac/leer-mac.ino` a sus placas (Monitor Serie 115200) y anota la **MAC** y el **rol** (nodo / concentrador) de cada una; rotular las placas.
2. Se arma UN directorio con la calculadora de Víctor (canal 6, RSA-1024) o con `multigrupo/generar-directorio.mjs`; salen `directorio_publico.h` (igual para todos) y una `clave_privada_<placa>.h` por placa.
3. Copiar a `multigrupo/nodo/` o `multigrupo/concentrador/` el directorio y la clave de ESA placa (renombrada `clave_privada_nodo.h`), poner `NOMBRE_NODO` / `CONCENTRADOR_PROPIO`, compilar y subir.
4. Acordar que el firmware de Víctor mande a TODOS los concentradores del directorio (hoy solo manda al primero).

## Antes de salir de casa (checklist)
- [ ] **Laboratorio de AWS Academy encendido, y reiniciarlo justo antes de presentar.** La sesión del laboratorio CADUCA a las pocas horas: cuando caduca, todo el endpoint (hasta con API key mala) responde HTTP 500 (pasó la noche del 17-nov). Mira el reloj del laboratorio y, si queda poco, vuelve a iniciarlo. Al reiniciarlo puede cambiar el endpoint: compáralo con `AWS_UPLINK_URL` en `pi/entrega.env`. La Pi no pierde nada mientras AWS está caído: guarda todo y lo sube cuando vuelve (`UPLINK_RESTABLECIDO`).
- [ ] En CloudShell: `truncate iot_lecturas, iot_lotes;` (borra las filas de prueba).
- [ ] La placa concentrador **ya cargada** con el `.ino` de este USB (lleva la clave pública correcta).
- [ ] USB con `ENTREGA-USB` completa (tiene claves y la API key de AWS: no la dejes).
- [ ] Llevar: cable USB **de datos** para la placa, fuente de la Pi, cable de red (o clave del WiFi), hotspot del celular de respaldo, tu PC con cargador.

## 1. Llegada (45–60 min antes)
1. Enciende la Pi y conéctala a la misma red que tu PC. Anota su IP (en la Pi: `hostname -I`) o prueba `iot.local`.
2. Confirma internet en la Pi: `ping -c 2 1.1.1.1` (la instalación descarga Docker e imágenes).

## 2. Instalar — dos formas
**A. Desde tu PC (recomendada; yo también puedo operar la Pi así):**
```powershell
cd <USB>\ENTREGA-USB
.\desplegar-pi.ps1 -Destino iot@iot.local -ClaveSudo iot       # o iot@<IP>
```
Usuario `iot`; el `sudo` de la Pi pide clave (`iot`): `-ClaveSudo` se la da al instalador solo mientras corre. Pide la clave de la Pi **una sola vez** (`iot`), copia el paquete y ejecuta el instalador. Si algo falla dice en qué paso, por qué y qué hacer; todo queda en `%TEMP%\florasense-desplegar.log`.
Si dice que *la huella SSH cambió*: `ssh-keygen -R iot.local` y repite.

**B. Directo en la Pi:**
```bash
cp -r /media/*/*/ENTREGA-USB/pi ~/florasense   # si no se monta: lsblk y sudo mount /dev/sda1 /mnt
cd ~/florasense && bash instalar-pi.sh
```
Debe terminar en `== LISTO` con la dirección del dashboard y el administrador (contraseña en `~/florasense-credenciales.txt`). Si falla, vuelve a ejecutarlo: reanuda sin borrar nada. Respalda y detiene el sistema anterior (`~/invernadero-iot`) sin borrar datos.

## 3. Concentrador (en el PC, NO en la Pi)
1. Enchufa la placa por USB al **PC Windows**, en la misma red que la Pi.
2. En el PC: `ENTREGA-USB\pc\iniciar-concentrador-pc.bat` → debe decir «Pasarela: http://<ip-de-la-pi>:3100» y «Concentrador en COMx».
3. En la Pi: `bash eventos.sh` → deben aparecer `NODO_CONECTADO` y `MALLA: trama … HTTP 200` (los datos llegan por la red desde el PC).

## 4. Comprobar
- `docker compose ps` → todo `healthy`.
- Desde tu PC: `http://<ip-de-la-pi>:3000` e inicia sesión.
- `bash eventos.sh -p` → si no muestra problemas, todo bien.

## 5. Datos
- `docker compose --profile simulador up -d simulador` → en ~10 s aparecen invernaderos simulados (`NODO_CONECTADO`).
- AWS (CloudShell): `select count(*) from iot_lecturas;` debe subir cada ~5 s. En la Pi: `UPLINK_ENVIADO` en `bash eventos.sh`.

## 6. Demo (~10 min)
1. Arquitectura con el diagrama.
2. Dashboard en vivo: mapa y tarjetas de los invernaderos.
3. «Regar ahora» sobre un invernadero simulado (llega en el siguiente reporte, hasta 30 s): en cola → entregada → ejecutada (`ORDEN_ENVIADA` → `ORDEN_CONFIRMADA`).
4. Mostrar los logs: `bash eventos.sh` (nodos que se conectan y desconectan, tramas reenviadas por otro nodo, AWS).
5. AWS: la consulta con los mismos datos.
6. Sin internet: desconecta la Pi de la red; el dashboard sigue. Al volver, lo acumulado sube a AWS (`UPLINK_RESTABLECIDO`).

## Ver qué pasa / si algo falla
`bash eventos.sh` (en vivo; `30m` = último rato; `-p` = solo problemas) y `bash diagnostico.sh` (informe completo, se puede pegar tal cual para pedir ayuda).

| Síntoma | Qué hacer |
|---|---|
| `desplegar-pi.ps1`: «La Pi no responde» | Misma red, IP correcta (`hostname -I` en la Pi), SSH activo (`sudo systemctl enable --now ssh`). |
| `desplegar-pi.ps1`: «huella SSH cambió» | `ssh-keygen -R <host>` y repetir. |
| El instalador falla al construir / descargar | Revisa internet (o usa el hotspot) y repite: retoma sin borrar nada. |
| «Unsupported distribution» | La Pi debe tener Raspberry Pi OS / Debian / Ubuntu. |
| No ve el concentrador | En el PC: cable de datos corto y directo (sin hub); el lanzador lo busca por MAC y lo reintenta. Si dice que la Pi no responde, `ping <ip-de-la-pi>`. `CONCENTRADOR_SIN_SENAL`: reinicia la placa (RST). `PUERTO_ERROR … Access denied/ocupado`: otro programa usa el puerto. |
| El dashboard no abre | `hostname -I` para la IP correcta; misma red que tu PC; `docker compose ps`. |
| `UPLINK_ERROR … HTTP 500` | AWS Academy apagado o Lambda caída: enciende el laboratorio. La Pi sigue y sube lo acumulado después. |
| `descifrado_fallido` / `TRAMA_DESCARTADA` | La placa lleva otro firmware: usa solo los `.ino` de `multigrupo/` de este USB. |
| La Pi no conecta al WiFi / sin internet / se corta | `bash arreglar-wifi.sh` (en la Pi, con teclado o por cable). Si hace falta conectar: `bash arreglar-wifi.sh -s "Red" -p "clave"`. Deja el registro en `~/florasense-wifi.log`. |
| Dos placas con el mismo nombre | `NOMBRE_NODO` distinto en cada una. |

## Después de la entrega
Cambiar la clave de la Pi (`passwd`) — sigue siendo `iot`.
