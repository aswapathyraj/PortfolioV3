import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { siteConfig } from './src/config.js'

/**
 * Social scrapers and non-JS crawlers read the static tags in index.html and
 * require absolute image URLs. Rewrite the relative og:image / twitter:image
 * paths to absolute URLs derived from src/config.js at build time.
 */
function absoluteSocialImages() {
  const origin = (siteConfig.siteUrl || '').replace(/\/+$/, '')
  const image = siteConfig.seo?.ogImage || '/og-image.png'
  const absolute = /^https?:\/\//i.test(image)
    ? image
    : `${origin}${image.startsWith('/') ? image : `/${image}`}`

  return {
    name: 'absolute-social-images',
    transformIndexHtml(html) {
      if (!origin) return html
      return html
        .replace(/(<meta\s+property="og:image"\s+content=")[^"]*(")/, `$1${absolute}$2`)
        .replace(/(<meta\s+name="twitter:image"\s+content=")[^"]*(")/, `$1${absolute}$2`)
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), absoluteSocialImages()],
  server: {
    proxy: {
      // Admin/Control-Center API lives in the separate `server/` package.
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
    cssCodeSplit: true,
    reportCompressedSize: false,
    rollupOptions: {
      output: {
        // Keep the animation + routing runtime out of the entry chunk so the
        // first paint only pays for React and the above-the-fold sections.
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          if (id.includes('framer-motion') || id.includes('motion-dom') || id.includes('motion-utils')) {
            return 'motion'
          }
          if (id.includes('react-router')) return 'router'
          if (id.includes('lucide-react')) return 'icons'
          if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) {
            return 'react'
          }
        },
      },
    },
  },
})
