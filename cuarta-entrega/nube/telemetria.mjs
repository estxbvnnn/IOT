/**
 * CUARTA ENTREGA · telemetria por invernadero, directo del concentrador a la nube (sin Raspberry Pi).
 *
 *   nodo --ESP-NOW (cifrado rsa1)--> concentrador (ESP8266, WiFi) --HTTPS POST /relay/<id>--> API Gateway --> Lambda --> RDS
 *
 * Seguridad: el mensaje del nodo viaja CIFRADO de extremo a extremo (RSA-2048 OAEP + AES-256-GCM, mismo formato «rsa1:» de la practica).
 * El concentrador solo lo reenvia sin abrirlo; la unica que tiene la clave privada es esta funcion. HTTPS protege el tramo
 * concentrador -> API y la cabecera x-api-key impide que cualquiera escriba datos. La respuesta vuelve cifrada con la
 * clave de sesion de ESA peticion (solo el nodo que la hizo puede leerla; el AAD es el tema «invernadero/<id>/rx»).
 *
 * Todo esta separado de la base y de Lambda (db inyectada) para poder probarlo sin AWS.
 */
import crypto from 'node:crypto'

const PREFIJO = 'rsa1:'
const NONCE = 12
const TAG = 16
export const FRAME_MAX = 4000
export const EN_LINEA_S = 35                      // «en linea» = ultima recepcion de hace <= 35 s (igual que el prototipo)

export const SQL_TABLA = `
  create table if not exists iot_telemetria (
    id bigserial primary key,
    recibido_at timestamptz not null default now(),
    node_id text not null,
    mac text,
    boot_id bigint,
    firmware text,
    temperature double precision,
    humidity double precision,
    status text,
    voltage double precision,
    current_ma double precision,
    power_mw double precision,
    free_heap integer,
    heap_fragmentation integer,
    cpu_mhz integer,
    uptime_s bigint,
    sequence bigint,
    channel integer,
    neighbor_count integer,
    forwarded_messages integer,
    rssi integer,
    suelo_raw integer,
    bomba boolean,
    via text,
    saltos integer,
    origen text not null default 'relay'
  );
  create index if not exists iot_telemetria_nodo_ts on iot_telemetria (node_id, recibido_at desc);`

// ------------------------------------------------------------------ cifrado (compatible con mqtt-crypto.ts y el firmware)
const oaep = (key) => ({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' })
const algoritmo = (k) => (k.length === 16 ? 'aes-128-gcm' : 'aes-256-gcm')

/** Abre «rsa1:...» dirigido a la clave privada de la nube. null si algo no coincide (clave distinta, tema distinto, dato alterado). */
export function abrirRsa(payload, tema, privada) {
  if (typeof payload !== 'string' || !payload.startsWith(PREFIJO)) return null
  const n = privada.asymmetricKeyDetails?.modulusLength / 8
  if (!n) return null
  let raw
  try { raw = Buffer.from(payload.slice(PREFIJO.length).trim(), 'base64') } catch { return null }
  if (raw.length < n + NONCE + TAG) return null
  let sesion
  try { sesion = crypto.privateDecrypt(oaep(privada), raw.subarray(0, n)) } catch { return null }
  if (sesion.length !== 16 && sesion.length !== 32) return null
  const resto = raw.subarray(n)
  try {
    const d = crypto.createDecipheriv(algoritmo(sesion), sesion, resto.subarray(0, NONCE))
    d.setAAD(Buffer.from(tema, 'utf8'))
    d.setAuthTag(resto.subarray(resto.length - TAG))
    const texto = Buffer.concat([d.update(resto.subarray(NONCE, resto.length - TAG)), d.final()]).toString('utf8')
    return { texto, sesion }
  } catch { return null }
}

/** Cifra la respuesta con la clave de sesion de la peticion: «rsa1:» + base64(nonce ‖ cifrado ‖ etiqueta). */
export function sellarRespuesta(texto, tema, sesion) {
  const nonce = crypto.randomBytes(NONCE)
  const c = crypto.createCipheriv(algoritmo(sesion), sesion, nonce)
  c.setAAD(Buffer.from(tema, 'utf8'))
  const ct = Buffer.concat([c.update(texto, 'utf8'), c.final()])
  return PREFIJO + Buffer.concat([nonce, ct, c.getAuthTag()]).toString('base64')
}

// ------------------------------------------------------------------ normalizacion
const num = (v, min = -1e9, max = 1e9) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null)
const ent = (v, min = -1e9, max = 1e9) => { const n = num(v, min, max); return n === null ? null : Math.round(n) }
const txt = (v, max = 60) => (typeof v === 'string' && v.length > 0 ? v.slice(0, max) : null)
const MAC_RE = /^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/
const NOMBRE_RE = /^[A-Za-z0-9_-]{1,40}$/

/** Trama que sube el concentrador (JSON del nodo + datos del gateway). Devuelve la fila o null si no sirve. */
export function normalizarNodo(nombre, j, gw) {
  if (!NOMBRE_RE.test(nombre ?? '') || !j || typeof j !== 'object') return null
  const fallas = Array.isArray(j.fallas) ? j.fallas.filter((x) => typeof x === 'string' && /^[a-z0-9_]{1,20}$/.test(x)).slice(0, 6) : []
  return {
    node_id: nombre,
    mac: typeof j.mac === 'string' && MAC_RE.test(j.mac) ? j.mac.toUpperCase() : null,
    boot_id: ent(j.boot, 0, 2 ** 53),
    firmware: txt(j.fw, 40),
    temperature: num(j.temp, -40, 85),
    humidity: num(j.hum_aire, 0, 100),
    status: fallas.length ? `falla: ${fallas.join(',')}` : 'operativo',
    voltage: num(j.volt, 0, 6),
    current_ma: num(j.ma, 0, 5000),
    power_mw: num(j.mw, 0, 30000),
    free_heap: ent(j.heap, 0, 1_000_000),
    heap_fragmentation: ent(j.frag, 0, 100),
    cpu_mhz: ent(j.cpu, 0, 1000),
    uptime_s: ent(j.up, 0, 2 ** 53),
    sequence: ent(j.seq, 0, 2 ** 53),
    channel: ent(j.canal, 0, 14),
    neighbor_count: ent(j.vecinos, 0, 255),
    forwarded_messages: ent(j.fwd, 0, 1_000_000_000),
    rssi: gw.rssi,
    suelo_raw: ent(j.suelo_raw, 0, 1023),
    bomba: typeof j.bomba === 'number' ? j.bomba === 1 : typeof j.bomba === 'boolean' ? j.bomba : null,
    via: gw.via, saltos: gw.saltos, origen: 'relay',
  }
}

/** Telemetria de OTRO grupo que el concentrador abrio por radio (formato de la calculadora): trae menos campos. */
export function normalizarSocio(j, gw) {
  if (!j || typeof j !== 'object' || !NOMBRE_RE.test(j.nombre ?? '')) return null
  const sp = num(j.suelo_pct, 0, 100)
  return {
    node_id: j.nombre, mac: typeof j.mac === 'string' && MAC_RE.test(j.mac) ? j.mac.toUpperCase() : null,
    boot_id: null, firmware: 'otro-grupo', temperature: num(j.temp, -40, 85), humidity: num(j.hum, 0, 100), status: 'operativo',
    voltage: null, current_ma: null, power_mw: null, free_heap: null, heap_fragmentation: null, cpu_mhz: null, uptime_s: null,
    sequence: ent(j.seq, 0, 2 ** 53), channel: gw.canal, neighbor_count: null, forwarded_messages: null, rssi: gw.rssi,
    suelo_raw: sp === null ? null : Math.round(1023 - sp * 10.23),
    bomba: typeof j.bomba === 'number' ? j.bomba === 1 : null, via: gw.via, saltos: gw.saltos, origen: 'socio',
  }
}

/** Telemetria de la PAREJA (otro invernadero que habla nodo a nodo por ESP-NOW, JSON plano del formato de la 4.a entrega):
 *  claves cortas {id,t,h,s,v,i,p,fh,hf,cpu,up,seq,ch,nb,fw,rssi,b,ver} o largas {node_id,temperature,humidity,...}. `mac` viene del paquete de radio. */
export function normalizarPareja(j, mac, gw) {
  if (!j || typeof j !== 'object') return null
  const g = (c, l) => (j[c] !== undefined ? j[c] : j[l])
  const id = g('id', 'node_id')
  if (typeof id !== 'string' || !NOMBRE_RE.test(id)) return null
  const txt = (v, max) => (typeof v === 'string' && v.length > 0 ? v.slice(0, max) : null)
  const est = txt(g('s', 'status'), 20)
  const rssi = ent(g('rssi', 'rssi'), -127, 0)
  return {
    node_id: id, mac: typeof mac === 'string' && MAC_RE.test(mac) ? mac.toUpperCase() : null,
    boot_id: txt(g('b', 'boot_id'), 20), firmware: txt(g('ver', 'firmware'), 24) ?? 'pareja',
    temperature: num(g('t', 'temperature'), -40, 85), humidity: num(g('h', 'humidity'), 0, 100),
    status: est === null ? 'operativo' : (/^(ok|operativo)$/i.test(est) ? 'operativo' : est),
    voltage: num(g('v', 'voltage'), 0, 60), current_ma: num(g('i', 'current_ma'), 0, 10000), power_mw: num(g('p', 'power_mw'), 0, 1e6),
    free_heap: ent(g('fh', 'free_heap'), 0, 2 ** 31), heap_fragmentation: ent(g('hf', 'heap_fragmentation'), 0, 100), cpu_mhz: ent(g('cpu', 'cpu_mhz'), 0, 1000),
    uptime_s: ent(g('up', 'uptime'), 0, 2 ** 40), sequence: ent(g('seq', 'sequence'), 0, 2 ** 53), channel: ent(g('ch', 'channel'), 0, 14) ?? gw.canal,
    neighbor_count: ent(g('nb', 'neighbor_count'), 0, 255), forwarded_messages: ent(g('fw', 'forwarded_messages'), 0, 2 ** 40), rssi: rssi ?? gw.rssi,
    suelo_raw: null, bomba: null, via: gw.via, saltos: gw.saltos, origen: 'pareja',
  }
}

const COLS = ['node_id', 'mac', 'boot_id', 'firmware', 'temperature', 'humidity', 'status', 'voltage', 'current_ma', 'power_mw', 'free_heap',
  'heap_fragmentation', 'cpu_mhz', 'uptime_s', 'sequence', 'channel', 'neighbor_count', 'forwarded_messages', 'rssi', 'suelo_raw', 'bomba', 'via', 'saltos', 'origen']
const SQL_INSERT = `insert into iot_telemetria (${COLS.join(',')}) values (${COLS.map((_, i) => '$' + (i + 1)).join(',')})`
export const guardar = (db, fila) => db.query(SQL_INSERT, COLS.map((c) => fila[c] ?? null))

// ------------------------------------------------------------------ cabeceras
const cab = (headers) => Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
function claveOk(h, apiKey) {
  const dado = Buffer.from(String(h['x-api-key'] ?? ''))
  const esperado = Buffer.from(String(apiKey ?? ''))
  return esperado.length > 0 && dado.length === esperado.length && crypto.timingSafeEqual(dado, esperado)
}
const entero = (v, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null }
function datosGateway(h) {
  return {
    rssi: entero(h['x-gw-rssi'], -127, 0), canal: entero(h['x-gw-canal'], 0, 14),
    via: typeof h['x-via'] === 'string' && NOMBRE_RE.test(h['x-via']) ? h['x-via'] : null, saltos: entero(h['x-saltos'], 0, 15),
  }
}

/** POST /relay/<nodo-xxxxxx>: cuerpo «rsa1:...» (lo que el nodo cifro). Devuelve { status, body } (body = «rsa1:...» con la respuesta). */
export async function procesarRelay({ id, body, headers, db, privada, apiKey }) {
  const h = cab(headers)
  if (!claveOk(h, apiKey)) return { status: 403, body: 'api key' }
  if (!/^nodo-[0-9a-f]{6}$/.test(id ?? '')) return { status: 400, body: 'id' }
  const crudo = String(body ?? '').trim()
  if (crudo.length > FRAME_MAX * 2) return { status: 413, body: 'demasiado grande' }
  if (!crudo.startsWith(PREFIJO)) return { status: 400, body: 'se exige cifrado' }
  const abierto = abrirRsa(crudo, `invernadero/${id}/tx`, privada)
  if (!abierto) return { status: 400, body: 'no descifra' }
  const nl = abierto.texto.indexOf('\n')
  if (nl <= 0) return { status: 400, body: 'formato' }
  let j
  try { j = JSON.parse(abierto.texto.slice(nl + 1)) } catch { return { status: 400, body: 'json' } }
  const fila = normalizarNodo(abierto.texto.slice(0, nl).trim(), j, datosGateway(h))
  if (!fila) return { status: 400, body: 'trama' }
  await guardar(db, fila)
  return { status: 200, body: sellarRespuesta('200 0\n{"ok":true}', `invernadero/${id}/rx`, abierto.sesion) }
}

/** POST /socio/<nombre>: JSON en claro por HTTPS del concentrador con la telemetria de otro grupo (ya abierta por radio). */
export async function procesarSocio({ body, headers, db, apiKey }) {
  const h = cab(headers)
  if (!claveOk(h, apiKey)) return { status: 403, body: 'api key' }
  let j
  try { j = JSON.parse(String(body ?? '')) } catch { return { status: 400, body: 'json' } }
  const esPareja = j && typeof j === 'object' && typeof j.nombre !== 'string' && (j.id !== undefined || j.node_id !== undefined)
  const fila = esPareja ? normalizarPareja(j, h['x-peer-mac'], datosGateway(h)) : normalizarSocio(j, datosGateway(h))
  if (!fila) return { status: 400, body: 'trama' }
  await guardar(db, fila)
  return { status: 200, body: 'ok' }
}

/** Ultimo dato de cada invernadero + estado (en linea si la ultima recepcion es reciente). */
export async function listarNodos(db) {
  const r = await db.query(`
    select * from (
      select distinct on (node_id) *, extract(epoch from now() - recibido_at) as edad_s
        from iot_telemetria where recibido_at > now() - interval '7 days' order by node_id, recibido_at desc
    ) t order by node_id`)
  const nodos = r.rows.map((f) => {
    const edad = Math.max(0, Math.round(Number(f.edad_s)))
    return { ...f, edad_s: edad, en_linea: edad <= EN_LINEA_S, ultima_recepcion: new Date(f.recibido_at).toISOString() }
  })
  return { ahora: new Date().toISOString(), en_linea_s: EN_LINEA_S, nodos }
}
