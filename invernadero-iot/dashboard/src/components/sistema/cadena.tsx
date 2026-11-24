import { ChevronRight } from 'lucide-react'
import { fmtDateTimeSec } from '@/lib/format'
import type { Luz, Tramo } from '@/lib/services/sistema'

const COLOR: Record<Luz, string> = { verde: 'bg-emerald-500', amarillo: 'bg-amber-500', rojo: 'bg-red-500', gris: 'bg-zinc-400' }
const TEXTO: Record<Luz, string> = { verde: 'funcionando', amarillo: 'sin actividad reciente', rojo: 'con error', gris: 'sin datos' }

/** Diagrama en vivo: nodo → malla → concentrador → pasarela → base → AWS / Supabase, con una luz por tramo. */
export function Cadena({ tramos }: { tramos: Tramo[] }) {
  return (
    <ol className="flex flex-wrap items-stretch gap-y-3" aria-label="Cadena de datos">
      {tramos.map((t, i) => (
        <li key={t.clave} className="flex items-center">
          <div className="w-[150px] rounded-md border border-line px-3 py-2.5">
            <div className="flex items-center gap-2">
              <span className={`inline-block size-2.5 shrink-0 rounded-full ${COLOR[t.luz]}`} aria-hidden />
              <strong className="text-[13px] leading-tight text-ink">{t.titulo}</strong>
            </div>
            <p className="mt-1 text-[11.5px] leading-snug text-ink-3">{t.detalle}</p>
            <p className="mt-1 text-[11.5px] text-ink-2">
              <span className="sr-only">Estado: </span>{TEXTO[t.luz]}
              {t.codigo && <span className="block font-mono text-[10.5px] text-ink-3">{t.codigo}</span>}
              {t.ultimo && t.clave !== 'base' && <span className="block font-mono text-[10.5px] text-ink-3">{fmtDateTimeSec(t.ultimo)}</span>}
            </p>
          </div>
          {i < tramos.length - 1 && <ChevronRight size={16} className="mx-0.5 shrink-0 text-ink-3" aria-hidden />}
        </li>
      ))}
    </ol>
  )
}
