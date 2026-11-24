/**
 * EVENTOS de la pasarela: registra, con un código fijo al comienzo de cada línea, lo que le pasa a cada nodo para que
 * ante un problema se vea de inmediato DÓNDE se cortó la cadena (nodo → malla → concentrador → pasarela → base → AWS).
 *
 *   NODO_CONECTADO      primera trama de un nodo desde que arrancó la pasarela
 *   NODO_RECONECTADO    volvió a hablar después de estar sin señal
 *   NODO_DESCONECTADO   lleva más de NODO_SIN_SENAL_S (90 s por defecto) sin mandar tramas
 *   TRAMA_RETRANSMITIDA la trama de un nodo llegó porque OTRO nodo la reenvió (varios saltos por radio)
 *   TRAMA_RECHAZADA     la pasarela no la aceptó (token, formato, límite…); se avisa 1 vez por minuto por nodo y motivo
 *   CFG_ENVIADA         se le entregó una configuración nueva al nodo
 *   ORDEN_ENVIADA       se le entregó una orden (regar / parar)
 *   ORDEN_CONFIRMADA    el nodo confirmó la orden (ejecutada / rechazada)
 *   RESUMEN             cada minuto: nodos en línea y sin señal
 *
 * El puente serie (PUERTO_*, CONCENTRADOR_*, TRAMA_RX, RESPUESTA_TX, SIN_RESPUESTA) y el uplink (UPLINK_*) usan el mismo estilo.
 * Para verlos juntos:  bash eventos.sh
 */
export interface EventosOpciones {
  log: (msg: string) => void
  /** Segundos sin tramas para dar a un nodo por desconectado (por defecto NODO_SIN_SENAL_S o 90). */
  sinSenalS?: number
  ahora?: () => number
}

export interface TramaInfo {
  /** Identificador de la trama (el de la sesión: «nodo-xxxxxx»). */
  id: string
  via?: string | null
  saltos?: number | null
  /** Versión de la configuración que se le devolvió al nodo. */
  cfgVer?: number
  ordenes?: readonly { id: string; tipo: string; dur_s?: number; vence_s?: number }[]
  acks?: readonly { id: string; estado: string; detalle?: string }[]
}

interface Estado { ultimo: number; desconectado: boolean; cfgVer?: number; ordenes: Set<string>; saltos?: number; avisoSaltos?: number }

const corto = (id: string): string => id.slice(0, 8)

export class Eventos {
  private readonly vistos = new Map<string, Estado>()
  private readonly rechazos = new Map<string, number>()
  private readonly sinSenalMs: number
  private readonly ahora: () => number
  private ultimoResumen = 0
  private aceptadas = 0

  constructor(private readonly o: EventosOpciones) {
    const env = Number(process.env.NODO_SIN_SENAL_S)
    this.sinSenalMs = (o.sinSenalS ?? (Number.isFinite(env) && env > 0 ? env : 90)) * 1000
    this.ahora = o.ahora ?? (() => Date.now())
  }

  /** Una trama ACEPTADA (HTTP 200). */
  trama(t: TramaInfo): void {
    const ahora = this.ahora()
    this.aceptadas++
    const p = this.vistos.get(t.id)
    const por = t.via ? `, entró por ${t.via}` : ''
    if (!p) {
      this.o.log(`NODO_CONECTADO ${t.id}: primera trama${por}`)
      this.vistos.set(t.id, { ultimo: ahora, desconectado: false, ordenes: new Set() })
    } else {
      const sinSenal = Math.round((ahora - p.ultimo) / 1000)
      if (p.desconectado || ahora - p.ultimo > this.sinSenalMs) this.o.log(`NODO_RECONECTADO ${t.id}: volvió tras ${sinSenal} s sin señal${por}`)
      p.ultimo = ahora
      p.desconectado = false
    }
    const e = this.vistos.get(t.id)!

    // «Se envió el tramo de otro nodo»: más de un salto = otros nodos la fueron pasando hasta el concentrador.
    // Se avisa al cambiar el número de saltos (como mucho 1 vez por minuto por nodo): una por trama llenaría el registro.
    const saltos = t.saltos ?? 1
    if (saltos > 1 && saltos !== e.saltos && this.ahora() - (e.avisoSaltos ?? 0) >= 60_000) {
      e.avisoSaltos = this.ahora()
      e.saltos = saltos   // solo al avisar: un cambio que cae dentro del minuto se avisa en cuanto pase
      this.o.log(`TRAMA_RETRANSMITIDA ${t.id}: llegó con ${saltos} saltos por radio (otros nodos la fueron reenviando) y la subió ${t.via ?? 'el concentrador'}`)
    }
    if (t.cfgVer !== undefined && t.cfgVer !== e.cfgVer) {
      this.o.log(`CFG_ENVIADA ${t.id}: configuración versión ${t.cfgVer}${e.cfgVer === undefined ? ' (primera)' : ` (antes ${e.cfgVer})`}`)
      e.cfgVer = t.cfgVer
    }
    for (const o of t.ordenes ?? []) {
      if (e.ordenes.has(o.id)) continue
      e.ordenes.add(o.id)
      if (e.ordenes.size > 50) e.ordenes.delete(e.ordenes.values().next().value as string)
      this.o.log(`ORDEN_ENVIADA ${t.id}: orden ${corto(o.id)} ${o.tipo}${o.dur_s ? ` ${o.dur_s} s` : ''}${o.vence_s ? ` (vence en ${o.vence_s} s)` : ''}`)
    }
    for (const a of t.acks ?? []) {
      this.o.log(`ORDEN_CONFIRMADA ${t.id}: orden ${corto(a.id)} ${a.estado}${a.detalle ? ` (${a.detalle})` : ''}`)
    }
  }

  /** Una trama NO aceptada. Se resume: un aviso por minuto por nodo y motivo. */
  rechazo(id: string, status: number, motivo: string): void {
    const k = `${id}|${status}|${motivo}`
    const ahora = this.ahora()
    if (ahora - (this.rechazos.get(k) ?? 0) < 60_000) return
    this.rechazos.set(k, ahora)
    this.o.log(`TRAMA_RECHAZADA ${id}: HTTP ${status} (${motivo})`)
  }

  /** Se llama cada ~20 s: detecta nodos sin señal y cada minuto publica el resumen. */
  barrido(): void {
    const ahora = this.ahora()
    for (const [id, p] of this.vistos) {
      if (!p.desconectado && ahora - p.ultimo > this.sinSenalMs) {
        p.desconectado = true
        this.o.log(`NODO_DESCONECTADO ${id}: sin tramas hace ${Math.round((ahora - p.ultimo) / 1000)} s (umbral ${this.sinSenalMs / 1000} s)`)
      }
    }
    if (ahora - this.ultimoResumen >= 60_000) {
      this.ultimoResumen = ahora
      const total = this.vistos.size
      const fuera = [...this.vistos.values()].filter((p) => p.desconectado).length
      this.o.log(`RESUMEN nodos vistos ${total} · en línea ${total - fuera} · sin señal ${fuera} · tramas aceptadas ${this.aceptadas}`)
    }
  }
}
