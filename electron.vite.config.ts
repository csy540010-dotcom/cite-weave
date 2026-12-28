import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react(), {
      name: 'pdfjs-font-data',
      apply: 'build',
      generateBundle() {
        for (const dir of ['cmaps', 'standard_fonts']) {
          const root = resolve('node_modules/pdfjs-dist', dir)
          for (const name of readdirSync(root)) {
            this.emitFile({ type: 'asset', fileName: 'pdfjs/' + dir + '/' + name,
              source: readFileSync(resolve(root, name)) })
          }
        }
      }
    }],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true
    }
  }
})