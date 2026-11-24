/**
 * DEMO DE ATAQUES: manda a la pasarela mensajes que un intruso podría inyectar en la malla y muestra qué hace la Pi con cada uno.
 * Todo queda en la página «Sistema» del dashboard (Registros → avisos) con su motivo.
 *
 *   npm run simular-ataques -- --gateway http://192.168.137.50:3100
 *
 * Opciones:  --gateway URL   (por defecto GATEWAY_URL o http://localhost:3100)
 *            --control       manda además un mensaje LEGÍTIMO (debe pasar). Ojo: en modo abierto crea el invernadero ATAQUE-DEMO
 *                            (se borra con: docker compose --profile tools run --rm eliminar ATAQUE-DEMO --yes)
 *            --clave-privada F / --clave F   igual que simular-malla (para armar el mensaje LEGÍTIMO de control)
 * Los ataques NO necesitan ninguna clave de la Pi: es justamente lo que tiene un intruso.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createPublicKey, generateKeyPairSync } from 'node:crypto'
import { abrirRespuesta, cifrarRsa } from './lib/mqtt-crypto'

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1]!.startsWith('--') ? process.argv[i + 1]! : fallback
}
const gateway = arg('--gateway', process.env.GATEWAY_URL ?? 'http://localhost:3100').replace(/\/+$/, '')
const origen = path.resolve(arg('--clave', '') || arg('--clave-privada', path.join('..', 'secrets', 'mqtt-rsa-private.pem')))

interface Resultado { http: number; interno: string | null }

/** Envía como lo haría un concentrador. Devuelve el HTTP de /relay y, si se puede abrir, el código de la respuesta interna. */
async function enviar(chip: string, cuerpo: string, sesion: Buffer | null = null): Promise<Resultado> {
  const res = await fetch(`${gateway}/relay/nodo-${chip}`, {
    method: 'POST', headers: { 'content-type': 'text/plain', 'x-via': 'intruso', 'x-saltos': '1' }, body: cuerpo, signal: AbortSignal.timeout(8000),
  })
  const texto = (await res.text()).trim()
  let interno: string | null = null
  if (res.status === 200 && texto) {
    const r = abrirRespuesta(texto, `invernadero/nodo-${chip}/rx`, null, sesion)
    interno = r.ok ? r.texto.split('\n')[0]!.split(' ')[0]! : null
  }
  return { http: res.status, interno }
}

const trama = (seq: number) => JSON.stringify({ v: 1, fw: 'intruso', boot: 4242, seq, up: 60, temp: 99.9, hum_aire: 1, suelo_raw: 1023, flujo_lmin: 0, luz: 0, bomba: 0, riego_s: 0, est: 'idle', esp: 0, rssi: -40, vecinos: 1, conc: 0, fallas: [] })

const V = '\x1b[32m', R = '\x1b[31m', A = '\x1b[33m', N = '\x1b[0m'
function veredicto(titulo: string, explica: string, r: Resultado, esperadoBloqueo: boolean): boolean {
  const aceptado = r.http === 200 && r.interno === '200'
  const txt = r.http !== 200 ? `la pasarela lo descartó (HTTP ${r.http})` : r.interno ? `respuesta interna ${r.interno}` : 'respuesta que el intruso no puede leer'
  const bien = esperadoBloqueo ? !aceptado : aceptado
  const marca = esperadoBloqueo ? (aceptado ? `${R}ACEPTADO (¡vulnerable!)${N}` : `${V}BLOQUEADO${N}`) : (aceptado ? `${V}ACEPTADO${N}` : `${A}RECHAZADO${N}`)
  console.log(`\n${marca}  ${titulo}\n   ${explica}\n   → ${txt}`)
  return bien
}

async function main(): Promise<void> {
  if (!fs.existsSync(origen)) throw new Error(`no existe ${origen} (use --clave-privada o --clave con la clave de la Pi, solo para el mensaje de control)`)
  const publicaPi = createPublicKey(fs.readFileSync(origen))
  const intruso = generateKeyPairSync('rsa', { modulusLength: 2048 })   // el intruso solo puede usar SU clave, no la privada de la Pi
  const chip = 'a7a7a7', otro = 'b8b8b8'
  const tema = `invernadero/nodo-${chip}/tx`
  const nombre = 'ATAQUE-DEMO'
  console.log(`Demo de ataques contra ${gateway} (nodo falso ${nombre}, chip nodo-${chip})`)
  const resultados: boolean[] = []

  // 0. control (opcional): un mensaje legítimo (cifrado con la pública de la Pi) debe pasar. Los ataques 1 y 2 parten de él aunque no se envíe.
  const legit = cifrarRsa(`${nombre}\n${trama(1)}`, tema, publicaPi)
  const control = process.argv.includes('--control')
  if (control) resultados.push(veredicto('Control: mensaje legítimo cifrado con la clave pública de la Pi', 'Es lo que hace un nodo real: debe aceptarse.', await enviar(chip, legit.payload, legit.sesion), false))
  else console.log('\n(control omitido: con --control se manda también un mensaje legítimo, que crea el invernadero ATAQUE-DEMO)')

  // 1. alterar 1 bit del texto cifrado
  const raw = Buffer.from(legit.payload.slice(5), 'base64'); raw[256 + 12 + 5]! ^= 0x01
  resultados.push(veredicto('Alterar 1 bit del mensaje en el aire', 'El intruso cambia un bit para falsificar un valor. La etiqueta AES-GCM ya no coincide.', await enviar(chip, `rsa1:${raw.toString('base64')}`), true))

  // 2. llevar el mensaje capturado a OTRO nodo (el tema va autenticado como AAD)
  resultados.push(veredicto('Reenviar un mensaje capturado como si fuera de otro nodo', 'Mismo mensaje válido, pero en la ruta de nodo-' + otro + '. El tema está autenticado, no calza.', await enviar(otro, legit.payload), true))

  // 3. cifrar con una clave que no es la de la Pi
  const falso = cifrarRsa(`${nombre}\n${trama(2)}`, tema, intruso.publicKey)
  resultados.push(veredicto('Cifrar con una clave pública que no es la de la Pi', 'El intruso no tiene la clave de la Pi: la Pi no puede abrir el sobre RSA.', await enviar(chip, falso.payload), true))

  // 4. basura con forma de mensaje
  resultados.push(veredicto('Mandar basura con el prefijo rsa1:', 'Bytes al azar que parecen un mensaje cifrado.', await enviar(chip, `rsa1:${Buffer.from(Array.from({ length: 300 }, () => Math.floor(Math.random() * 256))).toString('base64')}`), true))

  // 5. sin cifrar
  resultados.push(veredicto('Mandar un mensaje SIN cifrar (texto claro)', 'Lo más fácil para un intruso: escribir la trama a mano con un nombre inventado.', await enviar('c9c9c9', `INTRUSO-CLARO\n${trama(3)}`), true))

  // 6. Base64 (solo codificado)
  resultados.push(veredicto('Mandar el mensaje solo en Base64', 'Base64 no es cifrado: cualquiera lo arma y lo lee.', await enviar('d0d0d0', `b64:${Buffer.from(`INTRUSO-B64\n${trama(4)}`).toString('base64')}`), true))

  const ataques = control ? resultados.slice(1) : resultados
  const bloqueados = ataques.filter(Boolean).length
  const txtControl = !control ? '' : resultados[0] ? 'el mensaje legítimo pasó · ' : 'OJO: el mensaje legítimo NO pasó (¿clave de otra Pi?) · '
  console.log(`\nResultado: ${txtControl}${bloqueados}/${ataques.length} ataques bloqueados.`)
  console.log('Véalos en el dashboard: Sistema → Registros (nivel «Avisos») y Sistema → Cifrado y datos.')
  process.exitCode = resultados.every(Boolean) ? 0 : 1
}

main().catch((e: Error) => { console.error(`✗ ${e.message}`); process.exit(1) })
