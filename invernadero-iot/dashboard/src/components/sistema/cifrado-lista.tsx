import { fmtDateTimeSec } from '@/lib/format'
import type { CifradoRow } from '@/lib/services/sistema'

/** Cada trama real: lo que viajó cifrado, los pasos del descifrado y el mensaje final. */
export function CifradoLista({ filas }: { filas: CifradoRow[] }) {
  return (
    <div className="space-y-3">
      {filas.map((f, i) => {
        const d = f.detalle
        return (
          <details key={f.id} className="card px-[18px] py-3" open={i === 0}>
            <summary className="cursor-pointer text-[13.5px] text-ink">
              <span className="font-mono text-[12px] text-ink-3">{fmtDateTimeSec(f.ts)}</span>{' '}
              <strong>{f.nodo ?? '?'}</strong> · <span className="text-ink-2">{f.mensaje.replace(/^[^:]*:\s*/, '')}</span>
            </summary>
            {d ? (
              <div className="mt-3 space-y-3">
                <ol className="space-y-2.5">
                  {d.pasos.map((p) => (
                    <li key={p.n} className="rounded-md border border-line px-3 py-2.5">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="font-mono text-[12px] text-ink-3">{p.n}.</span>
                        <strong className="text-[13.5px] text-ink">{p.titulo}</strong>
                        <span className="text-[11.5px] text-ink-3">{p.donde}</span>
                      </div>
                      <p className="mt-1 text-[12.5px] leading-relaxed text-ink-2">{p.explica}</p>
                      <dl className="mt-1.5 grid gap-x-3 gap-y-1 text-[12px] sm:grid-cols-[170px_1fr]">
                        {p.datos.map((x) => (
                          <div key={x.k} className="contents">
                            <dt className="text-ink-3">{x.k}</dt>
                            <dd className="min-w-0 whitespace-pre-wrap break-all font-mono text-ink">{x.v}</dd>
                          </div>
                        ))}
                      </dl>
                    </li>
                  ))}
                </ol>
                {d.mensaje.campos && (
                  <div>
                    <div className="label">Campos del mensaje final</div>
                    <dl className="grid gap-x-3 gap-y-0.5 text-[12px] sm:grid-cols-[170px_1fr]">
                      {Object.entries(d.mensaje.campos).slice(0, 24).map(([k, v]) => (
                        <div key={k} className="contents">
                          <dt className="text-ink-3">{k}</dt>
                          <dd className="min-w-0 break-all font-mono text-ink">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}
              </div>
            ) : <p className="mt-2 text-[12.5px] text-ink-3">Sin detalle.</p>}
          </details>
        )
      })}
    </div>
  )
}
