/* =====================================================================
   LEER-MAC: lo UNICO que hace es mostrar la MAC de la placa (para armar el directorio entre grupos).
   Sin sensores, sin radio, sin claves: sirve en cualquier ESP8266 (NodeMCU).

   Uso: subir a la placa  ->  Monitor Serie a 115200  ->  anotar la linea «MAC».
        Rotule la placa con un papelito (ej. «GRUPO_1») para no mezclarlas.
   Placa: NodeMCU 1.0 (ESP-12E Module). Cada 3 s repite el dato y parpadea el LED (para saber que vive).
   ===================================================================== */
#include <ESP8266WiFi.h>

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);
  digitalWrite(LED_BUILTIN, HIGH);
  WiFi.mode(WIFI_STA);          // la MAC que usa ESP-NOW es la de la estacion (STA)
  delay(300);
}

void loop() {
  uint8_t m[6];
  WiFi.macAddress(m);
  Serial.println();
  Serial.println(F("=========== LEER-MAC ==========="));
  Serial.printf("MAC (para el directorio): %02X:%02X:%02X:%02X:%02X:%02X\n", m[0], m[1], m[2], m[3], m[4], m[5]);
  Serial.printf("En formato C:             {0x%02X, 0x%02X, 0x%02X, 0x%02X, 0x%02X, 0x%02X}\n", m[0], m[1], m[2], m[3], m[4], m[5]);
  Serial.printf("Identificador del firmware: nodo-%02x%02x%02x\n", m[3], m[4], m[5]);
  Serial.printf("Chip ID: %06X   ·   canal WiFi actual: %d\n", ESP.getChipId(), (int)WiFi.channel());
  Serial.println(F("================================"));
  for (int i = 0; i < 3; i++) { digitalWrite(LED_BUILTIN, LOW); delay(120); digitalWrite(LED_BUILTIN, HIGH); delay(120); }
  delay(2400);
}
