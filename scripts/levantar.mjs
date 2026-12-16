import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..')

function ejecutar(comando, args) {
  const resultado = spawn(comando, args, {
    cwd: raiz,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  return new Promise((resolver, rechazar) => {
    resultado.on('exit', (codigo) => {
      if (codigo === 0) resolver()
      else rechazar(new Error(`${comando} terminó con código ${codigo}`))
    })
  })
}

await ejecutar('docker', ['compose', 'up', '-d', '--wait'])
await ejecutar('npm', ['run', 'semilla', '-w', 'server'])

const servidor = spawn('npm', ['run', 'dev', '-w', 'server'], {
  cwd: raiz,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})
const cliente = spawn('npm', ['run', 'dev', '-w', 'client'], {
  cwd: raiz,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

console.log('\nCanal listo en http://127.0.0.1:5173')
console.log('API en http://127.0.0.1:3001')
console.log('Sesión de prueba: Authorization Bearer prueba-c1001 (cliente C-1001)\n')

function cerrar() {
  servidor.kill()
  cliente.kill()
  process.exit(0)
}

process.on('SIGINT', cerrar)
process.on('SIGTERM', cerrar)
