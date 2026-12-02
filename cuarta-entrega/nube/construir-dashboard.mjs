// Arma dashboard.html = cabecera + CSS del prototipo del profe + dashboard.cuerpo.html. Uso: node construir-dashboard.mjs [ruta-al-prototipo.html]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const aqui = path.dirname(fileURLToPath(import.meta.url))
const protoPath = process.argv[2] ?? path.join(aqui, 'prototipo-profe.html')
const css = fs.readFileSync(protoPath, 'utf8').match(/<style>[\s\S]*?<\/style>/)?.[0]
if (!css) throw new Error('el prototipo no trae <style>')
const out = '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CUARTA ENTREGA PROYECTO INVERNADEROS</title>'
  + css + fs.readFileSync(path.join(aqui, 'dashboard.cuerpo.html'), 'utf8')
fs.writeFileSync(path.join(aqui, 'dashboard.html'), out)
console.log('dashboard.html', out.length, 'bytes')
