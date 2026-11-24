/**
 * Núcleo del SIMULADOR DE LA MALLA: invernaderos virtuales (temperatura, humedad y flujo de agua) que entran a la Pi por la MISMA
 * puerta que los nodos reales, tal como en el diagrama del proyecto:
 *
 *   invernadero simulado ──(cifrado RSA-2048 + AES-256-GCM, igual que el firmware)──► POST /relay/nodo-<chip> ──► pasarela de la Pi
 *
 * Es lo que hace el puente serie con cada «@RX» del concentrador (puente-core.ts: procesarRx), pero sin la radio. Así, con un solo
 * ESP8266 (el concentrador), el resto de la malla se simula y la Pi/AWS ven los invernaderos. Lógica pura y determinista (semilla).
 *
 * Igual que el firmware, cada nodo lee la RESPUESTA de la pasarela (docs/contrato-api.md §3-§4): aplica `cfg` (umbrales y tiempos
 * del dashboard) y ejecuta las `ordenes` («Regar ahora», «Parar») con las mismas reglas que src/lib/sim/controller.ts, y las confirma
 * en `acks` en su siguiente trama.
 */
import type { KeyObject } from 'node:crypto'
import { cifrarRsa } from './mqtt-crypto'
import { mulberry32, gaussian } from '../../src/lib/sim/world'
import { DEFAULT_CONFIG, LIMITS, type Order, type OrderAck } from '../../src/lib/sim/controller'

export interface CfgSim {
  ver: number
  intervalS: number
  soilOn: number
  soilOff: number
  soilSat: number
  tempMax: number
  pumpMaxS: number
  waitS: number
  auto: boolean
}

export interface NodoSim {
  n: number
  /** Identificador de chip en hex (6 dígitos): va en la URL /relay/nodo-<chip> y en el tema autenticado del cifrado. */
  chip: string
  /** Nombre que el nodo declara dentro del mensaje cifrado (NOMBRE_NODO del firmware): así se llama el invernadero en el dashboard. */
  nombre: string
  boot: number
  seq: number
  t0: number
  tempBase: number
  suelo: number          // 0..1023, más alto = más seco (YL-38)
  bomba: boolean
  bombaDesde: number     // ms
  /** Duración fija de un riego manual (ms); 0 = riego automático (corta por suelo ≤ suelo_off o por el máximo). */
  bombaManualMs: number
  esperaHasta: number    // ms: descanso del motor tras un riego
  ultimoTick: number
  cfg: CfgSim
  /** Acuses de órdenes que aún no se informaron al servidor (máx. 8). */
  acks: OrderAck[]
  /** Últimas órdenes atendidas (id → acuse): una orden reentregada no se ejecuta dos veces. */
  vistas: Map<string, OrderAck>
}

export const SUELO_ON = 700
export const SUELO_OFF = 500
export const RIEGO_MAX_S = 30
/** Espera entre riegos con la configuración por defecto (la del dashboard manda en cuanto llega su `cfg`). */
export const ESPERA_S = DEFAULT_CONFIG.waitS
const RECORDADAS = 16

function cfgPorDefecto(): CfgSim {
  const c = DEFAULT_CONFIG
  return { ver: 0, intervalS: c.intervalS, soilOn: c.soilOn, soilOff: c.soilOff, soilSat: c.soilSat, tempMax: c.tempMax, pumpMaxS: c.pumpMaxS, waitS: c.waitS, auto: true }
}

/** `nombres` (p. ej. ['GRUPO-A','GRUPO-B']) fija el nombre de cada invernadero y manda sobre `cantidad`; sin él: «<prefijo>-NN». */
export function crearNodos(cantidad: number, opt: { prefijo?: string; nombres?: string[]; ahora?: number; semilla?: number } = {}): NodoSim[] {
  const ahora = opt.ahora ?? Date.now()
  const rng = mulberry32(opt.semilla ?? 20261110)
  const prefijo = opt.prefijo ?? 'invernadero'
  const total = opt.nombres?.length ? opt.nombres.length : cantidad
  return Array.from({ length: total }, (_, i) => {
    const n = i + 1
    return {
      n,
      chip: `5e${n.toString(16).padStart(4, '0')}`,
      nombre: opt.nombres?.[i] ?? `${prefijo}-${String(n).padStart(2, '0')}`,
      boot: Math.floor(rng() * 0xffffffff) >>> 0,
      seq: 0,
      t0: ahora,
      tempBase: 20 + rng() * 6,
      suelo: Math.round(520 + rng() * 260),
      bomba: false, bombaDesde: 0, bombaManualMs: 0, esperaHasta: 0, ultimoTick: ahora,
      cfg: cfgPorDefecto(), acks: [], vistas: new Map(),
    }
  })
}

function detener(nd: NodoSim, ahora: number): void {
  nd.bomba = false
  nd.bombaManualMs = 0
  nd.esperaHasta = ahora + nd.cfg.waitS * 1000
}

/** Avanza el modelo físico simplificado hasta `ahora`: el suelo se seca, el riego lo moja y respeta la espera entre riegos. */
export function avanzar(nd: NodoSim, ahora: number, rng: () => number, tempC = 24): void {
  const dt = Math.max(0, (ahora - nd.ultimoTick) / 1000)
  nd.ultimoTick = ahora
  if (nd.bomba) {
    nd.suelo -= 5 * dt + gaussian(rng) * 0.5
    const corrida = (ahora - nd.bombaDesde) / 1000
    const manual = nd.bombaManualMs > 0
    // Manual: dura lo pedido (la orden ya fue recortada al máximo). Automático: hasta suelo ≤ suelo_off o el máximo por ciclo.
    if (manual ? corrida * 1000 >= nd.bombaManualMs : nd.suelo <= nd.cfg.soilOff || corrida >= nd.cfg.pumpMaxS) detener(nd, ahora)
  } else {
    nd.suelo += 0.45 * dt + gaussian(rng) * 0.4                    // evaporación
    if (nd.cfg.auto && nd.suelo >= nd.cfg.soilOn && nd.suelo >= nd.cfg.soilSat && tempC <= nd.cfg.tempMax && ahora >= nd.esperaHasta) {
      nd.bomba = true; nd.bombaDesde = ahora; nd.bombaManualMs = 0
    }
  }
  nd.suelo = Math.min(1023, Math.max(120, nd.suelo))
}

const esperaRestanteS = (nd: NodoSim, ahora: number): number => Math.max(0, Math.ceil((nd.esperaHasta - ahora) / 1000))

/** Decide una orden con las reglas del contrato (§4): idéntico a NodeController.decide. */
function decidir(nd: NodoSim, o: Order, ahora: number): OrderAck {
  const rechazar = (detalle: string): OrderAck => ({ id: o.id, estado: 'rechazada', detalle })
  const ok = (detalle: string): OrderAck => ({ id: o.id, estado: 'ejecutada', detalle })
  if (o.vence_s <= 0) return rechazar('orden vencida')
  if (o.tipo === 'parar') {
    if (!nd.bomba) return ok('la bomba ya estaba apagada')
    detener(nd, ahora)
    return ok('bomba detenida')
  }
  if (nd.bomba) return rechazar('ya está regando')
  const espera = esperaRestanteS(nd, ahora)
  if (espera > 0) return rechazar(`en espera entre riegos (faltan ${espera} s)`)
  if (nd.suelo < nd.cfg.soilSat) return rechazar('suelo saturado')
  const pedido = Math.round(o.dur_s ?? 0)
  if (pedido < 1) return rechazar('duración inválida')
  const dur = Math.min(Math.max(pedido, LIMITS.pumpMaxS[0]), nd.cfg.pumpMaxS)
  nd.bomba = true; nd.bombaDesde = ahora; nd.bombaManualMs = dur * 1000
  return ok(dur < pedido ? `regando ${dur} s (acortada al máximo)` : `regando ${dur} s`)
}

const dentro = (v: number, [lo, hi]: readonly [number, number]): boolean => Number.isFinite(v) && v >= lo && v <= hi

/** Aplica `cfg` solo si es válida COMPLETA (mismas reglas del firmware); si no, se ignora entera. */
function aplicarCfg(nd: NodoSim, raw: Record<string, unknown>): void {
  const num = (k: string, ant: number): number => (typeof raw[k] === 'number' ? (raw[k] as number) : ant)
  const c = nd.cfg
  const nueva: CfgSim = {
    ver: num('ver', c.ver), intervalS: num('intervalo_s', c.intervalS), soilOn: num('suelo_on', c.soilOn), soilOff: num('suelo_off', c.soilOff),
    soilSat: num('suelo_sat', c.soilSat), tempMax: num('temp_max', c.tempMax), pumpMaxS: num('riego_max_s', c.pumpMaxS), waitS: num('espera_s', c.waitS),
    auto: raw.auto === undefined ? c.auto : raw.auto === 1 || raw.auto === true,
  }
  const valida = Number.isInteger(nueva.soilOn) && Number.isInteger(nueva.soilOff) && Number.isInteger(nueva.soilSat) &&
    nueva.soilSat < nueva.soilOff && nueva.soilOff < nueva.soilOn && nueva.soilSat >= 0 && nueva.soilOn <= 1023 &&
    dentro(nueva.intervalS, LIMITS.intervalS) && dentro(nueva.tempMax, LIMITS.tempMax) && dentro(nueva.pumpMaxS, LIMITS.pumpMaxS) && dentro(nueva.waitS, LIMITS.waitS)
  if (valida) nd.cfg = nueva
}

/**
 * Procesa el cuerpo JSON de una respuesta 200 de la pasarela: aplica `cfg`, ejecuta `ordenes` y deja los `acks` para la próxima trama.
 * Devuelve los acuses NUEVOS (órdenes atendidas por primera vez) para registrarlos.
 * Los acuses ya informados (la trama anterior llegó con 200) se descartan antes de agregar los nuevos.
 */
export function aplicarRespuesta(nd: NodoSim, cuerpo: string, ahora: number): OrderAck[] {
  const nuevas: OrderAck[] = []
  let j: { cfg?: Record<string, unknown>; ordenes?: unknown }
  try { j = JSON.parse(cuerpo) as typeof j } catch { return nuevas }
  nd.acks = []                                                       // el servidor aceptó la trama anterior: sus acuses ya constan
  if (j.cfg && typeof j.cfg === 'object') aplicarCfg(nd, j.cfg)
  if (!Array.isArray(j.ordenes)) return nuevas
  for (const x of j.ordenes.slice(0, 8)) {
    const o = x as Partial<Order>
    if (typeof o.id !== 'string' || (o.tipo !== 'riego' && o.tipo !== 'parar') || typeof o.vence_s !== 'number') continue
    let ack = nd.vistas.get(o.id)
    if (!ack) {
      ack = decidir(nd, { id: o.id, tipo: o.tipo, dur_s: o.dur_s, vence_s: o.vence_s }, ahora)
      nd.vistas.set(o.id, ack)
      nuevas.push(ack)
      if (nd.vistas.size > RECORDADAS) nd.vistas.delete(nd.vistas.keys().next().value as string)
    }
    if (nd.acks.length < 8) nd.acks.push(ack)
  }
  return nuevas
}

/** Trama con los campos del firmware (docs/contrato-api.md); `fw` ≤ 16 caracteres. */
export function armarTrama(nd: NodoSim, ahora: number, rng: () => number, saltos: number): Record<string, unknown> {
  nd.seq += 1
  const hora = new Date(ahora).getHours() + new Date(ahora).getMinutes() / 60
  const dia = Math.sin(((hora - 9) / 24) * 2 * Math.PI)            // máximo a media tarde
  const temp = nd.tempBase + 4 * dia + gaussian(rng) * 0.3
  const hum = Math.min(95, Math.max(30, 68 - 1.6 * (temp - 22) + gaussian(rng) * 1.2))
  const luz = Math.max(0, Math.round(45000 * Math.sin(((hora - 6) / 12) * Math.PI) + gaussian(rng) * 300))
  const esp = esperaRestanteS(nd, ahora)
  const trama: Record<string, unknown> = {
    v: 1, fw: 'sim-malla', boot: nd.boot, seq: nd.seq, up: Math.floor((ahora - nd.t0) / 1000),
    temp: Math.round(temp * 10) / 10,
    hum_aire: Math.round(hum * 10) / 10,
    suelo_raw: Math.round(nd.suelo),
    flujo_lmin: nd.bomba ? Math.round((1.8 + gaussian(rng) * 0.12) * 100) / 100 : 0,
    luz: hora >= 6 && hora <= 18 ? luz : 0,
    bomba: nd.bomba ? 1 : 0,
    riego_s: nd.bomba ? Math.floor((ahora - nd.bombaDesde) / 1000) : 0,
    est: nd.bomba ? 'riego' : esp > 0 ? 'espera' : 'idle',
    esp,
    rssi: Math.round(-45 - 8 * saltos + gaussian(rng) * 2),
    vecinos: 2 + Math.floor(rng() * 3),
    conc: 0,
    fallas: [],
  }
  if (nd.acks.length > 0) trama.acks = nd.acks
  return trama
}

/** Saltos por radio hasta el concentrador (1 a 3, más probable 1-2) y quién la subió. */
export function rutaSimulada(rng: () => number): { saltos: number; via: string } {
  const r = rng()
  return { saltos: r < 0.45 ? 1 : r < 0.85 ? 2 : 3, via: 'concentrador' }
}

/** Cifra «NOMBRE\n{trama}» para la clave pública de la Pi. El tema (autenticado por el AES-GCM) fija el chip, como en el firmware. */
export function cifrarTrama(nd: NodoSim, trama: Record<string, unknown>, publica: KeyObject): { cuerpo: string; tema: string; sesion: Buffer } {
  const tema = `invernadero/nodo-${nd.chip}/tx`
  const { payload, sesion } = cifrarRsa(`${nd.nombre}\n${JSON.stringify(trama)}`, tema, publica)
  return { cuerpo: payload, tema, sesion }
}
