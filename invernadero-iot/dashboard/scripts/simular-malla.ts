/**
 * SIMULADOR DE LA MALLA: 10 invernaderos virtuales entran a la Raspberry Pi por la misma puerta que los nodos reales del diagrama
 * (POST /relay/nodo-<chip> de la pasarela, mensaje «rsa1:» cifrado con la clave PÚBLICA de la Pi). El ESP8266 físico hace de
 * Concentrador Principal (puente serie); los nodos que no existen físicamente se simulan aquí.
 *
 *   npm run simular-malla -- --gateway http://10.0.0.5:3100
 *
 * Opciones:
 *   --gateway URL     pasarela (por defecto GATEWAY_URL o http://localhost:3100)
 *   --clave-privada F privada de la pasarela (por defecto ../secrets/mqtt-rsa-private.pem): de ella se deriva la pública, sin desajustes
 *   --clave ARCHIVO   alternativa: clave PÚBLICA RSA de la pasarela (PEM). Si no es la pareja de su privada, la pasarela responde 400
 *   --nodos N         cantidad de invernaderos (10)         --prefijo TEXTO   nombre base (invernadero → invernadero-01…)
 *   --nombres A,B,C   nombres exactos (p. ej. GRUPO-A,GRUPO-B): un nodo por nombre; el nombre es lo que lleva NOMBRE_NODO en el firmware
 *   --intervalo S     segundos entre envíos de cada nodo (5)   --una-vez      un solo ciclo y termina   --semilla N   repetible
 * La pasarela debe estar en modo abierto (ACEPTAR_NODOS_NUEVOS=1) para dar de alta cada invernadero simulado.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash, createPublicKey } from 'node:crypto'
import { abrirRespuesta } from './lib/mqtt-crypto'
import { aplicarRespuesta, armarTrama, avanzar, cifrarTrama, crearNodos, rutaSimulada } from './lib/malla-sim-core'
import { mulberry32 } from '../src/lib/sim/world'

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19)
const log = (m: string) => console.log(`[${stamp()}] ${m}`)
function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1]!.startsWith('--') ? process.argv[i + 1]! : fallback
}

async function main(): Promise<void> {
  const gateway = arg('--gateway', process.env.GATEWAY_URL ?? 'http://localhost:3100').replace(/\/+$/, '')
  // Por defecto la pública se DERIVA de la clave privada que la pasarela ya tiene (misma carpeta secrets/): así no pueden desajustarse.
  const claveExplicita = arg('--clave', '')
  const privadaArchivo = path.resolve(arg('--clave-privada', path.join('..', 'secrets', 'mqtt-rsa-private.pem')))
  const cantidad = Math.max(1, Math.min(40, Number(arg('--nodos', '10'))))
  const intervalo = Math.max(1, Number(arg('--intervalo', '5')))
  const unaVez = process.argv.includes('--una-vez')
  const semilla = Number(arg('--semilla', String(Date.now() % 100000)))

  const origenClave = claveExplicita ? path.resolve(claveExplicita) : privadaArchivo
  if (!fs.existsSync(origenClave)) throw new Error(`no existe ${origenClave}. Use --clave-privada (la privada de la pasarela) o --clave (la pública de la Pi).`)
  const publica = createPublicKey(fs.readFileSync(origenClave))   // acepta un PEM público o uno privado (se deriva la pública)
  const huella = createHash('sha256').update(publica.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16)

  const rng = mulberry32(semilla)
  const nombres = arg('--nombres', '').split(',').map((x) => x.trim()).filter((x) => /^[A-Za-z0-9_-]{1,40}$/.test(x))
  const nodos = crearNodos(cantidad, { prefijo: arg('--prefijo', 'invernadero'), nombres, semilla })
  log(`Simulando ${nodos.length} invernaderos (${nodos.map((x) => x.nombre).slice(0, 4).join(', ')}${nodos.length > 4 ? ' …' : ''}) → ${gateway}/relay/nodo-<chip> cada ${intervalo} s`)
  log(`Cifrado RSA-2048 + AES-256-GCM con la clave pública de la Pi · huella ${huella} (debe coincidir con la que imprime la pasarela)`)

  let ciclo = 0
  const enviarCiclo = async (): Promise<number> => {
    ciclo += 1
    const ahora = Date.now()
    let ok = 0
    const fallos: string[] = []
    // Se escalonan 150 ms entre nodos: así no llegan todos juntos (como en la radio real).
    for (const nd of nodos) {
      avanzar(nd, ahora, rng)
      const { saltos, via } = rutaSimulada(rng)
      const trama = armarTrama(nd, ahora, rng, saltos)
      const { cuerpo, tema, sesion } = cifrarTrama(nd, trama, publica)
      try {
        const res = await fetch(`${gateway}/relay/nodo-${nd.chip}`, {
          method: 'POST',
          headers: { 'content-type': 'text/plain', 'x-via': via, 'x-saltos': String(saltos) },
          body: cuerpo,
          signal: AbortSignal.timeout(8000),
        })
        const texto = (await res.text()).trim()
        if (res.status !== 200) { fallos.push(`${nd.nombre}: pasarela HTTP ${res.status}${res.status === 400 ? ' (¿clave pública distinta a la de la Pi?)' : ''}`); continue }
        // La respuesta viene cifrada con la clave de sesión de ESTE mensaje, como en el nodo real: primera línea «<HTTP> <Retry-After>».
        const r = abrirRespuesta(texto, tema.replace(/\/tx$/, '/rx'), null, sesion)
        const estado = r.ok ? r.texto.split('\n')[0]!.split(' ')[0]! : '???'
        if (estado === '200') {
          ok += 1
          // El nodo lee la respuesta como el firmware: aplica cfg y ejecuta las órdenes del dashboard («Regar ahora», «Parar»).
          const cuerpoJson = r.ok ? r.texto.slice(r.texto.indexOf('\n') + 1) : ''
          for (const a of aplicarRespuesta(nd, cuerpoJson, Date.now())) log(`   ↳ ${nd.nombre}: orden ${a.estado} — ${a.detalle}`)
        }
        else fallos.push(`${nd.nombre}: la Pi respondió ${estado}`)
      } catch (e) {
        fallos.push(`${nd.nombre}: ${(e as Error).message}`)
      }
      await new Promise((r) => setTimeout(r, 150))
    }
    const t = nodos.map((nd) => `${nd.n}:${nd.bomba ? 'RIEGO' : 'ok'}`).join(' ')
    log(`ciclo ${ciclo}: ${ok}/${nodos.length} aceptados por la Pi · ${t}`)
    for (const f of fallos.slice(0, 5)) log(`   ✗ ${f}`)
    if (fallos.length > 5) log(`   … y ${fallos.length - 5} más`)
    return ok
  }

  if (unaVez) {
    const ok = await enviarCiclo()
    process.exitCode = ok === nodos.length ? 0 : 1
    return
  }
  let corriendo = false
  const tick = async () => { if (corriendo) return; corriendo = true; try { await enviarCiclo() } finally { corriendo = false } }
  await tick()
  const timer = setInterval(() => void tick(), intervalo * 1000)
  const salir = () => { clearInterval(timer); log('Simulador detenido.'); process.exit(0) }
  process.on('SIGINT', salir)
  process.on('SIGTERM', salir)
}

main().catch((e: Error) => {
  console.error(`✗ ${e.message}`)
  process.exit(1)
})
