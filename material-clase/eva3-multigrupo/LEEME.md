# 3.ª evaluación · varios grupos (multigrupo)

Versión APARTE del firmware para que tu nodo hable con los de los otros grupos (Víctor, Martín) además de con tu propio concentrador.
**No toca nada de lo anterior**: el firmware que ya funciona sigue en `../grupal-florasense/nodopruebasinyl69/` y hay una copia completa del proyecto en `IOT-main-RESPALDO-2026-11-17` (fuera del repo).
Si no pones los archivos de claves (ver «Uso»), este sketch se comporta **exactamente igual** que el anterior.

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
3. En cada placa: copiar `directorio_publico.h` y **su** clave privada (renombrada `clave_privada_nodo.h`) junto a `nodo_multigrupo/nodo_multigrupo.ino`. Pegar además la clave pública de tu Pi como siempre (`pegar-claves.mjs`).
4. Editar arriba del `.ino`: `NOMBRE_NODO`, `CONCENTRADOR_PROPIO` (el nombre de tu concentrador en el directorio, para no mandarle dos veces) y `PERFIL` (0 nodo, 1 concentrador). Subir.
5. Concentrador conectado a tu Pi como siempre (`--profile concentrador`). Los invernaderos ajenos aparecen solos en tu dashboard (modo abierto).

Sin la calculadora (pruebas): `node generar-directorio.mjs --salida ./claves GRUPO_1=AA:BB:CC:00:00:01 CONC_1=AA:BB:CC:00:00:02:conc …` genera los mismos archivos en el mismo formato. `claves/` está ignorado por git.

## Qué hay que acordar con los otros grupos

- **El firmware de Víctor manda solo al «primer concentrador» del directorio** (`INDICE_CONCENTRADOR`). Para que SUS datos lleguen a TU concentrador, su nodo debe enviar a **todos** los concentradores del directorio (como hace este sketch). Díganselo antes de probar.
- Todos en el **canal 6**, **RSA‑1024**, el **mismo** `directorio_publico.h`.
- Mismo nombre de grupo en todos lados: el nombre del directorio es el que verás en el dashboard.

## Pruebas (sin placas)

`node pruebas/probar-socios.mjs` (necesita Docker). Compila el código real del sketch con BearSSL y lo cruza con una implementación de referencia del esquema de la calculadora: 18 comprobaciones (abre paquetes ajenos, produce paquetes que la referencia abre, rechaza MAC fuera del directorio y claves equivocadas, entrega a la Pi con la clave correcta). Los 3 perfiles compilan para NodeMCU (RAM 65 %, flash 28 %).
**Falta la prueba con placas reales de otro grupo** (solo tenemos una): es lo primero que hay que hacer el día que se junten.
