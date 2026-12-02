/* =====================================================================
   MALLA ESP-NOW  -  mismo sketch para todas las placas (ESP8266, NodeMCU); el rol se elige con PERFIL

   Es el diagrama del proyecto: los invernaderos (nodos) forman una malla por radio, un CONCENTRADOR la une por USB con la
   Raspberry Pi (o el PC que la simula), y solo la Pi habla con la nube (servicio «uplink», cada 5 s). Ninguna placa toca la nube.

     nodo (PERFIL 0) ──ESP-NOW──► nodo vecino ──ESP-NOW──► CONCENTRADOR (PERFIL 1) ──USB──► puente ──/relay──► pasarela (Pi/PC)
          ▲                      (retransmite, TTL-1)                                                                │
          └──────────── respuesta cifrada con la clave de un solo uso (vuelve por inundacion) ◄──────────────────────┘

   Cada nodo manda sus datos CIFRADOS (RSA-2048 + AES-256-GCM, solo la pasarela puede abrirlos). Los relevos y el concentrador NO
   abren nada. La identidad del nodo es MI_ID, que va dentro del mensaje cifrado. Los nodos NO llevan clave privada: solo la clave
   PUBLICA del servidor. Con PERFIL 2 (respaldo) un nodo con WiFi tambien puede subir por HTTP a la pasarela.

   PASOS
     1) Placa NodeMCU 1.0 con el core "esp8266 by ESP8266 Community" 3.1.2. No hay que instalar bibliotecas.
     2) Clave del servidor (el PC/Pi): su par RSA-2048; aqui va solo la PUBLICA:
          node pegar-claves.mjs malla_espnow.ino --socio publica-del-servidor.pem
     3) NO hace falta token: el nodo se identifica con MI_ID (vacio = "nodo-<id de la placa>", unico y automatico, asi el MISMO sketch
        sirve para todas las placas). La pasarela en modo de pruebas (ACEPTAR_NODOS_NUEVOS=1) da de alta cada identificador nuevo.
     4) Elija PERFIL (0 = nodo, 1 = concentrador) y suba. CANAL debe ser el MISMO en todas las placas. Los perfiles 0 y 1 no usan WiFi.
        Concentrador: conectelo por USB a la Pi/PC y ejecute `npm run puente -- <puerto>` (dashboard/). El Monitor Serie (115200)
        muestra todo, pero el puerto no se comparte con el puente.
     5) Solo PERFIL 2 (nodo con WiFi): config_local.h con WIFI_SSID, WIFI_PASS y GATEWAY_HOST. Con WiFi, ESP-NOW usa el canal del
        router; un nodo que no consigue conectar busca el router por su nombre y usa SU canal (si no lo ve, CANAL).
   ===================================================================== */
#include <Arduino.h>
#include <ESP8266WiFi.h>
#include <ESP8266HTTPClient.h>
#include <WiFiClientSecure.h>
#include <time.h>
#include <espnow.h>
#include <bearssl/bearssl.h>
#include <DHT.h>
#include <Wire.h>

/* =====================================================================
   VERSION MULTIGRUPO (3.a evaluacion): igual que nodopruebasinyl69 + comunicacion ENTRE GRUPOS por MAC y clave publica.

   Cada grupo tiene su concentrador, su Pi y su AWS. Los nodos de los grupos se hablan por ESP-NOW (canal 6) usando el MISMO formato
   que la calculadora del repo de Victor (github.com/V333I/IoT-Grupal): un directorio compartido con la MAC y la clave publica RSA-1024
   de cada placa, y paquetes de 221 bytes (RSA-OAEP + AES-256-CBC). Tu nodo:
     - ENVIA sus lecturas a los CONCENTRADORES de los otros grupos, cifradas con la clave publica de cada uno (para que salgan en SU pagina);
     - RECIBE las de otros grupos dirigidas a su MAC, las abre con su clave privada y las manda a SU Pi como un invernadero mas
       (re-cifradas con la clave de TU Pi: en TU dashboard y en TU AWS aparecen el grupo de Victor, el de Martin y el tuyo).
   Archivos (los entrega la calculadora; poner junto a este .ino):
     directorio_publico.h  → compartido por todos.   clave_privada_nodo.h → SOLO la de ESTA placa (nunca a git ni a otro grupo).
   Sin esos archivos el sketch se comporta EXACTAMENTE como nodopruebasinyl69 (la funcion multigrupo se apaga sola).
   ===================================================================== */
#if __has_include("directorio_publico.h")
  #include "directorio_publico.h"
  #define SOCIOS_ACTIVO 1
  #if __has_include("clave_privada_nodo.h")
    #include "clave_privada_nodo.h"
    #define SOCIOS_RX 1                                      // tengo clave privada: puedo abrir lo que otros grupos me manden
  #else
    #define SOCIOS_RX 0                                      // solo envio a los otros grupos
  #endif
#else
  #define SOCIOS_ACTIVO 0
  #define SOCIOS_RX 0
#endif

/* =====================================================================
   NODO UNIFICADO PARA LA MALLA (basado en malla_espnow.ino del proyecto)

   Es el MISMO firmware de la malla (ESP-NOW cifrado -> concentrador -> Pi), pero en vez de datos simulados
   mide con los sensores reales y los pines de nododefinitivo.ino:

   +------------------+-------------------+---------------------------------------+
   | DHT22            | VCC / DATA / GND  | 3V3 / D5 (GPIO14) / GND (10k DATA-3V3)|
   | YL-38 (YL-69)    | VCC / AO / GND    | D7 (GPIO13) / A0 / GND  (DO sin usar) |
   | Rele (DC+/DC-/IN)| DC+ / IN / DC-    | VIN (5 V) / D6 (GPIO12) / GND         |
   | BH1750 (opcional)| VCC / SDA/SCL/GND | 3V3 / D2 (GPIO4) / D1 (GPIO5) / GND   |
   | Caudalimetro     | senal             | D3 (GPIO0) (opcional, USAR_SENSOR_FLUJO)|
   +------------------+-------------------+---------------------------------------+
   El caudalimetro va en D3 porque D5 lo usa el DHT22.

   NODOPRUEBASINYL69  -  igual que nodo_todo.ino, pero PARA PROBAR SIN el sensor de suelo YL-69/YL-38.
     SUELO_MODO 1 (por defecto): el suelo se SIMULA dentro del ESP (se seca con el tiempo y se moja mientras la bomba corre); el rele y
                 la bomba son REALES. La trama lleva fw "malla-2-ssim" para que se sepa que ese dato es simulado.
     SUELO_MODO 2: suelo NULO (sin sensor ni simulacion): no se riega solo, "suelo_raw" va null y la falla "suelo" se informa.
     SUELO_MODO 0: sensor real YL-38/YL-69 en A0 (D7 como alimentacion), como nodo_todo.ino.
     Sin caudalimetro: el caudal es 0 con la bomba apagada y un valor simulado (1,2-2,4 L/min) mientras esta encendida.

   NODO TODO-EN-UNO (un solo archivo):
     - Malla ESP-NOW cifrada (RSA-2048 + AES-256-GCM) con los 3 perfiles: 0 nodo, 1 concentrador USB, 2 nodo con WiFi (respaldo).
     - Sensores reales: DHT22 (temp y %HR), suelo YL-38, luz BH1750 y caudal (YF-S201, L/min).
     - RIEGO AUTOMATICO LOCAL con rele (reglas de nododefinitivo): inicia si suelo >= SUELO_ON, temp <= TEMP_MAX, sin espera ni falla;
       termina por suelo <= SUELO_OFF, tiempo maximo, o falla del sensor. Funciona aunque no haya malla ni Pi.
       Informa bomba / riego_s / est / esp / fallas en cada trama.
     - Las ORDENES del dashboard («Regar ahora», «Parar») y la configuracion llegan en la respuesta de la Pi y se confirman con acks.
     - Sin soporte del protocolo MQTT directo de FloraSense (ese es nodo_unificado.ino).

   Uso: PERFIL 0 en las placas con sensores, PERFIL 1 (concentrador) en la placa USB de la Pi. CANAL igual en todas.
   ===================================================================== */

/* ------------------------------ CONFIGURACION ------------------------------ */
/* NOMBRE_NODO: como se llamara ESTA placa en el dashboard. Cada grupo cambia SOLO esta linea: "grupo-1", "grupo-2", ...
   Letras, numeros, - y _ (max 40). Debe ser DISTINTO en cada placa. Vacio = "nodo-<id de la placa>" automatico (unico, pero sin sentido). */
#define NOMBRE_NODO     ""

/* PERFIL: un solo archivo para todas las placas (NO guarde copias dentro de esta carpeta: Arduino junta todos los .ino y falla).
   Es el diagrama del proyecto: los invernaderos (nodos) forman la malla, el CONCENTRADOR la oye y la une por USB con la Raspberry Pi.
     0 = NODO de invernadero (el que va en casi todas las placas): mide, cifra y habla SOLO por radio (ESP-NOW) en un canal fijo.
         No usa WiFi ni router: otros nodos le retransmiten hasta el concentrador.
     1 = CONCENTRADOR PRINCIPAL: se conecta por USB a la Pi/PC (puente serie, `npm run puente`), recibe lo de la malla, lo entrega
         a la pasarela y devuelve la respuesta por la malla. No mide nada.
     2 = nodo con WiFi (respaldo, modo anterior): ademas de la radio, sube por HTTP a la pasarela si hay red. Necesita config_local.h. */
#ifndef PERFIL
  #define PERFIL        3                                // CUARTA ENTREGA: concentrador que sube DIRECTO a la nube por WiFi (sin Raspberry ni PC); para un nodo con sensores use la carpeta nodo
#endif
#define NUBE_DIRECTA    0
#if PERFIL == 3
  /* CUARTA ENTREGA: el concentrador oye la malla ESP-NOW y sube cada mensaje (cifrado de extremo a extremo, no lo abre) por HTTPS al API de AWS.
     La respuesta de la nube vuelve cifrada y se difunde por la malla hacia el nodo de origen. No usa USB, Pi ni PC. */
  #undef NUBE_DIRECTA
  #define NUBE_DIRECTA    1
  #define MI_ID           "concentrador"
  #define ROL_CONCENTRADOR 1
  #define USAR_WIFI       1
  #define FORZAR_RADIO    0
  #define PERIODO_S       0
#elif PERFIL == 1
  #define MI_ID           "concentrador"
  #define ROL_CONCENTRADOR 1
  #define USAR_WIFI       0
  #define FORZAR_RADIO    0
  #define PERIODO_S       0                              // el concentrador no mide ni envia datos propios
#elif PERFIL == 2
  #define MI_ID           NOMBRE_NODO
  #define ROL_CONCENTRADOR 0
  #define USAR_WIFI       1
  #define FORZAR_RADIO    0
  #define PERIODO_S       10
#else
  #define MI_ID           NOMBRE_NODO                    // identificador de ESTE nodo: se cambia arriba, en NOMBRE_NODO
  #define ROL_CONCENTRADOR 0
  #define USAR_WIFI       0
  #define FORZAR_RADIO    0                              // 1 = (solo con WiFi) manda siempre por radio para probar la malla
  #define PERIODO_S       10                             // segundos entre envios (0 = no envia, solo hace de relevo)
#endif

/* Sensor de flujo de agua (YF-S201 o similar, de pulsos): 1 = lo lee en SENSOR_FLUJO_PIN; 0 = valor simulado. */
#define USAR_SENSOR_FLUJO 0                              // 1 = caudalimetro real en D3 (sin sensor conectado lee 0 L/min); 0 = valor simulado
#define SENSOR_FLUJO_PIN  D3                        // GPIO14 de la NodeMCU; cable de senal del sensor (con 5 V use un divisor de tension: el ESP8266 es de 3,3 V)
#define PULSOS_POR_SEG_POR_LMIN 7.5f                     // YF-S201: frecuencia(Hz) = 7,5 x caudal(L/min)
/* Tu WiFi y la IP de la pasarela van en config_local.h (copie config_local.example.h): ese archivo NO se sube a git.
   Si no existe, se usan estos valores de ejemplo y la placa no conectara. */
#if __has_include("config_local.h")
  #include "config_local.h"
#endif
#ifndef WIFI_SSID
  #define WIFI_SSID     "TU_WIFI"                        // red de 2,4 GHz
#endif
#ifndef WIFI_PASS
  #define WIFI_PASS     "TU_CLAVE"
#endif
#ifndef GATEWAY_HOST
  #define GATEWAY_HOST  "192.168.0.100"                  // IP del PC o de la Pi que corre la pasarela (puerto 3100)
#endif
#define GATEWAY_PORT    3100
#ifndef NUBE_HOST
  #define NUBE_HOST     "9mlppczpl5.execute-api.us-east-1.amazonaws.com"
#endif
#ifndef NUBE_API_KEY
  #define NUBE_API_KEY  "FALTA_API_KEY"
#endif
#define NUBE_VALIDAR_TLS 1                               // 1 = valida el certificado del API contra Amazon Root CA 1 (necesita la hora por NTP; sin hora cae a modo sin validar, con aviso)
#define NUBE_RX_BUF      6144                            // buffer TLS de entrada: la cadena de certificados de Amazon mide ~4 KB
#if NUBE_DIRECTA
  #include "ca_amazon.h"
#endif
/* CANAL_MALLA: canal ESP-NOW de la malla (6 = el del directorio de Victor). Con WiFi el concentrador usa el canal del ROUTER y los nodos deben estar en ese mismo:
   cargar-placas.ps1 lo detecta solo y lo pone en config_local.h (#define CANAL_MALLA n). Si no es 6 los nodos de otros grupos (fijos en 6) no se oyen. */
#ifndef CANAL_MALLA
  #define CANAL_MALLA   6
#endif
#define CANAL           CANAL_MALLA

/* MULTIGRUPO: nombre (en el directorio) del concentrador de ESTE grupo: a ese no se le manda el formato de la calculadora porque
   mis datos ya llegan a el por la malla propia. Vacio = se le manda tambien (funciona, pero duplica trafico). */
#define CONCENTRADOR_PROPIO ""
/* A quien envia mis lecturas en el formato de la calculadora:  1 = solo a los concentradores de los demas (como el firmware de Victor),
   2 = a TODAS las demas placas del directorio (los nodos receptores las reenvian a su concentrador). */
#define SOCIOS_DESTINOS 1
/* ORDENES A OTROS GRUPOS: 0 = (acordado con Victor) NO se reenvian ordenes del dashboard a la bomba de otro grupo; sus nodos solo se LEEN.
   1 = se reenvian por radio como comando (formato de Victor, sin probar con su hardware; su dashboard los trata como solo lectura). */
#define ORDENES_A_OTROS_GRUPOS 0
#if SOCIOS_ACTIVO
static_assert(CANAL_MALLA != 6 || MESH_WIFI_CHANNEL == CANAL, "el directorio dice otro canal: CANAL de este sketch debe ser el MISMO (calculadora y .ino)");
static_assert(RSA_MOD_BYTES == 128, "use RSA-1024 en la calculadora: con 2048 el paquete no cabe en ESP-NOW (250 bytes)");
#endif
#define MAX_SALTOS      3                        // saltos maximos por radio (TTL inicial)
#define WIFI_REINTENTO_S 30                      // cada cuanto reintenta el WiFi si no esta conectado
/* --------------------------------------------------------------------------- */

/* Clave PUBLICA RSA-2048 del servidor. La rellena pegar-claves.mjs; hasta entonces la placa avisa y no envia. */
// RSA_SOCIO_PUBLICA_INICIO  (clave de la NUBE · huella SHA-256 de la clave pública: c0c00c6309bef6a8)
static const uint8_t RSA_SOCIO_N[256] = {
  0xbd, 0x2c, 0x9f, 0x61, 0x08, 0xcd, 0x03, 0xd3, 0xcd, 0xeb, 0x97, 0x1e,
  0x31, 0xd9, 0x99, 0xf7, 0x60, 0x91, 0x07, 0x89, 0x10, 0x51, 0x81, 0xf4,
  0x91, 0xef, 0xe4, 0x07, 0xf3, 0x76, 0xf0, 0x1e, 0xa4, 0x89, 0xd4, 0xa1,
  0x01, 0x41, 0x14, 0xec, 0x6e, 0xd6, 0x19, 0xa0, 0x9e, 0xc6, 0x49, 0xe3,
  0x89, 0xe6, 0xf6, 0x47, 0x4e, 0xc9, 0x63, 0x7a, 0xfc, 0x1e, 0xa0, 0xa5,
  0xb9, 0x0c, 0x2d, 0x1a, 0x58, 0xe0, 0xa5, 0xad, 0xb2, 0x9e, 0xce, 0x84,
  0xd1, 0xd6, 0x6e, 0x3e, 0x97, 0xa6, 0x12, 0xe2, 0xc7, 0xbd, 0xea, 0x7c,
  0x52, 0x35, 0x5f, 0x1b, 0x82, 0x43, 0x88, 0xda, 0xb4, 0x66, 0x59, 0x51,
  0xa3, 0xbd, 0x45, 0xef, 0x13, 0xd5, 0x30, 0xb3, 0xc7, 0x70, 0xf1, 0x2d,
  0x47, 0x89, 0x81, 0xfa, 0xff, 0x4e, 0x0a, 0xfb, 0x7f, 0x95, 0x4d, 0x04,
  0xc9, 0xcd, 0xb2, 0x8d, 0xdb, 0x0a, 0x7c, 0x48, 0x9b, 0x5b, 0x89, 0x38,
  0x67, 0xbf, 0x22, 0x8d, 0xb6, 0x93, 0xba, 0x8d, 0x34, 0x6f, 0x4f, 0xe9,
  0x76, 0xb8, 0x3c, 0x3d, 0xe2, 0xad, 0x84, 0xd1, 0xf3, 0x52, 0x21, 0x25,
  0x63, 0xa4, 0xd0, 0x42, 0xf1, 0xce, 0x19, 0xba, 0x1f, 0xe9, 0x16, 0x0e,
  0xc6, 0x63, 0xd2, 0x71, 0x97, 0x9c, 0x5e, 0x5e, 0xfc, 0xe7, 0xef, 0x40,
  0x89, 0xe8, 0x49, 0xf6, 0x1f, 0x7b, 0xa6, 0x7e, 0xa9, 0x6b, 0x24, 0xf1,
  0x49, 0x3c, 0x4d, 0x48, 0xb2, 0x1e, 0x96, 0xcf, 0xe8, 0x70, 0x9f, 0xea,
  0xb3, 0xb4, 0x93, 0x65, 0xe2, 0xf5, 0x42, 0x97, 0xe8, 0x63, 0x07, 0x34,
  0x31, 0x8f, 0xea, 0x48, 0x41, 0x0b, 0xb6, 0x09, 0x7c, 0x45, 0xa3, 0x75,
  0x98, 0xec, 0xd1, 0x8a, 0x94, 0xcb, 0xf8, 0xec, 0x62, 0x21, 0x84, 0x12,
  0x78, 0xfe, 0xf4, 0xf7, 0x28, 0xd1, 0x0a, 0xe5, 0xe4, 0xa6, 0x57, 0xf1,
  0x73, 0xe2, 0xf2, 0x1b
};
static const uint8_t RSA_SOCIO_E[3] = { 0x01, 0x00, 0x01 };
// RSA_SOCIO_PUBLICA_FIN

/* ------------------------------ Protocolo ------------------------------
   paquete = MAGIA | tipo | id(4) | seq(4) | idx(4 bits)+ttl(4 bits) | total(4 bits)+intento(4 bits) | fragmento(<=238)
   tipo 0x11 = datos hacia el servidor (id = nodo de origen), 0x12 = respuesta (id = nodo al que va dirigida)   */
static const uint8_t  MAGIA      = 0xE6;
static const uint8_t  TIPO_DATOS = 0x11;
static const uint8_t  TIPO_RESP  = 0x12;
static const uint8_t  TIPO_HOLA  = 0x13;                       // baliza: «aqui estoy» (1 byte de carga: bit0 = soy el concentrador); con ella los nodos se conocen
static const uint32_t HOLA_MS    = 30000;                      // cada cuanto se emite la baliza
static const uint32_t VECINO_VIGENTE_MS = 100000;              // un nodo del que no se oye baliza en este tiempo deja de contar
static const size_t   CAB        = 12;
static const size_t   FRAG       = 238;
static const uint8_t  MAX_FRAGS  = 6;
static const size_t   MSG_MAX    = MAX_FRAGS * FRAG;          // 1428 bytes de "rsa1:..." por mensaje
static const size_t   PLANO_MAX  = 700;
static const uint32_t ESPERA_ACUSE_MS = 15000;
static const uint8_t  MAX_INTENTOS = 3;
static const uint32_t RADIO_MS   = 60000;                      // tras 2 fallos de red se usa la radio este tiempo

/* ------------------------------ Estado ------------------------------ */
static uint8_t  BCAST[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
static uint32_t mi_id = 0, boot_id = 0, envios = 0;
static uint8_t  canal = CANAL;
static bool     srv_ok = false;                                // hay clave publica del servidor
static char     mi_nombre[44];                                // identificador que viaja dentro del mensaje cifrado (lo reconoce la pasarela)
static br_hmac_drbg_context rng;
static volatile bool tx_hecho = false;
static volatile bool puede_subir = false;                      // WiFi conectado y servidor respondiendo: este nodo puede subir tramas
static uint32_t radio_hasta = 0;                               // mientras no se cumpla, la red normal se considera caida
static uint8_t  fallos_red = 0;
/* Acuse de una orden del servidor (tipo aqui arriba: el autoprototipado de Arduino lo necesita antes de la primera funcion). */
struct AckOrden { char id[40]; char estado; char det[48]; };      // estado: 'E' ejecutada · 'R' rechazada
static uint32_t t_wifi = 0, t_envio = 0, t_hola = 0;

struct Slot {                                                   // mensaje que se va armando con los fragmentos (lo llena el callback del SDK)
  volatile bool completo;
  bool          activo;
  uint8_t       total, mask, ttl, intento;
  uint32_t      id, seq, t_ms;
  uint16_t      ultimo, n;
  uint8_t       buf[MSG_MAX];
};
/* >>> SOCIOS-TIPOS  (formato de paquete de la calculadora de Victor: NO cambiar el orden ni el tamano de los campos) */
#if SOCIOS_ACTIVO
struct __attribute__((packed)) MensajeMesh {              // 64 bytes exactos (4 bloques AES)
  uint8_t  tipo;           // 1 = TELEMETRIA, 2 = COMANDO, 3 = ACK
  uint8_t  bomba_on;
  uint8_t  fan_on;
  uint8_t  target;         // 0 = bomba, 1 = ventilador
  float    temperatura;    // °C
  float    humedad_aire;   // % HR
  float    humedad_suelo;  // % de tierra (0-100)
  uint16_t max_duracion;
  uint16_t reservado;
  uint32_t id_paquete;     // secuencia
  char     command_id[40];
};
struct __attribute__((packed)) PaqueteMeshCifrado {       // 6+6+1+16+128+64 = 221 bytes
  uint8_t mac_origen[6];
  uint8_t mac_destino[6];
  uint8_t ttl_saltos;
  uint8_t iv[16];
  uint8_t clave_aes_cifrada[RSA_MOD_BYTES];
  uint8_t payload_aes256[sizeof(MensajeMesh)];
};
static_assert(sizeof(MensajeMesh) == 64, "MensajeMesh debe medir 64 bytes");
static_assert(sizeof(PaqueteMeshCifrado) <= 250, "el paquete no cabe en una trama ESP-NOW");
static const uint8_t SOC_N = 2;                                 // paquetes de otros grupos esperando ser abiertos (el callback solo los copia)
struct SocioRx { volatile bool lleno; PaqueteMeshCifrado p; };
static SocioRx soc_q[SOC_N];
#endif
static uint8_t miMAC[6];
/* <<< SOCIOS-TIPOS */
static Slot dat, resp;                                          // dat = datos ajenos que subo yo · resp = respuesta a mis datos

/* Cache de lo ya visto: evita inundar la malla (y que un fragmento dé vueltas). */
struct Visto { uint32_t id, seq; uint8_t tipo, idx, intento, usado; };
static const uint8_t N_VISTOS = 64;                             // con 10 nodos hay muchos fragmentos en el aire a la vez
static Visto vistos[N_VISTOS];
static uint8_t vistos_i = 0;
static bool yaVisto(uint8_t tipo, uint32_t id, uint32_t seq, uint8_t idx, uint8_t intento) {
  for (uint8_t i = 0; i < N_VISTOS; i++) {
    const Visto& v = vistos[i];
    if (v.usado && v.tipo == tipo && v.id == id && v.seq == seq && v.idx == idx && v.intento == intento) return true;
  }
  vistos[vistos_i] = { id, seq, tipo, idx, intento, 1 };
  vistos_i = (uint8_t)((vistos_i + 1) % N_VISTOS);
  return false;
}

/* Cola de reenvio: el callback no puede transmitir; copia el paquete y el bucle lo emite tras un retardo aleatorio (evita choques). */
struct Fwd { uint8_t n; uint8_t d[CAB + FRAG]; uint32_t due; };
static const uint8_t N_FWD = 16;
static Fwd fwd[N_FWD];

/* Tabla de nodos conocidos (por las balizas TIPO_HOLA que llegan por inundacion): «todos se conocen». */
struct Vecino { uint32_t id; uint32_t t_ms; uint8_t saltos, conc, usado; };
static Vecino vecinos[16];
static uint8_t hola_seq = 0;
static void anotarVecino(uint32_t id, uint8_t saltos, uint8_t conc) {
  int libre = -1;
  for (uint8_t i = 0; i < 16; i++) {
    if (vecinos[i].usado && vecinos[i].id == id) { vecinos[i].t_ms = millis(); vecinos[i].saltos = saltos; vecinos[i].conc = conc; return; }
    if (!vecinos[i].usado && libre < 0) libre = i;
    else if (vecinos[i].usado && (uint32_t)(millis() - vecinos[i].t_ms) > VECINO_VIGENTE_MS && libre < 0) libre = i;
  }
  if (libre >= 0) vecinos[libre] = { id, millis(), saltos, conc, 1 };
}
static uint8_t contarVecinos(bool* conc_visto) {
  uint8_t n = 0;
  *conc_visto = false;
  for (uint8_t i = 0; i < 16; i++) {
    if (!vecinos[i].usado || (uint32_t)(millis() - vecinos[i].t_ms) > VECINO_VIGENTE_MS) continue;
    n++;
    if (vecinos[i].conc) *conc_visto = true;
  }
  return n;
}

/* Mi envio en curso (por radio). */
static uint8_t  msg_pend[MSG_MAX];
static size_t   pend_n = 0;
static uint32_t pend_seq = 0, pend_t = 0;
static uint8_t  pend_intento = 0;
static bool     esperando = false;
static uint8_t  ultima_K[32];
static bool     hay_K = false;
static char     tema_rx_propio[40], tema_tx_propio[40];
static char     repl[MSG_MAX + 8];

/* >>> BASE */
/* ------------------------------ Utilidades ------------------------------ */
static void poner32(uint8_t* p, uint32_t v) { p[0] = v >> 24; p[1] = v >> 16; p[2] = v >> 8; p[3] = v; }
static uint32_t leer32(const uint8_t* p) { return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3]; }

static const char B64T[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
static size_t b64Enc(const uint8_t* in, size_t n, char* out) {
  size_t o = 0;
  for (size_t i = 0; i < n; i += 3) {
    uint32_t v = (uint32_t)in[i] << 16;
    if (i + 1 < n) v |= (uint32_t)in[i + 1] << 8;
    if (i + 2 < n) v |= in[i + 2];
    out[o++] = B64T[(v >> 18) & 63];
    out[o++] = B64T[(v >> 12) & 63];
    out[o++] = (i + 1 < n) ? B64T[(v >> 6) & 63] : '=';
    out[o++] = (i + 2 < n) ? B64T[v & 63] : '=';
  }
  return o;
}
static int b64Val(uint8_t c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}
/* Decodifica EN SITIO. Devuelve los bytes, o -1 si no es Base64 valido. */
static int b64DecEnSitio(uint8_t* p, size_t n) {
  if (n == 0 || n % 4 != 0) return -1;
  size_t o = 0;
  for (size_t i = 0; i < n; i += 4) {
    const int a = b64Val(p[i]), b = b64Val(p[i + 1]);
    const int c = (p[i + 2] == '=') ? -2 : b64Val(p[i + 2]);
    const int d = (p[i + 3] == '=') ? -2 : b64Val(p[i + 3]);
    if (a < 0 || b < 0 || c == -1 || d == -1) return -1;
    const uint32_t v = ((uint32_t)a << 18) | ((uint32_t)b << 12) | ((c >= 0 ? (uint32_t)c : 0) << 6) | (d >= 0 ? (uint32_t)d : 0);
    p[o++] = (v >> 16) & 255;
    if (c >= 0) p[o++] = (v >> 8) & 255;
    if (d >= 0) p[o++] = v & 255;
  }
  return (int)o;
}

/* AES-GCM con BearSSL: cifra o descifra `datos` EN SITIO; al descifrar verifica la etiqueta (false = alterado o clave/AAD distintos). */
static bool aesGcm(const uint8_t* clave, uint8_t nclave, bool cifrar, const uint8_t* nonce, const char* aad, uint8_t* datos, size_t largo, uint8_t* tag) {
  br_aes_ct_ctr_keys bc;
  br_gcm_context gc;
  br_aes_ct_ctr_init(&bc, clave, nclave);
  br_gcm_init(&gc, &bc.vtable, br_ghash_ctmul32);
  br_gcm_reset(&gc, nonce, 12);
  br_gcm_aad_inject(&gc, aad, strlen(aad));
  br_gcm_flip(&gc);
  br_gcm_run(&gc, cifrar ? 1 : 0, datos, largo);
  if (cifrar) { br_gcm_get_tag(&gc, tag); return true; }
  return br_gcm_check_tag(&gc, tag) == 1;
}

static void rngIniciar() {
  uint32_t semilla[8];
  for (int i = 0; i < 8; i++) semilla[i] = RANDOM_REG32;       // generador por hardware del ESP8266
  br_hmac_drbg_init(&rng, &br_sha256_vtable, semilla, sizeof(semilla));
}
static void rngBytes(uint8_t* out, size_t n) {
  uint32_t extra[4];
  for (int i = 0; i < 4; i++) extra[i] = RANDOM_REG32;         // mas entropia fresca en cada mensaje
  br_hmac_drbg_update(&rng, extra, sizeof(extra));
  br_hmac_drbg_generate(&rng, out, n);
}

/* ------------------------------ Cifrado hacia el servidor ------------------------------ */
/* Cifra `plano` ("TOKEN\n{json}") para el servidor. `tema` es el dato autenticado (AAD) «invernadero/nodo-<id>/tx»; deja "rsa1:..." en `salida`
   (MSG_MAX bytes) y la clave de un solo uso en K (32 bytes). Devuelve el largo (0 = fallo). */
static size_t cifrarGenerico(const char* plano, size_t n, const char* tema, uint8_t* salida, uint8_t* K) {
  if (n == 0 || n > PLANO_MAX) return 0;
  static uint8_t bin[256 + 12 + PLANO_MAX + 16];                // clave envuelta | nonce | cifrado | etiqueta
  rngBytes(K, 32);                                              // AES-256 de UN SOLO USO
  const br_rsa_public_key pk = { (unsigned char*)RSA_SOCIO_N, sizeof(RSA_SOCIO_N), (unsigned char*)RSA_SOCIO_E, sizeof(RSA_SOCIO_E) };
  ESP.wdtFeed();
  if (br_rsa_i15_oaep_encrypt(&rng.vtable, &br_sha256_vtable, nullptr, 0, &pk, bin, 256, K, 32) != 256) return 0;
  rngBytes(bin + 256, 12);                                      // nonce
  memcpy(bin + 268, plano, n);
  aesGcm(K, 32, true, bin + 256, tema, bin + 268, n, bin + 268 + n);
  const size_t total = 268 + n + 16;
  if (5 + 4 * ((total + 2) / 3) > MSG_MAX) return 0;
  memcpy(salida, "rsa1:", 5);
  return 5 + b64Enc(bin, total, (char*)salida + 5);
}
/* Mis propios datos: el resultado queda en msg_pend y la clave en ultima_K (con ella abro la respuesta). */
static size_t cifrarParaServidor(const char* plano, size_t n) {
  const size_t r = cifrarGenerico(plano, n, tema_tx_propio, msg_pend, ultima_K);
  if (r) hay_K = true;
  return r;
}

/* Abre la respuesta "rsa1:..." con ultima_K. Deja el texto ("200 0\n{json}") dentro de `m` y devuelve su puntero (nullptr = no valida). */
static char* abrirRespuesta(uint8_t* m, size_t n) {
  if (!hay_K || n < 9 || memcmp(m, "rsa1:", 5) != 0) return nullptr;
  const int nb = b64DecEnSitio(m + 5, n - 5);
  if (nb < 12 + 16 + 1) return nullptr;
  uint8_t* bin = m + 5;
  const size_t nc = (size_t)nb - 28;
  if (!aesGcm(ultima_K, sizeof(ultima_K), false, bin, tema_rx_propio, bin + 12, nc, bin + 12 + nc)) return nullptr;
  bin[12 + nc] = 0;
  return (char*)(bin + 12);
}

/* <<< BASE */
/* ------------------------------ Radio ------------------------------ */
static void alRecibir(uint8_t* mac, uint8_t* d, uint8_t len) {  // callback del SDK: solo copia / encola
  (void)mac;
#if SOCIOS_RX
  /* Paquete de OTRO GRUPO (formato de la calculadora) dirigido a mi MAC: solo se copia; lo abre atenderSocios() en el bucle. */
  if (len == sizeof(PaqueteMeshCifrado) && memcmp(d + 6, miMAC, 6) == 0) {
    for (uint8_t k = 0; k < SOC_N; k++) if (!soc_q[k].lleno) { memcpy(&soc_q[k].p, d, len); soc_q[k].lleno = true; break; }
    return;
  }
#endif
  if (len <= CAB || d[0] != MAGIA) return;
  const uint8_t  tipo = d[1];
  if (tipo != TIPO_DATOS && tipo != TIPO_RESP && tipo != TIPO_HOLA) return;
  const uint32_t id = leer32(d + 2), seq = leer32(d + 6);
  const uint8_t  idx = d[10] & 15, ttl = d[10] >> 4, total = d[11] & 15, intento = d[11] >> 4;
  const size_t   carga = len - CAB;
  if (total == 0 || total > MAX_FRAGS || idx >= total || carga > FRAG) return;
  if (idx + 1 < total && carga != FRAG) return;                 // solo el ultimo fragmento puede ser corto
  const bool mio = (id == mi_id);
  if (tipo == TIPO_DATOS && mio) return;                        // eco de mi propio envio retransmitido por un vecino
  if (yaVisto(tipo, id, seq, idx, intento)) return;             // ya lo vi (o ya lo reenvie)
  if (tipo == TIPO_HOLA) {                                      // baliza de otro nodo: lo anoto como conocido y la propago (abajo)
    if (mio) return;
    anotarVecino(id, (uint8_t)(MAX_SALTOS - ttl + 1), d[CAB] & 1);
  }

  Slot* s = nullptr;
  if (tipo == TIPO_RESP && mio) s = &resp;                      // respuesta a mis datos
  else if (tipo == TIPO_DATOS && puede_subir) s = &dat;         // tengo red: lo subo yo
  if (s) {
    if (s->completo) return;                                    // el anterior aun no se atendio
    const uint32_t ahora = millis();
    if (s->activo && (s->id != id || s->seq != seq || s->total != total)) {
      if ((uint32_t)(ahora - s->t_ms) < 3000) return;           // hay otro en curso
      s->activo = false;
    }
    if (!s->activo) { s->activo = true; s->id = id; s->seq = seq; s->total = total; s->mask = 0; s->ttl = ttl; s->intento = intento; }
    if (s->mask & (1u << idx)) return;                          // fragmento repetido
    memcpy(s->buf + (size_t)idx * FRAG, d + CAB, carga);
    if (idx + 1 == total) s->ultimo = (uint16_t)carga;
    s->mask |= (uint8_t)(1u << idx);
    s->t_ms = ahora;
    if (s->mask == (uint8_t)((1u << total) - 1)) {
      s->n = (uint16_t)((size_t)(total - 1) * FRAG + s->ultimo);
      s->activo = false;
      s->completo = true;
    }
    return;
  }
  /* No es para mi / no puedo subirlo: lo retransmito (inundacion con TTL), tambien las respuestas ajenas de vuelta al origen. */
  if (ttl == 0 || (tipo == TIPO_RESP && mio)) return;
  for (uint8_t i = 0; i < N_FWD; i++) {
    if (fwd[i].n != 0) continue;
    memcpy(fwd[i].d, d, len);
    fwd[i].d[10] = (uint8_t)(idx | ((ttl - 1) << 4));
    fwd[i].due = millis() + 5 + (RANDOM_REG32 % 56);            // con muchos nodos, mas dispersion para que no choquen
    fwd[i].n = len;
    return;
  }
}
static void alEnviar(uint8_t* mac, uint8_t estado) { (void)mac; (void)estado; tx_hecho = true; }

/* Difunde un mensaje "rsa1:..." partido en fragmentos. */
static bool enviarMensaje(uint8_t tipo, uint32_t id, uint32_t seq, const uint8_t* msg, size_t n, uint8_t ttl, uint8_t intento) {
  const uint8_t nfr = (uint8_t)((n + FRAG - 1) / FRAG);
  if (n == 0 || nfr > MAX_FRAGS) return false;
  uint8_t paq[CAB + FRAG];
  for (uint8_t i = 0; i < nfr; i++) {
    const size_t k = (n - (size_t)i * FRAG < FRAG) ? n - (size_t)i * FRAG : FRAG;
    paq[0] = MAGIA; paq[1] = tipo; poner32(paq + 2, id); poner32(paq + 6, seq);
    paq[10] = (uint8_t)(i | (ttl << 4)); paq[11] = (uint8_t)(nfr | (intento << 4));
    memcpy(paq + CAB, msg + (size_t)i * FRAG, k);
    tx_hecho = false;
    if (esp_now_send(BCAST, paq, (int)(CAB + k)) != 0) return false;
    const uint32_t t0 = millis();
    while (!tx_hecho && (uint32_t)(millis() - t0) < 40) delay(1);
    delay(2);                                                   // respiro para que el receptor termine de copiar el anterior
  }
  return true;
}

static void atenderReenvios() {
  for (uint8_t i = 0; i < N_FWD; i++) {
    if (fwd[i].n == 0 || (int32_t)(millis() - fwd[i].due) < 0) continue;
    const uint8_t ttl = fwd[i].d[10] >> 4;
    esp_now_send(BCAST, fwd[i].d, fwd[i].n);
    if (fwd[i].d[1] != TIPO_HOLA)
      Serial.printf("   reenvio fragmento %u/%u de nodo-%06x seq %lu (ttl restante %u)\n", (unsigned)((fwd[i].d[10] & 15) + 1), (unsigned)(fwd[i].d[11] & 15),
                    (unsigned)leer32(fwd[i].d + 2), (unsigned long)leer32(fwd[i].d + 6), (unsigned)ttl);
    fwd[i].n = 0;
    delay(3);
  }
}

/* Baliza «aqui estoy»: la oyen (y propagan, con TTL) todos los nodos, asi cada uno sabe cuantos nodos hay en la malla y si ve al concentrador. */
static void enviarHola() {
  uint8_t paq[CAB + 1];
  paq[0] = MAGIA; paq[1] = TIPO_HOLA; poner32(paq + 2, mi_id); poner32(paq + 6, ++hola_seq);
  paq[10] = (uint8_t)(0 | (MAX_SALTOS << 4)); paq[11] = 1;      // idx 0 de 1 fragmento, intento 0
  paq[CAB] = ROL_CONCENTRADOR ? 1 : 0;
  yaVisto(TIPO_HOLA, mi_id, hola_seq, 0, 0);                    // no reprocesar mi propia baliza si un vecino me la devuelve
  esp_now_send(BCAST, paq, (int)sizeof(paq));
}

/* ------------------------------ WiFi y servidor ------------------------------ */
#if USAR_WIFI
static void fijarCanalRadio(uint8_t c) {
  canal = c;
  esp_now_set_peer_channel(BCAST, canal);
}
static uint8_t canal_router = 0;                                // canal del router si ya se vio en un escaneo (0 = aun no se sabe)
static void conectarWifi(uint32_t ms) {
  t_wifi = millis();
  // Con el canal conocido se conecta sin escanear (mas rapido). Si el intento se queda "inactivo" (estado 0) se relanza cada 6 s.
  WiFi.begin(WIFI_SSID, WIFI_PASS, canal_router);
  Serial.printf("WiFi: conectando a %s ", WIFI_SSID);
  uint32_t t_begin = millis();
  for (uint32_t t0 = millis(); WiFi.status() != WL_CONNECTED && (uint32_t)(millis() - t0) < ms; ) {
    delay(250); Serial.print('.'); ESP.wdtFeed();
    if ((uint32_t)(millis() - t_begin) >= 6000 && WiFi.status() != WL_CONNECTED) { WiFi.disconnect(); WiFi.begin(WIFI_SSID, WIFI_PASS, canal_router); t_begin = millis(); }
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\nWiFi OK, IP %s, canal %d (ESP-NOW usa este canal)\n", WiFi.localIP().toString().c_str(), (int)WiFi.channel());
    fijarCanalRadio((uint8_t)WiFi.channel());
  } else {
    WiFi.disconnect();
    // Sin conexion igual hay que oir a los vecinos: se busca el router por su nombre y se usa SU canal (ellos estan ahi).
    uint8_t c = CANAL;
    const int n = WiFi.scanNetworks();
    for (int i = 0; i < n; i++) {
      if (WiFi.SSID(i) == WIFI_SSID) { c = (uint8_t)WiFi.channel(i); canal_router = c; Serial.printf("\nWiFi: %s visible en el canal %d (rssi %d) pero no conecta", WIFI_SSID, (int)c, (int)WiFi.RSSI(i)); break; }
    }
    WiFi.scanDelete();
    Serial.printf("\nWiFi: no conecta (estado %d: 1=no ve la red, 4=clave mal, 6=rechazada o desconectada); solo radio en el canal %d%s; reintento en %d s\n", (int)WiFi.status(), (int)c, c == CANAL ? " (CANAL del sketch)" : " (el del router)", (int)WIFI_REINTENTO_S);
    wifi_set_channel(c);
    fijarCanalRadio(c);
  }
}
#endif

/* POST de una carga "rsa1:..." a la pasarela (/relay/nodo-<id>). `via`/`saltos` solo si la sube un relevo en nombre de otro.
   La respuesta queda en `out` (NUL-terminada). Devuelve el codigo HTTP (<= 0: sin conexion). */
#if NUBE_DIRECTA
static uint32_t nube_ok = 0, nube_err = 0;
static int      nube_ult = 0;                                   // ultimo codigo HTTP (<= 0: sin conexion / TLS)
static BearSSL::X509List nube_ca;
static BearSSL::Session  nube_sesion;                           // reanuda la sesion TLS: el siguiente POST se ahorra el apreton de manos
static bool nube_hora_pedida = false, nube_ca_lista = false, nube_aviso_hora = false;
static void nubeHora() {                                        // se llama desde loop(): pide la hora a NTP una vez que hay WiFi
  if (!nube_hora_pedida && WiFi.status() == WL_CONNECTED) { configTime(0, 0, "pool.ntp.org", "time.google.com"); nube_hora_pedida = true; }
}
/* POST HTTPS al API de AWS. `uri` empieza con "/". La respuesta (texto) queda en `out`. Devuelve el codigo HTTP (<= 0: error de red/TLS). */
static int postNube(const char* uri, const char* ctype, const uint8_t* body, size_t n, const char* via, int saltos, char* out, size_t cap, size_t* nout) {
  *nout = 0;
  if (WiFi.status() != WL_CONNECTED) return -1;
  BearSSL::WiFiClientSecure cli;
  const time_t ahora = time(nullptr);
  if (NUBE_VALIDAR_TLS && ahora > 1700000000) {
    if (!nube_ca_lista) { nube_ca.append(CA_AMAZON_ROOT_1); nube_ca_lista = true; }
    cli.setTrustAnchors(&nube_ca);
    cli.setX509Time(ahora);
  } else {
    if (NUBE_VALIDAR_TLS && !nube_aviso_hora) { nube_aviso_hora = true; Serial.println("   NUBE: aun sin hora (NTP): esta vez NO valido el certificado del API (el mensaje igual va cifrado de extremo a extremo)"); }
    cli.setInsecure();
  }
  cli.setSession(&nube_sesion);
  cli.setBufferSizes(NUBE_RX_BUF, 1024);
  cli.setTimeout(8000);
  int res = -1;
  for (uint8_t vez = 0; vez < 2; vez++) {                         // un 5xx de la nube (arranque en frio de la Lambda) se reintenta UNA vez
    HTTPClient http;
    if (!http.begin(cli, NUBE_HOST, 443, uri, true)) return -1;
    http.setTimeout(8000);
    http.addHeader("Content-Type", ctype);
    http.addHeader("x-api-key", NUBE_API_KEY);
    http.addHeader("X-GW-RSSI", String((int)WiFi.RSSI()));
    http.addHeader("X-GW-Canal", String((int)WiFi.channel()));
    if (via) { http.addHeader("X-Via", via); http.addHeader("X-Saltos", String(saltos)); }
    const int code = http.POST((uint8_t*)body, n);
    res = code;
    if (code > 0) {
      String r = http.getString();
      if (r.length() < cap) { memcpy(out, r.c_str(), r.length() + 1); *nout = r.length(); }
      else res = -3;
    } else {
      char e[96] = "";
      cli.getLastSSLError(e, sizeof(e));
      Serial.printf("   NUBE: error %d (%s)%s%s | heap libre %lu\n", code, HTTPClient::errorToString(code).c_str(), e[0] ? " | TLS: " : "", e, (unsigned long)ESP.getFreeHeap());
    }
    http.end();
    if (res >= 500 && res < 600 && vez == 0) { Serial.printf("   NUBE: HTTP %d, reintento una vez\n", res); delay(600); *nout = 0; continue; }
    break;
  }
  nube_ult = res;
  if (res == 200) nube_ok++; else nube_err++;
  return res;
}
#endif

static int postServidor(uint32_t id, const uint8_t* msg, size_t n, const char* via, int saltos, char* out, size_t cap, size_t* nout) {
  *nout = 0;
#if NUBE_DIRECTA
  { char uri[32]; snprintf(uri, sizeof(uri), "/relay/nodo-%06x", (unsigned)id); return postNube(uri, "text/plain", msg, n, via, saltos, out, cap, nout); }
#endif
  WiFiClient cli;
  HTTPClient http;
  char uri[32];
  snprintf(uri, sizeof(uri), "/relay/nodo-%06x", (unsigned)id);
  if (!http.begin(cli, GATEWAY_HOST, GATEWAY_PORT, uri)) return -1;
  http.setTimeout(6000);
  http.addHeader("Content-Type", "text/plain");
  if (via) { http.addHeader("X-Via", via); http.addHeader("X-Saltos", String(saltos)); }
  int code = http.POST(msg, n);
  if (code > 0) {
    String r = http.getString();
    if (r.length() < cap) { memcpy(out, r.c_str(), r.length() + 1); *nout = r.length(); }
    else code = -3;
  }
  http.end();
  return code;
}

static void anotarFalloRed() {
  if (++fallos_red >= 2) {
    radio_hasta = millis() + RADIO_MS;
    fallos_red = 0;
    Serial.printf("   RED: 2 fallos seguidos -> uso la radio %lu s\n", (unsigned long)(RADIO_MS / 1000));
  }
}

/* ------------------------------ Datos que se envian ------------------------------ */
/* >>> AQUI se arma el JSON de sus datos. Los valores son FALSOS; cambielos por lecturas reales. Formato del contrato (docs/contrato-api.md):
   si falta algun campo el dashboard lo acepta; solo `seq` es obligatorio. <<< */
static float aleatorio(float a, float b) { return a + (b - a) * (float)random(0, 10000) / 10000.0f; }

/* Flujo de agua en L/min. Con USAR_SENSOR_FLUJO 1 se cuentan los pulsos del sensor desde la lectura anterior; si no, un valor simulado. */
#if USAR_SENSOR_FLUJO
static volatile uint32_t pulsos_flujo = 0;
static uint32_t t_flujo = 0;
static void ICACHE_RAM_ATTR contarPulso() { pulsos_flujo++; }
static void iniciarFlujo() {
  pinMode(SENSOR_FLUJO_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(SENSOR_FLUJO_PIN), contarPulso, FALLING);
  t_flujo = millis();
}
static float leerFlujo() {
  noInterrupts(); const uint32_t p = pulsos_flujo; pulsos_flujo = 0; interrupts();
  const uint32_t ahora = millis();
  const float seg = (float)(ahora - t_flujo) / 1000.0f;
  t_flujo = ahora;
  return seg > 0.1f ? ((float)p / seg) / PULSOS_POR_SEG_POR_LMIN : 0.0f;
}
#else
static void iniciarFlujo() {}
static float leerFlujo() { return aleatorio(1.2f, 2.4f); }
#endif

/* ------------------------------ Sensores reales (pines de nododefinitivo.ino) ------------------------------ */
#define PIN_DHT          14   // D5: DATA del DHT22
#define PIN_SUELO_VCC    13   // D7: VCC del YL-38 (solo se energiza al medir)
#define PIN_RELE         12   // D6: IN del rele de la bomba
#define PIN_LED           2   // D4: LED de la placa (se enciende con LOW) = regando
#define PIN_SDA           4   // D2: I2C BH1750
#define PIN_SCL           5   // D1
#define BH1750_DIR       0x23
#define RELE_ACTIVO_EN_BAJO  false   // jumper en H (activo en alto), como nododefinitivo
#define NIVEL_RELE_OFF   (RELE_ACTIVO_EN_BAJO ? HIGH : LOW)
/* Sensor de suelo: 0 = real (YL-38/YL-69 en A0) · 1 = SIMULADO (por defecto: no hay sensor) · 2 = NULO (sin sensor, no riega solo). */
#define SUELO_MODO               1
#define SUELO_SIM_INICIAL        560.0f   // lectura de partida (menos = mas humedo)
#define SUELO_SIM_SECA_POR_S     1.0f     // sube asi por segundo con la bomba apagada: 560 -> 700 en ~2,5 min
#define SUELO_SIM_RIEGA_POR_S    5.0f     // baja asi por segundo con la bomba encendida
#define SUELO_MUESTRAS       10
#define SUELO_ESTABILIZA_MS  40
#define SUELO_DISPERSION_MAX 150     // max-min mayor => lectura inestable (cable suelto)
#define SUELO_RAW_MIN_VALIDO 20      // por debajo => AO sin conectar o modulo sin energia

static DHT dht(PIN_DHT, DHT22);
static bool luz_detectada = false;

static bool luzEscribir(uint8_t cmd) {
  Wire.beginTransmission(BH1750_DIR);
  Wire.write(cmd);
  return Wire.endTransmission() == 0;
}
static bool luzDetectar() {
  if (!luzEscribir(0x01) || !luzEscribir(0x10)) return false;
  luz_detectada = true;
  return true;
}
/* false = el BH1750 no esta (no es una falla: "luz" va null). */
static bool leerLuz(float& lux) {
  if (!luz_detectada) { luzDetectar(); return false; }
  if (Wire.requestFrom((uint8_t)BH1750_DIR, (uint8_t)2) != 2) { luz_detectada = false; return false; }
  const uint8_t alto = Wire.read();
  const uint8_t bajo = Wire.read();
  lux = (float)(((uint16_t)alto << 8) | bajo) / 1.2f;
  return true;
}

#if SUELO_MODO == 0
/* Suelo 0..1023 (menos = mas humedo). true si la lectura es valida. */
static bool medirSuelo(int& raw) {
  digitalWrite(PIN_SUELO_VCC, HIGH);
  delay(SUELO_ESTABILIZA_MS);
  (void)analogRead(A0);                                          // descarte: el ADC da un valor malo al energizar
  delay(2);
  long suma = 0;
  int minimo = 1023, maximo = 0;
  for (int i = 0; i < SUELO_MUESTRAS; i++) {
    int v = analogRead(A0);
    if (v > 1023) v = 1023;
    suma += v;
    if (v < minimo) minimo = v;
    if (v > maximo) maximo = v;
    delay(2);
  }
  digitalWrite(PIN_SUELO_VCC, LOW);                              // sonda sin energia (evita la corrosion)
  raw = (int)(suma / SUELO_MUESTRAS);
  return (maximo - minimo) <= SUELO_DISPERSION_MAX && raw >= SUELO_RAW_MIN_VALIDO;
}
#endif

static void iniciarSensores() {
  digitalWrite(PIN_RELE, NIVEL_RELE_OFF);                        // rele apagado antes de pasarlo a salida (sin pulso)
  pinMode(PIN_RELE, OUTPUT);
  digitalWrite(PIN_RELE, NIVEL_RELE_OFF);
  digitalWrite(PIN_LED, HIGH);                                   // LED apagado (activo en bajo)
  pinMode(PIN_LED, OUTPUT);
  pinMode(PIN_SUELO_VCC, OUTPUT);
  digitalWrite(PIN_SUELO_VCC, LOW);
  dht.begin();
  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setClockStretchLimit(2000);
  if (luzDetectar()) delay(180);
}

/* ------------------------------ Riego automatico local (reglas de nododefinitivo.ino) ------------------------------ */
/* Valores de ARRANQUE. En cuanto llega la respuesta del servidor, manda su `cfg` (los umbrales y tiempos del dashboard). */
#define RIEGO_AUTO        1        // 0 = nunca riega solo (solo mide)
#define SUELO_ON           700      // suelo_raw >= esto: SECO -> regar
#define SUELO_OFF          500      // suelo_raw <= esto: ya esta humedo -> parar
#define SUELO_SAT          300      // suelo_raw <  esto: SATURADO -> no regar
#define TEMP_MAX           40.0f    // no regar sobre esta temperatura (C)
#define RIEGO_MAX_S        30       // corte duro por ciclo de riego
#define ESPERA_RIEGO_S     30       // descanso del motor entre riegos (el dashboard lo puede cambiar; minimo efectivo 3 s)
#define ARRANQUE_SIN_RIEGO_S 20     // tras encender no se inicia riego automatico
#define MUESTREO_S         10       // segundos entre mediciones (en reposo)
#define MUESTREO_RIEGO_S   5        // ... mientras la bomba esta encendida

static bool     u_hay = false, u_dht_ok = false, u_suelo_ok = false, u_luz_ok = false;
static float    u_t = 0, u_h = 0, u_lux = 0;
static int      u_suelo = 0;
static bool     bomba = false, en_espera = false;
static uint32_t t_bomba_ini = 0, t_espera_ini = 0, t_muestreo = 0;

/* >>> ORDENES  (configuracion y ordenes del servidor, docs/contrato-api.md §3-§4) */
static bool     cfg_auto = (RIEGO_AUTO != 0);
static int      cfg_soil_on = SUELO_ON, cfg_soil_off = SUELO_OFF, cfg_soil_sat = SUELO_SAT;
static float    cfg_temp_max = TEMP_MAX;
static uint32_t cfg_pump_max_s = RIEGO_MAX_S, cfg_wait_s = ESPERA_RIEGO_S, cfg_interval_s = PERIODO_S;
static uint32_t cfg_ver = 0;
static uint32_t bomba_manual_ms = 0;                              // > 0: riego manual con duracion fija (lo corta el tiempo, no el suelo)

static AckOrden ack_cola[4];
static uint8_t  ack_n = 0, ack_enviados = 0;                      // pendientes de informar · cuantos iban en la ultima trama armada
static AckOrden vistas[8];                                        // ultimas ordenes atendidas: una orden reentregada no se ejecuta dos veces
static uint8_t  vistas_n = 0, vistas_sig = 0;

static void     bombaEncender();
static void     bombaApagar(const char* motivo);

static uint32_t cooldownRestanteS() {
  if (!en_espera || bomba) return 0;
  const uint32_t total = (cfg_wait_s < 3 ? 3UL : cfg_wait_s) * 1000UL;
  const uint32_t pasado = millis() - t_espera_ini;
  return pasado < total ? (total - pasado + 999UL) / 1000UL : 0;
}

/* Busca `"clave":` entre ini y fin (fin = nullptr: hasta el final) y devuelve el puntero al valor. */
static const char* claveEn(const char* ini, const char* fin, const char* clave) {
  char pat[28];
  snprintf(pat, sizeof(pat), "\"%s\":", clave);
  const char* p = strstr(ini, pat);
  if (!p || (fin && p >= fin)) return nullptr;
  p += strlen(pat);
  while (*p == ' ') p++;
  return p;
}
static bool numEn(const char* ini, const char* fin, const char* clave, double& v) {
  const char* p = claveEn(ini, fin, clave);
  if (!p) return false;
  char* e = nullptr;
  const double x = strtod(p, &e);
  if (e == p) return false;
  v = x;
  return true;
}
static bool textoEn(const char* ini, const char* fin, const char* clave, char* out, size_t cap) {
  const char* p = claveEn(ini, fin, clave);
  if (!p || *p != '"') return false;
  p++;
  size_t i = 0;
  while (*p && *p != '"' && i + 1 < cap) out[i++] = *p++;
  out[i] = 0;
  return *p == '"';                                               // false = se corto: no es un valor completo
}
static bool idValido(const char* id) {                            // el id viaja de vuelta dentro de un JSON: solo caracteres seguros
  size_t n = 0;
  for (; id[n]; n++) if (!((id[n] >= '0' && id[n] <= '9') || (id[n] >= 'a' && id[n] <= 'z') || (id[n] >= 'A' && id[n] <= 'Z') || id[n] == '-' || id[n] == '_')) return false;
  return n >= 1 && n <= 39;
}

/* `cfg` solo se aplica si es valido COMPLETA (mismas reglas del contrato §6); si no, se ignora entera. */
static void aplicarCfgServidor(const char* ini, const char* fin) {
  double v;
  long son = cfg_soil_on, soff = cfg_soil_off, ssat = cfg_soil_sat;
  double tmax = cfg_temp_max;
  long pmax = (long)cfg_pump_max_s, wait = (long)cfg_wait_s, inter = (long)cfg_interval_s;
  bool au = cfg_auto;
  if (numEn(ini, fin, "suelo_on", v))   son = (long)v;
  if (numEn(ini, fin, "suelo_off", v))  soff = (long)v;
  if (numEn(ini, fin, "suelo_sat", v))  ssat = (long)v;
  if (numEn(ini, fin, "temp_max", v))   tmax = v;
  if (numEn(ini, fin, "riego_max_s", v)) pmax = (long)v;
  if (numEn(ini, fin, "espera_s", v))   wait = (long)v;
  if (cfg_interval_s > 0 && numEn(ini, fin, "intervalo_s", v)) inter = (long)v;     // el concentrador no envia datos propios: no tiene intervalo
  const char* a = claveEn(ini, fin, "auto");
  if (a) au = (*a == '1' || strncmp(a, "true", 4) == 0);
  const bool ok = ssat >= 0 && ssat < soff && soff < son && son <= 1023 && tmax >= 30.0 && tmax <= 60.0 &&
                  pmax >= 5 && pmax <= 120 && wait >= 0 && wait <= 3600 && (cfg_interval_s == 0 || (inter >= 5 && inter <= 3600));
  if (!ok) { Serial.println("[CFG] configuracion del servidor INVALIDA: se ignora"); return; }
  cfg_soil_on = (int)son; cfg_soil_off = (int)soff; cfg_soil_sat = (int)ssat; cfg_temp_max = (float)tmax;
  cfg_pump_max_s = (uint32_t)pmax; cfg_wait_s = (uint32_t)wait; cfg_auto = au;
  if (cfg_interval_s > 0) cfg_interval_s = (uint32_t)inter;
  if (numEn(ini, fin, "ver", v) && (uint32_t)v != cfg_ver) {
    cfg_ver = (uint32_t)v;
    Serial.printf("[CFG] version %lu: suelo %d/%d/%d, temp max %.0f, riego max %lu s, espera %lu s, intervalo %lu s, auto %d\n", (unsigned long)cfg_ver,
                  cfg_soil_on, cfg_soil_off, cfg_soil_sat, (double)cfg_temp_max, (unsigned long)cfg_pump_max_s, (unsigned long)cfg_wait_s, (unsigned long)cfg_interval_s, cfg_auto ? 1 : 0);
  }
}

static void ponerAck(const AckOrden& a) {
  if (ack_n >= 4) { memmove(&ack_cola[0], &ack_cola[1], 3 * sizeof(AckOrden)); ack_n = 3; if (ack_enviados > 0) ack_enviados--; }
  ack_cola[ack_n++] = a;
}

/* Decide una orden con las reglas del contrato §4 (iguales a NodeController.decide del simulador del proyecto). */
static AckOrden decidirOrden(const char* id, const char* tipo, long dur_s, long vence_s) {
  for (uint8_t i = 0; i < vistas_n; i++) if (strcmp(vistas[i].id, id) == 0) return vistas[i];    // ya atendida: se vuelve a informar el mismo acuse
  AckOrden a;
  memset(&a, 0, sizeof(a));
  strncpy(a.id, id, sizeof(a.id) - 1);
  a.estado = 'R';
  if (vence_s <= 0) { strcpy(a.det, "orden vencida"); }
  else if (strcmp(tipo, "parar") == 0) {
    a.estado = 'E';
    if (!bomba) strcpy(a.det, "la bomba ya estaba apagada");
    else { bombaApagar("orden del dashboard"); strcpy(a.det, "bomba detenida"); }
  } else if (strcmp(tipo, "riego") == 0) {
    const uint32_t espera = cooldownRestanteS();
    if (bomba)                                         strcpy(a.det, "ya esta regando");
    else if (espera > 0)                               snprintf(a.det, sizeof(a.det), "en espera entre riegos (faltan %lu s)", (unsigned long)espera);
    else if (u_hay && u_suelo_ok && u_suelo < cfg_soil_sat) strcpy(a.det, "suelo saturado");
    else if (dur_s < 1)                                strcpy(a.det, "duracion invalida");
    else {
      long d = dur_s < 5 ? 5 : dur_s;
      if (d > (long)cfg_pump_max_s) d = (long)cfg_pump_max_s;
      bomba_manual_ms = (uint32_t)d * 1000UL;
      bombaEncender();
      a.estado = 'E';
      if (d < dur_s) snprintf(a.det, sizeof(a.det), "regando %ld s (acortada al maximo)", d);
      else           snprintf(a.det, sizeof(a.det), "regando %ld s", d);
    }
  } else strcpy(a.det, "tipo de orden desconocido");
  if (vistas_n < 8) vistas[vistas_n++] = a; else { vistas[vistas_sig] = a; vistas_sig = (uint8_t)((vistas_sig + 1) % 8); }
  return a;
}

/* Lo llama mostrarRespuesta con el texto descifrado "200 0\n{json}": aplica `cfg` y ejecuta `ordenes`. */
static void procesarRespuestaServidor(const char* texto) {
  if (!texto || atoi(texto) != 200) return;                       // 401/429/5xx: no hay cfg ni ordenes; los acuses pendientes se conservan
  const char* body = strchr(texto, '\n');
  if (!body) return;
  body++;
  // El servidor acepto la trama: los acuses que iban en ella ya constan.
  if (ack_enviados > 0) { memmove(&ack_cola[0], &ack_cola[ack_enviados], (size_t)(ack_n - ack_enviados) * sizeof(AckOrden)); ack_n -= ack_enviados; ack_enviados = 0; }

  const char* c = claveEn(body, nullptr, "cfg");
  if (c && *c == '{') { const char* fin = strchr(c, '}'); if (fin) aplicarCfgServidor(c, fin); }

  const char* o = claveEn(body, nullptr, "ordenes");
  if (!o || *o != '[') return;
  const char* finArr = strchr(o, ']');
  if (!finArr) return;
  const char* p = o;
  for (uint8_t k = 0; k < 4; k++) {
    p = strchr(p + 1, '{');
    if (!p || p > finArr) break;
    const char* e = strchr(p, '}');
    if (!e) break;
    char id[40], tipo[12];
    double dur = 0, vence = 0;
    if (!textoEn(p, e, "id", id, sizeof(id)) || !idValido(id) || !textoEn(p, e, "tipo", tipo, sizeof(tipo)) || !numEn(p, e, "vence_s", vence)) { p = e; continue; }
    numEn(p, e, "dur_s", dur);
    const AckOrden a = decidirOrden(id, tipo, (long)dur, (long)vence);
    ponerAck(a);
    Serial.printf("[ORDEN] %s %s %ld s -> %s (%s)\n", id, tipo, (long)dur, a.estado == 'E' ? "ejecutada" : "rechazada", a.det);
    p = e;
    t_envio = millis() - cfg_interval_s * 1000UL + 1500UL;        // el acuse sale en la proxima trama: se adelanta a ~1,5 s
  }
}

/* Agrega `,"acks":[...]` (hasta 2 por trama) antes de la llave final de la trama JSON y devuelve el largo nuevo. */
static size_t agregarAcks(char* out, size_t len, size_t cap) {
  ack_enviados = 0;
  if (ack_n == 0 || len < 2 || len >= cap || out[len - 1] != '}') return len;
  size_t n = len - 1;
  n += snprintf(out + n, cap - n, ",\"acks\":[");
  const uint8_t cuantos = ack_n < 2 ? ack_n : 2;
  for (uint8_t i = 0; i < cuantos && n + 130 < cap; i++) {
    n += snprintf(out + n, cap - n, "%s{\"id\":\"%s\",\"estado\":\"%s\",\"detalle\":\"%s\"}", i ? "," : "", ack_cola[i].id,
                  ack_cola[i].estado == 'E' ? "ejecutada" : "rechazada", ack_cola[i].det);
    ack_enviados = (uint8_t)(i + 1);
  }
  n += snprintf(out + n, cap - n, "]}");
  return n;
}
/* <<< ORDENES */

/* Suelo segun SUELO_MODO. true = lectura valida (en modo 2 siempre false: "suelo_raw" va null). */
#if SUELO_MODO == 1
static float    sim_suelo = SUELO_SIM_INICIAL;
static uint32_t sim_t = 0;
static bool medirSueloModo(int& raw) {
  const uint32_t ahora = millis();
  const float dt = sim_t ? (float)(ahora - sim_t) / 1000.0f : 0.0f;
  sim_t = ahora;
  sim_suelo += (bomba ? -SUELO_SIM_RIEGA_POR_S : SUELO_SIM_SECA_POR_S) * dt;
  if (sim_suelo < 150.0f)  sim_suelo = 150.0f;
  if (sim_suelo > 1000.0f) sim_suelo = 1000.0f;
  raw = (int)sim_suelo;
  return true;
}
#elif SUELO_MODO == 2
static bool medirSueloModo(int& raw) { (void)raw; return false; }
#else
static bool medirSueloModo(int& raw) { return medirSuelo(raw); }
#endif

static void bombaAplicar(bool on) {
  digitalWrite(PIN_RELE, on ? (RELE_ACTIVO_EN_BAJO ? LOW : HIGH) : NIVEL_RELE_OFF);
  digitalWrite(PIN_LED, on ? LOW : HIGH);
}
static void bombaEncender() { bomba = true; t_bomba_ini = millis(); bombaAplicar(true);  Serial.println("[BOMBA ENCENDIDA]"); }
static void bombaApagar(const char* motivo) {
  if (!bomba) return;
  bomba = false; bomba_manual_ms = 0; en_espera = true; t_espera_ini = millis(); bombaAplicar(false);
  Serial.printf("[BOMBA APAGADA] %s\n", motivo);
}

static const char* estadoRiego() {
  if (bomba) return "riego";
  if (!u_hay || !u_suelo_ok) return "bloq_sensor";
  if (u_suelo < cfg_soil_sat) return "saturado";
  if (en_espera || millis() < (uint32_t)ARRANQUE_SIN_RIEGO_S * 1000UL) return "espera";
  if (u_suelo >= cfg_soil_on && (!u_dht_ok || u_t > cfg_temp_max)) return "bloq_temp";
  return "idle";
}
static uint32_t esperaRestanteS() {
  uint32_t r = cooldownRestanteS();
  const uint32_t ahora = millis();
  if (ahora < (uint32_t)ARRANQUE_SIN_RIEGO_S * 1000UL) { const uint32_t a = ((uint32_t)ARRANQUE_SIN_RIEGO_S * 1000UL - ahora) / 1000UL; if (a > r) r = a; }
  return r;
}

/* Mide todo y evalua el riego. */
static void muestrear() {
  const float h = dht.readHumidity();
  const float t = dht.readTemperature();
  u_dht_ok = !isnan(h) && !isnan(t) && t >= -40.0f && t <= 80.0f && h >= 0.0f && h <= 100.0f;
  if (u_dht_ok) { u_t = t; u_h = h; }
  u_suelo_ok = medirSueloModo(u_suelo);
  u_luz_ok = leerLuz(u_lux);
  u_hay = true;

  if (bomba) {
    if (bomba_manual_ms) return;                                  // riego manual: dura lo pedido (lo corta tickRiego), sin mirar el suelo
    if (!u_suelo_ok)                     bombaApagar("falla del sensor de suelo");
    else if (u_suelo <= cfg_soil_off)    bombaApagar("objetivo alcanzado");
    return;
  }
  if (!cfg_auto) return;
  if (millis() < (uint32_t)ARRANQUE_SIN_RIEGO_S * 1000UL) return;
  if (en_espera && cooldownRestanteS() == 0) en_espera = false;
  if (en_espera || !u_suelo_ok || !u_dht_ok) return;
  if (u_suelo >= cfg_soil_on && u_suelo >= cfg_soil_sat && u_t <= cfg_temp_max) bombaEncender();
}

/* En CADA vuelta: corte por tiempo y medicion periodica. */
static void tickRiego() {
  if (bomba) {
    const uint32_t limite = bomba_manual_ms ? bomba_manual_ms : cfg_pump_max_s * 1000UL;
    if ((uint32_t)(millis() - t_bomba_ini) >= limite) bombaApagar(bomba_manual_ms ? "riego manual terminado" : "tiempo maximo");
  }
  const uint32_t per = (uint32_t)(bomba ? MUESTREO_RIEGO_S : MUESTREO_S) * 1000UL;
  if (!u_hay ? millis() >= 3000UL : (uint32_t)(millis() - t_muestreo) >= per) {   // la 1.a vez a los 3 s (el DHT22 pide ~2 s)
    t_muestreo = millis();
    muestrear();
  }
}

static size_t armarJson(char* out, size_t cap) {
  bool conc = false;
  const unsigned nvec = contarVecinos(&conc);                   // nodos de la malla que se oyen (por las balizas)

  char s_t[12], s_h[12], s_suelo[8], s_luz[12], s_fallas[48];
  if (u_hay && u_dht_ok) { snprintf(s_t, sizeof(s_t), "%.1f", (double)u_t); snprintf(s_h, sizeof(s_h), "%.1f", (double)u_h); }
  else                   { strcpy(s_t, "null"); strcpy(s_h, "null"); }
  if (u_hay && u_suelo_ok) snprintf(s_suelo, sizeof(s_suelo), "%d", u_suelo); else strcpy(s_suelo, "null");
  if (u_hay && u_luz_ok)   snprintf(s_luz, sizeof(s_luz), "%.0f", (double)u_lux); else strcpy(s_luz, "null");

  // Fallas de sensor (nombres en minuscula: el dashboard solo admite a-z, 0-9 y _).
  size_t n = 0;
  s_fallas[n++] = '[';
  if (u_hay && !u_dht_ok)   n += snprintf(s_fallas + n, sizeof(s_fallas) - n, "%s\"dht\"", n > 1 ? "," : "");
  if (u_hay && !u_suelo_ok) n += snprintf(s_fallas + n, sizeof(s_fallas) - n, "%s\"suelo\"", n > 1 ? "," : "");
  s_fallas[n++] = ']';
  s_fallas[n] = 0;

  const uint32_t riego_s = bomba ? (millis() - t_bomba_ini) / 1000UL : 0;
  const size_t largo = snprintf(out, cap,
      "{\"v\":1,\"fw\":\"%s\",\"boot\":%lu,\"seq\":%lu,\"up\":%lu,\"temp\":%s,\"hum_aire\":%s,\"suelo_raw\":%s,\"flujo_lmin\":%.2f,"
      "\"luz\":%s,\"bomba\":%d,\"riego_s\":%lu,\"est\":\"%s\",\"esp\":%lu,\"rssi\":%d,\"vecinos\":%u,\"conc\":%d,\"fallas\":%s}",
      (SUELO_MODO == 1 ? "malla-2-ssim" : "malla-2"), (unsigned long)boot_id, (unsigned long)envios, (unsigned long)(millis() / 1000), s_t, s_h, s_suelo, (double)((USAR_SENSOR_FLUJO || bomba) ? leerFlujo() : 0.0f),
      s_luz, bomba ? 1 : 0, (unsigned long)riego_s, estadoRiego(), (unsigned long)esperaRestanteS(),
      (WiFi.status() == WL_CONNECTED ? (int)WiFi.RSSI() : -90), nvec, conc ? 1 : 0, s_fallas);
  return agregarAcks(out, largo, cap);
}

static void mostrarRespuesta(char* texto, const char* origen) {
  if (!texto) { Serial.printf("<< respuesta de %s RECHAZADA (etiqueta invalida)\n", origen); return; }
  procesarRespuestaServidor(texto);                              // aplica cfg y ejecuta las ordenes del dashboard (antes de partir el texto)
  char* nl = strchr(texto, '\n');
  if (nl) *nl = 0;
  Serial.printf("<< respuesta recibida (%s): HTTP %s  %.90s\n", origen, texto, nl ? nl + 1 : "");
}

static void enviarRadio() {
  const bool ok = enviarMensaje(TIPO_DATOS, mi_id, pend_seq, msg_pend, pend_n, MAX_SALTOS, pend_intento);
  Serial.printf(">> RADIO envio %lu, intento %u/%u, ttl %u: %s\n", (unsigned long)pend_seq, (unsigned)(pend_intento + 1), (unsigned)MAX_INTENTOS, (unsigned)MAX_SALTOS,
                ok ? "difundido" : "FALLO al enviar");
  esperando = ok;
  pend_t = millis();
}

/* >>> SOCIOS-FUNCIONES */
#if SOCIOS_ACTIVO
static int socioBuscarMac(const uint8_t* mac) {
  for (int i = 0; i < TOTAL_NODOS_MESH; i++) {
    uint8_t m[6];
    memcpy_P(m, TABLA_NODOS[i].mac, 6);
    if (memcmp(m, mac, 6) == 0) return i;
  }
  return -1;
}
/* Nombre del directorio saneado (la pasarela solo admite a-z, A-Z, 0-9, - y _). */
static void socioNombre(int i, char* out, size_t cap) {
  const char* p = nullptr;
  memcpy_P(&p, &TABLA_NODOS[i].nombre, sizeof(p));
  size_t n = 0;
  for (; p && p[n] && n + 1 < cap; n++) { const char c = p[n]; out[n] = (isalnum((unsigned char)c) || c == '-' || c == '_') ? c : '_'; }
  out[n] = 0;
}
static float socioSueloPct(int raw) { float v = (float)(1023 - raw) * 100.0f / 1023.0f; return v < 0 ? 0 : (v > 100 ? 100 : v); }     // misma escala que el dashboard (1023 = 0 %, 0 = 100 %): Victor y nuestro dashboard ven el MISMO %; inversa exacta de socioSueloRaw
static int   socioSueloRaw(float pct) { int r = (int)(1023.0f - pct * 10.23f + 0.5f);   /* la pasarela calcula % = (1023-raw)/1023 (calibracion 1023->0, 0->100): asi el % del otro grupo llega IDENTICO */ return r < 0 ? 0 : (r > 1023 ? 1023 : r); }

/* Cifra `msg` para la clave publica de la entrada `idx` del directorio: RSA-OAEP(SHA-256) de la clave AES + AES-256-CBC (como la calculadora). */
static bool socioCifrarHacia(int idx, const MensajeMesh& msg, PaqueteMeshCifrado* out) {
  memcpy(out->mac_origen, miMAC, 6);
  memcpy_P(out->mac_destino, TABLA_NODOS[idx].mac, 6);
  out->ttl_saltos = 4;
  static uint8_t K[32];
  rngBytes(K, sizeof(K));
  rngBytes(out->iv, 16);
  static br_aes_big_cbcenc_keys ctx;
  br_aes_big_cbcenc_init(&ctx, K, 32);
  static uint8_t iv[16];
  memcpy(iv, out->iv, 16);
  memcpy(out->payload_aes256, &msg, sizeof(MensajeMesh));
  br_aes_big_cbcenc_run(&ctx, iv, out->payload_aes256, sizeof(MensajeMesh));
  static uint8_t mod[RSA_MOD_BYTES];
  memcpy_P(mod, TABLA_NODOS[idx].rsa_pub_mod, RSA_MOD_BYTES);
  static uint8_t e[3] = {0x01, 0x00, 0x01};
  const br_rsa_public_key pk = { mod, RSA_MOD_BYTES, e, sizeof(e) };
  ESP.wdtFeed();
  const size_t n = br_rsa_i15_oaep_encrypt(&rng.vtable, &br_sha256_vtable, nullptr, 0, &pk, out->clave_aes_cifrada, RSA_MOD_BYTES, K, 32);
  ESP.wdtFeed();
  return n == RSA_MOD_BYTES;
}

#if !ROL_CONCENTRADOR
/* Mis lecturas hacia los otros grupos (se llama tras cada envio normal). */
static void enviarASocios() {
  if (!u_hay) return;
  static MensajeMesh m;
  memset(&m, 0, sizeof(m));
  m.tipo = 1;
  m.bomba_on = bomba ? 1 : 0;
  m.temperatura = u_dht_ok ? u_t : 0.0f;
  m.humedad_aire = u_dht_ok ? u_h : 0.0f;
  m.humedad_suelo = u_suelo_ok ? socioSueloPct(u_suelo) : 0.0f;
  m.id_paquete = envios;
  for (int i = 0; i < TOTAL_NODOS_MESH; i++) {
    uint8_t mac[6];
    memcpy_P(mac, TABLA_NODOS[i].mac, 6);
    if (memcmp(mac, miMAC, 6) == 0) continue;                                    // yo
    if (SOCIOS_DESTINOS == 1 && pgm_read_byte(&TABLA_NODOS[i].esConcentrador) != 1) continue;
    static char nom[41];
    socioNombre(i, nom, sizeof(nom));
    if (CONCENTRADOR_PROPIO[0] && strcmp(nom, CONCENTRADOR_PROPIO) == 0) continue;
    static PaqueteMeshCifrado pkt;
    if (!socioCifrarHacia(i, m, &pkt)) { Serial.printf("   [SOCIOS] no pude cifrar para %s\n", nom); continue; }
    tx_hecho = false;
    const int r = esp_now_send(mac, (uint8_t*)&pkt, sizeof(pkt));
    const uint32_t t0 = millis();
    while (!tx_hecho && (uint32_t)(millis() - t0) < 40) delay(1);
    Serial.printf("   [SOCIOS] >> %s (%02X:%02X:%02X:%02X:%02X:%02X): %s\n", nom, mac[0], mac[1], mac[2], mac[3], mac[4], mac[5], r == 0 ? "enviado" : "FALLO al enviar");
    delay(2);
  }
}
#endif

#if SOCIOS_RX
static uint32_t soc_ult_seq[TOTAL_NODOS_MESH], soc_boot[TOTAL_NODOS_MESH];

static bool socioDescifrar(PaqueteMeshCifrado* p, MensajeMesh* out) {
  const br_rsa_private_key sk = {
    RSA_MOD_BYTES * 8,
    (unsigned char*)MI_RSA_P,  RSA_PRIME_BYTES,
    (unsigned char*)MI_RSA_Q,  RSA_PRIME_BYTES,
    (unsigned char*)MI_RSA_DP, RSA_PRIME_BYTES,
    (unsigned char*)MI_RSA_DQ, RSA_PRIME_BYTES,
    (unsigned char*)MI_RSA_IQ, RSA_PRIME_BYTES
  };
  size_t len = RSA_MOD_BYTES;
  ESP.wdtFeed();
  const uint32_t ok = br_rsa_i15_oaep_decrypt(&br_sha256_vtable, nullptr, 0, &sk, p->clave_aes_cifrada, &len);
  ESP.wdtFeed();
  if (ok != 1 || len != 32) return false;
  static uint8_t K[32];
  memcpy(K, p->clave_aes_cifrada, 32);
  static br_aes_big_cbcdec_keys ctx;
  br_aes_big_cbcdec_init(&ctx, K, 32);
  static uint8_t iv[16];
  memcpy(iv, p->iv, 16);
  br_aes_big_cbcdec_run(&ctx, iv, p->payload_aes256, sizeof(MensajeMesh));
  memcpy(out, p->payload_aes256, sizeof(MensajeMesh));
  return true;
}

#if ROL_CONCENTRADOR
/* ORDENES del dashboard para nodos de OTROS grupos («Regar ahora» / «Parar»): la Pi las manda en la respuesta de la trama de ese nodo (@TX).
   Aqui se abre con la clave K de esa misma trama, y cada orden se reenvia como MSG_COMANDO (tipo 2, formato de la calculadora) cifrada para ese nodo.
   Su confirmacion llega como ACK (tipo 3) o, si su firmware no la manda a mi MAC, se deduce de la bomba en su siguiente telemetria. */
struct SocioOrden { bool pend, listo; char id[40]; uint8_t quiere; uint32_t ms; uint8_t veces; char estado; char det[48]; };
static SocioOrden soc_ord[TOTAL_NODOS_MESH];
static uint8_t    soc_K[TOTAL_NODOS_MESH][32];
static bool       soc_hayK[TOTAL_NODOS_MESH];
static char       soc_ult_orden[TOTAL_NODOS_MESH][40];
static uint32_t   soc_cmd_seq = 1;

static uint32_t socioIdDe(int idx) {
  uint8_t mo[6];
  memcpy_P(mo, TABLA_NODOS[idx].mac, 6);
  return ((uint32_t)mo[3] << 16) | ((uint32_t)mo[4] << 8) | mo[5];
}
static int socioPorId(uint32_t id) {                              // entrada del directorio (que no soy yo) cuyo id coincide
  for (int i = 0; i < TOTAL_NODOS_MESH; i++) {
    uint8_t mo[6];
    memcpy_P(mo, TABLA_NODOS[i].mac, 6);
    if (memcmp(mo, miMAC, 6) != 0 && socioIdDe(i) == id) return i;
  }
  return -1;
}
/* bomba = estado que informa el nodo (en su ACK o en su telemetria). Cierra la orden pendiente: ejecutada si coincide con lo pedido. */
static void socioConfirmar(int idx, uint8_t bomba, bool esAck) {
  SocioOrden& o = soc_ord[idx];
  if (!o.pend) return;
  if (!esAck) o.veces++;
  if ((bomba ? 1 : 0) == o.quiere) { o.estado = 'E'; strcpy(o.det, o.quiere ? "bomba encendida en el nodo" : "bomba apagada en el nodo"); }
  else if (esAck || o.veces >= 3 || (uint32_t)(millis() - o.ms) > 30000UL) { o.estado = 'R'; strcpy(o.det, "el nodo no cambio la bomba"); }
  else return;
  o.pend = false;
  o.listo = true;
}
static void socioRechazar(int idx, const char* id, const char* motivo) {
  SocioOrden& o = soc_ord[idx];
  memset(&o, 0, sizeof(o));
  strncpy(o.id, id, sizeof(o.id) - 1);
  o.estado = 'R';
  strncpy(o.det, motivo, sizeof(o.det) - 1);
  o.listo = true;
}
/* `texto` = respuesta de la Pi ya abierta: "200 0\n{json con ordenes}" */
static void socioOrdenes(int idx, const char* texto) {
  if (!texto || atoi(texto) != 200) return;
  const char* body = strchr(texto, '\n');
  if (!body) return;
  body++;
  const char* o = claveEn(body, nullptr, "ordenes");
  if (!o || *o != '[') return;
  const char* finArr = strchr(o, ']');
  if (!finArr) return;
  const char* p = o;
  for (uint8_t k = 0; k < 2; k++) {
    p = strchr(p + 1, '{');
    if (!p || p > finArr) break;
    const char* e = strchr(p, '}');
    if (!e) break;
    char id[40], tipo[12];
    double dur = 0, vence = 0;
    if (!textoEn(p, e, "id", id, sizeof(id)) || !idValido(id) || !textoEn(p, e, "tipo", tipo, sizeof(tipo)) || !numEn(p, e, "vence_s", vence)) { p = e; continue; }
    numEn(p, e, "dur_s", dur);
    p = e;
    if (strcmp(soc_ult_orden[idx], id) == 0) continue;            // esa orden ya se atendio (la Pi la reentrega hasta recibir el acuse)
    strncpy(soc_ult_orden[idx], id, sizeof(soc_ult_orden[idx]) - 1);
    uint8_t quiere;
    long d = (long)dur;
    if (vence <= 0) { socioRechazar(idx, id, "orden vencida"); continue; }
    if (strcmp(tipo, "riego") == 0) { quiere = 1; if (d < 5) d = 5; if (d > 600) d = 600; }
    else if (strcmp(tipo, "parar") == 0) { quiere = 0; d = 0; }
    else { socioRechazar(idx, id, "tipo de orden desconocido"); continue; }
    static MensajeMesh c;
    memset(&c, 0, sizeof(c));
    c.tipo = 2;                                                   // MSG_COMANDO
    c.target = 0;                                                 // TARGET_PUMP
    c.bomba_on = quiere;
    c.max_duracion = (uint16_t)d;
    c.id_paquete = soc_cmd_seq++;
    strncpy(c.command_id, id, sizeof(c.command_id) - 1);
    static PaqueteMeshCifrado pkt;
    uint8_t mac[6];
    memcpy_P(mac, TABLA_NODOS[idx].mac, 6);
    char nom[41];
    socioNombre(idx, nom, sizeof(nom));
    if (!socioCifrarHacia(idx, c, &pkt)) { socioRechazar(idx, id, "no pude cifrar para el nodo"); continue; }
    tx_hecho = false;
    const int r = esp_now_send(mac, (uint8_t*)&pkt, sizeof(pkt));
    Serial.printf("[SOCIOS] >> orden %s (%s %ld s) a %s: %s\n", id, tipo, d, nom, r == 0 ? "enviada" : "FALLO al enviar");
    if (r != 0) { socioRechazar(idx, id, "no pude enviar por radio"); continue; }
    SocioOrden& so = soc_ord[idx];
    memset(&so, 0, sizeof(so));
    strncpy(so.id, id, sizeof(so.id) - 1);
    so.pend = true;
    so.quiere = quiere;
    so.ms = millis();
  }
}
/* Respuesta de la Pi (rsa1:...) a la trama de un nodo de otro grupo: se abre con la K de esa trama y se aplican sus ordenes. */
static void socioResponder(int idx, uint8_t* m, size_t n) {
  if (!soc_hayK[idx] || n < 9 || memcmp(m, "rsa1:", 5) != 0) return;
  const int nb = b64DecEnSitio(m + 5, n - 5);
  if (nb < 12 + 16 + 1) return;
  uint8_t* bin = m + 5;
  const size_t nc = (size_t)nb - 28;
  char tema[40];
  snprintf(tema, sizeof(tema), "invernadero/nodo-%06x/rx", (unsigned)socioIdDe(idx));
  if (!aesGcm(soc_K[idx], 32, false, bin, tema, bin + 12, nc, bin + 12 + nc)) return;
  bin[12 + nc] = 0;
#if ORDENES_A_OTROS_GRUPOS
  socioOrdenes(idx, (const char*)(bin + 12));
#else
  (void)idx;   /* las ordenes de la Pi para nodos de otros grupos se descartan a proposito (ver ORDENES_A_OTROS_GRUPOS) */
#endif
}
#endif

/* Lectura de OTRO grupo -> trama del dashboard, cifrada con la clave de MI Pi, y a mi Pi (USB si soy concentrador, malla si soy nodo). */
static void socioEntregar(int idx, const MensajeMesh& m) {
  if (m.tipo != 1) return;                                                       // solo telemetria; comandos/acks de otro grupo no se tocan
  char nombre[41];
  socioNombre(idx, nombre, sizeof(nombre));
  uint8_t mo[6];
  memcpy_P(mo, TABLA_NODOS[idx].mac, 6);
  const uint32_t id = ((uint32_t)mo[3] << 16) | ((uint32_t)mo[4] << 8) | mo[5];   // como el id de chip del ESP8266: lo que usa la pasarela en la URL
  if (soc_ult_seq[idx] == 0 || m.id_paquete < soc_ult_seq[idx]) soc_boot[idx] = RANDOM_REG32;   // su secuencia volvio a empezar: otro arranque
  soc_ult_seq[idx] = m.id_paquete;
#if ROL_CONCENTRADOR
  socioConfirmar(idx, m.bomba_on, false);                                        // si habia una orden pendiente para este nodo, esta telemetria la confirma o la rechaza
#endif
  const float t = isnan(m.temperatura) ? 0.0f : m.temperatura, h = isnan(m.humedad_aire) ? 0.0f : m.humedad_aire;
  const float sp = isnan(m.humedad_suelo) ? 0.0f : m.humedad_suelo;
#if NUBE_DIRECTA
  {                                                                               // otro grupo: lo que abri por radio sube a la nube como JSON (HTTPS + api key), sin pasar por la Pi
    char cuerpo[220], uri[64];
    const int lj = snprintf(cuerpo, sizeof(cuerpo), "{\"nombre\":\"%s\",\"mac\":\"%02X:%02X:%02X:%02X:%02X:%02X\",\"seq\":%lu,\"temp\":%.1f,\"hum\":%.1f,\"suelo_pct\":%.1f,\"bomba\":%d}",
                            nombre, mo[0], mo[1], mo[2], mo[3], mo[4], mo[5], (unsigned long)m.id_paquete, (double)t, (double)h, (double)sp, m.bomba_on ? 1 : 0);
    snprintf(uri, sizeof(uri), "/socio/%s", nombre);
    size_t nr = 0;
    const int code = postNube(uri, "application/json", (const uint8_t*)cuerpo, (size_t)lj, nullptr, 0, repl, sizeof(repl), &nr);
    Serial.printf(">> %s (otro grupo) subido a la nube: HTTP %d\n", nombre, code);
    return;
  }
#endif
  static char plano[PLANO_MAX + 1];
  int ln = snprintf(plano, sizeof(plano), "%s\n{\"v\":1,\"fw\":\"socio-eva3\",\"boot\":%lu,\"seq\":%lu,\"temp\":%.1f,\"hum_aire\":%.1f,\"suelo_raw\":%d,\"bomba\":%d,\"fan\":%d}",
                          nombre, (unsigned long)soc_boot[idx], (unsigned long)m.id_paquete, (double)t, (double)h, socioSueloRaw(sp), m.bomba_on ? 1 : 0, m.fan_on ? 1 : 0);
  if (ln <= 0 || (size_t)ln >= sizeof(plano)) return;
#if ROL_CONCENTRADOR
  if (soc_ord[idx].listo && (size_t)ln + 150 < sizeof(plano) && plano[ln - 1] == '}') {   // acuse de la orden: viaja en esta trama (campo acks)
    SocioOrden& so = soc_ord[idx];
    const int add = snprintf(plano + ln - 1, sizeof(plano) - (size_t)ln + 1, ",\"acks\":[{\"id\":\"%s\",\"estado\":\"%s\",\"detalle\":\"%s\"}]}", so.id, so.estado == 'E' ? "ejecutada" : "rechazada", so.det);
    if (add > 0) ln += add - 1;
    so.listo = false;
  }
#endif
  char tema[40];
  snprintf(tema, sizeof(tema), "invernadero/nodo-%06x/tx", (unsigned)id);
  static uint8_t msg[MSG_MAX + 8];
  static uint8_t K[32];
  const size_t n = cifrarGenerico(plano, (size_t)ln, tema, msg, K);
  if (n == 0) { Serial.println("[SOCIOS] no pude cifrar con la clave de mi Pi (RSA_SOCIO_*)"); return; }
#if ROL_CONCENTRADOR
  memcpy(soc_K[idx], K, 32);                                                     // con esta K abro la respuesta de la Pi (ordenes) a esta trama
  soc_hayK[idx] = true;
#endif
#if ROL_CONCENTRADOR
  Serial.printf("\n@RX %06x %lu 0 1 nodo-%06x ", (unsigned)id, (unsigned long)m.id_paquete, (unsigned)mi_id);
  Serial.write(msg, n);
  Serial.print('\n');
#else
  enviarMensaje(TIPO_DATOS, id, m.id_paquete, msg, n, MAX_SALTOS, 0);
#endif
}

#if ROL_CONCENTRADOR
/* Para la pagina «Sistema» del dashboard: el puente reenvia estas lineas a la pasarela. Solo van valores PUBLICOS del paquete
   (IV y primeros bytes de la clave envuelta y del cifrado, capturados ANTES de abrirlo) y los campos ya descifrados; nunca la clave. */
static void hexA(char* out, const uint8_t* b, size_t n) { static const char H[] = "0123456789abcdef"; for (size_t i = 0; i < n; i++) { out[2 * i] = H[b[i] >> 4]; out[2 * i + 1] = H[b[i] & 15]; } out[2 * n] = 0; }
static void macA(char* out, const uint8_t* m) { snprintf(out, 18, "%02X:%02X:%02X:%02X:%02X:%02X", m[0], m[1], m[2], m[3], m[4], m[5]); }
#endif
/* En el bucle: abre lo que otros grupos me mandaron (el RSA-1024 privado tarda unos 100-300 ms en el ESP8266). */
static void atenderSocios() {
  for (uint8_t k = 0; k < SOC_N; k++) {
    if (!soc_q[k].lleno) continue;
    static PaqueteMeshCifrado p;
    memcpy(&p, (const void*)&soc_q[k].p, sizeof(p));
    soc_q[k].lleno = false;
    const int idx = socioBuscarMac(p.mac_origen);
    if (idx < 0) { Serial.println("[SOCIOS] paquete de una MAC que no esta en el directorio: descartado"); continue; }
    char nombre[41];
    socioNombre(idx, nombre, sizeof(nombre));
    static MensajeMesh m;
#if ROL_CONCENTRADOR
    char sIv[33], sClave[17], sCt[17], sMac[18];                                  // valores publicos: se copian ANTES de descifrar (se descifra en el mismo lugar)
    hexA(sIv, p.iv, 16); hexA(sClave, p.clave_aes_cifrada, 8); hexA(sCt, p.payload_aes256, 8); macA(sMac, p.mac_origen);
    const uint8_t ttl = p.ttl_saltos;
    const uint32_t t0 = millis();
#endif
    if (!socioDescifrar(&p, &m)) {
      Serial.printf("[SOCIOS] << %s: no pude abrirlo (¿cifrado con otra clave publica?)\n", nombre);
#if ROL_CONCENTRADOR
      Serial.printf("@CIFRA_FALLO {\"mac\":\"%s\",\"nombre\":\"%s\"}\n", sMac, nombre);
#endif
      continue;
    }
#if ROL_CONCENTRADOR
    {
      const float t = isnan(m.temperatura) ? 0.0f : m.temperatura, h = isnan(m.humedad_aire) ? 0.0f : m.humedad_aire, sp = isnan(m.humedad_suelo) ? 0.0f : m.humedad_suelo;
      Serial.printf("@CIFRA {\"mac\":\"%s\",\"nombre\":\"%s\",\"ttl\":%u,\"bytes\":%u,\"rsa_bits\":%u,\"ms\":%lu,\"clave\":\"%s\",\"iv\":\"%s\",\"ct\":\"%s\","
                    "\"tipo\":%u,\"seq\":%lu,\"temp\":%.1f,\"hum\":%.1f,\"suelo\":%.1f,\"bomba\":%u,\"fan\":%u}\n",
                    sMac, nombre, (unsigned)ttl, (unsigned)sizeof(PaqueteMeshCifrado), (unsigned)(RSA_MOD_BYTES * 8), (unsigned long)(millis() - t0), sClave, sIv, sCt,
                    (unsigned)m.tipo, (unsigned long)m.id_paquete, (double)t, (double)h, (double)sp, m.bomba_on ? 1u : 0u, m.fan_on ? 1u : 0u);
    }
#endif
#if ROL_CONCENTRADOR
    if (m.tipo == 3) {                                                           // ACK de una orden que le envie (MSG_ACK)
      if (soc_ord[idx].pend && strncmp(m.command_id, soc_ord[idx].id, 39) == 0) socioConfirmar(idx, m.bomba_on, true);
      Serial.printf("[SOCIOS] << %s: ACK de la orden %.39s (bomba %d)\n", nombre, m.command_id, m.bomba_on ? 1 : 0);
      continue;
    }
#endif
    Serial.printf("[SOCIOS] << %s: temp %.1f, hum %.1f, suelo %.0f %%, bomba %d (seq %lu)\n", nombre, (double)m.temperatura, (double)m.humedad_aire, (double)m.humedad_suelo, m.bomba_on ? 1 : 0, (unsigned long)m.id_paquete);
    socioEntregar(idx, m);
  }
}
#endif
#endif
/* <<< SOCIOS-FUNCIONES */

static void enviarDato() {
  envios++;
  static char plano[PLANO_MAX + 1];
  const size_t lt = snprintf(plano, sizeof(plano), "%s\n", mi_nombre);
  const size_t lj = armarJson(plano + lt, sizeof(plano) - lt);
  const uint32_t t0 = millis();
  const size_t n = cifrarParaServidor(plano, lt + lj);
  if (n == 0) { Serial.println("ERROR: no se pudo cifrar con la clave publica del servidor (RSA_SOCIO_*)"); return; }
  pend_n = n; pend_seq = envios; pend_intento = 0; esperando = false;
  Serial.printf("\n>> envio %lu: %u bytes cifrados (cifrar %lu ms)\n   json: %s\n", (unsigned long)pend_seq, (unsigned)n, (unsigned long)(millis() - t0), plano + lt);

  if (!FORZAR_RADIO && puede_subir) {
    size_t nr = 0;
    const int code = postServidor(mi_id, msg_pend, n, nullptr, 0, repl, sizeof(repl), &nr);
    if (code == 200) {
      fallos_red = 0;
      mostrarRespuesta(abrirRespuesta((uint8_t*)repl, nr), "servidor, directo");
      return;
    }
    if (code > 0 && code < 500) { Serial.printf("   servidor respondio HTTP %d (la radio no ayuda)\n", code); fallos_red = 0; return; }
    Serial.printf("   servidor sin respuesta (HTTP %d) -> lo mando por radio\n", code);
    anotarFalloRed();
  } else if (FORZAR_RADIO) {
    Serial.println("   FORZAR_RADIO 1 -> por radio");
  } else {
    Serial.println("   sin ruta a la red -> por radio");
  }
  enviarRadio();
}

/* Un vecino sin red me manda datos y YO tengo red: los subo en su nombre y le devuelvo la respuesta (cifrada para el, yo no la abro). */
static void subirComoRelevo() {
  const uint32_t id = dat.id, seq = dat.seq;
  const uint8_t intento = dat.intento;                            // la respuesta lleva el mismo intento: asi los vecinos no la descartan como repetida
  int saltos = (int)MAX_SALTOS - (int)dat.ttl + 1;               // recibido con ttl = MAX_SALTOS => llego directo => 1 salto
  if (saltos < 1) saltos = 1;
  if (saltos > 15) saltos = 15;
  char via[16];
  snprintf(via, sizeof(via), "nodo-%06x", (unsigned)mi_id);
  Serial.printf("\n<< datos de nodo-%06x (seq %lu, %u bytes, %d salto(s) por radio): los subo yo\n", (unsigned)id, (unsigned long)seq, (unsigned)dat.n, saltos);
  size_t nr = 0;
  const int code = postServidor(id, dat.buf, dat.n, via, saltos, repl, sizeof(repl), &nr);
  dat.completo = false;
  if (code == 200 && nr > 0) {
    fallos_red = 0;
    const bool ok = enviarMensaje(TIPO_RESP, id, seq, (const uint8_t*)repl, nr, MAX_SALTOS, intento);
    Serial.printf(">> subido via mi (nodo-%06x): la pasarela contesto, respuesta %s hacia nodo-%06x\n", (unsigned)mi_id, ok ? "difundida" : "NO se pudo difundir", (unsigned)id);
  } else {
    Serial.printf("   no pude subirlo (HTTP %d)\n", code);
    if (code <= 0 || code >= 500) anotarFalloRed();
  }
}

/* ------------------------------ Concentrador (PERFIL 1): puente USB con la Pi ------------------------------
   Protocolo por el puerto serie (una linea por mensaje; lo que NO empieza con '@' es registro de depuracion y el puente lo ignora):
     ESP -> Pi   @HOLA <nombre>
                 @RX <origen-hex> <seq> <intento> <saltos> <via> <mensaje rsa1:...>      mensaje completo de un nodo de la malla
     Pi  -> ESP  @TX <origen-hex> <seq> <intento> <respuesta rsa1:...>                   se difunde por la malla hacia el origen   */
#if ROL_CONCENTRADOR && !NUBE_DIRECTA
static char linea_pi[MSG_MAX + 80];
static size_t linea_n = 0;
static bool   linea_descartar = false;

static void pasarAlPuente() {
  int saltos = (int)MAX_SALTOS - (int)dat.ttl + 1;
  if (saltos < 1) saltos = 1;
  if (saltos > 15) saltos = 15;
  Serial.printf("\n@RX %06x %lu %u %d nodo-%06x ", (unsigned)dat.id, (unsigned long)dat.seq, (unsigned)dat.intento, saltos, (unsigned)mi_id);
  Serial.write(dat.buf, dat.n);
  Serial.print('\n');
  dat.completo = false;
}

static void atenderLineaPi(char* l, size_t n) {
  if (n < 5 || strncmp(l, "@TX ", 4) != 0) return;
  char* p = l + 4;
  char* fin = nullptr;
  const uint32_t id = (uint32_t)strtoul(p, &fin, 16);
  if (fin == p || *fin != ' ') return;
  p = fin + 1;
  const uint32_t seq = (uint32_t)strtoul(p, &fin, 10);
  if (fin == p || *fin != ' ') return;
  p = fin + 1;
  const uint8_t intento = (uint8_t)strtoul(p, &fin, 10);
  if (fin == p || *fin != ' ') return;
  p = fin + 1;
  const size_t nm = n - (size_t)(p - l);
#if SOCIOS_RX
  { const int si = socioPorId(id); if (si >= 0) { socioResponder(si, (uint8_t*)p, nm); Serial.printf(">> respuesta de la Pi para %06x (nodo de otro grupo): %s\n", (unsigned)id, ORDENES_A_OTROS_GRUPOS ? "ordenes del dashboard reenviadas" : "solo lectura, no se reenvian ordenes"); return; } }   // nodo de otro grupo: no se difunde por la malla propia
#endif
  const bool ok = enviarMensaje(TIPO_RESP, id, seq, (const uint8_t*)p, nm, MAX_SALTOS, intento);
  Serial.printf(">> respuesta de la Pi hacia nodo-%06x seq %lu: %s por la malla\n", (unsigned)id, (unsigned long)seq, ok ? "difundida" : "NO se pudo difundir");
}

static void leerPuente() {
  while (Serial.available() > 0) {
    const int c = Serial.read();
    if (c == '\n' || c == '\r') {
      if (!linea_descartar && linea_n > 0) { linea_pi[linea_n] = 0; atenderLineaPi(linea_pi, linea_n); }
      linea_n = 0; linea_descartar = false;
    } else if (linea_n < sizeof(linea_pi) - 1) {
      linea_pi[linea_n++] = (char)c;
    } else {
      linea_descartar = true;                                   // linea demasiado larga: se ignora hasta el salto de linea
    }
  }
}
#endif

static void atenderAcuse() {
  char* texto = nullptr;
  const bool mio = esperando && resp.seq == pend_seq;
  if (mio) texto = abrirRespuesta(resp.buf, resp.n);
  if (mio) {
    mostrarRespuesta(texto, "por la malla");
    if (texto) esperando = false;
  }
  resp.completo = false;
}

/* ------------------------------ setup / loop ------------------------------ */
void setup() {
#if ROL_CONCENTRADOR && !NUBE_DIRECTA
  Serial.setRxBufferSize(2048);                                 // la Pi manda lineas de hasta ~1,5 KB; el buffer por defecto (256) las cortaria
#endif
  Serial.begin(115200);
  delay(300);
  system_update_cpu_freq(SYS_CPU_160MHZ);
  mi_id = ESP.getChipId();
  boot_id = RANDOM_REG32;
  randomSeed(RANDOM_REG32);
  rngIniciar();
  snprintf(tema_tx_propio, sizeof(tema_tx_propio), "invernadero/nodo-%06x/tx", (unsigned)mi_id);
  snprintf(tema_rx_propio, sizeof(tema_rx_propio), "invernadero/nodo-%06x/rx", (unsigned)mi_id);
  Serial.printf("\n\n=== Malla ESP-NOW · %s ===\n", ROL_CONCENTRADOR ? (NUBE_DIRECTA ? "CONCENTRADOR (directo a la nube, WiFi)" : "CONCENTRADOR (puente USB con la Pi)") : (USAR_WIFI ? "nodo con WiFi (respaldo)" : "nodo de invernadero (solo radio)"));
  iniciarFlujo();
#if !ROL_CONCENTRADOR
  iniciarSensores();                                            // el concentrador no mide: no toca esos pines
#endif

  WiFi.persistent(false);
  WiFi.setAutoReconnect(false);                                 // el reintento lo controlo yo (un escaneo constante estorba a la radio)
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
#if !USAR_WIFI
  wifi_set_channel(CANAL);                                      // sin WiFi la radio se queda en CANAL; con WiFi el canal lo decide el router
#endif
  if (esp_now_init() != 0) { Serial.println("ERROR: esp_now_init"); return; }
  esp_now_set_self_role(ESP_NOW_ROLE_COMBO);
  esp_now_add_peer(BCAST, ESP_NOW_ROLE_COMBO, canal, nullptr, 0);
  esp_now_register_recv_cb(alRecibir);
  esp_now_register_send_cb(alEnviar);
  WiFi.macAddress(miMAC);
#if SOCIOS_ACTIVO
  for (int i = 0; i < TOTAL_NODOS_MESH; i++) {                  // ESP-NOW unicast exige registrar a cada vecino por su MAC
    uint8_t m[6];
    memcpy_P(m, TABLA_NODOS[i].mac, 6);
    if (memcmp(m, miMAC, 6) != 0) esp_now_add_peer(m, ESP_NOW_ROLE_COMBO, canal, nullptr, 0);
  }
  { const int yo = socioBuscarMac(miMAC); char nom[72] = "(NO esta en el directorio: otros grupos descartaran mis paquetes)"; if (yo >= 0) socioNombre(yo, nom, sizeof(nom));
    Serial.printf("MULTIGRUPO: directorio de %d placas · yo soy %s · %s\n", (int)TOTAL_NODOS_MESH, nom, SOCIOS_RX ? "puedo abrir lo que me manden (clave privada cargada)" : "solo envio (sin clave_privada_nodo.h)"); }
#else
  Serial.println("MULTIGRUPO: apagado (falta directorio_publico.h junto al .ino)");
#endif
#if USAR_WIFI
  conectarWifi(20000);
#endif

  for (size_t i = 0; i < sizeof(RSA_SOCIO_N); i++) if (RSA_SOCIO_N[i]) { srv_ok = true; break; }
  { const char* w = MI_ID; bool bien = w[0] && strlen(w) <= 40; for (const char* p = w; *p && bien; p++) bien = isalnum((unsigned char)*p) || *p == 0x2D || *p == 0x5F; if (bien) snprintf(mi_nombre, sizeof(mi_nombre), "%s", w); else snprintf(mi_nombre, sizeof(mi_nombre), "nodo-%06x", (unsigned)mi_id); }
  Serial.printf("MAC de esta placa: %s\n", WiFi.macAddress().c_str());
  Serial.printf("id nodo-%06x · canal ESP-NOW %d · saltos max %d\n", (unsigned)mi_id, (int)canal, (int)MAX_SALTOS);
  Serial.printf("clave publica del servidor: %s · identificador: %s\n", srv_ok ? "cargada" : "FALTA (pegar-claves.mjs)", mi_nombre);
#if NUBE_DIRECTA
  Serial.printf("concentrador DIRECTO A LA NUBE: oigo la malla (canal %d) y subo cada mensaje por HTTPS a https://%s (sin Pi ni PC); la respuesta vuelve por la malla.\n", (int)canal, NUBE_HOST);
#elif ROL_CONCENTRADOR
  Serial.println("concentrador: oigo la malla y entrego cada mensaje a la Pi por USB (@RX); la respuesta vuelve por la malla (@TX). Ejecute «npm run puente» en la Pi/PC.");
  Serial.printf("@HOLA %s\n", mi_nombre);
#elif USAR_WIFI
  Serial.printf("servidor: http://%s:%d  · %s\n", GATEWAY_HOST, (int)GATEWAY_PORT, FORZAR_RADIO ? "FORZAR_RADIO (mis datos van siempre por radio)" : "mis datos van por la red y, si falla, por radio");
#else
  Serial.printf("solo radio en el canal %d: mis datos los retransmiten los vecinos hasta el concentrador (max %d saltos)\n", (int)canal, (int)MAX_SALTOS);
#endif
  t_envio = millis() - cfg_interval_s * 1000UL + 4000UL;   // primer envio a los ~4 s
  t_hola = millis() - HOLA_MS + 3000UL + (RANDOM_REG32 % 4000);  // primera baliza a los ~3-7 s (distinta en cada placa)
}

void loop() {
  ESP.wdtFeed();
#if !ROL_CONCENTRADOR
  tickRiego();                                                  // riego local: corte por tiempo y medicion periodica
#endif
#if USAR_WIFI
  const bool wifi = WiFi.status() == WL_CONNECTED;
  if (wifi && (uint8_t)WiFi.channel() != canal) fijarCanalRadio((uint8_t)WiFi.channel());
  if (!wifi && (uint32_t)(millis() - t_wifi) >= (uint32_t)WIFI_REINTENTO_S * 1000UL && !esperando) conectarWifi(10000);
  puede_subir = wifi && (int32_t)(millis() - radio_hasta) >= 0;
#else
  puede_subir = ROL_CONCENTRADOR ? true : false;                // el concentrador es el unico que «sube» (a la Pi, por USB)
#endif

#if NUBE_DIRECTA
  nubeHora();
  if (dat.completo) subirComoRelevo();
  static uint32_t t_vivo = 0;
  if ((uint32_t)(millis() - t_vivo) >= 20000) {
    t_vivo = millis();
    Serial.printf("\n[NUBE] wifi %s · rssi %d · canal %d · hora %s · subidas ok %lu · errores %lu · ultimo HTTP %d · heap %lu\n", WiFi.status() == WL_CONNECTED ? "OK" : "SIN CONEXION",
                  (int)WiFi.RSSI(), (int)WiFi.channel(), time(nullptr) > 1700000000 ? "sincronizada" : "pendiente", (unsigned long)nube_ok, (unsigned long)nube_err, nube_ult, (unsigned long)ESP.getFreeHeap());
  }
#elif ROL_CONCENTRADOR
  leerPuente();
  if (dat.completo) pasarAlPuente();
  static uint32_t t_vivo = 0;
  if ((uint32_t)(millis() - t_vivo) >= 20000) { t_vivo = millis(); Serial.printf("\n@HOLA %s\n", mi_nombre); }   // para que un puente que se conecte despues me reconozca
#else
  if (dat.completo) subirComoRelevo();
#endif
  if (resp.completo) atenderAcuse();
#if SOCIOS_RX
  atenderSocios();
#endif
  atenderReenvios();
  if ((uint32_t)(millis() - t_hola) >= HOLA_MS) { t_hola = millis(); enviarHola(); }

  if (esperando && (uint32_t)(millis() - pend_t) >= ESPERA_ACUSE_MS) {
    if ((uint8_t)(pend_intento + 1) < MAX_INTENTOS) { pend_intento++; Serial.printf("   sin respuesta para el envio %lu; reintento por radio\n", (unsigned long)pend_seq); enviarRadio(); }
    else { Serial.printf("   sin respuesta para el envio %lu tras %u intentos: lo doy por perdido\n", (unsigned long)pend_seq, (unsigned)MAX_INTENTOS); esperando = false; }
  }
  if (cfg_interval_s > 0 && srv_ok && !esperando && (uint32_t)(millis() - t_envio) >= cfg_interval_s * 1000UL) {
    t_envio = millis();
    enviarDato();
#if SOCIOS_ACTIVO && !ROL_CONCENTRADOR
    enviarASocios();                                            // ademas, mis lecturas a los otros grupos (formato de la calculadora)
#endif
  }
  delay(2);
}
