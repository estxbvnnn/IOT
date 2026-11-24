/**
 * ELIMINA invernaderos (con su nodo, lecturas, riegos, órdenes, alertas y umbrales) de la base local. Es borrado DEFINITIVO:
 * a diferencia de «Dar de baja» del dashboard (que solo lo deshabilita y conserva la historia), esto libera el nombre y limpia la lista.
 *
 *   npm run db:eliminar                              → solo LISTA los invernaderos (código, último reporte, lecturas)
 *   npm run db:eliminar -- GRUPO-A nodo-fef2cc --yes → elimina esos códigos
 *   npm run db:eliminar -- --sin-senal 6 --yes       → elimina los que llevan más de 6 h sin reportar (o nunca reportaron)
 *
 * En Docker (la Pi o el PC):   docker compose --profile tools run --rm eliminar [códigos…] [--sin-senal H] [--yes]
 *
 * Sin --yes no borra nada: muestra qué se eliminaría. Si el nodo SIGUE ENCENDIDO y reportando, se vuelve a registrar solo en su
 * siguiente trama (modo abierto): apáguelo antes. Lo ya enviado a AWS no se toca (allá se limpia con SQL; ver docs/aws-consultas.md).
 */
import { adminDb, loadEnvFiles } from './lib/scriptenv'
import { audit } from '../src/lib/services/audit'
import type { Db } from '../src/lib/db/types'

interface Fila { id: number; code: string; nombre: string | null; ts: Date | null; lecturas: number; baja: boolean }

function ago(ts: Date | null, ahora: number): string {
  if (!ts) return 'nunca reportó'
  const s = Math.max(0, Math.round((ahora - ts.getTime()) / 1000))
  if (s < 90) return `hace ${s} s`
  if (s < 5400) return `hace ${Math.round(s / 60)} min`
  if (s < 172800) return `hace ${Math.round(s / 3600)} h`
  return `hace ${Math.round(s / 86400)} días`
}

async function main(): Promise<void> {
  loadEnvFiles('.env.local', '.env.admin.local')
  const args = process.argv.slice(2)
  const yes = args.includes('--yes')
  const iSin = args.indexOf('--sin-senal')
  const sinSenalH = iSin >= 0 ? Number(args[iSin + 1]) : null
  if (iSin >= 0 && (!Number.isFinite(sinSenalH) || sinSenalH! < 0)) throw new Error('--sin-senal necesita un número de horas (p. ej. --sin-senal 6)')
  const codigos = args.filter((a, i) => !a.startsWith('--') && !(iSin >= 0 && i === iSin + 1))

  const sql = adminDb(1)
  try {
    const filas = await sql<Fila[]>`
      select g.id, g.code, n.label as nombre, s.ts, (g.archived_at is not null) as baja,
             coalesce((select count(*)::int from iot.readings r where r.node_id = n.id), 0) as lecturas
        from iot.greenhouses g
        left join iot.nodes n on n.greenhouse_id = g.id and n.kind = 'greenhouse'
        left join iot.node_state s on s.node_id = n.id
       order by g.code`
    const ahora = Date.now()

    if (codigos.length === 0 && sinSenalH === null) {
      console.log(`${filas.length} invernaderos:\n`)
      console.log('código'.padEnd(18) + 'último reporte'.padEnd(18) + 'lecturas'.padStart(9) + '  estado')
      for (const f of filas) console.log(f.code.padEnd(18) + ago(f.ts, ahora).padEnd(18) + String(f.lecturas).padStart(9) + `  ${f.baja ? 'dado de baja' : ''}`)
      console.log('\nPara eliminar:  npm run db:eliminar -- <código> [<código> …] --yes     o     npm run db:eliminar -- --sin-senal 6 --yes')
      return
    }

    const faltan = codigos.filter((c) => !filas.some((f) => f.code === c))
    if (faltan.length) throw new Error(`no existe(n): ${faltan.join(', ')}  (ejecute sin argumentos para ver la lista)`)
    const elegidos = filas.filter((f) =>
      codigos.includes(f.code) || (sinSenalH !== null && (!f.ts || ahora - f.ts.getTime() > sinSenalH * 3600_000)))
    if (elegidos.length === 0) { console.log('Nada que eliminar con ese criterio.'); return }

    console.log(`${yes ? 'Eliminando' : 'Se eliminarían'} ${elegidos.length} invernadero(s):`)
    for (const f of elegidos) console.log(`  - ${f.code.padEnd(16)} ${ago(f.ts, ahora).padEnd(16)} ${f.lecturas} lecturas`)
    if (!yes) { console.log('\nNo se borró nada. Vuelva a ejecutar agregando --yes para confirmar (es definitivo).'); return }

    const ids = elegidos.map((f) => f.id)
    await sql.begin(async (tx) => {
      await tx`delete from iot.nodes where greenhouse_id in ${tx(ids)}`           // arrastra lecturas, estado, órdenes, riegos y alertas del nodo
      await tx`delete from iot.greenhouses where id in ${tx(ids)}`               // arrastra umbrales, calendarios y el resto
      await audit(tx as unknown as Db, { actorLabel: 'sistema', action: 'system.seed', detail: { eliminados: elegidos.map((f) => f.code), via: 'db:eliminar' } })
    })
    console.log(`\n✓ ${elegidos.length} invernadero(s) eliminado(s). Si algún nodo sigue encendido, volverá a aparecer en su próximo reporte.`)
  } finally {
    await sql.end({ timeout: 5 })
  }
}

main().catch((e: Error) => {
  console.error(`✗ ${e.message}`)
  process.exit(1)
})
