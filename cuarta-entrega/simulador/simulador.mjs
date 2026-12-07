// SIMULADOR de la cuarta entrega (sin placas ni Raspberry): hace de NODOS + CONCENTRADOR y sube a la nube REAL.
//
//   nodo simulado --(cifra rsa1 con la clave publica de la nube)--> "concentrador" (este programa) --HTTPS POST /relay/<id>--> AWS
//   nodo de otro grupo (INVERNADERO_1) --> concentrador abre por radio --> POST /socio/<nombre> (JSON)
//
// Genera el MISMO mensaje que el firmware (nodo.ino, armarJson) y verifica la respuesta cifrada como lo hace el nodo.
// Uso:   node simulador/simulador.mjs [--intervalo 10] [--duracion 0] [--sin-socio] [--nodos 1] [--socio-viejo (formato de la 3.a eval.)]
//                                     [--caer INVERNADERO_3:60]  (ese nodo deja de transmitir a los 60 s: sale «Sin comunicacion»)
//                                     [--volver INVERNADERO_3:120] [--bomba INVERNADERO_3:30]  (a los 30 s riega 20 s: sube corriente/potencia)
// Lee cuarta-entrega/.nube.env (API_KEY, URL_BASE) o las variables de entorno API_KEY y URL_BASE. Clave publica: nube/public.pem.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const aqui = path.dirname(fileURLToPath(import.meta.url))
const raiz = path.join(aqui, '..')
const args = process.argv.slice(2)
const flag = (n) => args.includes(n)
const val = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d }
const multi = (n) => args.flatMap((a, i) => (a === n ? [args[i + 1]] : [])).map((x) => { const [nom, s] = x.split(':'); return { nom, s: Number(s) } })

let env = { ...process.env }
try { for (const l of fs.readFileSync(path.join(raiz, '.nube.env'), 'utf8').split(/\r?\n/)) { const i = l.indexOf('='); if (i > 0 && !env[l.slice(0, i)]) env[l.slice(0, i)] = l.slice(i + 1) } } catch { /* sin archivo: solo variables */ }
if (!env.API_KEY || !env.URL_BASE) { console.error('Falta API_KEY / URL_BASE (cuarta-entrega/.nube.env)'); process.exit(2) }
const publica = crypto.createPublicKey(fs.readFileSync(path.join(raiz, 'nube', 'public.pem')))
const INTERVALO = Number(val('--intervalo', 10)) * 1000
const DURACION = Number(val('--duracion', 0)) * 1000
const SERIE = flag('--serie')          // emite lineas @RX como el concentrador por USB (para probar pi/puente-nube.py): el registro va a stderr
const caer = multi('--caer'), volver = multi('--volver'), bomba = multi('--bomba')

const rnd = (a, b) => a + Math.random() * (b - a)
const OAEP = { padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }

// ---- nodo propio (relay): mismo contenido que armarJson() del firmware --------------------------------------------------
function crearNodo(nombre, mac, vecinos) {
  const id = 'nodo-' + mac.slice(-8).replace(/:/g, '').toLowerCase()
  return { nombre, mac, id, vecinos, boot: crypto.randomBytes(4).readUInt32BE(), t0: Date.now(), seq: 0, fwd: 0, temp: rnd(24, 27), hum: rnd(60, 70), suelo: Math.round(rnd(560, 640)), riegoHasta: 0, activo: true, ok: 0, err: 0 }
}
function trama(n) {
  n.seq++
  n.temp = Math.min(34, Math.max(18, n.temp + rnd(-0.25, 0.25)))
  n.hum = Math.min(90, Math.max(35, n.hum + rnd(-0.6, 0.6)))
  const regando = Date.now() < n.riegoHasta
  n.suelo = Math.round(Math.min(900, Math.max(300, n.suelo + (regando ? -25 : rnd(-1, 4)))))
  if (Math.random() < 0.05) n.fwd++
  // consumo ESTIMADO igual que el firmware: 3,30 V · (72 mA base + 68 mA si el rele esta energizado + 0..9 mA de la radio)
  const volt = 3.3, ma = 72 + (regando ? 68 : 0) + rnd(0, 9)
  return {
    v: 2, fw: 'cuarta-1', boot: n.boot, seq: n.seq, up: Math.round((Date.now() - n.t0) / 1000), temp: +n.temp.toFixed(1), hum_aire: +n.hum.toFixed(1),
    suelo_raw: n.suelo, bomba: regando ? 1 : 0, est: regando ? 'regando' : 'reposo', vecinos: n.vecinos, conc: 1, fallas: [],
    mac: n.mac, volt, ma: +ma.toFixed(1), mw: +(volt * ma).toFixed(1), heap: Math.round(rnd(30800, 32600)), frag: Math.round(rnd(3, 8)), cpu: 160, canal: 6, fwd: n.fwd,
  }
}
function cifrarComoNodo(texto, tema) {            // igual que cifrarGenerico() del .ino: K de un solo uso, RSA-OAEP-SHA256 + AES-256-GCM, AAD = tema
  const K = crypto.randomBytes(32), nonce = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', K, nonce)
  c.setAAD(Buffer.from(tema))
  const ct = Buffer.concat([c.update(texto), c.final()])
  return { payload: 'rsa1:' + Buffer.concat([crypto.publicEncrypt({ key: publica, ...OAEP }, K), nonce, ct, c.getAuthTag()]).toString('base64'), K }
}
function abrirRespuesta(payload, tema, K) {        // igual que abrirRespuesta() del .ino
  const raw = Buffer.from(payload.slice(5), 'base64')
  const d = crypto.createDecipheriv('aes-256-gcm', K, raw.subarray(0, 12))
  d.setAAD(Buffer.from(tema)); d.setAuthTag(raw.subarray(raw.length - 16))
  return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString()
}

const GW_MAC = 'A4:CF:12:FE:F2:CC'                  // el concentrador (CONC_GRUPO2)
let gwRssi = -58
async function subirNodo(n) {
  const json = trama(n)
  const tema = `invernadero/${n.id}/tx`
  const { payload, K } = cifrarComoNodo(`${n.nombre}\n${JSON.stringify(json)}`, tema)
  gwRssi = Math.max(-75, Math.min(-45, gwRssi + Math.round(rnd(-2, 2))))
  if (SERIE) { process.stdout.write(`\n@RX ${n.id.slice(5)} ${n.seq} 0 1 nodo-a4cffe ${payload}\n`); log(`${n.nombre} seq ${n.seq}: @RX emitido (${payload.length} car.)`); return }
  const t0 = Date.now()
  const r = await fetch(`${env.URL_BASE}/relay/${n.id}`, { method: 'POST', headers: { 'content-type': 'text/plain', 'x-api-key': env.API_KEY, 'x-gw-rssi': String(gwRssi), 'x-gw-canal': '6', 'x-via': 'concentrador', 'x-saltos': '1' }, body: payload })
  const cuerpo = await r.text()
  let ack = ''
  if (r.status === 200) { try { ack = abrirRespuesta(cuerpo, `invernadero/${n.id}/rx`, K).split('\n')[0] } catch { ack = 'RESPUESTA RECHAZADA (etiqueta invalida)' } }
  n.ok += r.status === 200 ? 1 : 0; n.err += r.status === 200 ? 0 : 1
  log(`${n.nombre.padEnd(14)} seq ${String(n.seq).padStart(4)} · ${json.temp} °C · ${json.hum_aire} % · ${json.ma} mA · ${payload.length} car. cifrados -> HTTP ${r.status}${ack ? ' · respuesta cifrada abierta: «' + ack + '»' : ' ' + cuerpo.slice(0, 60)} (${Date.now() - t0} ms)`)
}

// ---- nodo de otro grupo (formato de la calculadora de Victor): el concentrador lo abre por radio y sube el JSON -----------
function crearSocio(nombre, mac) { return { nombre, mac, seq: 0, temp: rnd(20, 23), hum: rnd(50, 60), suelo: rnd(60, 80), activo: true, ok: 0, err: 0 } }
async function subirSocio(s) {
  s.seq++
  s.temp = Math.min(30, Math.max(15, s.temp + rnd(-0.2, 0.2))); s.hum = Math.min(85, Math.max(35, s.hum + rnd(-0.5, 0.5))); s.suelo = Math.min(100, Math.max(20, s.suelo + rnd(-0.5, 0.3)))
  if (SERIE) {   // por USB el concentrador re-cifra lo del otro grupo con la clave de la nube y lo manda como @RX (ver socioEntregar en el .ino)
    const id = 'nodo-' + s.mac.slice(-8).replace(/:/g, '').toLowerCase()
    const json = { v: 1, fw: 'socio-eva3', boot: 1, seq: s.seq, temp: +s.temp.toFixed(1), hum_aire: +s.hum.toFixed(1), suelo_raw: Math.round(1023 - s.suelo * 10.23), bomba: 0, fan: 0 }
    const { payload } = cifrarComoNodo(`${s.nombre}
${JSON.stringify(json)}`, `invernadero/${id}/tx`)
    process.stdout.write(`
@RX ${id.slice(5)} ${s.seq} 0 1 nodo-a4cffe ${payload}
`); log(`${s.nombre} (otro grupo) seq ${s.seq}: @RX emitido`); return
  }
  const t0 = Date.now()
  if (!flag('--socio-viejo')) {   // NODO A NODO (4.a entrega): la pareja manda su JSON plano corto por ESP-NOW y NUESTRA placa lo sube a /socio/pareja con la MAC del paquete
    const j = { id: s.nombre, t: +s.temp.toFixed(1), h: +s.hum.toFixed(1), s: 'OK', v: 3.3, i: +(80 + rnd(0, 6)).toFixed(1), p: 0, fh: 31000 + Math.round(rnd(-300, 300)), hf: 8, cpu: 80, up: s.seq * Number(val('--intervalo', 10)), seq: s.seq, ch: 6, nb: 1, fw: s.seq, rssi: gwRssi, b: 'B-SIM-0001', ver: 'v4.0-esp8266-direct' }
    j.p = +(j.v * j.i).toFixed(1)
    const rp = await fetch(`${env.URL_BASE}/socio/pareja`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.API_KEY, 'x-peer-mac': s.mac, 'x-gw-rssi': String(gwRssi), 'x-gw-canal': '6' }, body: JSON.stringify(j) })
    s.ok += rp.status === 200 ? 1 : 0; s.err += rp.status === 200 ? 0 : 1
    log(`${s.nombre.padEnd(14)} seq ${String(s.seq).padStart(4)} · ${s.temp.toFixed(1)} °C · ${s.hum.toFixed(1)} % · (pareja por ESP-NOW, JSON plano ${JSON.stringify(j).length} B) -> HTTP ${rp.status} (${Date.now() - t0} ms)`)
    return
  }
  const r = await fetch(`${env.URL_BASE}/socio/${s.nombre}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.API_KEY, 'x-gw-rssi': String(gwRssi), 'x-gw-canal': '6' },
    body: JSON.stringify({ nombre: s.nombre, mac: s.mac, seq: s.seq, temp: +s.temp.toFixed(1), hum: +s.hum.toFixed(1), suelo_pct: +s.suelo.toFixed(1), bomba: 0 }) })
  s.ok += r.status === 200 ? 1 : 0; s.err += r.status === 200 ? 0 : 1
  log(`${s.nombre.padEnd(14)} seq ${String(s.seq).padStart(4)} · ${s.temp.toFixed(1)} °C · ${s.hum.toFixed(1)} % · (otro grupo, abierto por radio) -> HTTP ${r.status} (${Date.now() - t0} ms)`)
}

const log = (m) => (SERIE ? console.error : console.log)(`[${new Date().toLocaleTimeString('es-CL', { hour12: false })}] ${m}`)
const nodos = [crearNodo('INVERNADERO_3', 'FC:F5:C4:AA:64:90', 2)]
for (let i = 2; i <= Number(val('--nodos', 1)); i++) nodos.push(crearNodo(`INVERNADERO_${i + 2}`, `FC:F5:C4:AA:64:${(0x90 + i).toString(16).toUpperCase()}`, 2))
const socios = flag('--sin-socio') ? [] : [crearSocio('INVERNADERO_1', '68:C6:3A:D3:C0:E0')]

;(SERIE ? console.error : console.log)(`Simulador -> ${env.URL_BASE}\nConcentrador simulado ${GW_MAC} · ${nodos.length} nodo(s) propio(s) por /relay (cifrado rsa1) + ${socios.length} de otro grupo por /socio · cada ${INTERVALO / 1000} s\nCtrl+C para terminar.\n`)
const inicio = Date.now()
async function ciclo() {
  const t = (Date.now() - inicio) / 1000
  for (const x of [...nodos, ...socios]) {
    const cae = caer.some((c) => c.nom === x.nombre && t >= c.s), vuelve = volver.some((v) => v.nom === x.nombre && t >= v.s)
    x.activo = !cae || vuelve
    const b = bomba.find((c) => c.nom === x.nombre)
    if (b && t >= b.s && t < b.s + 1.5 * INTERVALO / 1000 && x.riegoHasta !== undefined && Date.now() > x.riegoHasta) x.riegoHasta = Date.now() + 20000
  }
  await Promise.all([...nodos.filter((n) => n.activo).map(subirNodo), ...socios.filter((s) => s.activo).map(subirSocio)].map((p) => p.catch((e) => log('ERROR de red: ' + e.message))))
}
await ciclo()
const timer = setInterval(async () => { if (DURACION && Date.now() - inicio >= DURACION) { clearInterval(timer); resumen(); return } await ciclo() }, INTERVALO)
function resumen() {
  const out = SERIE ? console.error : console.log
  out('\n=== Resumen ===')
  for (const x of [...nodos, ...socios]) out(`${x.nombre.padEnd(14)} enviados ok ${x.ok} · errores ${x.err}`)
}
process.on('SIGINT', () => { clearInterval(timer); resumen(); process.exit(0) })
