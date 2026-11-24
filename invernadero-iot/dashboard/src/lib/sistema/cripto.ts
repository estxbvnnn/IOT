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
  /** 'radio' = tramo por aire de OTRO grupo (formato de Víctor: RSA-1024 + AES-256-CBC), abierto por nuestro concentrador. */
  modo: 'claro' | 'b64' | 'aes' | 'rsa' | 'radio'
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
  modo: Exclude<DetalleCifrado['modo'], 'radio'>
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

// ------------------------------------------------------------------------------------------- tramo de radio de OTRO grupo
/**
 * Lo que informa nuestro concentrador (línea «@CIFRA {json}» por USB) al abrir un paquete de otro grupo (formato de Víctor):
 *   PaqueteMeshCifrado de 221 bytes = MAC origen 6 ‖ MAC destino 6 ‖ TTL 1 ‖ IV 16 ‖ clave AES envuelta con RSA-1024 (128) ‖ MensajeMesh cifrado 64
 * Solo trae valores públicos del paquete (IV, primeros bytes de la clave envuelta y del cifrado) y los campos ya descifrados.
 */
export interface DatosRadio {
  mac: string
  nombre: string
  ttl: number
  bytes: number
  rsaBits: number
  /** Milisegundos que tardó el ESP8266 en abrir el RSA. */
  ms: number
  claveHex: string
  ivHex: string
  ctHex: string
  tipo: number
  seq: number
  temp: number
  hum: number
  suelo: number
  bomba: number
  fan: number
}

const HEXN = (n: number) => new RegExp(`^[0-9a-f]{2,${n}}$`)
const num = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null)

/** Valida lo que manda el puente (viene de un cable USB: no se confía en nada). null si algo no calza. */
export function validarRadio(x: unknown): DatosRadio | null {
  if (!x || typeof x !== 'object') return null
  const o = x as Record<string, unknown>
  const mac = typeof o.mac === 'string' ? o.mac.toUpperCase() : ''
  const nombre = typeof o.nombre === 'string' ? o.nombre : ''
  const hex = (k: string, n: number) => (typeof o[k] === 'string' && HEXN(n).test((o[k] as string).toLowerCase()) ? (o[k] as string).toLowerCase() : null)
  if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac) || !/^[A-Za-z0-9_-]{1,40}$/.test(nombre)) return null
  const claveHex = hex('clave', 64), ivHex = hex('iv', 32), ctHex = hex('ct', 64)
  const ttl = num(o.ttl, 0, 15), bytes = num(o.bytes, 1, 250), rsaBits = num(o.rsa_bits, 512, 4096), ms = num(o.ms, 0, 60000)
  const tipo = num(o.tipo, 0, 255), seq = num(o.seq, 0, 4294967295)
  const temp = num(o.temp, -100, 150), hum = num(o.hum, -1, 101), suelo = num(o.suelo, -1, 101), bomba = num(o.bomba, 0, 1), fan = num(o.fan, 0, 1)
  if (claveHex === null || ivHex === null || ctHex === null || ttl === null || bytes === null || rsaBits === null || ms === null ||
      tipo === null || seq === null || temp === null || hum === null || suelo === null || bomba === null || fan === null) return null
  return { mac, nombre, ttl, bytes, rsaBits, ms, claveHex, ivHex, ctHex, tipo, seq, temp, hum, suelo, bomba, fan }
}

/** id de chip que usa la pasarela para ese nodo: los 3 últimos bytes de la MAC («nodo-8d572e»). */
export const nodoDeMac = (mac: string): string => `nodo-${mac.split(':').slice(3).join('').toLowerCase()}`

export function armarDetalleRadio(d: DatosRadio): DetalleCifrado {
  const sueloRaw = Math.round(1023 - d.suelo * 10.23)
  const campos = { tipo: d.tipo === 1 ? '1 (telemetría)' : d.tipo === 3 ? '3 (ACK)' : String(d.tipo), id_paquete: d.seq, temperatura: d.temp, humedad_aire: d.hum, humedad_suelo: d.suelo, bomba_on: d.bomba, fan_on: d.fan }
  const pasos: PasoDescifrado[] = [
    {
      n: 1, donde: 'En el aire (ESP-NOW, canal 6)', titulo: `Llega por radio un paquete de ${d.nombre} (otro grupo)`,
      explica: 'Es el formato acordado entre los grupos. Lo que se ve en el aire son bytes ilegibles: solo las MAC y el TTL van en claro.',
      datos: [{ k: 'Origen', v: `${d.nombre} · ${d.mac}` }, { k: 'Tamaño', v: `${d.bytes} bytes (cabe en un solo paquete ESP-NOW de 250)` }, { k: 'Saltos restantes (TTL)', v: String(d.ttl) }],
    },
    {
      n: 2, donde: 'Concentrador (ESP8266)', titulo: 'Separa las partes del paquete',
      explica: 'MAC origen ‖ MAC destino ‖ TTL ‖ IV ‖ clave AES envuelta con RSA ‖ mensaje cifrado. Son valores públicos: por sí solos no revelan nada.',
      datos: [
        { k: 'IV (16 bytes)', v: espaciado(d.ivHex) },
        { k: `Clave envuelta (RSA-${d.rsaBits})`, v: `${d.rsaBits / 8} bytes · ${espaciado(d.claveHex)} …` },
        { k: 'Mensaje cifrado', v: `64 bytes · ${espaciado(d.ctHex)} …` },
      ],
    },
    {
      n: 3, donde: 'Concentrador (ESP8266)', titulo: `RSA-${d.rsaBits}: abre la clave con NUESTRA clave privada`,
      explica: `${d.nombre} cifró la clave AES con nuestra clave PÚBLICA (la del directorio que compartimos). Solo nuestra placa tiene la privada. RSA-${d.rsaBits} y no 2048 porque el paquete debe caber en 250 bytes.`,
      datos: [{ k: 'Algoritmo', v: `RSA-${d.rsaBits} · OAEP · SHA-256` }, { k: 'Tiempo en el ESP8266', v: `${d.ms} ms` }, { k: 'Clave recuperada', v: '32 bytes (AES-256) · no se muestra' }],
    },
    {
      n: 4, donde: 'Concentrador (ESP8266)', titulo: 'AES-256-CBC: descifra los 64 bytes del mensaje',
      explica: 'Con la clave y el IV se recupera la estructura MensajeMesh (64 bytes exactos = 4 bloques AES). CBC no trae etiqueta: la autenticidad la da que el emisor esté en el directorio.',
      datos: Object.entries(campos).map(([k, v]) => ({ k, v: String(v) })),
    },
    {
      n: 5, donde: 'Concentrador → pasarela', titulo: 'Se convierte a NUESTRA trama y se vuelve a cifrar',
      explica: 'El concentrador arma la trama del dashboard y la cifra con la clave pública de nuestra Pi (RSA-2048 + AES-256-GCM). Ese segundo tramo aparece en esta misma lista como un mensaje «rsa» del mismo nodo.',
      datos: [
        { k: 'Nodo en el dashboard', v: `${d.nombre} (${nodoDeMac(d.mac)})` },
        { k: 'Suelo', v: `${d.suelo.toFixed(1)} % → suelo_raw ${sueloRaw} (el dashboard vuelve a mostrar ${d.suelo.toFixed(1)} %)` },
      ],
    },
  ]
  return {
    modo: 'radio', tema: `radio ${d.mac}`, transporte: 'esp-now', via: 'concentrador', saltos: null,
    enElCable: { caracteres: d.bytes, muestra: `${d.ivHex}…` },
    pasos,
    mensaje: { bytes: 64, plano: JSON.stringify(campos), campos },
    respuesta: { http: 0, bytesClaro: 0, caracteresCifrados: 0 },
  }
}
