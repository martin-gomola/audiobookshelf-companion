import { defineConfig, type Plugin } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'
import fs from 'node:fs'
import path from 'node:path'

const packageVersion = (JSON.parse(
  fs.readFileSync(path.resolve('package.json'), 'utf8'),
) as { version: string }).version

function swVersionPlugin(): Plugin {
  return {
    name: 'sw-version',
    writeBundle(options, bundle) {
      const outDir = options.dir || 'dist'
      const swPath = path.resolve(outDir, 'sw.js')
      if (fs.existsSync(swPath)) {
        const precacheAssets = Object.keys(bundle)
          .filter((fileName) => {
            if (fileName === 'sw.js' || fileName.endsWith('.map')) return false
            return /\.(m?js|css)$/.test(fileName)
          })
          .map((fileName) => `/${fileName}`)

        const content = fs.readFileSync(swPath, 'utf-8')
        fs.writeFileSync(
          swPath,
          content
            .replaceAll('__BUILD_VERSION__', Date.now().toString())
            .replace('__PRECACHE_ASSETS__', JSON.stringify(precacheAssets)),
        )
      }
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const proxyBase = env.VITE_ABS_PROXY_BASE?.trim()
  const proxyTarget = env.ABS_URL?.trim() || env.VITE_ABS_PROXY_TARGET?.trim()
  const securityHeaders = {
    'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet, noimageindex',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  }

  return {
    plugins: [
      react(),
      swVersionPlugin(),
    ],
    define: {
      __APP_VERSION__: JSON.stringify(process.env.APP_VERSION || packageVersion),
    },
    build: {
      target: 'es2020',
      minify: 'esbuild',
      cssMinify: true,
    },
    server: {
      headers: securityHeaders,
      ...(proxyBase && proxyTarget
        ? {
            proxy: {
              [proxyBase]: {
                target: proxyTarget,
                changeOrigin: true,
                secure: true,
                rewrite: (p) => p.replace(new RegExp(`^${proxyBase}`), ''),
              },
            },
          }
        : {}),
    },
    preview: {
      headers: securityHeaders,
    },
    test: {
      environment: 'jsdom',
      setupFiles: './src/test/setup.ts',
    },
  }
})
