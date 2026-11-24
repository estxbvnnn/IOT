import { fmtDateTimeSec } from '@/lib/format'
import type { EventoRow } from '@/lib/services/sistema'
import { FUENTES_SISTEMA } from '@/lib/services/sistema'

const COLOR: Record<string, string> = { info: 'text-ink-3', aviso: 'text-amber-600', error: 'text-red-600' }
const nombre = (f: string) => FUENTES_SISTEMA.find((x) => x.value === f)?.label ?? f

export function EventosTabla({ rows }: { rows: EventoRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[12.5px]">
        <thead>
          <tr className="border-b border-line text-ink-3">
            <th className="px-[18px] py-2 font-medium">Hora</th>
            <th className="px-2 py-2 font-medium">Sistema</th>
            <th className="px-2 py-2 font-medium">Código</th>
            <th className="px-2 py-2 font-medium">Nodo</th>
            <th className="px-2 py-2 font-medium">Detalle</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-line/60 align-top">
              <td className="whitespace-nowrap px-[18px] py-1.5 font-mono text-[11.5px] text-ink-3">{fmtDateTimeSec(r.ts)}</td>
              <td className="whitespace-nowrap px-2 py-1.5 text-ink-2">{nombre(r.fuente)}</td>
              <td className={`whitespace-nowrap px-2 py-1.5 font-mono text-[11.5px] font-semibold ${COLOR[r.nivel] ?? ''}`}>{r.codigo}</td>
              <td className="whitespace-nowrap px-2 py-1.5 font-mono text-[11.5px] text-ink-2">{r.nodo ?? '—'}</td>
              <td className="px-2 py-1.5 text-ink">{r.mensaje}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
