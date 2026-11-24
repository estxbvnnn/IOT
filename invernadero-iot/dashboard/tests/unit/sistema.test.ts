import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { cifrarRsa, codificar, descifrarRsa } from '../../scripts/lib/mqtt-crypto'
import { lineaAEvento } from '../../scripts/lib/sistema-eventos'
import { parseLinea } from '../../scripts/lib/puente-core'
import { armarDetalle, armarDetalleRadio, inspeccionarRsa1, nodoDeMac, planoSeguro, validarRadio } from '../../src/lib/sistema/cripto'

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

// Salida REAL del printf del firmware (concentrador.ino compilado con gcc: ver la prueba del 24-11)
const LINEA_CIFRA = '@CIFRA {"mac":"FC:F5:C4:8D:57:2E","nombre":"INVERNADERO_1","ttl":2,"bytes":221,"rsa_bits":1024,"ms":187,"clave":"a1b2c3d4e5f60718","iv":"00112233445566778899aabbccddeeff","ct":"0123456789abcdef","tipo":1,"seq":42,"temp":24.5,"hum":61.2,"suelo":38.0,"bomba":1,"fan":0}'

describe('tramo de radio de otro grupo (@CIFRA)', () => {
  it('el puente reconoce la línea y la pasarela la valida y la explica', () => {
    const l = parseLinea(LINEA_CIFRA)
    expect(l.kind).toBe('cifra')
    const d = validarRadio((l as { datos: unknown }).datos)!
    expect(d).toMatchObject({ mac: 'FC:F5:C4:8D:57:2E', nombre: 'INVERNADERO_1', rsaBits: 1024, bytes: 221, suelo: 38, bomba: 1 })
    expect(nodoDeMac(d.mac)).toBe('nodo-8d572e')
    const det = armarDetalleRadio(d)
    expect(det.modo).toBe('radio')
    expect(det.pasos).toHaveLength(5)
    expect(det.mensaje.campos).toMatchObject({ temperatura: 24.5, humedad_suelo: 38 })
    expect(JSON.stringify(det)).toContain('suelo_raw 634')
  })
  it('reconoce @CIFRA_FALLO', () => {
    expect(parseLinea('@CIFRA_FALLO {"mac":"FC:F5:C4:8D:57:2E","nombre":"INVERNADERO_1"}').kind).toBe('cifra_fallo')
  })
  it('rechaza datos fuera de rango o con texto inyectado', () => {
    const base = JSON.parse(LINEA_CIFRA.slice(7)) as Record<string, unknown>
    expect(validarRadio({ ...base, nombre: 'X"<script>' })).toBeNull()
    expect(validarRadio({ ...base, iv: 'zz' })).toBeNull()
    expect(validarRadio({ ...base, temp: 9999 })).toBeNull()
    expect(validarRadio({ ...base, mac: 'no-es-mac' })).toBeNull()
  })
  it('una línea @CIFRA cortada por el cable queda como registro', () => {
    expect(parseLinea(LINEA_CIFRA.slice(0, 60)).kind).toBe('log')
  })
})
