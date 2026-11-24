/**
 * RECEPTOR en AWS Lambda: Raspberry Pi -> API Gateway -> esta funcion -> RDS PostgreSQL.
 *
 * Hace lo mismo que dashboard/scripts/aws-mock.ts, pero guardando en la RDS:
 *   1. comprueba la cabecera x-api-key,
 *   2. abre el lote «rsa1:» (RSA-2048 OAEP-SHA256 + AES-256-GCM; AAD = "invernadero/uplink/pi") con la clave PRIVADA (private.pem, empaquetada con la funcion),
 *   3. inserta las lecturas en iot_lecturas con ON CONFLICT (origen, id) DO NOTHING (un reintento de la Pi no duplica filas),
 *   4. anota el lote en iot_lotes.
 * Responde 200 solo si TODO se guardo: asi la Pi no avanza su cursor y reintenta el mismo lote.
 *
 * Variables de entorno: API_KEY, DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASS. Opcional: PERMITIR_CLARO=1 (acepta lotes sin cifrar, solo pruebas).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const AAD = 'invernadero/uplink/pi'
const PREFIJO = 'rsa1:'
const NONCE = 12
const TAG = 16
const MAX_LECTURAS = 1000

/** Abre «rsa1:...». Devuelve el texto o null si algo no coincide (clave distinta, dato alterado, formato roto). */
export function descifrarLote(payload, privada, aad = AAD) {
  if (!payload.startsWith(PREFIJO)) return null
  const raw = Buffer.from(payload.slice(PREFIJO.length).trim(), 'base64')
  const n = privada.asymmetricKeyDetails?.modulusLength / 8
  if (!n || raw.length < n + NONCE + TAG) return null
  let sesion
  try {
    sesion = crypto.privateDecrypt({ key: privada, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, raw.subarray(0, n))
  } catch { return null }
  if (sesion.length !== 16 && sesion.length !== 32) return null
  const resto = raw.subarray(n)
  try {
    const d = crypto.createDecipheriv(sesion.length === 16 ? 'aes-128-gcm' : 'aes-256-gcm', sesion, resto.subarray(0, NONCE))
    d.setAAD(Buffer.from(aad, 'utf8'))
    d.setAuthTag(resto.subarray(resto.length - TAG))
    return Buffer.concat([d.update(resto.subarray(NONCE, resto.length - TAG)), d.final()]).toString('utf8')
  } catch { return null }
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const int = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null)
const txt = (v, max = 120) => (typeof v === 'string' ? v.slice(0, max) : null)

/** Convierte una lectura del lote en una fila; null si no sirve (sin id, sin hora o sin nodo). */
export function normalizar(l) {
  if (!l || typeof l !== 'object') return null
  const id = Number(l.id)
  const ts = new Date(l.ts)
  const nodo = txt(l.nodo)
  if (!Number.isSafeInteger(id) || id < 0 || Number.isNaN(ts.getTime()) || !nodo) return null
  return {
    id, ts: ts.toISOString(), invernadero: txt(l.invernadero), nodo,
    temp_c: num(l.temp_c), hum_aire: num(l.hum_aire), suelo_raw: int(l.suelo_raw), suelo_pct: num(l.suelo_pct),
    flujo_lmin: num(l.flujo_lmin), bomba: typeof l.bomba === 'boolean' ? l.bomba : null, rssi: int(l.rssi),
    seq: Number.isSafeInteger(l.seq) ? l.seq : null, boot: Number.isSafeInteger(l.boot) ? l.boot : null,
    transporte: txt(l.transporte, 40), via: txt(l.via), saltos: int(l.saltos),
  }
}

const SQL_LECTURAS = `
  insert into iot_lecturas (origen, id, ts, invernadero, nodo, temp_c, hum_aire, suelo_raw, suelo_pct, flujo_lmin, bomba, rssi, seq, boot, transporte, via, saltos)
  select $1, * from unnest($2::bigint[], $3::timestamptz[], $4::text[], $5::text[], $6::float8[], $7::float8[], $8::int[], $9::float8[], $10::float8[],
                           $11::boolean[], $12::int[], $13::bigint[], $14::bigint[], $15::text[], $16::text[], $17::int[])
  on conflict (origen, id) do nothing`

/**
 * Logica completa, con la base inyectada (`db.query(sql, params)`) para poder probarla sin AWS.
 * Devuelve { status, body }.
 */
export async function procesar({ body, headers, db, privada, apiKey, permitirClaro = false }) {
  const h = Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
  const dado = Buffer.from(String(h['x-api-key'] ?? ''))
  const esperado = Buffer.from(String(apiKey ?? ''))
  if (!esperado.length || dado.length !== esperado.length || !crypto.timingSafeEqual(dado, esperado)) return { status: 403, body: 'api key' }

  let texto
  const crudo = String(body ?? '')
  if (crudo.startsWith(PREFIJO)) {
    texto = descifrarLote(crudo, privada)
    if (texto === null) return { status: 400, body: 'no descifra' }
  } else if (permitirClaro) {
    texto = crudo
  } else {
    return { status: 400, body: 'se exige cifrado' }
  }

  let lote
  try { lote = JSON.parse(texto) } catch { return { status: 400, body: 'json' } }
  if (!lote || !Array.isArray(lote.lecturas)) return { status: 400, body: 'formato' }
  if (lote.lecturas.length > MAX_LECTURAS) return { status: 413, body: 'lote demasiado grande' }

  const origen = txt(lote.origen, 60) || 'desconocido'
  const filas = lote.lecturas.map(normalizar).filter(Boolean)
  const descartadas = lote.lecturas.length - filas.length

  if (filas.length > 0) {
    const col = (k) => filas.map((f) => f[k])
    await db.query(SQL_LECTURAS, [origen, col('id'), col('ts'), col('invernadero'), col('nodo'), col('temp_c'), col('hum_aire'), col('suelo_raw'),
      col('suelo_pct'), col('flujo_lmin'), col('bomba'), col('rssi'), col('seq'), col('boot'), col('transporte'), col('via'), col('saltos')])
  }
  const enviado = lote.enviado && !Number.isNaN(new Date(lote.enviado).getTime()) ? new Date(lote.enviado).toISOString() : null
  await db.query('insert into iot_lotes (origen, enviado, lecturas) values ($1, $2, $3)', [origen, enviado, filas.length])
  return { status: 200, body: `ok ${filas.length}${descartadas ? ` (descartadas ${descartadas})` : ''}` }
}

// ----------------------------------------------------------------------------- Lambda
let pool = null
let clavePrivada = null

async function conectar() {
  if (pool) return pool
  const pg = (await import('pg')).default
  pool = new pg.Pool({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), database: process.env.DB_NAME,
    user: process.env.DB_USER, password: process.env.DB_PASS, max: 1, connectionTimeoutMillis: 8000,
    ssl: { rejectUnauthorized: false },        // RDS exige TLS; el trafico va cifrado dentro de la VPC (para validar la CA, empaquete el certificado de RDS)
  })
  return pool
}

export const handler = async (event) => {
  try {
    if (!clavePrivada) {
      const aqui = path.dirname(fileURLToPath(import.meta.url))
      clavePrivada = crypto.createPrivateKey(fs.readFileSync(path.join(aqui, 'private.pem')))
    }
    let body = event.body ?? ''
    if (event.isBase64Encoded) body = Buffer.from(body, 'base64').toString('utf8')
    const r = await procesar({
      body, headers: event.headers, db: await conectar(), privada: clavePrivada,
      apiKey: process.env.API_KEY, permitirClaro: process.env.PERMITIR_CLARO === '1',
    })
    if (r.status !== 200) console.log(`rechazado ${r.status}: ${r.body}`)
    else console.log(r.body)
    return { statusCode: r.status, headers: { 'content-type': 'text/plain' }, body: r.body }
  } catch (e) {
    console.error('error', e)
    return { statusCode: 500, headers: { 'content-type': 'text/plain' }, body: 'error interno' }   // la Pi reintenta el lote
  }
}
