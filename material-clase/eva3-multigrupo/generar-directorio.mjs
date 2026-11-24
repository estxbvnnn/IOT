#!/usr/bin/env node
/**
 * Genera, EN EL MISMO FORMATO que la «calculadora RSA + MAC para red mesh» del grupo de Víctor
 * (https://github.com/V333I/IoT-Grupal · calculadora_rsa_mac_para_red_mesh_nodemcu.html), los archivos que el sketch incluye:
 *
 *   directorio_publico.h        → lo comparten TODAS las placas (nombre, MAC, rol y clave pública RSA de cada nodo)
 *   clave_privada_<NODO>.h      → SOLO para esa placa (se renombra a clave_privada_nodo.h dentro de su carpeta). NO se comparte ni se sube a git.
 *
 * Uso normal: usen la calculadora web de Víctor (una vez, entre los tres grupos) y peguen sus archivos en nodo_multigrupo/.
 * Este script sirve para probar sin la calculadora y como respaldo; produce exactamente la misma forma de salida.
 *
 *   node generar-directorio.mjs --salida ./claves --canal 6 --bits 1024 \
 *        GRUPO_1=AA:BB:CC:00:00:01 CONC_1=AA:BB:CC:00:00:02:conc GRUPO_2=AA:BB:CC:00:00:03 CONC_2=AA:BB:CC:00:00:04:conc
 *
 * Cada argumento NOMBRE=MAC[:conc]. «:conc» marca el rol CONCENTRADOR. Con RSA-1024 el paquete ESP-NOW mide 221 bytes (cabe en 250).
 */
import { generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i

function b64uBytes(s, largo) {
  let b = Buffer.from(s, 'base64url')
  if (b.length > largo) b = b.subarray(b.length - largo)               // un cero inicial de más
  return Buffer.concat([Buffer.alloc(largo - b.length), b])            // relleno a la izquierda: BearSSL pide el tamaño exacto
}

function hexC(buf, porLinea, sangria) {
  const filas = []
  for (let i = 0; i < buf.length; i += porLinea) {
    filas.push(sangria + [...buf.subarray(i, i + porLinea)].map((x) => '0x' + x.toString(16).padStart(2, '0')).join(', '))
  }
  return filas.join(',\n')
}

export function generarClaves(bits) {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: bits, publicExponent: 65537 })
  const j = privateKey.export({ format: 'jwk' })
  const mod = bits / 8, primo = bits / 16
  return { n: b64uBytes(j.n, mod), p: b64uBytes(j.p, primo), q: b64uBytes(j.q, primo), dp: b64uBytes(j.dp, primo), dq: b64uBytes(j.dq, primo), qi: b64uBytes(j.qi, primo), pem: privateKey }
}

export function parseNodo(arg) {
  const m = /^([A-Za-z0-9_-]{1,40})=([0-9A-Fa-f:]{17})(:conc)?$/.exec(arg)
  if (!m || !MAC_RE.test(m[2])) throw new Error(`argumento inválido «${arg}» (use NOMBRE=AA:BB:CC:DD:EE:FF  o  NOMBRE=AA:BB:CC:DD:EE:FF:conc)`)
  return { nombre: m[1], mac: m[2].toUpperCase(), conc: !!m[3] }
}

const macC = (mac) => mac.split(':').map((x) => '0x' + x).join(', ')

export function directorioH(nodos, canal, bits) {
  const modBytes = bits / 8
  const idxConc = Math.max(0, nodos.findIndex((n) => n.conc))
  const entradas = nodos.map((n, i) => `  // [${i}] ${n.nombre} (${n.conc ? 'CONCENTRADOR' : 'INVERNADERO'}) - MAC: ${n.mac}
  {
    "${n.nombre}",
    { ${macC(n.mac)} },
    ${n.conc ? 1 : 0},
    {
${hexC(n.rsa.n, 16, '      ')}
    }
  }`).join(',\n')
  return `// ============================================================================
// ARCHIVO: directorio_publico.h
// Compartido por TODOS los NodeMCU (Invernaderos y Concentradores)
// Red Mesh en Canal ${canal} con Claves Públicas RSA-${bits} hardcodeadas por MAC
// ============================================================================
#pragma once
#include <Arduino.h>

#define MESH_WIFI_CHANNEL     ${canal}
#define TOTAL_NODOS_MESH      ${nodos.length}
#define INDICE_CONCENTRADOR   ${idxConc}
#define RSA_MOD_BYTES         ${modBytes}   // ${bits} bits

struct NodoMeshInfo {
  const char* nombre;
  uint8_t mac[6];
  uint8_t esConcentrador; // 1 = Concentrador, 0 = Invernadero
  uint8_t rsa_pub_mod[RSA_MOD_BYTES];
};

// Guardado en memoria Flash (PROGMEM) para ahorrar RAM en el ESP8266
const NodoMeshInfo TABLA_NODOS[TOTAL_NODOS_MESH] PROGMEM = {
${entradas}
};
`
}

export function clavePrivadaH(n, bits) {
  const primo = bits / 16
  const arr = (nombre, b) => `const uint8_t ${nombre}[RSA_PRIME_BYTES] = {\n${hexC(b, 12, '  ')}\n};\n`
  return `// ============================================================================
// ARCHIVO: clave_privada_nodo.h
// EXCLUSIVO PARA EL NODO: ${n.nombre} (MAC: ${n.mac})
// ¡NO COMPARTIR EN OTROS NODOS NI SUBIR A GIT! Se usa con BearSSL para descifrar AES-256
// ============================================================================
#pragma once
#include <Arduino.h>

#define RSA_PRIME_BYTES ${primo}

// Componentes privados CRT (Chinese Remainder Theorem) para BearSSL en ESP8266
${arr('MI_RSA_P', n.rsa.p)}
${arr('MI_RSA_Q', n.rsa.q)}
${arr('MI_RSA_DP', n.rsa.dp)}
${arr('MI_RSA_DQ', n.rsa.dq)}
${arr('MI_RSA_IQ', n.rsa.qi)}`
}

function main() {
  const a = process.argv.slice(2)
  const val = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d }
  const salida = val('--salida', './claves')
  const canal = Number(val('--canal', '6'))
  const bits = Number(val('--bits', '1024'))
  if (![1024, 2048].includes(bits)) throw new Error('--bits debe ser 1024 (cabe en un paquete ESP-NOW) o 2048 (no cabe sin fragmentar)')
  const args = a.filter((x, i) => !x.startsWith('--') && !(i > 0 && a[i - 1].startsWith('--')))
  if (args.length < 2) throw new Error('indique al menos 2 nodos: NOMBRE=MAC[:conc] …')
  const nodos = args.map(parseNodo)
  if (new Set(nodos.map((n) => n.nombre)).size !== nodos.length) throw new Error('hay nombres repetidos')
  if (new Set(nodos.map((n) => n.mac)).size !== nodos.length) throw new Error('hay MAC repetidas')
  for (const n of nodos) n.rsa = generarClaves(bits)
  fs.mkdirSync(salida, { recursive: true })
  fs.writeFileSync(path.join(salida, 'directorio_publico.h'), directorioH(nodos, canal, bits))
  for (const n of nodos) fs.writeFileSync(path.join(salida, `clave_privada_${n.nombre}.h`), clavePrivadaH(n, bits), { mode: 0o600 })
  console.log(`✓ ${nodos.length} nodos · RSA-${bits} · canal ${canal} → ${salida}/`)
  for (const n of nodos) console.log(`  ${n.nombre.padEnd(14)} ${n.mac}  ${n.conc ? 'CONCENTRADOR' : 'invernadero'}`)
  console.log('\nCada placa: copie directorio_publico.h y SU clave_privada_<NOMBRE>.h (renombrada a clave_privada_nodo.h) junto al .ino.')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (e) { console.error(`✗ ${e.message}`); process.exit(1) }
}
