/**
 * PUENTE SERIE: une el «Concentrador Principal» (un ESP conectado por USB que oye la malla ESP-NOW) con la pasarela de la Pi.
 * Es el tramo «Concentrador ↔ Raspberry Pi» del diagrama del proyecto. Protocolo en scripts/lib/puente-core.ts.
 *
 *   npm run puente                       (busca solo el ESP; si hay varios, indique el puerto)
 *   npm run puente -- COM4               (Windows)      ·      npm run puente -- /dev/ttyUSB0   (Raspberry Pi)
 *
 * Variables:
 *   PUENTE_PUERTO     puerto serie (o el primer argumento)
 *   PUENTE_BAUDIOS    por defecto 115200 (el mismo del sketch)
 *   GATEWAY_URL       pasarela a la que se suben los mensajes (por defecto http://localhost:3100)
 *
 * Si el cable se desconecta, reintenta cada 3 s. No abre ningún mensaje: solo mueve texto cifrado entre el ESP y la pasarela.
 */
import { ReadlineParser, SerialPort } from 'serialport'
import { parseLinea, procesarRx } from './lib/puente-core'

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19)
// Además de la consola, cada línea se manda a la pasarela (POST /evento) para que salga en la página «Sistema» del dashboard.
// Es solo registro: si la pasarela no responde se descarta sin molestar al puente.
const log = (m: string) => {
  console.log(`[${stamp()}] ${m}`)
  fetch(`${process.env.GATEWAY_URL ?? 'http://localhost:3100'}/evento`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fuente: 'puente', linea: m }), signal: AbortSignal.timeout(2000),
  }).catch(() => undefined)
}

const GATEWAY = process.env.GATEWAY_URL ?? 'http://localhost:3100'
const BAUD = Number(process.env.PUENTE_BAUDIOS ?? 115200)
const VERBOSE = process.env.PUENTE_VERBOSE === '1'

/** Adaptadores USB-serie típicos de las NodeMCU: CH340 (1a86), CP210x (10c4), FTDI (0403). */
const VENDORS = new Set(['1a86', '10c4', '0403'])

async function elegirPuerto(): Promise<string | null> {
  const pedido = process.argv[2] ?? process.env.PUENTE_PUERTO
  if (pedido) return pedido
  const lista = await SerialPort.list()
  const candidatos = lista.filter((p) => p.vendorId && VENDORS.has(p.vendorId.toLowerCase()))
  if (candidatos.length === 1) return candidatos[0]!.path
  if (candidatos.length === 0) log('PUERTO_ERROR no encuentro ningún ESP por USB: conéctelo (cable de datos) o indique el puerto: npm run puente -- COM4')
  else log(`Hay varios puertos posibles (${candidatos.map((c) => c.path).join(', ')}): indique cuál: npm run puente -- <puerto>`)
  return null
}

let ultimoErrorAbrir = 0
let cola: Promise<void> = Promise.resolve()   // los mensajes se atienden de a uno: el ESP no puede enviar dos respuestas a la vez

function conectar(path: string): Promise<void> {
  return new Promise((resolve) => {
    const port = new SerialPort({ path, baudRate: BAUD, autoOpen: false })
    const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }))
    let abierto = false
    let vivo = false                       // ¿el concentrador está dando señal? (manda «@HOLA» cada 20 s)
    let ultimaSenal = 0
    const vigilante = setInterval(() => {
      if (vivo && Date.now() - ultimaSenal > 60_000) {
        vivo = false
        log(`CONCENTRADOR_SIN_SENAL el puerto ${path} sigue abierto pero no llega «@HOLA» hace 60 s (¿placa colgada o con otro firmware? pruebe reiniciarla: botón RST o desenchufar y enchufar)`)
      }
    }, 10_000)

    parser.on('data', (raw: string) => {
      const l = parseLinea(raw)
      if (l.kind !== 'log') ultimaSenal = Date.now()
      if (l.kind === 'hola') {
        if (!vivo) { vivo = true; log(`CONCENTRADOR_CONECTADO ${l.nombre} responde en ${path}`) }   // una sola vez; no en cada @HOLA
        return
      }
      if (l.kind === 'log') { if (VERBOSE && l.texto.trim()) log(`ESP: ${l.texto}`); return }
      if (l.kind === 'cifra') {   // paquete de OTRO grupo abierto por el concentrador: a la página «Sistema» (sin claves: solo valores públicos)
        fetch(`${GATEWAY}/evento`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fuente: 'cifrado', radio: l.datos }), signal: AbortSignal.timeout(2000),
        }).catch(() => undefined)
        return
      }
      if (l.kind === 'cifra_fallo') {
        const mac = typeof l.datos.mac === 'string' ? l.datos.mac : '?'
        const id = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(mac) ? `nodo-${mac.split(':').slice(3).join('').toLowerCase()}` : mac
        log(`CIFRADO_RADIO_FALLIDO ${id} (${String(l.datos.nombre ?? '?').slice(0, 40)}): llegó un paquete de otro grupo que no se pudo abrir (¿cifrado con otra clave pública o directorio distinto?)`)
        return
      }
      log(`TRAMA_RX nodo-${l.origen} seq ${l.seq}: llegó por radio (${l.saltos} salto(s), la oyó ${l.via}) → la subo a la pasarela`)
      cola = cola.then(async () => {
        const r = await procesarRx(l, GATEWAY)
        if (r.tx === null) { log(`SIN_RESPUESTA nodo-${l.origen} seq ${l.seq}: ${r.estado}`); return }
        await new Promise<void>((ok) => port.write(r.tx!, () => port.drain(() => ok())))
        log(`RESPUESTA_TX nodo-${l.origen} seq ${l.seq}: respuesta de la pasarela enviada por la malla`)
      }).catch((e: Error) => log(`PUENTE_ERROR nodo-${l.origen} seq ${l.seq}: ${e.message}`))
    })

    port.on('close', () => { clearInterval(vigilante); if (abierto) log(`CONCENTRADOR_DESCONECTADO se perdió el puerto ${path} (¿se desenchufó el cable?); reintento cada 3 s`); resolve() })
    port.on('error', (e) => { clearInterval(vigilante); log(`PUERTO_ERROR ${path}: ${e.message}`); resolve() })
    port.open((err) => {
      if (err) {
        clearInterval(vigilante)
        // se reintenta cada 3 s; el aviso sale la primera vez y luego 1 por minuto para no llenar el registro
        if (Date.now() - ultimoErrorAbrir > 60_000) { ultimoErrorAbrir = Date.now(); log(`PUERTO_ERROR no pude abrir ${path}: ${err.message} (¿otro programa lo usa, p. ej. el Monitor Serie? ¿falta permiso? reintento cada 3 s)`) }
        resolve(); return
      }
      abierto = true
      log(`PUERTO_ABIERTO ${path} a ${BAUD} baudios · pasarela ${GATEWAY} (esperando al concentrador…)`)
      // Al abrir, el sistema activa DTR/RTS y en varias placas (adaptador FTDI/CH340 con auto-reset) eso las deja EN RESET o mudas: se hace un reinicio limpio (RTS 150 ms) con GPIO0 en modo normal (DTR suelto).
      port.set({ dtr: false, rts: true }, () => setTimeout(() => port.set({ dtr: false, rts: false }, () => undefined), 150))   // pulso de reset: la placa arranca de cero
    })
  })
}

async function main(): Promise<void> {
  for (;;) {
    const path = await elegirPuerto()
    if (path) await conectar(path)
    await new Promise((r) => setTimeout(r, 3000))
  }
}

main().catch((e: Error) => { console.error(`✗ ${e.message}`); process.exit(1) })
