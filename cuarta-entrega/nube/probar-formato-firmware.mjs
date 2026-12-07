// Comprueba que los JSON que arma el FIRMWARE (nodo.ino) los entiende la nube:
//   1) armarJson        -> lo sube a /relay (cifrado rsa1)  -> normalizarNodo()
//   2) armarJsonPareja  -> lo manda por ESP-NOW a la pareja (formato corto, <= 250 B) -> normalizarPareja()
// Extrae el snprintf REAL del .ino, lo ejecuta con un mini-printf (valores de prueba por posicion) y falla si un campo no coincide con la nube,
// si el numero de argumentos no coincide con los «%» (lo que el compilador de Arduino no avisa) o si el JSON de la pareja no cabe en un frame.
// Uso: node nube/probar-formato-firmware.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizarNodo, normalizarPareja } from './telemetria.mjs'

const aqui = path.dirname(fileURLToPath(import.meta.url))
const ino = fs.readFileSync(path.join(aqui, '..', 'firmware', 'nodo', 'nodo.ino'), 'utf8').replace(/\r\n/g, '\n')

/** Ejecuta el snprintf que empieza en `inicio` (texto antes del formato) y termina en `fin`, con VALORES de prueba. */
function ejecutarSnprintf(inicio, fin, VALORES) {
  const a = ino.indexOf(inicio)
  const z = ino.indexOf(fin, a)
  assert(a > 0 && z > a, `no encuentro el snprintf «${inicio}» en nodo.ino`)
  const cuerpo = ino.slice(a + inicio.length, z).trim().replace(/\)\s*;\s*(\})?\s*$/, '')
  // separa «"formato" "concatenado" , arg1, arg2, ...» respetando comillas y parentesis
  let i = 0, fmt = ''
  while (i < cuerpo.length) {
    while (/\s/.test(cuerpo[i])) i++
    if (cuerpo[i] !== '"') break
    let j = i + 1
    while (cuerpo[j] !== '"') j += cuerpo[j] === '\\' ? 2 : 1
    fmt += cuerpo.slice(i + 1, j)
    i = j + 1
  }
  const resto = cuerpo.slice(i).replace(/^\s*,/, '')
  const argumentos = []
  let prof = 0, ini = 0, enCad = false
  for (let k = 0; k <= resto.length; k++) {
    const ch = resto[k]
    if (ch === '"' && resto[k - 1] !== '\\') enCad = !enCad
    if (!enCad && (ch === '(' || ch === '[')) prof++
    if (!enCad && (ch === ')' || ch === ']')) prof--
    if (k === resto.length || (!enCad && prof === 0 && ch === ',')) { argumentos.push(resto.slice(ini, k).trim()); ini = k + 1 }
  }
  const formato = fmt.replace(/\\"/g, '"').replace(/\\n/g, '\n')
  const specs = [...formato.matchAll(/%(\.\d+)?(l)?([sudf]|08lx)/g)]
  const nSpecs = [...formato.matchAll(/%(\.\d+)?(08lx|l?[sudf])/g)].length
  assert.equal(nSpecs, argumentos.length, `el formato tiene ${nSpecs} «%» y hay ${argumentos.length} argumentos:\n${argumentos.join('\n')}`)
  const valor = (expr) => { const v = VALORES.find(([re]) => re.test(expr)); assert(v, `argumento sin valor de prueba: ${expr}`); return v[1] }
  let n = 0
  return formato.replace(/%(\.(\d+))?(08lx|l?([sudf]))/g, (_, __, dec, tipo, t) => {
    const v = valor(argumentos[n++])
    if (tipo === '08lx') return Number(v).toString(16).padStart(8, '0')
    return t === 'f' ? Number(v).toFixed(Number(dec ?? 6)) : String(t === 's' ? v : Math.trunc(Number(v)))
  })
}

// ---------------------------------------------------------------- 1) telemetria propia (/relay)
const VALORES_NODO = [
  [/FIRMWARE_VERSION/, 'cuarta-2-directo'], [/boot_id/, 3735928559], [/envios/, 12], [/millis\(\)/, 123], [/^s_t$/, '24.8'], [/^s_h$/, '67.5'], [/^s_suelo$/, '580'],
  [/^bomba \?/, 0], [/estadoRiego/, 'reposo'], [/^nvec$/, 2], [/^conc \?/, 1], [/^s_fallas$/, '[]'], [/^s_mac$/, 'FC:F5:C4:AA:64:90'],
  [/\(double\)volt\b/, 3.3], [/\(double\)ma\b/, 82.4], [/volt \* ma/, 271.92], [/getFreeHeap/, 31720], [/getHeapFragmentation/, 4], [/getCpuFreqMHz/, 160], [/canal/, 6], [/reenviados/, 3],
]
const salida = ejecutarSnprintf('const size_t largo = snprintf(out, cap,', 'return agregarAcks(out, largo, cap);', VALORES_NODO)
console.log(salida)
const j = JSON.parse(salida)
const f = normalizarNodo('INVERNADERO_3', j, { rssi: -58, via: 'concentrador', saltos: 1 })
assert(f, 'la nube rechaza la trama del firmware')
const esperado = { temperature: 24.8, humidity: 67.5, mac: 'FC:F5:C4:AA:64:90', firmware: 'cuarta-2-directo', voltage: 3.3, current_ma: 82.4, free_heap: 31720, heap_fragmentation: 4, cpu_mhz: 160,
  uptime_s: 123, sequence: 12, channel: 6, neighbor_count: 2, forwarded_messages: 3, suelo_raw: 580, bomba: false, status: 'operativo', boot_id: 3735928559 }
for (const [k, v] of Object.entries(esperado)) assert.deepEqual(f[k], v, `campo ${k}: la nube lee ${f[k]} y el firmware manda ${v}`)
assert(Math.abs(f.power_mw - 271.9) < 0.2, 'power_mw ' + f.power_mw)
const bytes = 'INVERNADERO_3\n'.length + salida.length
const b64 = 5 + 4 * Math.ceil((268 + bytes + 16) / 3)
console.log(`\nOK  /relay: la nube entiende los ${Object.keys(j).length} campos del firmware. Mensaje: ${bytes} bytes -> ${b64} caracteres rsa1 = ${Math.ceil(b64 / 238)} fragmentos ESP-NOW (maximo 6)`)

// ---------------------------------------------------------------- 2) JSON corto para la pareja (ESP-NOW)
const VALORES_PAR = [
  [/^mi_nombre$/, 'INVERNADERO_3'], [/^s_t$/, '24.8'], [/^s_h$/, '67.5'], [/dht_ok \?/, 'OK'], [/\(double\)volt\b/, 3.3], [/\(double\)ma\b/, 82.4], [/volt \* ma/, 271.92],
  [/getFreeHeap/, 31720], [/getHeapFragmentation/, 4], [/getCpuFreqMHz/, 160], [/millis\(\)/, 125], [/envios/, 12], [/canal/, 6], [/^nvec$/, 2], [/reenviados/, 3],
  [/^rssi$/, -58], [/boot_id/, 3735928559], [/FIRMWARE_VERSION/, 'cuarta-2-directo'],
]
const par = ejecutarSnprintf('return snprintf(out, cap,', 'static void enviarAPareja()', VALORES_PAR)
console.log('\n' + par)
assert(par.length <= 250, `el JSON de la pareja mide ${par.length} B y un frame ESP-NOW admite 250`)
const jp = JSON.parse(par)
const p = normalizarPareja(jp, 'FC:F5:C4:AA:64:90', { rssi: null, canal: 6, via: null, saltos: null })
assert(p, 'la nube rechaza el JSON de la pareja')
const espPar = { node_id: 'INVERNADERO_3', temperature: 24.8, humidity: 67.5, status: 'operativo', voltage: 3.3, current_ma: 82.4, free_heap: 31720, heap_fragmentation: 4, cpu_mhz: 160,
  uptime_s: 125, sequence: 12, channel: 6, neighbor_count: 2, forwarded_messages: 3, rssi: -58, firmware: 'cuarta-2-directo', origen: 'pareja', mac: 'FC:F5:C4:AA:64:90' }
for (const [k, v] of Object.entries(espPar)) assert.deepEqual(p[k], v, `pareja, campo ${k}: la nube lee ${p[k]} y el firmware manda ${v}`)
// las claves son las que lee el firmware del companero (Victor): id,t,h,s,v,i,p,fh,hf,cpu,up,seq,ch,nb,fw,rssi,b,ver
for (const k of ['id', 't', 'h', 's', 'v', 'i', 'p', 'fh', 'hf', 'cpu', 'up', 'seq', 'ch', 'nb', 'fw', 'rssi', 'b', 'ver']) assert(k in jp, `falta la clave «${k}» que espera el firmware del companero`)
console.log(`OK  pareja: ${par.length} B (<= 250), las 18 claves del formato del companero y la nube lo normaliza a los 20 campos de la infografia`)
