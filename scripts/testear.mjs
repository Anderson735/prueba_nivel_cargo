import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..')

function ejecutar(comando, args) {
  const resultado = spawnSync(comando, args, {
    cwd: raiz,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (resultado.status !== 0) process.exit(resultado.status ?? 1)
}

ejecutar('docker', ['compose', 'up', '-d', '--wait'])
ejecutar('npm', ['run', 'preparar-prueba', '-w', 'server'])
ejecutar('npm', ['run', 'test', '-w', 'shared'])
ejecutar('npm', ['run', 'test', '-w', 'server'])
ejecutar('npm', ['run', 'test', '-w', 'client'])
