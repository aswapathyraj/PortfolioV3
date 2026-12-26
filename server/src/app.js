import express from 'express'
import helmet from 'helmet'
import cors from 'cors'
import cookieParser from 'cookie-parser'
import { config, isProd } from './config.js'
import { notFound, errorHandler } from './lib/errors.js'
import { apiRateLimiter } from './middleware/rateLimit.js'
import authRoutes from './routes/auth.routes.js'
import publicRoutes from './routes/public.routes.js'
import adminRoutes from './routes/admin.routes.js'
import { sitemapHandler } from './routes/sitemap.js'

export const app = express()

// Vercel terminates TLS at its edge and forwards the client IP in
// X-Forwarded-For. Trust exactly that one hop so req.ip (rate-limit keys,
// visitor ids, session metadata) is the real client instead of the proxy.
app.set('trust proxy', 1)

const allowedOrigins = [config.frontendUrl, config.apiUrl]

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }))
app.use(
  cors({
    origin(origin, callback) {
      // Allow same-origin and server-to-server calls without an Origin header.
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true)
      if (!isProd) return callback(null, true) // permissive in development
      return callback(new Error('Not allowed by CORS'))
    },
    credentials: true,
  }),
)
app.use(express.json({ limit: '2mb' }))
app.use(cookieParser())
app.use('/api', apiRateLimiter)

// Uploaded media — served from a non-executable directory, safe filenames only.
app.use('/uploads', express.static(config.storageLocalDir, { maxAge: '7d', immutable: false }))

app.use('/api/auth', authRoutes)
app.use('/api/admin', adminRoutes)
app.use('/api/public', publicRoutes)

// Root sitemap: Vercel rewrites /sitemap.xml to the catch-all API function.
app.get('/sitemap.xml', sitemapHandler)

app.get('/', (_req, res) => {
  res.json({ service: 'portfolio-api', status: 'ok', time: new Date().toISOString() })
})

app.use(notFound)
app.use(errorHandler)