// Pega la clave PUBLICA de la nube (nube/public.pem o private.pem) en un sketch, entre los marcadores RSA_SOCIO_PUBLICA_INICIO/FIN.
// Uso: node nube/pegar-clave-publica.mjs <clave.pem> <sketch.ino> [...]
import crypto from 'node:crypto'
import fs from 'node:fs'
const [pem, ...sketches] = process.argv.slice(2)
if (!pem || sketches.length === 0) { console.error('Uso: node pegar-clave-publica.mjs <clave.pem> <sketch.ino> [...]'); process.exit(2) }
const bruto = fs.readFileSync(pem)
const pub = bruto.includes('PRIVATE KEY') ? crypto.createPublicKey(crypto.createPrivateKey(bruto)) : crypto.createPublicKey(bruto)
const jwk = pub.export({ format: 'jwk' })
const n = Buffer.from(jwk.n, 'base64url'), e = Buffer.from(jwk.e, 'base64url')
if (n.length !== 256) throw new Error(`se esperaba RSA-2048 (256 bytes), esta tiene ${n.length}`)
const huella = crypto.createHash('sha256').update(pub.export({ format: 'der', type: 'spki' })).digest('hex').slice(0, 16)
const filas = (b) => { const o = []; for (let i = 0; i < b.length; i += 12) o.push('  ' + [...b.subarray(i, i + 12)].map((x) => '0x' + x.toString(16).padStart(2, '0')).join(', ')); return o.join(',\n') }
const bloque = `// RSA_SOCIO_PUBLICA_INICIO  (clave de la NUBE · huella SHA-256 de la clave pública: ${huella})\nstatic const uint8_t RSA_SOCIO_N[256] = {\n${filas(n)}\n};\nstatic const uint8_t RSA_SOCIO_E[${e.length}] = { ${[...e].map((x) => '0x' + x.toString(16).padStart(2, '0')).join(', ')} };\n// RSA_SOCIO_PUBLICA_FIN`
for (const f of sketches) {
  let s = fs.readFileSync(f, 'utf8'); const crlf = s.includes('\r\n'); s = s.replace(/\r\n/g, '\n')
  const a = s.indexOf('// RSA_SOCIO_PUBLICA_INICIO'), z = s.indexOf('// RSA_SOCIO_PUBLICA_FIN')
  if (a < 0 || z < 0) throw new Error(`${f}: faltan los marcadores`)
  s = s.slice(0, a) + bloque + s.slice(z + '// RSA_SOCIO_PUBLICA_FIN'.length)
  fs.writeFileSync(f, crlf ? s.replace(/\n/g, '\r\n') : s)
  console.log(`${f}: clave pegada (huella ${huella})`)
}
