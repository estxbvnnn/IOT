// Prueba en el PC del codigo REAL del sketch (regiones BASE, SOCIOS-TIPOS y SOCIOS-FUNCIONES) con BearSSL.
//   g++ ... -DROL_CONCENTRADOR=1|0 -DSOCIOS_RX=1 probar-socios.cpp      uso: ./prueba <mac_propia AA:BB:..> <entrada.bin|-> <nombre_propio_concentrador>
#include <Arduino.h>
#include "directorio_publico.h"
#define SOCIOS_ACTIVO 1
#if SOCIOS_RX
  #include "clave_privada_nodo.h"
#endif
#include "servidor.h"          // RSA_SOCIO_N / RSA_SOCIO_E: clave publica de «mi Pi»

static const uint8_t  TIPO_DATOS = 0x11;
static const uint8_t  MAX_SALTOS = 3;
static const size_t   MSG_MAX = 6 * 238;
static const size_t   PLANO_MAX = 700;
#ifndef CONCENTRADOR_PROPIO
#define CONCENTRADOR_PROPIO ""
#endif
#define SOCIOS_DESTINOS 1

static br_hmac_drbg_context rng;
static uint8_t  msg_pend[MSG_MAX];
static uint8_t  ultima_K[32];
static bool     hay_K = false;
static char     tema_tx_propio[40] = "invernadero/nodo-000000/tx", tema_rx_propio[40] = "invernadero/nodo-000000/rx";
static volatile bool tx_hecho = true;
static uint32_t mi_id = 0xC0FFEE, envios = 7;
static bool u_hay = true, u_dht_ok = true, u_suelo_ok = true, bomba = true;
static float u_t = 24.5f, u_h = 61.25f;
static int u_suelo = 600;

static bool enviarMensaje(uint8_t tipo, uint32_t id, uint32_t seq, const uint8_t* msg, size_t n, uint8_t ttl, uint8_t intento) {
  (void)ttl; (void)intento;
  ::printf("RELAY %02x %06x %lu ", tipo, (unsigned)id, (unsigned long)seq);
  fwrite(msg, 1, n, stdout);
  ::printf("\n");
  return true;
}

#include "region_base.inc"
#include "region_tipos.inc"
#include "region_func.inc"

static void macDe(const char* s, uint8_t* out) {
  unsigned v[6];
  sscanf(s, "%x:%x:%x:%x:%x:%x", &v[0], &v[1], &v[2], &v[3], &v[4], &v[5]);
  for (int i = 0; i < 6; i++) out[i] = (uint8_t)v[i];
}

int main(int argc, char** argv) {
  if (argc < 3) { fprintf(stderr, "uso: prueba <mac_propia> <entrada.bin|->\n"); return 2; }
  macDe(argv[1], miMAC);
  rngIniciar();
  // 1) Un paquete de otro grupo llega por ESP-NOW dirigido a mi MAC.
  if (strcmp(argv[2], "-") != 0) {
    FILE* f = fopen(argv[2], "rb");
    if (!f) { fprintf(stderr, "no abro %s\n", argv[2]); return 2; }
    PaqueteMeshCifrado p;
    const size_t n = fread(&p, 1, sizeof(p), f);
    fclose(f);
    printf("ENTRADA %zu bytes\n", n);
#if SOCIOS_RX
    memcpy((void*)&soc_q[0].p, &p, sizeof(p));
    soc_q[0].lleno = true;
    atenderSocios();
#endif
  }
#if !ROL_CONCENTRADOR
  // 2) Mis lecturas hacia los otros grupos.
  enviarASocios();
#endif
  return 0;
}
