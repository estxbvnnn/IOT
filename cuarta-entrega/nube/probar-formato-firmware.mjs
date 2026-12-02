// Comprueba que el JSON que arma el FIRMWARE (nodo.ino, armarJson) lo entiende la nube. Extrae el snprintf REAL del .ino, lo ejecuta con un mini-printf
// (con valores de prueba por posicion) y pasa el resultado por normalizarNodo(). Falla si un campo del firmware no coincide con la nube o si el
// numero de argumentos no coincide con los «%» del formato (lo que el compilador de Arduino no avisa).
// Uso: node nube/probar-formato-firmware.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizarNodo } from './telemetria.mjs'

const aqui = path.dirname(fileURLToPath(import.meta.url))
const ino = fs.readFileSync(path.join(aqui, '..', 'firmware', 'nodo', 'nodo.ino'), 'utf8').replace(/\r\n/g, '\n')
const a = ino.indexOf('const size_t largo = snprintf(out, cap,')
const z = ino.indexOf('return agregarAcks(out, largo, cap);')
assert(a > 0 && z > a, 'no encuentro el snprintf de armarJson en nodo.ino')
const cuerpo = ino.slice(a + 'const size_t largo = snprintf(out, cap,'.length, z).trim().replace(/\);\s*$/, '')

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
const specs = [...formato.matchAll(/%(\.\d+)?(l)?([sudf])/g)]
assert.equal(specs.length, argumentos.length, `el formato tiene ${specs.length} «%» y hay ${argumentos.length} argumentos:\n${argumentos.join('\n')}`)

// valores de prueba por argumento (se reconocen por su expresion)
const VALORES = [
  [/FIRMWARE_VERSION/, 'cuarta-1'], [/boot_id/, 3735928559], [/envios/, 12], [/millis\(\)/, 123], [/^s_t$/, '24.8'], [/^s_h$/, '67.5'], [/^s_suelo$/, '580'],
  [/^bomba \?/, 0], [/estadoRiego/, 'reposo'], [/^nvec$/, 2], [/^conc \?/, 1], [/^s_fallas$/, '[]'], [/^s_mac$/, 'FC:F5:C4:AA:64:90'],
  [/\(double\)volt\b/, 3.3], [/\(double\)ma\b/, 82.4], [/volt \* ma/, 271.92], [/getFreeHeap/, 31720], [/getHeapFragmentation/, 4], [/getCpuFreqMHz/, 160], [/canal/, 6], [/reenviados/, 3],
]
const valor = (expr) => { const v = VALORES.find(([re]) => re.test(expr)); assert(v, `argumento sin valor de prueba: ${expr}`); return v[1] }
let n = 0
const salida = formato.replace(/%(\.(\d+))?(l)?([sudf])/g, (_, __, dec, ___, t) => {
  const v = valor(argumentos[n++])
  return t === 'f' ? Number(v).toFixed(Number(dec ?? 6)) : String(t === 's' ? v : Math.trunc(Number(v)))
})
console.log(salida)
const j = JSON.parse(salida)
const f = normalizarNodo('INVERNADERO_3', j, { rssi: -58, via: 'concentrador', saltos: 1 })
assert(f, 'la nube rechaza la trama del firmware')
const esperado = { temperature: 24.8, humidity: 67.5, mac: 'FC:F5:C4:AA:64:90', firmware: 'cuarta-1', voltage: 3.3, current_ma: 82.4, free_heap: 31720, heap_fragmentation: 4, cpu_mhz: 160,
  uptime_s: 123, sequence: 12, channel: 6, neighbor_count: 2, forwarded_messages: 3, suelo_raw: 580, bomba: false, status: 'operativo', boot_id: 3735928559 }
for (const [k, v] of Object.entries(esperado)) assert.deepEqual(f[k], v, `campo ${k}: la nube lee ${f[k]} y el firmware manda ${v}`)
assert(Math.abs(f.power_mw - 271.9) < 0.2, 'power_mw ' + f.power_mw)
const bytes = 'INVERNADERO_3\n'.length + salida.length
const b64 = 5 + 4 * Math.ceil((268 + bytes + 16) / 3)
console.log(`\nOK: la nube entiende los ${Object.keys(j).length} campos del firmware. Mensaje: ${bytes} bytes -> ${b64} caracteres rsa1 = ${Math.ceil(b64 / 238)} fragmentos ESP-NOW (maximo 6)`)
