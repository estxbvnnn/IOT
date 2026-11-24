#!/usr/bin/env node
/**
 * Prueba de compatibilidad del sketch multigrupo SIN placas:
 *   - el codigo REAL del .ino (regiones BASE / SOCIOS-TIPOS / SOCIOS-FUNCIONES) se compila en Docker con BearSSL;
 *   - los paquetes «de otro grupo» los fabrica AQUI una implementacion de referencia del esquema de la calculadora de Victor
 *     (RSA-OAEP SHA-256 de la clave AES + AES-256-CBC, struct de 64 bytes, paquete de 221 bytes), con node:crypto;
 *   - y lo que emite el sketch (paquetes hacia otros grupos, tramas hacia «mi Pi») lo abre esta misma referencia.
 *
 *   node pruebas/probar-socios.mjs          (necesita Docker; la 1.a vez construye la imagen con gcc + libbearssl)
 */
import { createCipheriv, createDecipheriv, createPublicKey, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, constants } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { clavePrivadaH, directorioH, generarClaves } from '../generar-directorio.mjs'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const TMP = path.join(AQUI, 'tmp')
const INO = path.join(AQUI, '..', 'nodo_multigrupo', 'nodo_multigrupo.ino')
let fallos = 0
const ok = (c, msg) => { console.log(`${c ? '  ✓' : '  ✗'} ${msg}`); if (!c) fallos++ }
const macBytes = (m) => Buffer.from(m.split(':').map((x) => parseInt(x, 16)))
const hexC = (b) => [...b].map((x) => '0x' + x.toString(16).padStart(2, '0')).join(', ')

// --------------------------------------------------------------------------- directorio de prueba (2 grupos)
const BITS = 1024
const nodos = [
  { nombre: 'GRUPO_1', mac: 'AA:BB:CC:00:00:01', conc: false },   // «mi» nodo
  { nombre: 'CONC_1', mac: 'AA:BB:CC:00:00:02', conc: true },     // «mi» concentrador
  { nombre: 'GRUPO_2', mac: 'AA:BB:CC:00:00:03', conc: false },   // nodo de Victor
  { nombre: 'CONC_2', mac: 'AA:BB:CC:00:00:04', conc: true },     // concentrador de Victor
]
for (const n of nodos) n.rsa = generarClaves(BITS)
const por = (nombre) => nodos.find((n) => n.nombre === nombre)
const pi = generateKeyPairSync('rsa', { modulusLength: 2048 })     // «mi Pi»: su publica va en RSA_SOCIO_*
const piN = Buffer.from(pi.publicKey.export({ format: 'jwk' }).n, 'base64url')

fs.rmSync(TMP, { recursive: true, force: true })
fs.mkdirSync(TMP, { recursive: true })

// --------------------------------------------------------------------------- referencia del esquema de la calculadora
function paqueteRef({ origen, destino, ttl = 4, tipo = 1, bomba = 0, fan = 0, temp, hum, suelo, seq, clavePubDestino }) {
  const K = randomBytes(32), iv = randomBytes(16)
  const p = Buffer.alloc(64)
  p.writeUInt8(tipo, 0); p.writeUInt8(bomba, 1); p.writeUInt8(fan, 2); p.writeUInt8(0, 3)
  p.writeFloatLE(temp, 4); p.writeFloatLE(hum, 8); p.writeFloatLE(suelo, 12); p.writeUInt16LE(0, 16); p.writeUInt16LE(0, 18); p.writeUInt32LE(seq, 20)
  const c = createCipheriv('aes-256-cbc', K, iv).setAutoPadding(false)
  const enc = Buffer.concat([c.update(p), c.final()])
  const wrapped = publicEncrypt({ key: clavePubDestino, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, K)
  return Buffer.concat([macBytes(origen), macBytes(destino), Buffer.from([ttl]), iv, wrapped, enc])
}
function abrirPaqueteRef(pkt, clavePriv) {
  const iv = pkt.subarray(13, 29), wrapped = pkt.subarray(29, 29 + BITS / 8), enc = pkt.subarray(29 + BITS / 8)
  const K = privateDecrypt({ key: clavePriv, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, wrapped)
  const d = createDecipheriv('aes-256-cbc', K, iv).setAutoPadding(false)
  const b = Buffer.concat([d.update(enc), d.final()])
  return { tipo: b.readUInt8(0), bomba: b.readUInt8(1), fan: b.readUInt8(2), temp: b.readFloatLE(4), hum: b.readFloatLE(8), suelo: b.readFloatLE(12), seq: b.readUInt32LE(20) }
}
function abrirRsa1(texto, id6) {                                   // «rsa1:» de la pasarela: clave RSA-2048 | nonce | cifrado | etiqueta, AAD = tema
  const bin = Buffer.from(texto.slice(5), 'base64')
  const K = privateDecrypt({ key: pi.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, bin.subarray(0, 256))
  const d = createDecipheriv('aes-256-gcm', K, bin.subarray(256, 268)).setAAD(Buffer.from(`invernadero/nodo-${id6}/tx`))
  d.setAuthTag(bin.subarray(bin.length - 16))
  return Buffer.concat([d.update(bin.subarray(268, bin.length - 16)), d.final()]).toString('utf8')
}

// --------------------------------------------------------------------------- regiones del sketch
const ino = fs.readFileSync(INO, 'utf8')
const region = (nombre) => {
  const m = new RegExp(`/\\* >>> ${nombre}[^\\n]*\\n([\\s\\S]*?)/\\* <<< ${nombre} \\*/`).exec(ino)
  if (!m) throw new Error(`no encuentro la region ${nombre} en el .ino`)
  return m[1]
}
function armarDir(nombreDir, nodoPropio) {
  const d = path.join(TMP, nombreDir)
  fs.mkdirSync(d, { recursive: true })
  fs.copyFileSync(path.join(AQUI, 'Arduino.h'), path.join(d, 'Arduino.h'))
  fs.copyFileSync(path.join(AQUI, 'probar-socios.cpp'), path.join(d, 'probar-socios.cpp'))
  fs.writeFileSync(path.join(d, 'directorio_publico.h'), directorioH(nodos, 6, BITS))
  fs.writeFileSync(path.join(d, 'clave_privada_nodo.h'), clavePrivadaH(por(nodoPropio), BITS))
  fs.writeFileSync(path.join(d, 'servidor.h'), `static const uint8_t RSA_SOCIO_N[256] = {\n${hexC(piN)}\n};\nstatic const uint8_t RSA_SOCIO_E[3] = {0x01, 0x00, 0x01};\n`)
  fs.writeFileSync(path.join(d, 'region_base.inc'), region('BASE'))
  fs.writeFileSync(path.join(d, 'region_tipos.inc'), region('SOCIOS-TIPOS'))
  fs.writeFileSync(path.join(d, 'region_func.inc'), region('SOCIOS-FUNCIONES'))
  return d
}
armarDir('A', 'CONC_1')        // placa A = mi CONCENTRADOR (rol 1)
armarDir('B', 'GRUPO_1')       // placa B = mi NODO (rol 0)

// --------------------------------------------------------------------------- entradas «de otro grupo»
const t = { temp: 23.5, hum: 55.5, suelo: 40, seq: 42, bomba: 1 }
const pubDe = (n) => createPublicKey(por(n).rsa.pem)
fs.writeFileSync(path.join(TMP, 'A', 'ok.bin'), paqueteRef({ origen: por('GRUPO_2').mac, destino: por('CONC_1').mac, ...t, clavePubDestino: pubDe('CONC_1') }))
fs.writeFileSync(path.join(TMP, 'A', 'desconocido.bin'), paqueteRef({ origen: '11:22:33:44:55:66', destino: por('CONC_1').mac, ...t, clavePubDestino: pubDe('CONC_1') }))
fs.writeFileSync(path.join(TMP, 'A', 'clavemala.bin'), paqueteRef({ origen: por('GRUPO_2').mac, destino: por('CONC_1').mac, ...t, clavePubDestino: pubDe('GRUPO_2') }))
fs.writeFileSync(path.join(TMP, 'B', 'ok.bin'), paqueteRef({ origen: por('GRUPO_2').mac, destino: por('GRUPO_1').mac, ...t, clavePubDestino: pubDe('GRUPO_1') }))

// --------------------------------------------------------------------------- compilar y ejecutar en Docker
const docker = (args, opt = {}) => execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 1 << 26, ...opt })
try { docker(['image', 'inspect', 'eva3-bearssl'], { stdio: 'pipe' }) } catch { console.log('construyendo la imagen eva3-bearssl (1.a vez)…'); docker(['build', '-q', '-t', 'eva3-bearssl', AQUI], { stdio: 'inherit' }) }
const correr = (dir, defs, entrada, mac) => docker(['run', '--rm', '-v', `${path.join(TMP, dir)}:/w`, '-w', '/w', 'eva3-bearssl', 'sh', '-c',
  `g++ -std=c++17 -w -I. ${defs} -o prueba probar-socios.cpp -lbearssl && ./prueba ${mac} ${entrada}`])

console.log('\n[A] concentrador (rol 1, mi MAC = CONC_1): recibe un paquete de GRUPO_2')
let sal = correr('A', '-DROL_CONCENTRADOR=1 -DSOCIOS_RX=1', 'ok.bin', por('CONC_1').mac)
const rx = sal.split('\n').find((l) => l.startsWith('@RX '))
ok(!!rx, 'emitio una linea @RX para el puente USB')
if (rx) {
  const m = /^@RX (\w+) (\d+) (\d+) (\d+) (\S+) (rsa1:\S+)$/.exec(rx)
  ok(!!m, 'formato @RX valido: id seq intento saltos via mensaje')
  if (m) {
    ok(m[1] === '000003', `id de la fuente = ultimos 3 bytes de la MAC de GRUPO_2 (${m[1]})`)
    ok(m[2] === '42', `seq = id_paquete original (${m[2]})`)
    const plano = abrirRsa1(m[6], m[1])
    const [nombre, json] = [plano.split('\n')[0], JSON.parse(plano.split('\n').slice(1).join('\n'))]
    ok(nombre === 'GRUPO_2', `la Pi lo vera como invernadero «${nombre}»`)
    ok(Math.abs(json.temp - 23.5) < 0.05 && Math.abs(json.hum_aire - 55.5) < 0.05, `temp ${json.temp} · hum ${json.hum_aire}`)
    ok(json.suelo_raw === 734, `suelo 40 % → suelo_raw ${json.suelo_raw} (esperado 734)`)
    ok(json.bomba === 1 && json.seq === 42 && json.fw === 'socio-eva3' && json.v === 1, `bomba ${json.bomba} · seq ${json.seq} · fw ${json.fw}`)
  }
}
sal = correr('A', '-DROL_CONCENTRADOR=1 -DSOCIOS_RX=1', 'desconocido.bin', por('CONC_1').mac)
ok(!sal.includes('@RX') && sal.includes('no esta en el directorio'), 'una MAC fuera del directorio se descarta')
sal = correr('A', '-DROL_CONCENTRADOR=1 -DSOCIOS_RX=1', 'clavemala.bin', por('CONC_1').mac)
ok(!sal.includes('@RX') && sal.includes('no pude abrirlo'), 'un paquete cifrado con otra clave se rechaza sin entregar nada')

console.log('\n[B] nodo (rol 0, mi MAC = GRUPO_1): envia a los otros grupos y reenvia lo que le llega')
sal = correr('B', '-DROL_CONCENTRADOR=0 -DSOCIOS_RX=1 -DCONCENTRADOR_PROPIO=\'"CONC_1"\'', 'ok.bin', por('GRUPO_1').mac)
const pkts = sal.split('\n').filter((l) => l.startsWith('PKT ')).map((l) => Buffer.from(l.slice(4), 'hex'))
ok(pkts.length === 1, `manda 1 paquete (solo al concentrador del otro grupo; CONC_1 es el propio): ${pkts.length}`)
if (pkts[0]) {
  const p = pkts[0]
  ok(p.length === 221, `tamaño ${p.length} bytes (cabe en ESP-NOW: máx 250)`)
  ok(p.subarray(0, 6).equals(macBytes(por('GRUPO_1').mac)) && p.subarray(6, 12).equals(macBytes(por('CONC_2').mac)), 'origen = GRUPO_1 · destino = CONC_2')
  const m = abrirPaqueteRef(p, por('CONC_2').rsa.pem)
  ok(m.tipo === 1 && m.bomba === 1 && Math.abs(m.temp - 24.5) < 1e-4 && Math.abs(m.hum - 61.25) < 1e-4 && Math.abs(m.suelo - 58.506) < 0.01 && m.seq === 7,
    `la referencia de Victor lo abre con SU clave privada: temp ${m.temp} · hum ${m.hum} · suelo ${m.suelo.toFixed(1)} % · seq ${m.seq}`)
  let rechazo = false
  try { abrirPaqueteRef(p, por('GRUPO_2').rsa.pem) } catch { rechazo = true }
  ok(rechazo, 'otra clave privada NO lo abre')
}
const rel = sal.split('\n').find((l) => l.startsWith('RELAY '))
ok(!!rel, 'un paquete de GRUPO_2 dirigido a mi nodo se reenvia a mi malla (hacia mi concentrador)')
if (rel) {
  const m = /^RELAY (\w+) (\w+) (\d+) (rsa1:\S+)$/.exec(rel)
  ok(!!m && m[1] === '11' && m[2] === '000003' && m[3] === '42', 'tipo DATOS 0x11 · id 000003 · seq 42')
  if (m) ok(abrirRsa1(m[4], m[2]).startsWith('GRUPO_2\n'), 'cifrado con la clave de MI Pi: nombre GRUPO_2 dentro')
}

console.log(fallos ? `\n✗ ${fallos} comprobación(es) fallaron` : '\n✓ TODO OK: el formato es compatible con el esquema de la calculadora')
process.exit(fallos ? 1 : 0)
