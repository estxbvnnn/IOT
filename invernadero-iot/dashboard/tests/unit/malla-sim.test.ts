import { describe, expect, it } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { decodificar, codificar } from '../../scripts/lib/mqtt-crypto'
import { parseTx } from '../../scripts/lib/gateway-mqtt'
import { aplicarRespuesta, armarTrama, avanzar, cifrarTrama, crearNodos } from '../../scripts/lib/malla-sim-core'
import { parseFrame } from '../../src/lib/ingest/normalize'
import { mulberry32 } from '../../src/lib/sim/world'

describe('simulador de la malla', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })

  it('crea nodos con chips y nombres distintos', () => {
    const n = crearNodos(10)
    expect(new Set(n.map((x) => x.chip)).size).toBe(10)
    expect(new Set(n.map((x) => x.nombre)).size).toBe(10)
  })

  it('usa los nombres de grupo indicados y el nombre manda sobre la cantidad', () => {
    const n = crearNodos(10, { nombres: ['GRUPO-A', 'GRUPO-B'] })
    expect(n.map((x) => x.nombre)).toEqual(['GRUPO-A', 'GRUPO-B'])
    expect(new Set(n.map((x) => x.chip)).size).toBe(2)
  })

  it('lo que cifra el simulador lo descifra la pasarela y la trama es válida para el esquema', () => {
    const rng = mulberry32(7)
    const [nd] = crearNodos(1, { semilla: 7 })
    avanzar(nd!, Date.now() + 5000, rng)
    const { cuerpo, tema, sesion } = cifrarTrama(nd!, armarTrama(nd!, Date.now(), rng, 2), publicKey)
    const dec = decodificar(cuerpo, tema, null, 'exigir-rsa', privateKey)
    expect(dec.ok).toBe(true)
    if (!dec.ok) return
    expect(dec.modo).toBe('rsa')
    const tx = parseTx(tema, dec.texto)
    expect(tx).not.toBeNull()
    expect(tx!.authorization).toBe(`Bearer ${nd!.nombre}`)
    const frame = parseFrame(JSON.parse(tx!.raw!))
    expect(frame, JSON.stringify(frame)).toMatchObject({ ok: true })
    // La respuesta de la pasarela vuelve cifrada con la clave de sesión de ese mensaje.
    expect(typeof codificar('200 0\n{}', tema.replace('/tx', '/rx'), 'rsa', null, dec.sesion ?? sesion)).toBe('string')
  })

  it('el suelo se seca, la bomba arranca por encima de 700 y respeta la espera', () => {
    const rng = mulberry32(1)
    const [nd] = crearNodos(1, { semilla: 1 })
    nd!.suelo = 705
    let t = nd!.ultimoTick
    t += 1000
    avanzar(nd!, t, rng)
    expect(nd!.bomba).toBe(true)
    for (let i = 0; i < 40 && nd!.bomba; i++) { t += 1000; avanzar(nd!, t, rng) }
    expect(nd!.bomba).toBe(false)
    nd!.suelo = 900
    t += 1000
    avanzar(nd!, t, rng)
    expect(nd!.bomba).toBe(false) // en espera de 5 min
  })

  describe('órdenes y configuración del dashboard', () => {
    const resp = (ordenes: unknown[], cfg?: Record<string, unknown>) => JSON.stringify({ ok: true, cfg, ordenes })
    const nodo = () => { const [nd] = crearNodos(1, { semilla: 3 }); nd!.suelo = 600; return nd! }

    it('«Regar ahora»: ejecuta, enciende la bomba, la corta por tiempo y la confirma en la trama siguiente', () => {
      const nd = nodo(), rng = mulberry32(1), t0 = nd.ultimoTick
      const nuevas = aplicarRespuesta(nd, resp([{ id: 'o1', tipo: 'riego', dur_s: 20, vence_s: 240 }]), t0)
      expect(nuevas).toEqual([{ id: 'o1', estado: 'ejecutada', detalle: 'regando 20 s' }])
      expect(nd.bomba).toBe(true)
      const trama = armarTrama(nd, t0 + 1000, rng, 1)
      expect(trama.acks).toEqual([{ id: 'o1', estado: 'ejecutada', detalle: 'regando 20 s' }])
      expect(trama.bomba).toBe(1)
      avanzar(nd, t0 + 19_000, rng)
      expect(nd.bomba).toBe(true)
      avanzar(nd, t0 + 21_000, rng)
      expect(nd.bomba).toBe(false)                                  // cortó a los 20 s (no a suelo_off ni a 30 s)
      expect(nd.esperaHasta).toBeGreaterThan(t0 + 21_000)
    })

    it('rechaza si ya riega, si está en espera, si la orden venció o si el suelo está saturado', () => {
      const nd = nodo(), t0 = nd.ultimoTick
      aplicarRespuesta(nd, resp([{ id: 'a', tipo: 'riego', dur_s: 10, vence_s: 100 }]), t0)
      expect(aplicarRespuesta(nd, resp([{ id: 'b', tipo: 'riego', dur_s: 10, vence_s: 100 }]), t0 + 100)[0]!.detalle).toBe('ya está regando')
      const nd2 = nodo(); nd2.esperaHasta = nd2.ultimoTick + 25_000
      expect(aplicarRespuesta(nd2, resp([{ id: 'c', tipo: 'riego', dur_s: 10, vence_s: 100 }]), nd2.ultimoTick)[0]!.detalle).toBe('en espera entre riegos (faltan 25 s)')
      expect(aplicarRespuesta(nodo(), resp([{ id: 'd', tipo: 'riego', dur_s: 10, vence_s: 0 }]), 0)[0]!.detalle).toBe('orden vencida')
      const nd3 = nodo(); nd3.suelo = 200
      expect(aplicarRespuesta(nd3, resp([{ id: 'e', tipo: 'riego', dur_s: 10, vence_s: 100 }]), 0)[0]!.detalle).toBe('suelo saturado')
    })

    it('una orden reentregada no se ejecuta dos veces, y se acorta al máximo por ciclo', () => {
      const nd = nodo(), t0 = nd.ultimoTick
      aplicarRespuesta(nd, resp([{ id: 'x', tipo: 'riego', dur_s: 100, vence_s: 100 }]), t0)
      expect(nd.bombaManualMs).toBe(30_000)                         // riego_max_s por defecto = 30
      const otra = aplicarRespuesta(nd, resp([{ id: 'x', tipo: 'riego', dur_s: 100, vence_s: 100 }]), t0 + 5000)
      expect(otra).toEqual([])                                      // ya atendida: no hay acuse nuevo, pero se vuelve a informar el anterior
      expect(nd.acks).toHaveLength(1)
    })

    it('«Parar» apaga la bomba de inmediato', () => {
      const nd = nodo(), t0 = nd.ultimoTick
      aplicarRespuesta(nd, resp([{ id: 'r', tipo: 'riego', dur_s: 20, vence_s: 100 }]), t0)
      const [a] = aplicarRespuesta(nd, resp([{ id: 'p', tipo: 'parar', vence_s: 100 }]), t0 + 2000)
      expect(a).toEqual({ id: 'p', estado: 'ejecutada', detalle: 'bomba detenida' })
      expect(nd.bomba).toBe(false)
    })

    it('aplica la configuración del dashboard solo si es válida completa', () => {
      const nd = nodo()
      aplicarRespuesta(nd, resp([], { ver: 2, intervalo_s: 15, suelo_on: 650, suelo_off: 450, suelo_sat: 250, temp_max: 38, riego_max_s: 20, espera_s: 10, auto: 0 }), 0)
      expect(nd.cfg).toMatchObject({ ver: 2, intervalS: 15, soilOn: 650, soilOff: 450, soilSat: 250, tempMax: 38, pumpMaxS: 20, waitS: 10, auto: false })
      aplicarRespuesta(nd, resp([], { ver: 3, suelo_on: 100, suelo_off: 450 }), 0)   // suelo_on < suelo_off: inválida
      expect(nd.cfg.ver).toBe(2)
    })
  })
})
