// Prueba local (sin AWS) del receptor: simula el cifrado que hace el firmware y comprueba todos los rechazos. Uso: node probar-local.mjs
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { abrirRsa, listarNodos, procesarRelay, procesarSocio } from './telemetria.mjs'

const aqui = path.dirname(fileURLToPath(import.meta.url))
const privada = crypto.createPrivateKey(fs.readFileSync(path.join(aqui, 'private.pem')))
const publica = crypto.createPublicKey(privada)
const apiKey = 'clave-de-prueba'

// Lado del NODO (igual que cifrarGenerico del .ino): K de un solo uso, OAEP-SHA256, AES-256-GCM con AAD = tema
function cifrarComoNodo(texto, tema, K = crypto.randomBytes(32)) {
  const envuelta = crypto.publicEncrypt({ key: publica, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, K)
  const nonce = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', K, nonce)
  c.setAAD(Buffer.from(tema))
  const ct = Buffer.concat([c.update(texto), c.final()])
  return { payload: 'rsa1:' + Buffer.concat([envuelta, nonce, ct, c.getAuthTag()]).toString('base64'), K }
}
function abrirRespuestaComoNodo(payload, tema, K) {
  const raw = Buffer.from(payload.slice(5), 'base64')
  const d = crypto.createDecipheriv('aes-256-gcm', K, raw.subarray(0, 12))
  d.setAAD(Buffer.from(tema)); d.setAuthTag(raw.subarray(raw.length - 16))
  return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString()
}

const filas = []
const db = { query: async (sql, p) => { filas.push(p); return { rows: [] } } }
const json = { v: 2, fw: 'cuarta-1', boot: 123456, seq: 7, up: 1230, temp: 24.8, hum_aire: 67.5, suelo_raw: 600, bomba: 0, fallas: [],
  mac: 'FC:F5:C4:AA:64:90', volt: 3.3, ma: 82.4, mw: 271.9, heap: 32500, frag: 4, cpu: 160, canal: 6, vecinos: 2, fwd: 3 }
const id = 'nodo-aa6490', tema = `invernadero/${id}/tx`
const cab = { 'X-Api-Key': apiKey, 'X-GW-RSSI': '-58', 'X-Via': 'nodo-2b9d3c', 'X-Saltos': '1' }

// 1) camino feliz
const { payload, K } = cifrarComoNodo(`INVERNADERO_3\n${JSON.stringify(json)}`, tema)
let r = await procesarRelay({ id, body: payload, headers: cab, db, privada, apiKey })
assert.equal(r.status, 200)
assert.equal(abrirRespuestaComoNodo(r.body, `invernadero/${id}/rx`, K), '200 0\n{"ok":true}')
const f = filas.at(-1)
assert.equal(f[0], 'INVERNADERO_3'); assert.equal(f[1], 'FC:F5:C4:AA:64:90'); assert.equal(f[4], 24.8); assert.equal(f[7], 3.3); assert.equal(f[18], -58)
console.log('OK  camino feliz: se descifra, se guarda y la respuesta vuelve cifrada con la K del nodo')

// 2) rechazos
const n0 = filas.length
const rechazo = async (nombre, args, esperado) => { const x = await procesarRelay({ id, body: payload, headers: cab, db, privada, apiKey, ...args }); assert.equal(x.status, esperado, nombre); console.log('OK  ' + nombre + ' -> ' + x.status) }
await rechazo('sin api key', { headers: {} }, 403)
await rechazo('api key mala', { headers: { 'x-api-key': 'otra' } }, 403)
await rechazo('texto en claro', { body: `INVERNADERO_3\n${JSON.stringify(json)}` }, 400)
await rechazo('base64 en claro', { body: 'b64:' + Buffer.from('x\n{}').toString('base64') }, 400)
await rechazo('otro id de nodo (AAD distinto: reinyeccion)', { id: 'nodo-111111' }, 400)
await rechazo('id con formato raro', { id: '../etc' }, 400)
const roto = payload.slice(0, -6) + (payload.slice(-6) === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA')
await rechazo('mensaje alterado', { body: roto }, 400)
const otraClave = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey
const ajeno = (() => { const K = crypto.randomBytes(32); const w = crypto.publicEncrypt({ key: otraClave, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, K); const nn = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', K, nn); c.setAAD(Buffer.from(tema)); const ct = Buffer.concat([c.update('a\n{}'), c.final()]); return 'rsa1:' + Buffer.concat([w, nn, ct, c.getAuthTag()]).toString('base64') })()
await rechazo('cifrado con otra clave publica', { body: ajeno }, 400)
await rechazo('rsa1 sin JSON valido', { body: cifrarComoNodo('X\nno-json', tema).payload }, 400)
await rechazo('nombre de nodo invalido', { body: cifrarComoNodo(`mal nombre\n${JSON.stringify(json)}`, tema).payload }, 400)
assert.equal(filas.length, n0, 'ningun rechazo debe guardar filas')

// 3) valores absurdos se descartan (no rompen la fila)
const sucio = { ...json, temp: 9999, hum_aire: 'x', volt: -5, heap: 1e12, mac: 'no-es-mac', fallas: ['dht', 'DROP TABLE'] }
r = await procesarRelay({ id, body: cifrarComoNodo(`INVERNADERO_3\n${JSON.stringify(sucio)}`, tema).payload, headers: cab, db, privada, apiKey })
assert.equal(r.status, 200)
const s = filas.at(-1)
assert.equal(s[4], null); assert.equal(s[5], null); assert.equal(s[7], null); assert.equal(s[10], null); assert.equal(s[1], null); assert.equal(s[6], 'falla: dht')
console.log('OK  valores fuera de rango -> null; fallas con texto raro filtradas')

// 4) socio
r = await procesarSocio({ body: JSON.stringify({ nombre: 'INVERNADERO_1', mac: '68:C6:3A:D3:C0:E0', seq: 4, temp: 21.5, hum: 55, suelo_pct: 77, bomba: 0 }), headers: { 'x-api-key': apiKey, 'x-gw-rssi': '-60' }, db, apiKey })
assert.equal(r.status, 200); assert.equal(filas.at(-1)[0], 'INVERNADERO_1'); assert.equal(filas.at(-1)[19], 235)
assert.equal((await procesarSocio({ body: '{}', headers: {}, db, apiKey })).status, 403)
assert.equal((await procesarSocio({ body: '{"nombre":"a b"}', headers: { 'x-api-key': apiKey }, db, apiKey })).status, 400)
console.log('OK  /socio: guarda con suelo 77 % = raw 235 y rechaza sin clave o con nombre invalido')

// 4b) pareja (nodo a nodo, JSON plano de la 4.a entrega: el que manda el firmware del companero por ESP-NOW)
const pareja = '{"id":"GH-001","t":23.4,"h":61.2,"s":"OK","v":3.30,"i":84.5,"p":278.9,"fh":31200,"hf":9,"cpu":80,"up":125,"seq":12,"ch":6,"nb":1,"fw":3,"rssi":-58,"b":"B-1A2B3C-00FF","ver":"v4.0-esp8266-direct"}'
r = await procesarSocio({ body: pareja, headers: { 'x-api-key': apiKey, 'x-peer-mac': 'aa:bb:cc:dd:ee:01' }, db, apiKey })
assert.equal(r.status, 200)
{ const f = filas.at(-1); const c = (n) => f[['node_id', 'mac', 'boot_id', 'firmware', 'temperature', 'humidity', 'status', 'voltage', 'current_ma', 'power_mw', 'free_heap', 'heap_fragmentation', 'cpu_mhz', 'uptime_s', 'sequence', 'channel', 'neighbor_count', 'forwarded_messages', 'rssi', 'suelo_raw', 'bomba', 'via', 'saltos', 'origen'].indexOf(n)]
  assert.equal(c('node_id'), 'GH-001'); assert.equal(c('mac'), 'AA:BB:CC:DD:EE:01'); assert.equal(c('temperature'), 23.4); assert.equal(c('status'), 'operativo')
  assert.equal(c('power_mw'), 278.9); assert.equal(c('free_heap'), 31200); assert.equal(c('sequence'), 12); assert.equal(c('forwarded_messages'), 3); assert.equal(c('rssi'), -58); assert.equal(c('origen'), 'pareja') }
// claves largas, valores absurdos -> null, id invalido -> 400
r = await procesarSocio({ body: JSON.stringify({ node_id: 'GH-002', temperature: 999, humidity: 50, voltage: 3.3, sequence: 1 }), headers: { 'x-api-key': apiKey }, db, apiKey })
assert.equal(r.status, 200); assert.equal(filas.at(-1)[4], null); assert.equal(filas.at(-1)[5], 50)
assert.equal((await procesarSocio({ body: '{"id":"x y","t":1}', headers: { 'x-api-key': apiKey }, db, apiKey })).status, 400)
console.log('OK  /socio con el JSON de la pareja (claves cortas y largas): 22 campos, MAC del paquete, rangos validados')

// 5) listado
const dbL = { query: async () => ({ rows: [{ node_id: 'A', recibido_at: new Date(), edad_s: '5' }, { node_id: 'B', recibido_at: new Date(Date.now() - 90000), edad_s: '90' }] }) }
const l = await listarNodos(dbL)
assert.equal(l.nodos[0].en_linea, true); assert.equal(l.nodos[1].en_linea, false)
console.log('OK  listado: 5 s en linea, 90 s sin comunicacion')
console.log('\nTodo bien.')
