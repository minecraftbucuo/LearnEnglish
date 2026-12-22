import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import electron from 'electron'

// better-sqlite3 针对 Electron ABI 构建；只启用其 Node 运行时，不打开应用或用户词库。
const files = readdirSync('tests').filter((f) => f.endsWith('.test.ts')).map((f) => 'tests/' + f)
const result = spawnSync(electron, ['--import', 'tsx', '--test', ...files], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', TSX_TSCONFIG_PATH: 'tsconfig.node.json' },
  stdio: 'inherit', windowsHide: true
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
