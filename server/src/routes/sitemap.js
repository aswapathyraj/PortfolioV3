import { prisma } from '../lib/prisma.js'
import { asyncHandler } from '../lib/errors.js'
import { getSettings } from './admin/system.routes.js'

const escapeXml = (value) =>
  String(value).replace(
    /[<>&'"]/g,
    (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[char],
  )

/**
 * Dynamic sitemap: built from the published projects in the database and the
 * canonical origin in settings, so publishing or editing a project in the CMS
 * updates /sitemap.xml without a rebuild.
 *
 * Mounted both at /sitemap.xml (public root) and /api/public/sitemap.xml.
 */
export const sitemapHandler = asyncHandler(async (req, res) => {
  const settings = await getSettings()
  const fallbackOrigin = `${req.protocol}://${req.get('host')}`
  const origin = (settings.site.siteUrl || fallbackOrigin).replace(/\/+$/, '')
  const projects = await prisma.project.findMany({
    where: { status: 'published' },
    select: { slug: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' },
  })

  const today = new Date().toISOString().slice(0, 10)
  const routes = [
    { path: '/', lastmod: today, changefreq: 'monthly', priority: '1.0' },
    { path: '/projects', lastmod: today, changefreq: 'monthly', priority: '0.9' },
    ...projects.map((project) => ({
      path: `/projects/${project.slug}`,
      lastmod: new Date(project.updatedAt).toISOString().slice(0, 10),
      changefreq: 'yearly',
      priority: '0.8',
    })),
  ]

  const urls = routes
    .map(
      ({ path: routePath, lastmod, changefreq, priority }) => `  <url>
    <loc>${escapeXml(`${origin}${routePath}`)}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>${changefreq}</changefreq>
    <priority>${priority}</priority>
  </url>`,
    )
    .join('\n')

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`

  res.set('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=600')
  res.set('Content-Type', 'application/xml; charset=utf-8')
  res.send(xml)
})
