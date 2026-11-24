// Sustituto minimo de <Arduino.h> para compilar en el PC (Docker) las regiones del sketch que se prueban.
#pragma once
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cstdarg>
#include <cmath>
#include <cctype>
#include <bearssl.h>
using std::isnan;   // el core de Arduino lo expone en el espacio global

#define PROGMEM
#define memcpy_P memcpy
#define pgm_read_byte(p) (*(const uint8_t*)(p))
#define RANDOM_REG32 ((uint32_t)rand() ^ ((uint32_t)rand() << 16))

inline uint32_t millis() { static uint32_t t = 0; return t += 10; }   // avanza solo, como el reloj real (si no, los while de espera no terminan)
inline void delay(uint32_t) {}

struct EspStub { void wdtFeed() {} };
static EspStub ESP;

struct SerialStub {
  void printf(const char* f, ...) { va_list a; va_start(a, f); vprintf(f, a); va_end(a); }
  void println(const char* s) { ::printf("%s\n", s); }
  void print(char c) { ::putchar(c); }
  void write(const uint8_t* b, size_t n) { fwrite(b, 1, n, stdout); }
};
static SerialStub Serial;

// ESP-NOW: el envio solo anota el paquete para que la prueba lo vuelque.
static uint8_t esp_ultimo[256];
static int esp_ultimo_len = 0;
inline int esp_now_send(uint8_t* mac, uint8_t* data, int len) {
  (void)mac;
  memcpy(esp_ultimo, data, len);
  esp_ultimo_len = len;
  ::printf("PKT ");
  for (int i = 0; i < len; i++) ::printf("%02x", data[i]);
  ::printf("\n");
  return 0;
}
