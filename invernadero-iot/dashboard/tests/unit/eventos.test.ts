import { describe, expect, it } from 'vitest'
import { Eventos } from '../../scripts/lib/eventos'

function crear(sinSenalS = 90) {
  const lineas: string[] = []
  let t = 1_000_000
  const ev = new Eventos({ log: (m) => lineas.push(m), sinSenalS, ahora: () => t })
  return { ev, lineas, avanzar: (s: number) => { t += s * 1000 }, filtrar: (codigo: string) => lineas.filter((l) => l.startsWith(codigo)) }
}

describe('Eventos de la pasarela', () => {
  it('avisa la primera trama como NODO_CONECTADO y no lo repite', () => {
    const { ev, filtrar, avanzar } = crear()
    ev.trama({ id: 'nodo-aa0001' })
    avanzar(10)
    ev.trama({ id: 'nodo-aa0001' })
    expect(filtrar('NODO_CONECTADO')).toHaveLength(1)
    expect(filtrar('NODO_RECONECTADO')).toHaveLength(0)
  })

  it('detecta NODO_DESCONECTADO una sola vez y NODO_RECONECTADO al volver', () => {
    const { ev, filtrar, avanzar } = crear(90)
    ev.trama({ id: 'nodo-aa0001' })
    avanzar(60); ev.barrido()
    expect(filtrar('NODO_DESCONECTADO')).toHaveLength(0)
    avanzar(40); ev.barrido()
    expect(filtrar('NODO_DESCONECTADO')).toHaveLength(1)
    avanzar(30); ev.barrido()
    expect(filtrar('NODO_DESCONECTADO')).toHaveLength(1)
    ev.trama({ id: 'nodo-aa0001' })
    expect(filtrar('NODO_RECONECTADO')).toHaveLength(1)
    expect(filtrar('NODO_RECONECTADO')[0]).toContain('130 s')
  })

  it('registra TRAMA_RETRANSMITIDA solo con más de un salto, al cambiar y como mucho 1 vez por minuto', () => {
    const { ev, filtrar, avanzar } = crear()
    ev.trama({ id: 'nodo-aa0001', via: 'concentrador', saltos: 1 })
    expect(filtrar('TRAMA_RETRANSMITIDA')).toHaveLength(0)
    ev.trama({ id: 'nodo-aa0001', via: 'concentrador', saltos: 2 })
    expect(filtrar('TRAMA_RETRANSMITIDA')).toHaveLength(1)
    expect(filtrar('TRAMA_RETRANSMITIDA')[0]).toContain('2 saltos')
    expect(filtrar('TRAMA_RETRANSMITIDA')[0]).toContain('concentrador')
    avanzar(5); ev.trama({ id: 'nodo-aa0001', via: 'concentrador', saltos: 2 })   // igual: no repite
    avanzar(5); ev.trama({ id: 'nodo-aa0001', via: 'concentrador', saltos: 3 })   // cambió pero hace <1 min: no repite
    expect(filtrar('TRAMA_RETRANSMITIDA')).toHaveLength(1)
    avanzar(60); ev.trama({ id: 'nodo-aa0001', via: 'concentrador', saltos: 3 })
    expect(filtrar('TRAMA_RETRANSMITIDA')).toHaveLength(2)
  })

  it('registra la configuración, las órdenes y sus confirmaciones sin repetir la misma orden', () => {
    const { ev, filtrar } = crear()
    const orden = { id: '11111111-2222-3333-4444-555555555555', tipo: 'riego', dur_s: 20, vence_s: 120 }
    ev.trama({ id: 'nodo-aa0001', cfgVer: 2, ordenes: [orden] })
    ev.trama({ id: 'nodo-aa0001', cfgVer: 2, ordenes: [orden] })
    ev.trama({ id: 'nodo-aa0001', cfgVer: 3, acks: [{ id: orden.id, estado: 'ejecutada' }] })
    expect(filtrar('CFG_ENVIADA')).toHaveLength(2)
    expect(filtrar('ORDEN_ENVIADA')).toHaveLength(1)
    expect(filtrar('ORDEN_ENVIADA')[0]).toContain('riego 20 s')
    expect(filtrar('ORDEN_CONFIRMADA')).toHaveLength(1)
    expect(filtrar('ORDEN_CONFIRMADA')[0]).toContain('ejecutada')
  })

  it('limita TRAMA_RECHAZADA a un aviso por minuto por nodo y motivo', () => {
    const { ev, filtrar, avanzar } = crear()
    for (let i = 0; i < 5; i++) { ev.rechazo('nodo-aa0001', 401, 'token'); avanzar(5) }
    expect(filtrar('TRAMA_RECHAZADA')).toHaveLength(1)
    avanzar(60)
    ev.rechazo('nodo-aa0001', 401, 'token')
    ev.rechazo('nodo-aa0001', 400, 'otro motivo')
    expect(filtrar('TRAMA_RECHAZADA')).toHaveLength(3)
  })

  it('publica un RESUMEN por minuto con los nodos en línea y sin señal', () => {
    const { ev, filtrar, avanzar } = crear(30)
    ev.trama({ id: 'nodo-aa0001' }); ev.trama({ id: 'nodo-bb0002' })
    avanzar(61); ev.barrido()
    const r = filtrar('RESUMEN')
    expect(r).toHaveLength(1)
    expect(r[0]).toContain('vistos 2')
    expect(r[0]).toContain('sin señal 2')
  })
})
