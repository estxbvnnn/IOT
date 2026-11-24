import type { Metadata } from 'next'
import Link from 'next/link'
import { Activity, ChevronRight, Lock } from 'lucide-react'
import { FilterBar } from '@/components/admin/filter-bar'
import { PageHeader } from '@/components/admin/page-header'
import { AutoRefresh } from '@/components/sistema/auto-refresh'
import { Cadena } from '@/components/sistema/cadena'
import { CifradoLista } from '@/components/sistema/cifrado-lista'
import { EventosTabla } from '@/components/sistema/eventos-tabla'
import { Card, EmptyState } from '@/components/ui/card'
import { getDb } from '@/lib/db'
import { requirePermission } from '@/lib/dal'
import { fmtDateTimeSec } from '@/lib/format'
import { FUENTES_SISTEMA, estadoCadena, listarCifrado, listarEventos, resumenSistema } from '@/lib/services/sistema'

export const metadata: Metadata = { title: 'Sistema' }

type SearchParams = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? '') : (v ?? ''))

const VISTAS = [
  { v: 'cifrado', label: 'Cifrado y datos' },
  { v: 'conexiones', label: 'Conexiones' },
  { v: 'registros', label: 'Registros' },
] as const

export default async function SistemaPage({ searchParams }: { searchParams: SearchParams }) {
  await requirePermission('audit:view')
  const sp = await searchParams
  const vista = VISTAS.some((x) => x.v === one(sp.vista)) ? one(sp.vista) : 'cifrado'
  const fuente = FUENTES_SISTEMA.some((x) => x.value === one(sp.fuente)) ? one(sp.fuente) : ''
  const nivel = ['info', 'aviso', 'error'].includes(one(sp.nivel)) ? one(sp.nivel) : ''
  const nodo = one(sp.nodo).trim().slice(0, 40)
  const beforeRaw = Number(one(sp.antes))
  const beforeId = Number.isSafeInteger(beforeRaw) && beforeRaw > 0 ? beforeRaw : undefined
  const db = getDb()

  const cifrado = vista === 'cifrado' ? await listarCifrado(db, 10, nodo || undefined) : []
  const resumen = vista === 'conexiones' ? await resumenSistema(db) : null
  const cadena = vista === 'conexiones' ? await estadoCadena(db) : null
  const eventos = vista === 'registros' ? await listarEventos(db, { fuente, nivel, nodo, beforeId, limit: 100 }) : null

  return (
    <>
      <PageHeader
        title="Sistema: cifrado, conexiones y registros"
        subtitle="Lo que ocurre con cada mensaje que llega de los nodos: cómo viaja cifrado, cómo se descifra, cuál es el mensaje final y qué dice cada parte del sistema."
        actions={<AutoRefresh />}
      />

      <nav aria-label="Vistas" className="mb-4 flex flex-wrap gap-2">
        {VISTAS.map((x) => (
          <Link key={x.v} href={`/sistema?vista=${x.v}`} className={`btn btn-sm ${vista === x.v ? 'btn-primary' : ''}`} aria-current={vista === x.v ? 'page' : undefined}>{x.label}</Link>
        ))}
      </nav>

      {vista === 'cifrado' && (
        <>
          <FilterBar fields={[{ name: 'nodo', label: 'Nodo', type: 'text', value: nodo, placeholder: 'nodo-8d572e' }]} />
          {cifrado.length === 0 ? (
            <Card><EmptyState icon={Lock} title="Aún no llegan mensajes cifrados">Cuando un nodo envíe una trama aparecerá aquí con todos los pasos del descifrado.</EmptyState></Card>
          ) : (
            <CifradoLista filas={cifrado} />
          )}
          <aside className="card mt-4 px-[18px] py-4 text-[13px] leading-relaxed text-ink-2">
            Aquí nunca se muestran claves ni tokens: solo tamaños, valores públicos del sobre (nonce, etiqueta) y una huella de la clave de un solo uso.
          </aside>
        </>
      )}

      {cadena && (
        <Card className="mb-4" title="Cadena de datos en vivo" description="Una luz por tramo según su último evento · verde funcionando · amarillo sin actividad reciente · rojo con error · gris sin datos">
          <Cadena tramos={cadena} />
        </Card>
      )}

      {resumen && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Sistemas" description="Actividad de las últimas 24 horas" flush>
            <table className="w-full text-left text-[12.5px]">
              <thead><tr className="border-b border-line text-ink-3"><th className="px-[18px] py-2 font-medium">Sistema</th><th className="px-2 font-medium">Eventos</th><th className="px-2 font-medium">Avisos</th><th className="px-2 font-medium">Errores</th><th className="px-2 font-medium">Último</th></tr></thead>
              <tbody>
                {resumen.fuentes.map((s) => (
                  <tr key={s.fuente} className="border-b border-line/60">
                    <td className="px-[18px] py-1.5 text-ink">{FUENTES_SISTEMA.find((x) => x.value === s.fuente)?.label}</td>
                    <td className="px-2">{s.total}</td>
                    <td className="px-2 text-amber-600">{s.avisos}</td>
                    <td className="px-2 text-red-600">{s.errores}</td>
                    <td className="px-2 font-mono text-[11.5px] text-ink-3">{s.ultimo ? fmtDateTimeSec(s.ultimo) : 'sin actividad'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <Card title="Nodos que han enviado" description="Mensajes cifrados recibidos (24 h)" flush>
            {resumen.nodos.length === 0 ? (
              <EmptyState icon={Activity} title="Sin nodos">Ningún nodo ha enviado mensajes.</EmptyState>
            ) : (
              <table className="w-full text-left text-[12.5px]">
                <thead><tr className="border-b border-line text-ink-3"><th className="px-[18px] py-2 font-medium">Nodo</th><th className="px-2 font-medium">Mensajes</th><th className="px-2 font-medium">Formato</th><th className="px-2 font-medium">Último</th></tr></thead>
                <tbody>
                  {resumen.nodos.map((n) => (
                    <tr key={n.nodo} className="border-b border-line/60">
                      <td className="px-[18px] py-1.5 font-mono text-[11.5px] text-ink">{n.nodo}</td>
                      <td className="px-2">{n.tramas}</td>
                      <td className="px-2">{n.modo ?? '—'}</td>
                      <td className="px-2 font-mono text-[11.5px] text-ink-3">{fmtDateTimeSec(n.ultimo)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </div>
      )}

      {eventos && (
        <>
          <FilterBar
            fields={[
              { name: 'fuente', label: 'Sistema', value: fuente, options: FUENTES_SISTEMA.map((x) => ({ value: x.value, label: x.label })) },
              { name: 'nivel', label: 'Nivel', value: nivel, options: [{ value: 'info', label: 'Info' }, { value: 'aviso', label: 'Avisos' }, { value: 'error', label: 'Errores' }] },
              { name: 'nodo', label: 'Nodo', type: 'text', value: nodo, placeholder: 'nodo-8d572e' },
            ]}
          />
          <Card flush title="Registros de todos los sistemas" description={`${eventos.rows.length} eventos · el más nuevo arriba`}>
            {eventos.rows.length === 0 ? <EmptyState icon={Activity} title="Sin registros">No hay eventos que coincidan.</EmptyState> : <EventosTabla rows={eventos.rows} />}
            {eventos.nextBefore !== null && (
              <nav aria-label="Paginación" className="flex justify-end border-t border-line px-[18px] py-3">
                <Link className="btn btn-sm" href={`/sistema?${new URLSearchParams({ vista: 'registros', ...(fuente ? { fuente } : {}), ...(nivel ? { nivel } : {}), ...(nodo ? { nodo } : {}), antes: String(eventos.nextBefore) }).toString()}`}>
                  Más antiguos <ChevronRight size={14} aria-hidden />
                </Link>
              </nav>
            )}
          </Card>
        </>
      )}
    </>
  )
}
