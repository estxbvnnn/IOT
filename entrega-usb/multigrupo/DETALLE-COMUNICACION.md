# 3.ª evaluación · varios grupos (multigrupo)

Firmware para que tu nodo hable con los de los otros grupos (Víctor, Martín) además de con tu propio concentrador.
Es el único firmware del paquete y debe llevar siempre `directorio_publico.h` y `clave_privada_nodo.h` (ver «Uso»). Las copias antiguas del proyecto están en `_archivo-iot\` (fuera del paquete).

## Cómo se comunican (resumen)

Todo va por **ESP-NOW en el canal 6** (sin WiFi). Cada placa se identifica por su **MAC**, y el directorio compartido trae la **clave pública RSA** de cada una.

```
   TU GRUPO                                              OTRO GRUPO (Víctor)
   nodo ──ESP-NOW (tu malla, broadcast)──► concentrador      nodo ──────► concentrador
    │                                          │ USB                         │ USB
    │                                          ▼                             ▼
    │                                     tu Pi ──► tu AWS             su Pi ──► su AWS
    │
    └──ESP-NOW por MAC, cifrado con la clave pública del destinatario──► concentrador de Víctor
                                                  ◄────────────────────── (y él hace lo mismo con el tuyo)
```

| Quién → a quién | Cómo | Cifrado |
|---|---|---|
| **Nodo → su concentrador** (tu grupo) | Malla propia: difusión con TTL (los vecinos retransmiten). Es lo que ya funcionaba | RSA‑2048 + AES‑GCM con la clave de **tu Pi** (la Pi descifra) |
| **Nodo → concentrador de otro grupo** | ESP‑NOW directo a su MAC, 1 paquete de 221 bytes | RSA‑1024 de **ese concentrador** + AES‑256‑CBC (formato de la calculadora de Víctor) |
| **Nodo de otro grupo → tu concentrador (o tu nodo)** | Igual, dirigido a tu MAC | Con **tu** clave pública; tu placa lo abre con tu clave privada |
| **Concentrador → su Pi** | USB serie. Al llegar un paquete de otro grupo, tu concentrador lo abre, lo **re‑cifra con la clave de tu Pi** y lo entrega como un invernadero más (`@RX`) | RSA‑2048 + AES‑GCM |
| **Concentrador ↔ concentrador** | **No hablan entre sí.** Cada concentrador solo escucha lo que le mandan y lo pasa a SU Pi. Los datos cruzan de un grupo a otro porque cada **nodo** manda a los concentradores ajenos | — |
| **Pi → AWS** | HTTPS cada 5 s (el `uplink` de siempre) | RSA‑2048 + AES‑GCM |

Resultado: en **tu** dashboard y en **tu** RDS aparecen tu grupo, el de Víctor y el de Martín como invernaderos distintos (`GRUPO_1`, `GRUPO_2`, …). Cada grupo mantiene su propio sistema (Pi + AWS); solo se comparten los datos.

Límites a conocer:
- ESP‑NOW directo solo llega si las placas se **oyen** entre sí (misma sala). No hay enrutado multisalto entre grupos.
- Solo se intercambia **telemetría** (temperatura, humedad, suelo, bomba). Las órdenes del dashboard («Regar ahora») valen para los nodos de TU grupo, no para los de otro.
- Los datos de otro grupo traen menos campos (sin luz ni caudal) y el suelo viaja en % (se convierte a la escala 0‑1023).

## Uso

1. Los tres grupos abren **una vez** la calculadora del repo de Víctor (`calculadora_rsa_mac_para_red_mesh_nodemcu.html`, también en su web en `/mesh`): canal **6**, **RSA‑1024**, y cargan todas las placas (nombre + MAC + rol «CONCENTRADOR» o «INVERNADERO»). Para ver la MAC de una placa: Monitor Serie (115200) de este sketch, línea «MAC de esta placa».
2. De ahí salen `directorio_publico.h` (**igual para todos**) y un `clave_privada_<nodo>.h` **por placa**. La clave privada es solo de su dueño: no se comparte ni se sube a git (la calculadora ve todas, así que quien la use debe repartirlas y borrarlas).
3. En cada placa: copiar `directorio_publico.h` y **su** clave privada (renombrada `clave_privada_nodo.h`) junto a `nodo/nodo.ino` (o a `concentrador/concentrador.ino`). Pegar además la clave pública de tu Pi como siempre (`pegar-claves.mjs`).
4. Editar arriba del `.ino`: `NOMBRE_NODO`, `CONCENTRADOR_PROPIO` (el nombre de tu concentrador en el directorio, para no mandarle dos veces) y `PERFIL` (0 nodo, 1 concentrador). Subir.
5. Concentrador conectado a tu Pi como siempre (`--profile concentrador`). Los invernaderos ajenos aparecen solos en tu dashboard (modo abierto).

Sin la calculadora (pruebas): `node generar-directorio.mjs --salida ./claves GRUPO_1=AA:BB:CC:00:00:01 CONC_1=AA:BB:CC:00:00:02:conc …` genera los mismos archivos en el mismo formato. `claves/` está ignorado por git.

## Qué hay que acordar con los otros grupos

- **El firmware de Víctor manda solo al «primer concentrador» del directorio** (`INDICE_CONCENTRADOR`). Para que SUS datos lleguen a TU concentrador, su nodo debe enviar a **todos** los concentradores del directorio (como hace este sketch). Díganselo antes de probar.
- Todos en el **canal 6**, **RSA‑1024**, el **mismo** `directorio_publico.h`.
- Mismo nombre de grupo en todos lados: el nombre del directorio es el que verás en el dashboard.

## Pruebas (sin placas)

Las pruebas en PC (`pruebas/probar-socios.mjs`, necesitan Docker) están en el repositorio original, no en este USB: 18 comprobaciones del código real del sketch contra una referencia del esquema de la calculadora.
**Falta la prueba con placas reales de otro grupo** (solo tenemos una): es lo primero que hay que hacer el día que se junten.

## Equivalencia de datos con el formato de Víctor ("el mismo JSON")
Por radio es **idéntico** (el mismo `MensajeMesh` de 64 bytes cifrado igual). Solo cambia el último tramo, el cable USB: el concentrador de Víctor imprime un JSON en claro hacia su Pi; el nuestro lo convierte a la trama de nuestro dashboard y la cifra para nuestra Pi. Cada campo se traduce uno a uno:

| Víctor (`MensajeMesh` / su JSON) | Nuestra trama (dashboard) | Detalle |
|---|---|---|
| nombre de la fila del directorio (`origen`) | nombre del invernadero | `INVERNADERO_1`, `INVERNADERO_3`… sale solo del directorio |
| `mac` | id `nodo-xxxxxx` | últimos 3 bytes de la MAC |
| `temperatura` / `temp` | `temp` | °C, sin cambios |
| `humedad_aire` / `hum` | `hum_aire` | %, sin cambios |
| `humedad_suelo` / `suelo` (**%**) | `suelo_raw` + % del dashboard | `suelo_raw = 1023 − % × 10,23`; el dashboard lo vuelve a % con `(1023 − raw) / 1023`, así que muestra **el mismo %** que manda Víctor |
| `bomba_on` / `bomba` | `bomba` | 0 / 1 |
| `fan_on` / `fan` | `fan` (en `extra`) | 0 / 1 |
| `id_paquete` / `seq` | `seq` | contador; si vuelve a empezar se toma como reinicio |

Al revés es igual: nuestro nodo manda a Víctor `temperatura`, `humedad_aire`, `humedad_suelo` (en %, misma fórmula) y `bomba_on`. El `suelo_raw` de un nodo de Víctor no es una lectura real (queda cerca de 0): vale solo para que el % salga exacto.
Los comandos y acuses (`tipo` 2 y 3) usan el mismo struct; en el dashboard de Víctor los nodos de otros grupos son de solo lectura, así que enviar órdenes a su bomba debe acordarse con él.
