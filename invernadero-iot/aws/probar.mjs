/**
 * Prueba del receptor SIN la Raspberry Pi: arma un lote igual al de la Pi, lo cifra con la clave PUBLICA (rsa1: = RSA-2048 OAEP-SHA256 + AES-256-GCM,
 * AAD "invernadero/uplink/pi") y lo manda al receptor.   node probar.mjs <URL> <apikey> <public.pem>
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const AAD = 'invernadero/uplink/pi'

export function cifrarLote(texto, publicPem, aad = AAD) {
  const sesion = crypto.randomBytes(32)
  const nonce = crypto.randomBytes(12)
  const envuelta = crypto.publicEncrypt(
    { key: crypto.createPublicKey(publicPem), padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, sesion)
  const c = crypto.createCipheriv('aes-256-gcm', sesion, nonce)
  c.setAAD(Buffer.from(aad, 'utf8'))
  const ct = Buffer.concat([c.update(texto, 'utf8'), c.final()])
  return 'rsa1:' + Buffer.concat([envuelta, nonce, ct, c.getAuthTag()]).toString('base64')
}

export function loteDePrueba(origen = 'prueba-cloudshell', n = 3) {
  const base = Math.floor(Date.now() / 1000)
  const lecturas = Array.from({ length: n }, (_, i) => ({
    id: base + i, ts: new Date(Date.now() - (n - i) * 5000).toISOString(), invernadero: 'PRUEBA', nodo: 'nodo-prueba',
    temp_c: 22 + i * 0.5, hum_aire: 55, suelo_raw: 600, suelo_pct: 40, flujo_lmin: 1.5, bomba: false, rssi: -60,
    seq: base + i, boot: 1, transporte: 'radio', via: null, saltos: 1,
  }))
  return JSON.stringify({ v: 1, origen, enviado: new Date().toISOString(), lecturas })
}

async function post(url, apiKey, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'text/plain', 'x-api-key': apiKey }, body })
  return `${r.status} ${(await r.text()).trim()}`
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {   // solo al ejecutarlo (no al importarlo)
  const [url, apiKey, pubFile] = process.argv.slice(2)
  if (!url || !apiKey || !pubFile) {
    console.error('Uso: node probar.mjs <URL> <apikey> <public.pem>')
    process.exitCode = 2
  } else {
    const pem = fs.readFileSync(pubFile, 'utf8')
    const cuerpo = cifrarLote(loteDePrueba(), pem)
    const bueno = await post(url, apiKey, cuerpo)
    console.log(`1) lote cifrado correcto       -> ${bueno}        (esperado: 200 ok 3)`)
    console.log(`2) con una API key equivocada  -> ${await post(url, 'clave-incorrecta', cuerpo)}        (esperado: 403)`)
    console.log(`3) sin cifrar                  -> ${await post(url, apiKey, loteDePrueba('sin-cifrar'))}        (esperado: 400 se exige cifrado)`)
    process.exitCode = bueno.startsWith('200') ? 0 : 1
  }
}
