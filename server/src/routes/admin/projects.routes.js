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
          const readme = await fetchGithubReadme(htmlUrl)
          const generated = await generateProjectDetailsWithGroq({ project: projectJson(project), readme })
          const data = {}
          for (const key of ['subtitle', 'category', 'summary', 'description', 'problem', 'solution', 'features', 'auth', 'challenges', 'learnings', 'outcome']) {
            const value = generated[key]
            if (!value || (Array.isArray(value) && value.length === 0)) continue
            data[key] = key === 'features' || key === 'auth' || key === 'challenges' || key === 'learnings' || key === 'outcome'
              ? j(value)
              : value
          }
          if (Object.keys(data).length > 0) {
            finalProject = await prisma.project.update({
              where: { id: project.id },
              data,
              include: includeProject,
            })
            await prisma.projectVersion.create({
              data: {
                projectId: finalProject.id,
                version: 2,
                note: `AI-generated details (Groq)`,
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

function cleanText(value, max = 2000) {
  return String(value ?? '').trim().slice(0, max)
}

function cleanList(items, maxItems = 8, maxLen = 400) {
  if (!Array.isArray(items)) return []
  return items.map((v) => cleanText(v, maxLen)).filter(Boolean).slice(0, maxItems)
}

function cleanPairs(items, maxItems = 8) {
  if (!Array.isArray(items)) return []
  return items
    .map((v) => ({
      title: cleanText(v?.title ?? v?.name ?? '', 160),
      detail: cleanText(v?.detail ?? v?.description ?? v?.resolution ?? '', 1200),
    }))
    .filter((v) => v.title || v.detail)
    .slice(0, maxItems)
}

function normalizeGeneratedProjectDetails(input) {
  const obj = input && typeof input === 'object' ? input : {}
  return {
    summary: cleanText(obj.summary, 500),
    description: cleanText(obj.description, 4000),
    problem: cleanText(obj.problem, 3000),
    solution: cleanText(obj.solution, 3000),
    features: cleanPairs(obj.features, 8),
    auth: cleanPairs(obj.auth, 6),
    challenges: cleanPairs(obj.challenges, 6),
    learnings: cleanList(obj.learnings, 8, 500),
    outcome: cleanList(obj.outcome, 8, 500),
    category: cleanText(obj.category, 80),
    subtitle: cleanText(obj.subtitle, 200),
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
  const model = String(stored.groqModel || config.groqModel || 'llama-3.1-8b-instant').trim() || 'llama-3.1-8b-instant'
  return { apiKey, model }
}

async function generateProjectDetailsWithGroq({ project, readme }) {
  const { apiKey, model } = await resolveGroqConfig()
  if (!apiKey) {
    throw new ApiError(422, 'AI_NOT_CONFIGURED', 'Add a Groq API key in Admin > Integrations (or set GROQ_API_KEY on the server).')
  }

  const prompt = {
    title: project.title,
    slug: project.slug,
    subtitle: project.subtitle,
    category: project.category,
    summary: project.summary,
    description: project.description,
    github: project.github,
    liveDemo: project.liveDemo,
    technologies: (project.technologies || []).map((t) => (typeof t === 'string' ? t : t?.name || t?.skillId)).filter(Boolean),
    readme: readme || '',
  }

  const system = [
    'You write factual, portfolio-ready project case-study content for a developer portfolio.',
    'Return ONLY valid JSON. No markdown, no explanation.',
    'Do not invent metrics, users, revenue, clients, testimonials, or production claims.',
    'Use the repository metadata/README when available; otherwise write careful, plausible engineering descriptions and mark uncertainty by being specific and modest.',
    'Match this JSON shape exactly:',
    '{"subtitle":"","category":"","summary":"","description":"","problem":"","solution":"","features":[{"title":"","detail":""}],"auth":[{"title":"","detail":""}],"challenges":[{"title":"","detail":""}],"learnings":[""],"outcome":[""]}',
    'Keep summary to 1-2 sentences. Features/challenges/learnings/outcome should be concise and concrete.',
  ].join(' ')

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.4,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: `Generate project details for this project:\n${JSON.stringify(prompt)}` },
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
    // try to salvage JSON object from text
    const m = String(content || '').match(/\{[\s\S]*\}/)
    parsed = m ? JSON.parse(m[0]) : null
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new ApiError(502, 'AI_GENERATION_FAILED', 'AI returned an invalid response. Try again.')
  }
  return normalizeGeneratedProjectDetails(parsed)
}

router.post(
  '/:id/generate-details',
  asyncHandler(async (req, res) => {
    const project = await loadProject(req.params.id)
    const projectData = projectJson(project)
    const readme = await fetchGithubReadme(projectData.github)
    const generated = await generateProjectDetailsWithGroq({ project: projectData, readme })

    // Fill only missing/empty fields by default unless overwrite=true.
    const overwrite = req.body?.overwrite === true
    const pick = (key, value) => {
      if (!value || (Array.isArray(value) && value.length === 0)) return undefined
      const current = projectData[key]
      const empty =
        current == null ||
        (typeof current === 'string' && !current.trim()) ||
        (Array.isArray(current) && current.length === 0)
      if (overwrite || empty) return value
      return undefined
    }

    const updates = {}
    for (const key of ['subtitle', 'category', 'summary', 'description', 'problem', 'solution', 'features', 'auth', 'challenges', 'learnings', 'outcome']) {
      const value = pick(key, generated[key])
      if (value !== undefined) updates[key] = value
    }

    // Keep existing SEO; generate only when absent.
    const seo = { ...(projectData.seo || {}) }
    let seoChanged = false
    if ((overwrite || !seo.seoTitle) && projectData.title) { seo.seoTitle = `${projectData.title} — Case Study`; seoChanged = true }
    if ((overwrite || !seo.metaDescription) && (updates.summary || projectData.summary || generated.summary)) {
      seo.metaDescription = cleanText(updates.summary || projectData.summary || generated.summary, 160)
      seoChanged = true
    }
    if (seoChanged) updates.seo = seo

    ok(res, {
      data: { generated, updates, overwrite, readmeUsed: Boolean(readme) },
      message: readme ? 'Generated project details from repository metadata and README.' : 'Generated project details from repository metadata.',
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