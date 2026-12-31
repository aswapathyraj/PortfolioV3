import { Router } from 'express'
import { prisma } from '../../lib/prisma.js'
import { asyncHandler, ApiError, ok } from '../../lib/errors.js'
import { validate } from '../../middleware/validate.js'
import { versionNoteSchema, projectSchema } from '../../schemas.js'
import { projectJson } from '../../services/serialize.js'
import { j, jparse } from '../../lib/json.js'
import { recordActivity } from '../../lib/audit.js'
import { config } from '../../config.js'
import { getSettings } from './system.routes.js'

const router = Router()

/**
 * Maps an admin project payload to the writeable Project columns Prisma accepts.
 * The admin client echoes the full serialized project back, including read-only
 * derived fields (technologyCount, versionCount, featuredImage, id, timestamps,
 * screenshots). Spreading body directly would leak those into `data` and make
 * Prisma reject the write, so we pick only the storeable scalars.
 */
const STORABLE_FIELDS = [
  'slug',
  'title',
  'subtitle',
  'category',
  'year',
  'status',
  'featured',
  'accent',
  'image',
  'summary',
  'description',
  'problem',
  'solution',
  'features',
  'architecture',
  'database',
  'auth',
  'challenges',
  'learnings',
  'outcome',
  'caseSections',
  'github',
  'liveDemo',
  'seo',
  'publishedAt',
]

/** Serializes the JSON-backed case-study columns before Prisma writes them. */
function toStorable(body) {
  const out = {}
  for (const field of STORABLE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, field)) out[field] = body[field]
  }
  out.features = j(out.features ?? [])
  out.architecture = j(out.architecture ?? null)
  out.database = j(out.database ?? null)
  out.auth = j(out.auth ?? [])
  out.challenges = j(out.challenges ?? [])
  out.learnings = j(out.learnings ?? [])
  out.outcome = j(out.outcome ?? [])
  out.caseSections = j(out.caseSections ?? [])
  out.seo = j(out.seo ?? {})
  return out
}

/** Tiny helper to load a project and deny access when it does not exist. */
async function loadProject(id) {
  const project = await prisma.project.findUnique({
    where: { id },
    include: {
      technologies: { include: { skill: true } },
      screenshots: true,
      _count: { select: { versions: true } },
    },
  })
  if (!project) throw new ApiError(404, 'NOT_FOUND', 'Project not found.')
  return project
}

const includeProject = {
  technologies: { include: { skill: true }, orderBy: { sortOrder: 'asc' } },
  screenshots: { orderBy: { sortOrder: 'asc' } },
  _count: { select: { versions: true } },
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { q, status, featured, page = '1', pageSize = '50' } = req.query

    const where = {
      ...(q
        ? { OR: [{ title: { contains: q } }, { slug: { contains: q } }, { summary: { contains: q } }] }
        : {}),
      ...(status && status !== 'all' ? { status } : {}),
      ...(featured === 'true' ? { featured: true } : {}),
    }

    const [projects, total] = await Promise.all([
      prisma.project.findMany({
        where,
        include: includeProject,
        orderBy: [{ featured: 'desc' }, { updatedAt: 'desc' }],
        skip: (Math.max(1, Number(page)) - 1) * Number(pageSize),
        take: Math.min(200, Number(pageSize)),
      }),
      prisma.project.count({ where }),
    ])

    ok(res, {
      data: projects.map((p) => projectJson(p, { includeCaseStudy: false })),
      total,
      page: Number(page),
    })
  }),
)

function slugify(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 120)
}

function titleFromRepoName(name) {
  return String(name ?? '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Imported Project'
}

function isHttpUrl(value) {
  if (!value) return false
  try {
    const parsed = new URL(String(value))
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

router.post(
  '/import-github',
  asyncHandler(async (req, res) => {
    const repos = Array.isArray(req.body?.repos) ? req.body.repos : []
    if (repos.length === 0) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'Select at least one GitHub repository to import.')
    }
    if (repos.length > 50) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'Import up to 50 repositories at a time.')
    }

    const existing = await prisma.project.findMany({
      select: { id: true, slug: true, github: true },
    })
    const usedSlugs = new Set(existing.map((p) => p.slug))
    const usedGithub = new Set(
      existing.map((p) => String(p.github || '').trim().toLowerCase().replace(/\/$/, '')).filter(Boolean),
    )

    const skills = await prisma.skill.findMany({ select: { id: true, name: true } })
    const skillByKey = new Map()
    for (const skill of skills) {
      skillByKey.set(skill.id.toLowerCase(), skill.id)
      skillByKey.set(skill.name.toLowerCase(), skill.id)
    }

    const created = []
    const skipped = []

    for (const repo of repos) {
      const htmlUrl = String(repo?.htmlUrl || repo?.html_url || '').trim()
      const name = String(repo?.name || '').trim()
      const fullName = String(repo?.fullName || repo?.full_name || name).trim()
      const githubKey = htmlUrl.toLowerCase().replace(/\/$/, '')

      if (!name || !isHttpUrl(htmlUrl)) {
        skipped.push({ name: fullName || name || '(unknown)', reason: 'invalid' })
        continue
      }
      if (usedGithub.has(githubKey)) {
        skipped.push({ name: fullName, reason: 'already_imported' })
        continue
      }

      const baseSlug = slugify(name) || 'github-project'
      let slug = baseSlug
      let counter = 1
      while (usedSlugs.has(slug)) {
        slug = `${baseSlug}-${++counter}`.slice(0, 120)
      }
      usedSlugs.add(slug)
      usedGithub.add(githubKey)

      const homepage = String(repo?.homepage || '').trim()
      const description = String(repo?.description || '').trim()
      const language = String(repo?.language || '').trim()
      const topics = Array.isArray(repo?.topics) ? repo.topics.map((t) => String(t).trim()).filter(Boolean) : []

      const techKeys = [language, ...topics]
      const technologies = []
      const seenTech = new Set()
      for (const key of techKeys) {
        const skillId = skillByKey.get(String(key).toLowerCase())
        if (skillId && !seenTech.has(skillId)) {
          seenTech.add(skillId)
          technologies.push(skillId)
        }
      }

      const title = titleFromRepoName(name)
      const summary = description || `Imported from GitHub repository ${fullName}.`
      const year = repo?.pushedAt || repo?.updatedAt ? String(new Date(repo.pushedAt || repo.updatedAt).getUTCFullYear()) : null

      const project = await prisma.project.create({
        data: {
          slug,
          title,
          subtitle: language ? `${language} project` : 'GitHub repository',
          category: 'GitHub import',
          year: year && year !== 'NaN' ? year : null,
          status: 'draft',
          featured: false,
          summary,
          description: description || null,
          github: htmlUrl,
          liveDemo: isHttpUrl(homepage) ? homepage : null,
          features: j([]),
          auth: j([]),
          challenges: j([]),
          learnings: j([]),
          outcome: j([]),
          caseSections: j([]),
          seo: j({}),
          technologies: technologies.length
            ? { create: technologies.map((skillId, index) => ({ skillId, sortOrder: index })) }
            : undefined,
        },
        include: includeProject,
      })

      await prisma.projectVersion.create({
        data: {
          projectId: project.id,
          version: 1,
          note: `Imported from GitHub (${fullName})`,
          status: project.status,
          payload: j(projectJson(project)),
          createdById: req.auth?.adminId ?? null,
        },
      })

      let finalProject = project
      if (req.body?.generate === true) {
        try {
          const study = await fetchGithubRepoStudy(htmlUrl)
          const knownSkills = await prisma.skill.findMany({ select: { id: true, name: true } })
          const generated = await generateProjectDetailsWithGroq({ project: projectJson(project), study, knownSkills })
          const readmeImages = extractReadmeImages(study?.readme || '', htmlUrl)
          const data = {}
          for (const key of ['subtitle', 'category', 'year', 'accent', 'summary', 'description', 'problem', 'solution']) {
            const value = generated[key]
            if (typeof value === 'string' && value.trim()) data[key] = value
          }
          for (const key of ['features', 'auth', 'challenges', 'learnings', 'outcome']) {
            const value = generated[key]
            if (Array.isArray(value) && value.length > 0) data[key] = j(value)
          }
          if (generated.architecture) data.architecture = j(generated.architecture)
          if (generated.database) data.database = j(generated.database)
          if (readmeImages.length && !project.image) data.image = readmeImages[0].url
          if (generated.seo && (generated.seo.seoTitle || generated.seo.metaDescription)) {
            data.seo = j({ ...(projectJson(project).seo || {}), ...generated.seo })
          }
          const techIds = Array.isArray(generated.technologies) ? generated.technologies : []
          if (Object.keys(data).length > 0 || techIds.length > 0) {
            finalProject = await prisma.project.update({
              where: { id: project.id },
              data: {
                ...data,
                ...(techIds.length
                  ? { technologies: { deleteMany: {}, create: techIds.map((skillId, index) => ({ skillId, sortOrder: index })) } }
                  : {}),
              },
              include: includeProject,
            })
          }
          if (readmeImages.length) {
            const existingShots = await prisma.screenshot.count({ where: { projectId: project.id } })
            if (existingShots === 0) {
              await prisma.screenshot.createMany({
                data: readmeImages.map((img, index) => ({
                  projectId: project.id,
                  url: img.url,
                  alt: img.alt || project.title,
                  caption: img.caption || null,
                  isFeatured: index === 0,
                  sortOrder: index,
                })),
              })
              finalProject = await prisma.project.findUnique({ where: { id: project.id }, include: includeProject })
            }
          }
          if (Object.keys(data).length > 0 || techIds.length > 0 || readmeImages.length) {
            finalProject = await prisma.project.update({
              where: { id: project.id },
              data: {
                ...data,
                ...(techIds.length
                  ? { technologies: { deleteMany: {}, create: techIds.map((skillId, index) => ({ skillId, sortOrder: index })) } }
                  : {}),
              },
              include: includeProject,
            })
            await prisma.projectVersion.create({
              data: {
                projectId: finalProject.id,
                version: 2,
                note: `AI-generated details from GitHub repo (Groq)`,
                status: finalProject.status,
                payload: j(projectJson(finalProject)),
                createdById: req.auth?.adminId ?? null,
              },
            })
          }
        } catch {
          // Keep the imported draft even if AI generation fails.
        }
      }

      created.push(projectJson(finalProject, { includeCaseStudy: false }))
    }

    try {
      await recordActivity({
        req,
        action: 'projects.imported_github',
        entity: 'project',
        meta: { created: created.length, skipped: skipped.length },
      })
    } catch {
      // Import succeeded; audit logging should not fail the request.
    }

    ok(
      res,
      {
        data: created,
        skipped,
        message:
          created.length > 0
            ? `Imported ${created.length} project${created.length === 1 ? '' : 's'} from GitHub${skipped.length ? ` (${skipped.length} skipped).` : '.'}`
            : 'No new projects were imported.',
      },
      201,
    )
  }),
)


router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const project = await loadProject(req.params.id)
    ok(res, { data: projectJson(project) })
  }),
)

router.post(
  '/',
  validate(projectSchema),
  asyncHandler(async (req, res) => {
    const body = req.body

    const existing = await prisma.project.findUnique({ where: { slug: body.slug } })
    if (existing) {
      throw new ApiError(422, 'SLUG_TAKEN', 'A project already uses that slug.', { slug: body.slug })
    }

    const project = await prisma.project.create({
      data: {
        ...toStorable(body),
        technologies: body.technologies?.length
          ? {
              create: body.technologies.map((skillId, index) => ({ skillId, sortOrder: index })),
            }
          : undefined,
      },
      include: includeProject,
    })

    await prisma.projectVersion.create({
      data: {
        projectId: project.id,
        version: 1,
        note: 'Initial draft',
        status: project.status,
        payload: j(projectJson(project)),
        createdById: req.auth.adminId,
      },
    })

    ok(res, { data: projectJson(project) }, 201)
  }),
)

router.put(
  '/:id',
  validate(projectSchema.partial().passthrough()),
  asyncHandler(async (req, res) => {
    const body = req.body
    const current = await loadProject(req.params.id)

    if (body.slug && body.slug !== current.slug) {
      const existing = await prisma.project.findUnique({ where: { slug: body.slug } })
      if (existing) throw new ApiError(422, 'SLUG_TAKEN', 'A project already uses that slug.')
    }

    const project = await prisma.project.update({
      where: { id: current.id },
      data: {
        ...toStorable(body),
        technologies: body.technologies
          ? {
              deleteMany: {},
              create: body.technologies.map((skillId, index) => ({ skillId, sortOrder: index })),
            }
          : undefined,
      },
      include: includeProject,
    })

    const snapshot = projectJson(project)

    // Persist a version on every save so content can always be recovered.
    const lastVersion = await prisma.projectVersion.findFirst({
      where: { projectId: project.id },
      orderBy: { version: 'desc' },
    })

    await prisma.projectVersion.create({
      data: {
        projectId: project.id,
        version: (lastVersion?.version ?? 0) + 1,
        note: body._versionNote ?? null,
        status: project.status,
        payload: j(snapshot),
        createdById: req.auth.adminId,
      },
    })

    ok(res, { data: snapshot })
  }),
)

router.post(
  '/:id/publish',
  asyncHandler(async (req, res) => {
    const project = await loadProject(req.params.id)

    if (!project.title || !project.slug) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'A published project needs a title and slug.', {
        title: project.title ? undefined : 'required',
        slug: project.slug ? undefined : 'required',
      })
    }

    const updated = await prisma.project.update({
      where: { id: project.id },
      data: { status: 'published', publishedAt: project.status === 'published' ? project.publishedAt : new Date() },
      include: includeProject,
    })

    ok(res, { data: projectJson(updated), message: 'Project published.' })
  }),
)

async function fetchGithubReadme(repoUrl) {
  const m = String(repoUrl || '').trim().match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?\/?$/i)
  if (!m) return ''
  const owner = m[1]
  const repo = m[2]
  const headers = { Accept: 'text/plain, text/markdown;q=0.9,*/*;q=0.8' }
  const candidates = [
    `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/README.md`,
    `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/readme.md`,
    `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/README.MD`,
  ]
  for (const url of candidates) {
    try {
      const res = await fetch(url, { headers })
      if (!res.ok) continue
      const text = await res.text()
      if (text && text.trim()) return text.slice(0, 12000)
    } catch {
      // try next candidate
    }
  }
  return ''
}

async function fetchGithubRepoStudy(repoUrl) {
  const m = String(repoUrl || '').trim().match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?\/?$/i)
  if (!m) return { readme: '', languages: [], tree: [], packageSignals: {}, repo: null }
  const owner = m[1]
  const repo = m[2]
  const base = `https://api.github.com/repos/${owner}/${repo}`
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'PortfolioV3-Admin',
    ...(config.githubToken ? { Authorization: `Bearer ${config.githubToken}` } : {}),
  }

  const [readme, repoRes, languagesRes, treeRes] = await Promise.all([
    fetchGithubReadme(repoUrl),
    fetch(base, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch(`${base}/languages`, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch(`${base}/git/trees/HEAD?recursive=1`, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ])

  const treeEntries = Array.isArray(treeRes?.tree) ? treeRes.tree : []
  const tree = treeEntries
    .filter((e) => e && (e.type === 'blob' || e.type === 'tree'))
    .map((e) => String(e.path || ''))
    .filter(Boolean)
    .slice(0, 250)

  const interestingFiles = treeEntries
    .filter((e) => e?.type === 'blob')
    .map((e) => String(e.path || ''))
    .filter((p) => /(^|\/)(package\.json|requirements\.txt|pyproject\.toml|Pipfile|composer\.json|go\.mod|Cargo\.toml|prisma\/schema\.prisma|schema\.prisma|docker-compose\.ya?ml|Dockerfile|next\.config\.(js|mjs|ts)|vite\.config\.(js|mjs|ts)|tsconfig\.json|README\.md)$/i.test(p))
    .slice(0, 10)

  const packageSignals = {}
  await Promise.all(interestingFiles.map(async (path) => {
    try {
      const res = await fetch(`https://raw.githubusercontent.com/${owner}/${repo}/HEAD/${path}`)
      if (!res.ok) return
      const text = await res.text()
      packageSignals[path] = text.slice(0, 6000)
    } catch {
      // ignore
    }
  }))

  const languages = languagesRes && typeof languagesRes === 'object' && !Array.isArray(languagesRes)
    ? Object.entries(languagesRes).sort((a, b) => Number(b[1]) - Number(a[1])).map(([name]) => name).slice(0, 12)
    : []

  const repoMeta = repoRes && typeof repoRes === 'object' ? {
    name: repoRes.name || repo,
    fullName: repoRes.full_name || `${owner}/${repo}`,
    description: repoRes.description || '',
    homepage: repoRes.homepage || '',
    language: repoRes.language || '',
    topics: Array.isArray(repoRes.topics) ? repoRes.topics.slice(0, 20) : [],
    pushedAt: repoRes.pushed_at || null,
    createdAt: repoRes.created_at || null,
    defaultBranch: repoRes.default_branch || 'main',
  } : null

  return { readme: readme || '', languages, tree, packageSignals, repo: repoMeta, owner, repo }
}

function cleanText(value, max = 2000) {
  return String(value ?? '').trim().slice(0, max)
}

function cleanList(items, maxItems = 8, maxLen = 400) {
  if (!Array.isArray(items)) return []
  return items.map((v) => cleanText(v, maxLen)).filter(Boolean).slice(0, maxItems)
}

function cleanPairs(items, maxItems = 8, titleKey = 'title') {
  if (!Array.isArray(items)) return []
  return items
    .map((v) => {
      const title = cleanText(v?.[titleKey] ?? v?.title ?? v?.label ?? v?.name ?? '', 160)
      const detail = cleanText(v?.detail ?? v?.description ?? v?.resolution ?? '', 1200)
      const out = { [titleKey]: title, detail }
      if (titleKey === 'label') out.title = title
      if (titleKey === 'title') out.label = title
      return out
    })
    .filter((v) => v[titleKey] || v.detail)
    .slice(0, maxItems)
}

function cleanArchitecture(value) {
  const obj = value && typeof value === 'object' && !Array.isArray(value) ? value : null
  if (!obj) return null
  const allowedKinds = new Set(['client', 'edge', 'api', 'service', 'data', 'infra'])
  const rows = Array.isArray(obj.rows)
    ? obj.rows.map((row) => {
        const nodes = Array.isArray(row) ? row : [row]
        return nodes.map((n, idx) => {
          const label = cleanText(n?.label ?? n?.name ?? '', 80)
          if (!label) return null
          const kind = allowedKinds.has(cleanText(n?.kind ?? '', 30).toLowerCase()) ? cleanText(n?.kind ?? '', 30).toLowerCase() : 'service'
          const id = cleanText(n?.id ?? '', 60) || slugify(label) || `node-${idx + 1}`
          const sub = cleanText(n?.sub ?? n?.detail ?? n?.description ?? '', 300)
          const icon = cleanText(n?.icon ?? '', 40) || 'server'
          return { id, label, sub, kind, icon }
        }).filter(Boolean)
      }).filter((row) => row.length > 0).slice(0, 10)
    : []
  const note = cleanText(obj.note ?? '', 500)
  if (rows.length === 0 && !note) return null
  return { note, rows }
}

function cleanDatabase(value) {
  const obj = value && typeof value === 'object' && !Array.isArray(value) ? value : null
  if (!obj) return null
  const tables = Array.isArray(obj.tables)
    ? obj.tables.map((t) => ({
        name: cleanText(t?.name ?? '', 80),
        columns: Array.isArray(t?.columns) ? t.columns.map((c) => ({
          name: cleanText(c?.name ?? '', 80),
          type: cleanText(c?.type ?? '', 80),
          ...(cleanText(c?.key ?? '', 40) ? { key: cleanText(c?.key ?? '', 40) } : {}),
          ...(cleanText(c?.ref ?? '', 120) ? { ref: cleanText(c?.ref ?? '', 120) } : {}),
          ...(cleanText(c?.note ?? '', 200) ? { note: cleanText(c?.note ?? '', 200) } : {}),
        })).filter((c) => c.name).slice(0, 20) : [],
        ...(Array.isArray(t?.relations) && t.relations.length ? { relations: cleanList(t.relations, 8, 200) } : {}),
      })).filter((t) => t.name && t.columns.length > 0).slice(0, 12)
    : []
  const note = cleanText(obj.note ?? '', 500)
  if (tables.length === 0 && !note) return null
  return { note, tables }
}

function extractReadmeImages(readme, repoUrl) {
  const m = String(repoUrl || '').trim().match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?\/?$/i)
  const owner = m?.[1] || ''
  const repo = m?.[2] || ''
  const rawBase = owner && repo ? `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/` : ''
  const out = []
  const seen = new Set()
  const push = (url, alt = '') => {
    let u = String(url || '').trim().replace(/^<|>$/g, '')
    if (!u) return
    if (u.startsWith('//')) u = 'https:' + u
    if (!/^https?:\/\//i.test(u)) {
      if (!rawBase || u.startsWith('#') || u.startsWith('mailto:')) return
      u = rawBase + u.replace(/^\.\//, '').replace(/^\//, '')
    }
    try { u = new URL(u).toString() } catch { return }
    if (!/^https?:\/\//i.test(u)) return
    const lower = u.toLowerCase()
    if (/(shields\.io|img\.shields|badge|github\.com\/.*\/actions\/workflows|codecov|coveralls|sonarcloud)/.test(lower)) return
    if (!/\.(png|jpe?g|gif|webp|avif|svg)(\?|#|$)/.test(lower)) return
    const key = lower
    if (seen.has(key)) return
    seen.add(key)
    out.push({ url: u, alt: cleanText(alt, 140), caption: '' })
  }
  const md = String(readme || '')
  for (const match of md.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) push(match[2], match[1])
  for (const match of md.matchAll(/<img[^>]+src=["']([^"']+)["'][^>]*>/gi)) {
    const alt = (match[0].match(/alt=["']([^"']*)["']/i) || [,''])[1]
    push(match[1], alt)
  }
  return out.slice(0, 8)
}

function normalizeTechIds(input, knownSkills) {
  const list = Array.isArray(input) ? input : []
  const byId = new Map()
  for (const s of knownSkills || []) {
    byId.set(String(s.id).toLowerCase(), s.id)
    byId.set(String(s.name).toLowerCase(), s.id)
  }
  const aliases = {
    js: 'javascript', typescript: 'javascript', ts: 'javascript', 'node.js': 'nodejs', node: 'nodejs',
    expressjs: 'express', 'express.js': 'express', reactjs: 'react', 'react.js': 'react',
    tailwindcss: 'tailwind', html5: 'html', css3: 'css', mongodb: 'mongodb', mongo: 'mongodb',
    sqlite3: 'sqlite', postgres: 'postgres', postgresql: 'postgres', jsonwebtoken: 'jwt', bcryptjs: 'bcrypt',
    'framer-motion': 'framer', 'framer motion': 'framer',
  }
  const out = []
  const seen = new Set()
  for (const raw of list) {
    const key = String(raw || '').trim().toLowerCase()
    if (!key) continue
    const mapped = byId.get(key) || byId.get(aliases[key] || '') || null
    if (mapped && !seen.has(mapped)) { seen.add(mapped); out.push(mapped) }
  }
  return out.slice(0, 16)
}

function normalizeGeneratedProjectDetails(input, knownSkills = []) {
  const obj = input && typeof input === 'object' ? input : {}
  const accentRaw = cleanText(obj.accent, 30).toLowerCase()
  const accent = ['accent', 'accent2', 'ok', 'danger'].includes(accentRaw) ? accentRaw : ''
  const year = cleanText(obj.year, 20)
  return {
    subtitle: cleanText(obj.subtitle, 200),
    category: cleanText(obj.category, 80),
    year,
    accent,
    summary: cleanText(obj.summary, 500),
    description: cleanText(obj.description, 4000),
    problem: cleanText(obj.problem, 3000),
    solution: cleanText(obj.solution, 3000),
    features: cleanPairs(obj.features, 10, 'title'),
    auth: cleanPairs(obj.auth, 8, 'label'),
    challenges: cleanPairs(obj.challenges, 8, 'title'),
    learnings: cleanList(obj.learnings, 10, 500),
    outcome: cleanList(obj.outcome, 10, 500),
    architecture: cleanArchitecture(obj.architecture),
    database: cleanDatabase(obj.database),
    technologies: normalizeTechIds(obj.technologies, knownSkills),
    seo: {
      seoTitle: cleanText(obj?.seo?.seoTitle ?? obj?.seoTitle ?? '', 160),
      metaDescription: cleanText(obj?.seo?.metaDescription ?? obj?.metaDescription ?? '', 320),
    },
  }
}

async function resolveGroqConfig() {
  let stored = {}
  try {
    const settings = await getSettings()
    stored = settings?.integrations ?? {}
  } catch {
    // fall back to env config
  }
  const apiKey = String(stored.groqApiKey || config.groqApiKey || '').trim()
  const model = String(stored.groqModel || config.groqModel || 'openai/gpt-oss-20b').trim() || 'openai/gpt-oss-20b'
  return { apiKey, model }
}

async function generateProjectDetailsWithGroq({ project, study, knownSkills = [] }) {
  const { apiKey, model } = await resolveGroqConfig()
  if (!apiKey) {
    throw new ApiError(422, 'AI_NOT_CONFIGURED', 'Add a Groq API key in Admin > Integrations (or set GROQ_API_KEY on the server).')
  }

  const knownSkillList = (knownSkills || []).map((s) => ({ id: s.id, name: s.name }))
  const prompt = {
    project: {
      title: project.title,
      slug: project.slug,
      subtitle: project.subtitle || '',
      category: project.category || '',
      year: project.year || '',
      summary: project.summary || '',
      description: project.description || '',
      github: project.github || '',
      liveDemo: project.liveDemo || '',
      technologies: (project.technologies || []).map((t) => (typeof t === 'string' ? t : t?.name || t?.skillId)).filter(Boolean),
    },
    repository: {
      metadata: study?.repo || null,
      languages: study?.languages || [],
      topLevelTree: (study?.tree || []).slice(0, 180),
      packageSignals: study?.packageSignals || {},
      readme: (study?.readme || '').slice(0, 12000),
    },
    allowedTechnologyIds: knownSkillList,
  }

  const system = [
    'You write factual, portfolio-ready project case-study content for a developer portfolio.',
    'Return ONLY valid JSON. No markdown, no explanation.',
    'Do not invent metrics, users, revenue, clients, testimonials, pricing, or production claims.',
    'Use repository metadata, README, file tree, and package/config signals. If something is unclear, be specific and modest rather than guessing.',
    'Only use technology IDs from allowedTechnologyIds; pick IDs actually evidenced by the repo.',
    'If there is no real database/schema evidence, set database to null. If auth is not evidenced, return an empty auth array.',
    'Architecture should be a simple honest high-level flow diagram based on evidenced components. Use multiple rows for a vertical flow (one main layer/component per row; put related side-by-side nodes only when truly parallel). Each architecture node must include id, label, sub, kind (client|edge|api|service|data|infra), and icon (a simple icon name like react, server, database, network, users, qrCode, rocket, key, workflow).',
    'Match this JSON shape exactly:',
    '{"subtitle":"","category":"","year":"","accent":"accent2","summary":"","description":"","problem":"","solution":"","features":[{"title":"","detail":""}],"auth":[{"label":"","detail":""}],"challenges":[{"title":"","detail":""}],"learnings":[""],"outcome":[""],"architecture":{"note":"","rows":[[{"id":"user","label":"User","sub":"...","kind":"client","icon":"users"}],[{"id":"ui","label":"UI","sub":"...","kind":"edge","icon":"react"}],[{"id":"api","label":"API","sub":"...","kind":"api","icon":"network"}],[{"id":"db","label":"Database","sub":"...","kind":"data","icon":"database"}]]},"database":{"note":"","tables":[{"name":"","columns":[{"name":"","type":"","key":"PK","ref":"","note":""}],"relations":[""]}]},"technologies":["skill-id"],"seo":{"seoTitle":"","metaDescription":""}}',
    'Keep summary to 1-2 sentences. Make details concrete. Use empty arrays or null when not evidenced.',
  ].join(' ')

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.3,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: `Generate full project case-study details for this portfolio project from the repository evidence:\n${JSON.stringify(prompt)}` },
      ],
    }),
  })

  const json = await response.json().catch(() => null)
  if (!response.ok) {
    const msg = json?.error?.message || `Groq request failed (${response.status}).`
    throw new ApiError(response.status === 429 ? 429 : 502, 'AI_GENERATION_FAILED', msg)
  }

  const content = json?.choices?.[0]?.message?.content
  let parsed
  try {
    parsed = typeof content === 'string' ? JSON.parse(content) : content
  } catch {
    const m = String(content || '').match(/\{[\s\S]*\}/)
    parsed = m ? JSON.parse(m[0]) : null
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new ApiError(502, 'AI_GENERATION_FAILED', 'AI returned an invalid response. Try again.')
  }
  return normalizeGeneratedProjectDetails(parsed, knownSkills)
}

router.post(
  '/:id/generate-details',
  asyncHandler(async (req, res) => {
    const project = await loadProject(req.params.id)
    const projectData = projectJson(project)
    const study = await fetchGithubRepoStudy(projectData.github)
    const knownSkills = await prisma.skill.findMany({ select: { id: true, name: true } })
    const generated = await generateProjectDetailsWithGroq({ project: projectData, study, knownSkills })

    // Fill only missing/empty fields by default unless overwrite=true.
    const overwrite = req.body?.overwrite === true
    const pick = (key, value) => {
      if (value === undefined || value === null) return undefined
      if (typeof value === 'string' && !value.trim()) return undefined
      if (Array.isArray(value) && value.length === 0) return undefined
      const current = projectData[key]
      const empty =
        current == null ||
        (typeof current === 'string' && !current.trim()) ||
        (Array.isArray(current) && current.length === 0)
      if (overwrite || empty) return value
      return undefined
    }

    const updates = {}
    for (const key of ['subtitle', 'category', 'year', 'accent', 'summary', 'description', 'problem', 'solution', 'features', 'auth', 'challenges', 'learnings', 'outcome', 'architecture', 'database']) {
      const value = pick(key, generated[key])
      if (value !== undefined) updates[key] = value
    }

    // Technologies: only fill when empty or overwrite.
    const currentTech = (projectData.technologies || []).map((t) => (typeof t === 'string' ? t : t?.id || t?.skillId)).filter(Boolean)
    if ((overwrite || currentTech.length === 0) && Array.isArray(generated.technologies) && generated.technologies.length > 0) {
      updates.technologies = generated.technologies
    }

    // Keep existing SEO; generate only when absent.
    // Import README screenshots when missing (saved immediately).
    const readmeImages = extractReadmeImages(study?.readme || '', projectData.github)
    if (readmeImages.length) {
      const existingShots = await prisma.screenshot.count({ where: { projectId: project.id } })
      if (existingShots === 0) {
        await prisma.screenshot.createMany({
          data: readmeImages.map((img, index) => ({ projectId: project.id, url: img.url, alt: img.alt || projectData.title, caption: img.caption || null, isFeatured: index === 0, sortOrder: index })),
        })
        if ((overwrite || !projectData.image)) updates.image = readmeImages[0].url
      }
    }
    const seo = { ...(projectData.seo || {}) }
    let seoChanged = false
    const genSeo = generated.seo || {}
    if ((overwrite || !seo.seoTitle) && (genSeo.seoTitle || projectData.title)) { seo.seoTitle = genSeo.seoTitle || `${projectData.title} — Case Study`; seoChanged = true }
    if ((overwrite || !seo.metaDescription) && (genSeo.metaDescription || updates.summary || projectData.summary || generated.summary)) {
      seo.metaDescription = cleanText(genSeo.metaDescription || updates.summary || projectData.summary || generated.summary, 160)
      seoChanged = true
    }
    if (seoChanged) updates.seo = seo

    ok(res, {
      data: { generated, updates, overwrite, readmeUsed: Boolean(study?.readme), repoSignals: { languages: study?.languages || [], files: (study?.tree || []).length } },
      message: study?.readme
        ? 'Generated project details from repository metadata, README, and code signals.'
        : 'Generated project details from repository metadata and code signals.',
    })
  }),
)

router.post(
  '/:id/duplicate',
  asyncHandler(async (req, res) => {
    const source = await loadProject(req.params.id)
    const slug = `${source.slug}-copy`

    // Ensure a unique slug even across repeated duplications.
    let candidate = slug
    let counter = 1
    while (await prisma.project.findUnique({ where: { slug: candidate } })) {
      candidate = `${slug}-${++counter}`
    }

    const project = await prisma.project.create({
      data: {
        title: `${source.title} (Copy)`,
        slug: candidate,
        subtitle: source.subtitle,
        category: source.category,
        year: source.year,
        status: 'draft',
        featured: false,
        accent: source.accent,
        image: source.image,
        summary: source.summary,
        description: source.description,
        problem: source.problem,
        solution: source.solution,
        features: source.features,
        architecture: source.architecture,
        database: source.database,
        auth: source.auth,
        challenges: source.challenges,
        learnings: source.learnings,
        outcome: source.outcome,
        caseSections: source.caseSections,
        github: source.github,
        liveDemo: source.liveDemo,
        seo: source.seo,
        technologies: {
          create: (source.technologies ?? []).map((t, index) => ({
            skillId: typeof t === 'string' ? t : t.skillId,
            sortOrder: index,
          })),
        },
      },
      include: includeProject,
    })

    await prisma.projectVersion.create({
      data: {
        projectId: project.id,
        version: 1,
        note: 'Duplicated from a published project',
        status: 'draft',
        payload: j(projectJson(project)),
        createdById: req.auth.adminId,
      },
    })

    ok(res, { data: projectJson(project) }, 201)
  }),
)

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const project = await loadProject(req.params.id)
    await prisma.project.delete({ where: { id: project.id } })
    ok(res, { message: `"${project.title}" deleted.` })
  }),
)

// ---- Version history -------------------------------------------------------

router.get(
  '/:id/versions',
  asyncHandler(async (req, res) => {
    const versions = await prisma.projectVersion.findMany({
      where: { projectId: req.params.id },
      orderBy: { version: 'desc' },
    })
    ok(res, {
      data: versions.map((v) => ({
        id: v.id,
        version: v.version,
        note: v.note,
        status: v.status,
        createdAt: v.createdAt,
      })),
    })
  }),
)

router.get(
  '/:id/versions/:versionId',
  asyncHandler(async (req, res) => {
    const version = await prisma.projectVersion.findFirst({
      where: { id: req.params.versionId, projectId: req.params.id },
    })
    if (!version) throw new ApiError(404, 'NOT_FOUND', 'Version not found.')
    ok(res, { data: { ...version, payload: jparse(version.payload, null) } })
  }),
)

router.post(
  '/:id/versions/:versionId/restore',
  asyncHandler(async (req, res) => {
    const version = await prisma.projectVersion.findFirst({
      where: { id: req.params.versionId, projectId: req.params.id },
    })
    if (!version) throw new ApiError(404, 'NOT_FOUND', 'Version not found.')

    const payload = jparse(version.payload, {}) ?? {}
    const restored = await prisma.project.update({
      where: { id: req.params.id },
      data: {
        slug: payload.slug,
        title: payload.title ?? 'Untitled',
        subtitle: payload.subtitle ?? null,
        category: payload.category ?? null,
        year: payload.year ?? null,
        accent: payload.accent ?? null,
        image: payload.image ?? null,
        summary: payload.summary ?? null,
        description: payload.description ?? null,
        problem: payload.problem ?? null,
        solution: payload.solution ?? null,
        features: j(payload.features ?? []),
        architecture: j(payload.architecture ?? null),
        database: j(payload.database ?? null),
        auth: j(payload.auth ?? []),
        challenges: j(payload.challenges ?? []),
        learnings: j(payload.learnings ?? []),
        outcome: j(payload.outcome ?? []),
        caseSections: j(payload.caseSections ?? []),
        github: payload.github ?? null,
        liveDemo: payload.liveDemo ?? null,
        seo: j(payload.seo ?? {}),
        technologies: {
          deleteMany: {},
          create: (payload.technologies ?? []).map((skillId, index) => ({ skillId, sortOrder: index })),
        },
      },
      include: includeProject,
    })

    const snapshot = projectJson(restored)
    const next = await prisma.projectVersion.findFirst({
      where: { projectId: restored.id },
      orderBy: { version: 'desc' },
    })
    await prisma.projectVersion.create({
      data: {
        projectId: restored.id,
        version: (next?.version ?? 0) + 1,
        note: `Restored from v${version.version}`,
        status: restored.status,
        payload: j(snapshot),
        createdById: req.auth.adminId,
      },
    })

    ok(res, { data: snapshot, message: `Restored v${version.version}.` })
  }),
)

export default router