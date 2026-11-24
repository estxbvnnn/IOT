import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { cifrarRsa, codificar, descifrarRsa } from '../../scripts/lib/mqtt-crypto'
import { lineaAEvento } from '../../scripts/lib/sistema-eventos'
import { armarDetalle, inspeccionarRsa1, planoSeguro } from '../../src/lib/sistema/cripto'

describe('lineaAEvento', () => {
  it('separa código, nodo y nivel', () => {
    const e = lineaAEvento('pasarela', '[2026-11-23 20:00:01] NODO_CONECTADO nodo-8d572e INVERNADERO_1 por radio')
    expect(e).toMatchObject({ fuente: 'pasarela', codigo: 'NODO_CONECTADO', nodo: 'nodo-8d572e', nivel: 'info' })
  })
  it('marca avisos y errores', () => {
    expect(lineaAEvento('pasarela', 'TRAMA_DESCARTADA nodo-aaaaaa: descifrado_fallido').nivel).toBe('aviso')
    expect(lineaAEvento('uplink', 'UPLINK_ERROR sin conexión').nivel).toBe('error')
  })
  it('reconoce el prefijo «MALLA:» y lo manda a la fuente malla', () => {
    const e = lineaAEvento('pasarela', 'MALLA: trama de nodo-123456 subida por nodo-654321 (2 salto(s)) -> HTTP 200')
    expect(e.fuente).toBe('malla')
    expect(e.codigo).toBe('MALLA')
  })
})

describe('detalle de cifrado', () => {
  const par = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const tema = 'invernadero/nodo-8d572e/tx'
  const texto = 'TOKEN-SECRETO-123\n{"t":24.5,"h":60}'

  it('mide el sobre rsa1 real y no revela el token ni la clave', () => {
    const { payload } = cifrarRsa(texto, tema, par.publicKey)
    const info = inspeccionarRsa1(payload, 256)!
    expect(info.claveEnvuelta.bytes).toBe(256)
    expect(info.nonceHex).toHaveLength(24)
    expect(info.etiquetaHex).toHaveLength(32)
    const r = descifrarRsa(payload, tema, par.privateKey)!
    const rtext = codificar('200 0\n{"ok":true}', 'invernadero/nodo-8d572e/rx', 'rsa', null, r.sesion)
    const d = armarDetalle({
      modo: 'rsa', tema, transporte: 'http', payload, claveBytes: 256, sesion: r.sesion, texto: r.texto,
      http: 200, respuestaClaro: '200 0\n{"ok":true}', respuestaCifrada: rtext,
    })
    const json = JSON.stringify(d)
    expect(json).not.toContain('TOKEN-SECRETO-123')
    expect(json).not.toContain(r.sesion.toString('hex'))
    expect(d.mensaje.campos).toEqual({ t: 24.5, h: 60 })
    expect(d.pasos.length).toBeGreaterThanOrEqual(5)
  })

  it('planoSeguro oculta la línea del token', () => {
    expect(planoSeguro(texto)).toBe('[token oculto]\n{"t":24.5,"h":60}')
  })

  it('un mensaje que no es rsa1 no se inspecciona', () => {
    expect(inspeccionarRsa1('aes1:xxxx')).toBeNull()
  })
})
