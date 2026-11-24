// Prueba en el PC de la region ORDENES del firmware (se incluye tal cual desde el .ino).
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cstdint>
#include <cstdarg>

static uint32_t fake_ms = 100000;
static uint32_t millis() { return fake_ms; }
struct { void printf(const char* f, ...) { va_list a; va_start(a, f); ::printf("   | "); vprintf(f, a); va_end(a); } void println(const char* s) { ::printf("   | %s\n", s); } } Serial;
#define PERIODO_S 10
#define RIEGO_AUTO 1
#define SUELO_ON 700
#define SUELO_OFF 500
#define SUELO_SAT 300
#define TEMP_MAX 40.0f
#define RIEGO_MAX_S 30
#define ESPERA_RIEGO_S 30
static uint32_t t_envio = 0;
static bool u_hay = true, u_dht_ok = true, u_suelo_ok = true;
static int u_suelo = 600;
static bool bomba = false, en_espera = false;
static uint32_t t_bomba_ini = 0, t_espera_ini = 0;
struct AckOrden { char id[40]; char estado; char det[48]; };

#include "region.inc"

static void bombaEncender() { bomba = true; t_bomba_ini = millis(); printf("   [BOMBA ON]\n"); }
static void bombaApagar(const char* m) { if (!bomba) return; bomba = false; bomba_manual_ms = 0; en_espera = true; t_espera_ini = millis(); printf("   [BOMBA OFF] %s\n", m); }

static int fallos = 0;
#define CHECK(c) do { if (!(c)) { printf("FALLO linea %d: %s\n", __LINE__, #c); fallos++; } } while (0)

int main() {
  char json[600];
  // 1) Regar ahora
  printf("1) riego 20 s\n");
  procesarRespuestaServidor("200 0\n{\"ok\":true,\"cfg\":{\"ver\":3,\"intervalo_s\":30,\"suelo_on\":700,\"suelo_off\":500,\"suelo_sat\":300,\"temp_max\":40,\"riego_max_s\":30,\"espera_s\":30,\"auto\":1},\"ordenes\":[{\"id\":\"ord-1\",\"tipo\":\"riego\",\"dur_s\":20,\"vence_s\":240}]}");
  CHECK(bomba); CHECK(bomba_manual_ms == 20000); CHECK(ack_n == 1); CHECK(cfg_interval_s == 30); CHECK(cfg_wait_s == 30); CHECK(cfg_ver == 3);
  size_t n = snprintf(json, sizeof(json), "{\"v\":1,\"seq\":1}");
  n = agregarAcks(json, n, sizeof(json));
  printf("   trama: %s\n", json);
  CHECK(strstr(json, "\"acks\":[{\"id\":\"ord-1\",\"estado\":\"ejecutada\",\"detalle\":\"regando 20 s\"}]}") != nullptr);
  CHECK(ack_enviados == 1);

  // 2) El servidor acepta la trama: el acuse sale de la cola. Reentrega de la misma orden: no se re-ejecuta.
  printf("2) reentrega de ord-1 con 200\n");
  procesarRespuestaServidor("200 0\n{\"ok\":true,\"ordenes\":[{\"id\":\"ord-1\",\"tipo\":\"riego\",\"dur_s\":20,\"vence_s\":200}]}");
  CHECK(ack_n == 1);                                             // el viejo se quito y el reintento vuelve a informar el mismo
  CHECK(bomba_manual_ms == 20000);

  // 3) Segunda orden mientras riega -> rechazada
  printf("3) otra orden mientras riega\n");
  procesarRespuestaServidor("200 0\n{\"ok\":true,\"ordenes\":[{\"id\":\"ord-2\",\"tipo\":\"riego\",\"dur_s\":10,\"vence_s\":200}]}");
  CHECK(ack_n == 2); CHECK(ack_cola[1].estado == 'R'); CHECK(strcmp(ack_cola[1].det, "ya esta regando") == 0);

  // 4) Parar
  printf("4) parar\n");
  procesarRespuestaServidor("200 0\n{\"ok\":true,\"ordenes\":[{\"id\":\"ord-3\",\"tipo\":\"parar\",\"vence_s\":200}]}");
  CHECK(!bomba);

  // 5) En espera entre riegos
  printf("5) en espera\n");
  fake_ms += 5000;
  procesarRespuestaServidor("200 0\n{\"ok\":true,\"ordenes\":[{\"id\":\"ord-4\",\"tipo\":\"riego\",\"dur_s\":10,\"vence_s\":200}]}");
  CHECK(!bomba); CHECK(strncmp(ack_cola[ack_n - 1].det, "en espera entre riegos", 22) == 0);

  // 6) Pasada la espera, vuelve a aceptar; vencida y suelo saturado se rechazan
  printf("6) tras la espera\n");
  fake_ms += 40000;
  procesarRespuestaServidor("200 0\n{\"ok\":true,\"ordenes\":[{\"id\":\"ord-5\",\"tipo\":\"riego\",\"dur_s\":100,\"vence_s\":200}]}");
  CHECK(bomba); CHECK(bomba_manual_ms == 30000);                 // acortada al maximo
  bombaApagar("prueba"); fake_ms += 40000;
  procesarRespuestaServidor("200 0\n{\"ok\":true,\"ordenes\":[{\"id\":\"ord-6\",\"tipo\":\"riego\",\"dur_s\":10,\"vence_s\":0}]}");
  CHECK(ack_cola[ack_n - 1].estado == 'R' && strcmp(ack_cola[ack_n - 1].det, "orden vencida") == 0);
  u_suelo = 200;
  procesarRespuestaServidor("200 0\n{\"ok\":true,\"ordenes\":[{\"id\":\"ord-7\",\"tipo\":\"riego\",\"dur_s\":10,\"vence_s\":200}]}");
  CHECK(strcmp(ack_cola[ack_n - 1].det, "suelo saturado") == 0);
  u_suelo = 600;

  // 7) Robustez: cfg invalida, respuestas truncadas, no-200, id peligroso
  printf("7) robustez\n");
  const uint32_t ver = cfg_ver;
  procesarRespuestaServidor("200 0\n{\"ok\":true,\"cfg\":{\"ver\":9,\"suelo_on\":100,\"suelo_off\":450}}");
  CHECK(cfg_ver == ver);
  const uint8_t antes = ack_n;
  procesarRespuestaServidor("401 0\n{\"ok\":false}");
  procesarRespuestaServidor("200 0\n{\"ok\":true,\"ordenes\":[{\"id\":\"ord-8\",\"tipo\":\"ri");
  procesarRespuestaServidor("200 0\n{\"ok\":true,\"ordenes\":[{\"id\":\"x\\\"y\",\"tipo\":\"riego\",\"dur_s\":10,\"vence_s\":200}]}");
  procesarRespuestaServidor("200 0\n{\"ok\":true,\"ordenes\":[]}");
  procesarRespuestaServidor(nullptr);
  procesarRespuestaServidor("200 0");
  CHECK(ack_n <= 4);
  (void)antes;

  // 8) Sin acks no se toca la trama
  ack_n = 0; ack_enviados = 0;
  n = snprintf(json, sizeof(json), "{\"v\":1}");
  CHECK(agregarAcks(json, n, sizeof(json)) == n);

  printf(fallos ? "\n%d FALLOS\n" : "\nTODO OK\n", fallos);
  return fallos ? 1 : 0;
}
