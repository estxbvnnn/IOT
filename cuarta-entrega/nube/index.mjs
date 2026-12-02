/**
 * Lambda «florasense-receptor» (CUARTA ENTREGA). Un solo API Gateway (HTTP API) con estas rutas:
 *   POST /relay/{id}   concentrador -> mensaje «rsa1:» de un nodo (cifrado de extremo a extremo)   [x-api-key]
 *   POST /socio/{id}   concentrador -> telemetria de otro grupo ya abierta por radio (JSON)        [x-api-key]
 *   GET  /api/nodos    ultimo dato de cada invernadero (lo lee la pagina)
 *   GET  /             la pagina del dashboard (prototipo del profe, ahora con datos reales)
 *   POST /ingest       (lo de antes) lote de la Raspberry Pi -> ingest.mjs
 * Variables: API_KEY, DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASS.  Claves: nube_private.pem (la de los nodos) y private.pem (la de la Pi, ingest.mjs).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SQL_TABLA, listarNodos, procesarRelay, procesarSocio } from './telemetria.mjs'

const aqui = path.dirname(fileURLToPath(import.meta.url))
let pool = null
let privada = null
let html = null
let tablaLista = false

async function conectar() {
  if (!pool) {
    const pg = (await import('pg')).default
    pool = new pg.Pool({
      host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), database: process.env.DB_NAME,
      user: process.env.DB_USER, password: process.env.DB_PASS, max: 1, connectionTimeoutMillis: 8000,
      ssl: { rejectUnauthorized: false },
    })
  }
  if (!tablaLista) {
    // Solo se crea si falta: dos arranques en frio a la vez no deben pelear por el DDL (la carrera de CREATE TABLE da 23505/42P07).
    const ya = await pool.query("select to_regclass('iot_telemetria') as t")
    if (!ya.rows[0].t) {
      try { await pool.query(SQL_TABLA) } catch (e) { if (!['23505', '42P07', '42710'].includes(e.code)) throw e }   // el otro arranque ya la creo
    }
    tablaLista = true
  }
  return pool
}

/** Un fallo transitorio de la base (conexion cortada por la VPC, arranque en frio) se reintenta UNA vez con una conexion nueva. */
const TRANSITORIOS = ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED', '57P01', '08000', '08003', '08006']
async function conReintento(fn) {
  try { return await fn() } catch (e) {
    const transitorio = TRANSITORIOS.includes(e.code) || /Connection terminated|timeout|ECONNRESET/i.test(String(e.message))
    if (!transitorio) throw e
    console.log('fallo transitorio, reintento una vez:', e.code ?? e.message)
    try { await pool?.end() } catch { /* ya cerrado */ }
    pool = null
    return fn()
  }
}

const resp = (statusCode, body, type = 'text/plain; charset=utf-8') => ({ statusCode, headers: { 'content-type': type, 'cache-control': 'no-store' }, body })

export const handler = async (event) => {
  // Mantenimiento: solo se puede invocar con credenciales de AWS (`aws lambda invoke`); por HTTP el evento trae requestContext y no pasa por aqui.
  if (event.mantenimiento && !event.requestContext) {
    const db = await conectar()
    if (event.mantenimiento === 'vaciar') { await db.query('truncate iot_telemetria'); return { ok: true, accion: 'vaciar' } }
    if (event.mantenimiento === 'borrar' && typeof event.node_id === 'string') {
      const r = await db.query('delete from iot_telemetria where node_id = $1', [event.node_id]); return { ok: true, borradas: r.rowCount }
    }
    if (event.mantenimiento === 'borrar_pruebas_pi') { const r = await db.query("delete from iot_lecturas where origen like 'prueba%'"); return { ok: true, borradas: r.rowCount } }
    if (event.mantenimiento === 'resumen') return (await db.query('select node_id, count(*) n, max(recibido_at) ultima from iot_telemetria group by node_id order by node_id')).rows
    return { ok: false }
  }
  const metodo = event.requestContext?.http?.method ?? 'POST'
  const ruta = event.rawPath ?? '/ingest'
  try {
    if (metodo === 'GET' && (ruta === '/' || ruta === '/index.html')) {
      html ??= fs.readFileSync(path.join(aqui, 'dashboard.html'), 'utf8')
      return resp(200, html, 'text/html; charset=utf-8')
    }
    if (metodo === 'GET' && ruta === '/api/nodos') {
      return resp(200, JSON.stringify(await conReintento(async () => listarNodos(await conectar()))), 'application/json')
    }
    const rel = metodo === 'POST' ? /^\/relay\/([A-Za-z0-9_-]{1,40})$/.exec(ruta) : null
    const soc = metodo === 'POST' ? /^\/socio\/([A-Za-z0-9_-]{1,40})$/.exec(ruta) : null
    if (rel || soc) {
      let body = event.body ?? ''
      if (event.isBase64Encoded) body = Buffer.from(body, 'base64').toString('utf8')
      let r
      if (rel) {
        privada ??= crypto.createPrivateKey(fs.readFileSync(path.join(aqui, 'nube_private.pem')))
        r = await conReintento(async () => procesarRelay({ id: rel[1], body, headers: event.headers, db: await conectar(), privada, apiKey: process.env.API_KEY }))
      } else {
        r = await conReintento(async () => procesarSocio({ body, headers: event.headers, db: await conectar(), apiKey: process.env.API_KEY }))
      }
      if (r.status !== 200) console.log(`rechazado ${r.status}: ${r.body} (${ruta})`)
      return resp(r.status, r.body)
    }
    if (metodo === 'POST' && ruta === '/ingest') return (await import('./ingest.mjs')).handler(event)
    return resp(404, 'no existe')
  } catch (e) {
    console.error('error', ruta, e)
    return resp(500, `error interno${e?.code ? ' ' + String(e.code).slice(0, 12) : ''}`)   // solo el codigo del error (nunca el mensaje): ayuda a diagnosticar; el concentrador reintenta
  }
}
