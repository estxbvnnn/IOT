import type { Db } from '../db/types'
import type { DetalleCifrado } from '../sistema/cripto'

/** Lectura de iot.system_events para la página «Sistema» (la escritura la hacen los scripts: scripts/lib/sistema-eventos.ts). */

export const FUENTES_SISTEMA = [
  { value: 'puente', label: 'Puente USB (PC)' },
  { value: 'pasarela', label: 'Pasarela' },
  { value: 'cifrado', label: 'Cifrado' },
  { value: 'malla', label: 'Malla de radio' },
  { value: 'uplink', label: 'Envío a AWS' },
  { value: 'sync', label: 'Copia a Supabase' },
  { value: 'sistema', label: 'Sistema' },
] as const

export interface EventoRow {
  id: number
  ts: string
  fuente: string
  nivel: string
  codigo: string
  nodo: string | null
  mensaje: string
}

export interface FiltroEventos { fuente?: string; nivel?: string; nodo?: string; limit?: number; beforeId?: number }

type Fila = { id: number; ts: Date; source: string; level: string; code: string; node: string | null; message: string }

const mapa = (r: Fila): EventoRow => ({ id: Number(r.id), ts: r.ts.toISOString(), fuente: r.source, nivel: r.level, codigo: r.code, nodo: r.node, mensaje: r.message })

export async function listarEventos(db: Db, f: FiltroEventos = {}): Promise<{ rows: EventoRow[]; nextBefore: number | null }> {
  const limit = Math.min(Math.max(f.limit ?? 100, 1), 300)
  const fuente = FUENTES_SISTEMA.some((x) => x.value === f.fuente) ? f.fuente! : null
  const nivel = ['info', 'aviso', 'error'].includes(f.nivel ?? '') ? f.nivel! : null
  const nodo = f.nodo ? `%${f.nodo.replace(/[%_\\]/g, '\\$&')}%` : null
  const rows = await db<Fila[]>`
    select id, ts, source, level, code, node, message
      from iot.system_events
     where code <> 'CIFRADO_RX'
       and (${f.beforeId ?? null}::bigint is null or id < ${f.beforeId ?? null})
       and (${fuente}::text is null or source = ${fuente})
       and (${nivel}::text is null or level = ${nivel})
       and (${nodo}::text is null or node ilike ${nodo})
     order by id desc
     limit ${limit + 1}`
  const page = rows.slice(0, limit)
  return { rows: page.map(mapa), nextBefore: rows.length > limit ? Number(page[page.length - 1]?.id ?? 0) || null : null }
}

export interface CifradoRow { id: number; ts: string; nodo: string | null; mensaje: string; detalle: DetalleCifrado | null }

/** Últimas tramas cifradas (con los pasos del descifrado y el mensaje final). */
export async function listarCifrado(db: Db, limit = 12, nodo?: string): Promise<CifradoRow[]> {
  const n = nodo ? `%${nodo.replace(/[%_\\]/g, '\\$&')}%` : null
  const rows = await db<(Fila & { detail: DetalleCifrado | null })[]>`
    select id, ts, source, level, code, node, message, detail
      from iot.system_events
     where code = 'CIFRADO_RX' and (${n}::text is null or node ilike ${n})
     order by id desc
     limit ${Math.min(Math.max(limit, 1), 50)}`
  return rows.map((r) => ({ id: Number(r.id), ts: r.ts.toISOString(), nodo: r.node, mensaje: r.message, detalle: r.detail }))
}

export interface ResumenSistema {
  fuentes: { fuente: string; total: number; avisos: number; errores: number; ultimo: string | null }[]
  nodos: { nodo: string; tramas: number; ultimo: string; modo: string | null }[]
}

/** Estado de las conexiones: última actividad de cada sistema y de cada nodo (últimas 24 h). */
export async function resumenSistema(db: Db): Promise<ResumenSistema> {
  const f = await db<{ source: string; total: string; avisos: string; errores: string; ultimo: Date | null }[]>`
    select source, count(*) as total, count(*) filter (where level = 'aviso') as avisos,
           count(*) filter (where level = 'error') as errores, max(ts) as ultimo
      from iot.system_events where ts > now() - interval '24 hours' group by source`
  const n = await db<{ node: string; tramas: string; ultimo: Date; modo: string | null }[]>`
    select node, count(*) as tramas, max(ts) as ultimo, (array_agg(detail->>'modo' order by id desc))[1] as modo
      from iot.system_events where code = 'CIFRADO_RX' and node is not null and ts > now() - interval '24 hours'
     group by node order by max(ts) desc limit 30`
  return {
    fuentes: FUENTES_SISTEMA.map((s) => {
      const r = f.find((x) => x.source === s.value)
      return { fuente: s.value, total: Number(r?.total ?? 0), avisos: Number(r?.avisos ?? 0), errores: Number(r?.errores ?? 0), ultimo: r?.ultimo?.toISOString() ?? null }
    }),
    nodos: n.map((r) => ({ nodo: r.node, tramas: Number(r.tramas), ultimo: r.ultimo.toISOString(), modo: r.modo })),
  }
}
