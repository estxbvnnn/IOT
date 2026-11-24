'use client'

import { RefreshCw } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useState, useTransition } from 'react'

/** Vuelve a pedir los datos de la página cada pocos segundos (se puede pausar). */
export function AutoRefresh({ cadaS = 5 }: { cadaS?: number }) {
  const router = useRouter()
  const [vivo, setVivo] = useState(true)
  const [pending, start] = useTransition()
  useEffect(() => {
    if (!vivo) return
    const t = setInterval(() => start(() => router.refresh()), cadaS * 1000)
    return () => clearInterval(t)
  }, [vivo, cadaS, router])
  return (
    <button type="button" className="btn btn-sm" onClick={() => setVivo((v) => !v)} aria-pressed={vivo}>
      <RefreshCw size={14} aria-hidden className={vivo && pending ? 'animate-spin' : ''} />
      {vivo ? `En vivo · cada ${cadaS} s` : 'Pausado'}
    </button>
  )
}
