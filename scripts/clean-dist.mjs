import { readdir, realpath, rm, rmdir, unlink } from 'node:fs/promises'
import { lstatSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = fileURLToPath(new URL('../dist', import.meta.url))
const regularFile = (path) => lstatSync(path, { throwIfNoEntry: false })?.isFile()
const platforms = [
  { installer: /^LearnEnglish[ -]Setup[ -]\d+\.\d+\.\d+(?:[-+][\w.+-]+)?\.exe$/ },
  { installer: /^LearnEnglish-\d+\.\d+\.\d+(?:[-+][\w.+-]+)?-x86_64\.AppImage$/, unpacked: 'linux-unpacked', binary: 'learn-english' }
]

// 只认本次成功生成的本平台安装包。--dir、其他项目和自定义输出目录不参与清理。
export async function afterAllArtifactBuild({ outDir, artifactPaths }) {
  if (resolve(outDir) !== dist || await realpath(dist) !== dist) return []
  const entries = await readdir(dist, { withFileTypes: true })
  const built = new Set(artifactPaths.filter((file) => dirname(resolve(file)) === dist).map((file) => basename(file)))
  const finished = platforms.filter(({ installer }) =>
    entries.some((e) => e.isFile() && built.has(e.name) && installer.test(e.name)))
  if (!finished.length) return []
  for (const { installer, unpacked, binary } of finished) {
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const name = entry.name.replace(/\.blockmap$/, '')
      if (installer.test(name) && !built.has(name)) await unlink(join(dist, entry.name))
    }
    // Windows 保留可直接运行的 win-unpacked，下次打包由 electron-builder 原地重建。
    if (!unpacked) continue
    const dir = join(dist, unpacked)
    if (entries.some((e) => e.name === unpacked && e.isDirectory()) && await realpath(dir) === dir &&
        regularFile(join(dir, binary)) && regularFile(join(dir, 'resources', 'app.asar'))) {
      await rm(dir, { recursive: true, maxRetries: 3 })
    }
  }
  for (const file of ['builder-debug.yml', 'builder-effective-config.yaml']) {
    if (regularFile(join(dist, file))) await unlink(join(dist, file))
  }
  const icons = join(dist, '.icon-ico')
  if (entries.some((e) => e.name === '.icon-ico' && e.isDirectory()) && await realpath(icons) === icons) {
    const icon = join(icons, 'icon.ico')
    if (regularFile(icon)) await unlink(icon)
    if (!(await readdir(icons)).length) await rmdir(icons)
  }
  return []
}
