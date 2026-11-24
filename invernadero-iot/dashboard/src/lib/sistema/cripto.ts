import { createHash } from 'node:crypto'

/**
 * Explica, con una trama REAL que llegó a la pasarela, cómo viajó cifrada y cómo se descifró hasta el mensaje final.
 *
 * Nada de aquí devuelve claves ni tokens: de la trama solo salen tamaños y los valores que ya viajan en claro dentro del sobre
 * (nonce, etiqueta, primeros bytes de lo cifrado), más una HUELLA (4 bytes de un SHA-256) de la clave de sesión de un solo uso
 * para poder compararla sin revelarla. El token de la trama se oculta.
 * Formato del sobre (igual que scripts/lib/mqtt-crypto.ts):  rsa1:<base64( clave_envuelta ‖ nonce12 ‖ cifrado ‖ etiqueta16 )>
 */

const NONCE = 12
const TAG = 16
const hex = (b: Buffer, n = b.length): string => b.subarray(0, n).toString('hex')
const espaciado = (h: string): string => (h.match(/../g) ?? []).join(' ')

export interface InfoRsa1 {
  /** Bytes del mensaje ya decodificado de Base64. */
  totalBytes: number
  /** Caracteres que viajan (Base64 + prefijo). */
  caracteres: number
  claveEnvuelta: { bytes: number; hexInicio: string }
  nonceHex: string
  cifradoBytes: number
  cifradoHexInicio: string
  etiquetaHex: string
}

/** Mide un mensaje «rsa1:…» sin descifrarlo. null si no tiene el formato. `claveBytes` = bytes del módulo RSA (256 = RSA-2048). */
export function inspeccionarRsa1(payload: string, claveBytes = 256): InfoRsa1 | null {
  if (!payload.startsWith('rsa1:')) return null
  const raw = Buffer.from(payload.slice(5).trim(), 'base64')
  if (raw.length < claveBytes + NONCE + TAG) return null
  const nonce = raw.subarray(claveBytes, claveBytes + NONCE)
  const cifrado = raw.subarray(claveBytes + NONCE, raw.length - TAG)
  return {
    totalBytes: raw.length,
    caracteres: payload.length,
    claveEnvuelta: { bytes: claveBytes, hexInicio: hex(raw.subarray(0, claveBytes), 12) },
    nonceHex: hex(nonce),
    cifradoBytes: cifrado.length,
    cifradoHexInicio: hex(cifrado, 16),
    etiquetaHex: hex(raw.subarray(raw.length - TAG)),
  }
}

/** Huella de una clave de un solo uso: 4 bytes de su SHA-256 (sirve para comparar, no para recuperarla). */
export const huella = (clave: Buffer): string => createHash('sha256').update(clave).digest('hex').slice(0, 8)

/** Texto plano de una trama («TOKEN\n{json}») para mostrar: se oculta la línea del token y se recorta. */
export function planoSeguro(texto: string, max = 600): string {
  const i = texto.indexOf('\n')
  const cuerpo = i >= 0 ? texto.slice(i + 1) : texto
  const t = i >= 0 ? `[token oculto]\n${cuerpo}` : cuerpo
  return t.length > max ? `${t.slice(0, max)}…` : t
}

export interface PasoDescifrado {
  n: number
  /** Dónde ocurre. */
  donde: string
  titulo: string
  explica: string
  datos: { k: string; v: string }[]
}

export interface DetalleCifrado {
  modo: 'claro' | 'b64' | 'aes' | 'rsa'
  tema: string
  transporte: string
  via: string | null
  saltos: number | null
  /** Lo que se ve «en el cable»: los primeros caracteres tal como viajan. */
  enElCable: { caracteres: number; muestra: string }
  pasos: PasoDescifrado[]
  /** El mensaje final ya descifrado. */
  mensaje: { bytes: number; plano: string; campos: Record<string, unknown> | null }
  respuesta: { http: number; bytesClaro: number; caracteresCifrados: number }
}

export interface EntradaDetalle {
  modo: DetalleCifrado['modo']
  tema: string
  transporte: string
  via?: string | null
  saltos?: number | null
  /** El payload tal como llegó (con prefijo). */
  payload: string
  /** Bytes del módulo RSA de la Pi (256 = RSA-2048). */
  claveBytes?: number
  /** Bits de la clave AES compartida (modo aes). */
  aesBits?: number
  /** Clave de sesión recuperada (solo modo rsa): únicamente se usa para calcular la huella. */
  sesion?: Buffer | null
  /** Texto descifrado «TOKEN\n{json}». */
  texto: string
  http: number
  respuestaClaro: string
  respuestaCifrada: string
}

const NOMBRE_MODO = { claro: 'texto claro (SIN cifrar)', b64: 'Base64 (solo codificado, NO cifrado)', aes: 'AES-GCM con clave compartida', rsa: 'RSA-2048 + AES-256-GCM de un solo uso' }

export function armarDetalle(e: EntradaDetalle): DetalleCifrado {
  const cuerpo = e.texto.includes('\n') ? e.texto.slice(e.texto.indexOf('\n') + 1) : e.texto
  let campos: Record<string, unknown> | null = null
  try { const j = JSON.parse(cuerpo) as unknown; if (j && typeof j === 'object' && !Array.isArray(j)) campos = j as Record<string, unknown> } catch { /* no es JSON */ }
  const pasos: PasoDescifrado[] = []
  const info = e.modo === 'rsa' ? inspeccionarRsa1(e.payload, e.claveBytes ?? 256) : null
  let n = 1
  // En claro / Base64 el texto en el cable lleva el token: se muestra ya con el token oculto (cualquiera con Wireshark sí lo vería).
  const muestraCable = e.modo === 'claro' || e.modo === 'b64'
    ? `(legible por cualquiera con Wireshark) ${planoSeguro(e.texto, 72)}`
    : `${e.payload.slice(0, 72)}${e.payload.length > 72 ? '…' : ''}`
  const ruta = e.via ?`por radio (${e.saltos ?? '?'} salto/s), la oyó ${e.via}` : `por ${e.transporte}`

  pasos.push({
    n: n++, donde: 'En el cable / el aire', titulo: `Llega cifrado (${NOMBRE_MODO[e.modo]})`,
    explica: e.modo === 'claro' || e.modo === 'b64'
      ? 'Este mensaje NO viaja protegido: con Wireshark se lee tal cual.'
      : 'Esto es todo lo que ve alguien que captura la red: un texto ilegible. No hay temperaturas, ni nombres, ni token a la vista.',
    datos: [{ k: 'Llegó', v: ruta }, { k: 'Tamaño', v: `${e.payload.length} caracteres` }, { k: 'Muestra', v: muestraCable }],
  })

  if (info) {
    pasos.push({
      n: n++, donde: 'Pasarela (Pi)', titulo: 'Separa las 4 partes del sobre',
      explica: 'El mensaje es: clave envuelta con RSA ‖ nonce ‖ texto cifrado ‖ etiqueta de autenticidad. Son valores públicos: por sí solos no revelan nada.',
      datos: [
        { k: 'Clave envuelta (RSA)', v: `${info.claveEnvuelta.bytes} bytes · ${espaciado(info.claveEnvuelta.hexInicio)} …` },
        { k: 'Nonce', v: `12 bytes · ${espaciado(info.nonceHex)}` },
        { k: 'Texto cifrado', v: `${info.cifradoBytes} bytes · ${espaciado(info.cifradoHexInicio)} …` },
        { k: 'Etiqueta GCM', v: `16 bytes · ${espaciado(info.etiquetaHex)}` },
      ],
    })
    pasos.push({
      n: n++, donde: 'Pasarela (Pi)', titulo: 'RSA: abre el sobre con la clave PRIVADA',
      explica: 'Solo la Pi tiene la clave privada (nunca sale de ella). Con ella recupera la clave de sesión AES de un solo uso que eligió el nodo.',
      datos: [{ k: 'Clave de sesión', v: `${e.sesion?.length ?? 32} bytes recuperados (AES-${(e.sesion?.length ?? 32) * 8}) · huella ${e.sesion ? huella(e.sesion) : '—'}` }, { k: 'Algoritmo', v: `RSA-${(e.claveBytes ?? 256) * 8} · OAEP · SHA-256` }],
    })
    pasos.push({
      n: n++, donde: 'Pasarela (Pi)', titulo: 'AES-GCM: comprueba la etiqueta y descifra',
      explica: 'Primero se verifica la etiqueta (que nadie alteró el mensaje ni lo movió a otro tema); recién entonces se entrega el texto.',
      datos: [{ k: 'Datos autenticados (tema)', v: e.tema }, { k: 'Etiqueta', v: 'coincide ✓' }, { k: 'Descifrado', v: `${Buffer.byteLength(e.texto, 'utf8')} bytes` }],
    })
  } else if (e.modo === 'aes') {
    pasos.push({
      n: n++, donde: 'Pasarela (Pi)', titulo: 'AES-GCM con la clave compartida',
      explica: 'La Pi y el nodo comparten la misma clave. Se verifica la etiqueta y se descifra.',
      datos: [{ k: 'Clave', v: `AES-${e.aesBits ?? '?'} compartida` }, { k: 'Tema (AAD)', v: e.tema }, { k: 'Etiqueta', v: 'coincide ✓' }],
    })
  }

  pasos.push({
    n: n++, donde: 'Pasarela (Pi)', titulo: 'Mensaje final',
    explica: 'Así queda el mensaje del nodo. La primera línea es el token que lo identifica (se oculta aquí); el resto es la lectura que se valida y se guarda en la base.',
    datos: [{ k: 'Texto', v: planoSeguro(e.texto, 900) }],
  })
  pasos.push({
    n: n++, donde: 'Pasarela → nodo', titulo: 'La respuesta vuelve cifrada con la MISMA clave de sesión',
    explica: 'Configuración y órdenes (regar/parar) viajan de vuelta cifradas con la clave de este mensaje: solo el nodo que lo envió puede leerlas.',
    datos: [{ k: 'HTTP', v: String(e.http) }, { k: 'Respuesta en claro', v: `${Buffer.byteLength(e.respuestaClaro, 'utf8')} bytes` }, { k: 'Respuesta cifrada', v: `${e.respuestaCifrada.length} caracteres` }],
  })

  return {
    modo: e.modo, tema: e.tema, transporte: e.transporte, via: e.via ?? null, saltos: e.saltos ?? null,
    enElCable: { caracteres: e.payload.length, muestra: e.modo === 'claro' || e.modo === 'b64' ? planoSeguro(e.texto, 160) : e.payload.slice(0, 160) },
    pasos,
    mensaje: { bytes: Buffer.byteLength(e.texto, 'utf8'), plano: planoSeguro(e.texto, 900), campos },
    respuesta: { http: e.http, bytesClaro: Buffer.byteLength(e.respuestaClaro, 'utf8'), caracteresCifrados: e.respuestaCifrada.length },
  }
}
