/**
 * Registro de eventos de TODOS los sistemas en la base (tabla iot.system_events), para la página «Sistema» del dashboard.
 * Cada servicio (pasarela, uplink a AWS, sync, y el puente USB vía la pasarela) llama a `linea(fuente, texto)` con la MISMA línea que
 * imprime en su consola: el código fijo del comienzo (NODO_CONECTADO, UPLINK_ENVIADO…) pasa a ser la columna `code`.
 *
 * Reglas: (1) NUNCA debe romper al servicio: si la base falla, se descarta con un aviso por minuto; (2) la cola está acotada;
 * (3) la tabla se recorta sola (≈5 000 filas); (4) no se guardan claves ni tokens (el llamador solo pasa texto ya apto para consola).
 */
import type { Db } from '../../src/lib/db/types'

export type Fuente = 'puente' | 'pasarela' | 'cifrado' | 'malla' | 'uplink' | 'sync' | 'sistema'
export type Nivel = 'info' | 'aviso' | 'error'
export const FUENTES: readonly Fuente[] = ['puente', 'pasarela', 'cifrado', 'malla', 'uplink', 'sync', 'sistema']

export interface EventoSistema {
  fuente: Fuente
  nivel: Nivel
  codigo: string
  nodo?: string | null
  mensaje: string
  detalle?: Record<string, unknown> | null
}

const MAX_COLA = 500
const MAX_FILAS = 5000
const MAX_MENSAJE = 600

const RE_CODIGO = /^([A-Z][A-Z0-9_]{2,})(?=\s|$)/
const RE_PREFIJO = /^([A-Za-z]{3,10}):\s/
const RE_NODO = /\bnodo-[0-9a-f]{6}\b/i
const RE_ERROR = /ERROR|NO_RESPONDE|FALLO|CAIDA|CAÍDA/
const RE_AVISO = /RECHAZ|DESCART|DESCONECT|SIN_SENAL|SIN_RESPUESTA|DESACTIVADO|VENCID|FALLIDO|INVALIDO/

/** Convierte una línea de consola en un evento. Reconoce «CODIGO texto» y «PREFIJO: texto» (MALLA:, MQTT:, HTTP:…). */
export function lineaAEvento(fuente: Fuente, linea: string): EventoSistema {
  const limpia = linea.replace(/^\[\d{4}-\d{2}-\d{2}[ T][\d:]{8}\]\s*/, '').trim().slice(0, MAX_MENSAJE)
  let codigo = 'LOG'
  let mensaje = limpia
  let f: Fuente = fuente
  const c = RE_CODIGO.exec(limpia)
  if (c) { codigo = c[1]!; mensaje = limpia.slice(codigo.length).trim() }
  else {
    const p = RE_PREFIJO.exec(limpia)
    if (p) { codigo = p[1]!.toUpperCase(); mensaje = limpia.slice(p[0].length).trim() }
  }
  if (fuente === 'pasarela' && codigo === 'MALLA') f = 'malla'
  const nivel: Nivel = RE_ERROR.test(codigo) ? 'error' : RE_AVISO.test(codigo) ? 'aviso' : 'info'
  const nodo = RE_NODO.exec(limpia)?.[0]?.toLowerCase() ?? null
  return { fuente: f, nivel, codigo, nodo, mensaje: mensaje || codigo }
}

export class RegistroSistema {
  private db: Db | null = null
  private cola: EventoSistema[] = []
  private timer: NodeJS.Timeout | null = null
  private insertados = 0
  private ultimoAviso = 0
  private ocupado = false

  /** Empieza a guardar (lo anterior que estaba en cola se guarda también). */
  conectar(db: Db): void {
    this.db = db
    if (!this.timer) {
      this.timer = setInterval(() => void this.vaciar(), 1000)
      this.timer.unref()
    }
  }

  linea(fuente: Fuente, linea: string): void { this.push(lineaAEvento(fuente, linea)) }

  push(e: EventoSistema): void {
    if (this.cola.length >= MAX_COLA) this.cola.shift()
    this.cola.push({ ...e, mensaje: e.mensaje.slice(0, MAX_MENSAJE) })
  }

  /** Guarda lo pendiente. Nunca lanza. */
  async vaciar(): Promise<void> {
    const db = this.db
    if (!db || this.ocupado || this.cola.length === 0) return
    this.ocupado = true
    const lote = this.cola.splice(0, 100)
    try {
      for (const e of lote) {
        await db`
          insert into iot.system_events (source, level, code, node, message, detail)
          values (${e.fuente}, ${e.nivel}, ${e.codigo.slice(0, 60)}, ${e.nodo ?? null}, ${e.mensaje},
                  ${e.detalle ? db.json(e.detalle as Parameters<Db['json']>[0]) : null})`
        this.insertados++
      }
      if (this.insertados >= 100) {
        this.insertados = 0
        await db`delete from iot.system_events where id < (select coalesce(max(id), 0) - ${MAX_FILAS} from iot.system_events)`
      }
    } catch (err) {
      const ahora = Date.now()
      if (ahora - this.ultimoAviso > 60_000) { this.ultimoAviso = ahora; console.warn(`REGISTRO_SISTEMA no pude guardar eventos: ${(err as Error).message}`) }
    } finally {
      this.ocupado = false
    }
  }

  /** Guarda lo que quede y detiene el reloj (llamar antes de cerrar la base). */
  async cerrar(): Promise<void> {
    if (this.timer) { clearInterval(this.timer); this.timer = null }
    while (this.db && this.cola.length > 0 && !this.ocupado) await this.vaciar()
  }
}
