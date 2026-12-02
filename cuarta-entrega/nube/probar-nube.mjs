// Prueba REAL contra la API desplegada: hace de nodo + concentrador (cifra como el firmware y sube por HTTPS).
// Uso:  node probar-nube.mjs [NOMBRE_NODO]      (lee ../.nube.env: API_KEY y URL_BASE; usa nube/public.pem)
// Despues se ve en la pagina. Para borrarlo:  aws lambda invoke ... {"mantenimiento":"borrar","node_id":"NOMBRE"}
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const aqui = path.dirname(fileURLToPath(import.meta.url))
const env = Object.fromEntries(fs.readFileSync(path.join(aqui, '..', '.nube.env'), 'utf8').split(/\r?\n/).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
const publica = crypto.createPublicKey(fs.readFileSync(path.join(aqui, 'public.pem')))
const nombre = process.argv[2] ?? 'PRUEBA_NUBE'
const id = 'nodo-' + crypto.randomBytes(3).toString('hex')

const json = { v: 2, fw: 'prueba-nube', boot: 4242, seq: 1, up: 95, temp: 24.8, hum_aire: 67.5, suelo_raw: 580, bomba: 0, fallas: [],
  mac: '02:00:00:00:00:99', volt: 3.3, ma: 82.4, mw: 271.9, heap: 31700, frag: 4, cpu: 160, canal: 6, vecinos: 1, fwd: 0 }
const K = crypto.randomBytes(32)
const nonce = crypto.randomBytes(12)
const c = crypto.createCipheriv('aes-256-gcm', K, nonce)
c.setAAD(Buffer.from(`invernadero/${id}/tx`))
const ct = Buffer.concat([c.update(`${nombre}\n${JSON.stringify(json)}`), c.final()])
const envuelta = crypto.publicEncrypt({ key: publica, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, K)
const payload = 'rsa1:' + Buffer.concat([envuelta, nonce, ct, c.getAuthTag()]).toString('base64')

const t0 = Date.now()
const r = await fetch(`${env.URL_BASE}/relay/${id}`, { method: 'POST', headers: { 'x-api-key': env.API_KEY, 'x-gw-rssi': '-58', 'x-via': 'nodo-prueba', 'x-saltos': '1', 'content-type': 'text/plain' }, body: payload })
const cuerpo = await r.text()
console.log(`POST /relay/${id} -> HTTP ${r.status} en ${Date.now() - t0} ms · ${payload.length} caracteres enviados`)
if (r.status === 200) {
  const raw = Buffer.from(cuerpo.slice(5), 'base64')
  const d = crypto.createDecipheriv('aes-256-gcm', K, raw.subarray(0, 12))
  d.setAAD(Buffer.from(`invernadero/${id}/rx`)); d.setAuthTag(raw.subarray(raw.length - 16))
  console.log('respuesta descifrada con K:', JSON.stringify(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString()))
} else console.log('respuesta:', cuerpo)
const n = await (await fetch(`${env.URL_BASE}/api/nodos`)).json()
const f = n.nodos.find((x) => x.node_id === nombre)
console.log(f ? `en la API: ${f.node_id} · ${f.temperature} °C · ${f.humidity} % · ${f.current_ma} mA · RSSI ${f.rssi} · en_linea=${f.en_linea}` : 'NO aparece en /api/nodos')
process.exitCode = r.status === 200 && f ? 0 : 1
