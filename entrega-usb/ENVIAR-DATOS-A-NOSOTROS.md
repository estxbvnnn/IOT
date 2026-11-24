# Como enviarnos datos (para el grupo emisor)

Todo lo de abajo es PUBLICO (sin claves privadas). Es el mismo formato de la calculadora de Victor (`PaqueteMeshCifrado`).

## 1. Adonde enviar
- **Canal ESP-NOW / WiFi: 6**
- **MAC de destino: `A4:CF:12:FE:F2:CC`** (nuestro concentrador, en el directorio se llama `CONC_GRUPO2`)
- Se envia con `esp_now_send(mac_destino, paquete, 221)` (unicast a esa MAC). El paquete mide **exactamente 221 bytes**.
- Nuestro concentrador **descarta** el paquete si `mac_destino` del paquete no es la suya, si `mac_origen` no esta en nuestro directorio, o si no abre el cifrado.

## 2. Estructura del paquete (221 bytes, sin relleno)
| Offset | Bytes | Campo | Contenido |
|---|---|---|---|
| 0 | 6 | `mac_origen` | la MAC de SU placa (la misma que nos dan para el directorio) |
| 6 | 6 | `mac_destino` | `A4:CF:12:FE:F2:CC` |
| 12 | 1 | `ttl_saltos` | 1 |
| 13 | 16 | `iv` | 16 bytes aleatorios, distintos en cada paquete |
| 29 | 128 | `clave_aes_cifrada` | la clave AES-256 (32 bytes) cifrada con **nuestra clave publica RSA-1024**, relleno **OAEP con SHA-256** (sin etiqueta), exponente 65537 |
| 157 | 64 | `payload_aes256` | el `MensajeMesh` (seccion 3) cifrado con **AES-256-CBC, sin relleno**, con esa clave y ese IV |

Pasos para armarlo: (1) llenar el `MensajeMesh` de 64 bytes; (2) generar una clave AES de 32 bytes y un IV de 16 aleatorios; (3) cifrar los 64 bytes con AES-256-CBC; (4) cifrar la clave AES con nuestra clave publica (RSA-OAEP-SHA256) y ponerla en `clave_aes_cifrada`; (5) enviar los 221 bytes a nuestra MAC.

## 3. Mensaje (`MensajeMesh`, 64 bytes, little-endian como el ESP8266)
| Offset | Tipo | Campo | Uso |
|---|---|---|---|
| 0 | uint8 | `tipo` | **1** = telemetria (lo unico que usamos; 2 = comando y 3 = ack se ignoran) |
| 1 | uint8 | `bomba_on` | 0 o 1 |
| 2 | uint8 | `fan_on` | 0 o 1 |
| 3 | uint8 | `target` | 0 = bomba, 1 = ventilador |
| 4 | float | `temperatura` | grados C |
| 8 | float | `humedad_aire` | % HR |
| 12 | float | `humedad_suelo` | % de tierra, 0 a 100 |
| 16 | uint16 | `max_duracion` | 0 si no aplica |
| 18 | uint16 | `reservado` | 0 |
| 20 | uint32 | `id_paquete` | numero de secuencia que **sube** en cada envio |
| 24 | char[40] | `command_id` | vacio (ceros) en telemetria |

## 4. Nuestra clave publica (para cifrar)
- Exponente: **65537** (`0x01 0x00 0x01`)
- Modulo RSA-1024, 128 bytes, big-endian:

```
C366A6CF901B33F54DD2378FAEE8974D5E93810A8757394612DE80DE2EB82832
69E3FB266B7D15147E885A2A998DC6D2A50448C300C720CC754C6BBBB43F4EFD
797BEB1A7E0034F6A8FD8A23D735AA88C1186D8D3C5AA1D45BB0678B88C41829
E4BD664948E1A6DF148B9B59B149A1EA2FD32EB2A9B945BF6ECE0BDF189DC425
```

Entrada para su `directorio_publico.h` (`TABLA_NODOS`; suban `TOTAL_NODOS_MESH` en uno):

```cpp
  // [4] CONC_GRUPO2 - MAC: A4:CF:12:FE:F2:CC
  {
    "CONC_GRUPO2",
    { 0xA4, 0xCF, 0x12, 0xFE, 0xF2, 0xCC },
    0,
    {
      0xC3, 0x66, 0xA6, 0xCF, 0x90, 0x1B, 0x33, 0xF5, 0x4D, 0xD2, 0x37, 0x8F, 0xAE, 0xE8, 0x97, 0x4D,
      0x5E, 0x93, 0x81, 0x0A, 0x87, 0x57, 0x39, 0x46, 0x12, 0xDE, 0x80, 0xDE, 0x2E, 0xB8, 0x28, 0x32,
      0x69, 0xE3, 0xFB, 0x26, 0x6B, 0x7D, 0x15, 0x14, 0x7E, 0x88, 0x5A, 0x2A, 0x99, 0x8D, 0xC6, 0xD2,
      0xA5, 0x04, 0x48, 0xC3, 0x00, 0xC7, 0x20, 0xCC, 0x75, 0x4C, 0x6B, 0xBB, 0xB4, 0x3F, 0x4E, 0xFD,
      0x79, 0x7B, 0xEB, 0x1A, 0x7E, 0x00, 0x34, 0xF6, 0xA8, 0xFD, 0x8A, 0x23, 0xD7, 0x35, 0xAA, 0x88,
      0xC1, 0x18, 0x6D, 0x8D, 0x3C, 0x5A, 0xA1, 0xD4, 0x5B, 0xB0, 0x67, 0x8B, 0x88, 0xC4, 0x18, 0x29,
      0xE4, 0xBD, 0x66, 0x49, 0x48, 0xE1, 0xA6, 0xDF, 0x14, 0x8B, 0x9B, 0x59, 0xB1, 0x49, 0xA1, 0xEA,
      0x2F, 0xD3, 0x2E, 0xB2, 0xA9, 0xB9, 0x45, 0xBF, 0x6E, 0xCE, 0x0B, 0xDF, 0x18, 0x9D, 0xC4, 0x25
    }
  }
```

## 5. Lo que NOS tienen que dar a nosotros
1. El **nombre** con que quieren aparecer en el directorio (por ejemplo `INVERNADERO_X`).
2. La **MAC** de la placa que va a emitir (se ve con el sketch `leer-mac/`).
3. Su **modulo RSA-1024 publico** (128 bytes en hex, igual que arriba).
4. Confirmar que usan el **canal 6**.

Con eso agregamos su entrada a nuestro directorio y volvemos a subir nuestro concentrador (sin esto descartamos sus paquetes: "MAC que no esta en el directorio").

## 6. Como comprobar que llego
- En nuestro concentrador sale `[SOCIOS] << SU_NOMBRE: temp .., hum .., suelo ..` y, en la pagina **Sistema** del dashboard, un registro `radio de SU_NOMBRE · RSA-1024 + AES-256-CBC · 221 bytes -> 64 bytes descifrados`.
- Si sale "no pude abrirlo" es que cifraron con otra clave publica (o con otro relleno RSA). Si sale "MAC que no esta en el directorio", falta agregarlos.
