# multigrupo · firmware para hablar con los otros grupos

Tu nodo habla con nuestra Pi (por el concentrador) y con los de otros grupos por **MAC + clave pública** (esquema de Víctor), en el canal 6.
**Los archivos de claves (abajo) son obligatorios:** sin ellos el sketch compila, pero la comunicación entre grupos queda apagada.

```
multigrupo/
  Invernadero_3_adaptado/        nodo con NUESTROS pines y el directorio actual (el que se usa hoy)
  nodo/nodo.ino                  nodo genérico (PERFIL 0, ya puesto)
  concentrador/concentrador.ino  placa USB de la Pi          (PERFIL 1, ya puesto)
  generar-directorio.mjs         genera las claves y el directorio de MAC (equivale a la calculadora de Víctor)
  DETALLE-COMUNICACION.md        cómo se comunican grupos, concentradores y nodos, y qué acordar
```

## Para activar la comunicación entre grupos
1. Todos los grupos usan el **mismo directorio** (`directorio_publico.h`): lista de nombres, MAC y clave pública de cada placa. Lo genera la calculadora de Víctor o, como respaldo, `generar-directorio.mjs` (necesita Node):
   `node generar-directorio.mjs --salida ./claves --canal 6 --bits 1024 GRUPO_1=AA:BB:CC:00:00:01 CONC_1=AA:BB:CC:00:00:02:conc` (`:conc` marca el concentrador).
2. Cada placa lleva además su **clave privada** (`clave_privada_<nodo>.h`, la renombras a `clave_privada_nodo.h`), que solo ella guarda.
3. Copia `directorio_publico.h` y su `clave_privada_nodo.h` dentro de la carpeta del sketch (`nodo/` o `concentrador/`) antes de compilar.
4. Acordar con los otros grupos: canal 6, RSA-1024, mismo directorio y a qué concentradores manda cada nodo. Detalle en `DETALLE-COMUNICACION.md`.

## Carga (Arduino IDE, desde un PC)
- Core «esp8266 by ESP8266 Community» 3.1.2 · placa «NodeMCU 1.0». Abre el `.ino` de su carpeta. **Canal 6 en todas.**
- Cierra el Monitor Serie antes de cargar. Si la placa no entra en modo de carga: mantén FLASH, toca RST, suelta FLASH.
- Identifica cada placa por su MAC (el número COM cambia en cada reconexión).

## Cableado del nodo (`Invernadero_3_adaptado`, nuestros pines)
| Pieza | Conexión |
|---|---|
| DHT22 | DATA a **D2**, VCC 3V3, GND |
| Sensor de suelo (YL-38/YL-69) | VCC a **D7** (o a 3V3), AO a **A0**, GND. **No usar D4** (es el LED y un pin de arranque) |
| Relé de la bomba | IN a **D1**, VCC a VIN (5 V), GND; **activo en BAJO**; la bomba con fuente propia por los contactos del relé |
| Ventilador | D5 (sin usar por ahora) |

`SUELO_MODO 0` = sensor real (hoy). Con `2` no hay sensor y el riego es solo manual.

## Estado
Probado en PC contra una referencia del esquema de Víctor (18 pruebas). **Sin probar con placas reales ni con las de otros grupos.**
