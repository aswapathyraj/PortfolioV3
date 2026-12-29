import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api } from '../lib/api.js'
import { PageHeader, Card, Badge, StatusDot, EmptyState, Skeleton, Alert } from '../components/ui.jsx'
import { AdminButton, AdminLink } from '../components/Button.jsx'
import { Input, Select } from '../components/fields.jsx'
import { Icon } from '../../components/ui/Icon.jsx'
import { cn } from '../../utils/cn.js'

function ProjectRow({ project, onTogglePublish, onDelete }) {
  const [busy, setBusy] = useState(null)

  const run = async (action) => {
    setBusy(action)
    try {
      await onTogglePublish(project.id, action)
    } finally {
      setBusy(null)
    }
  }

  const remove = async () => {
    if (!window.confirm(`Delete "${project.title}"? This cannot be undone.`)) return
    setBusy('delete')
    try {
      await onDelete(project.id)
    } finally {
      setBusy(null)
    }
  }

  const featuredImage = project.featuredImage || project.image

  return (
    <div className="flex items-center gap-4 rounded-lg border border-line bg-sunken/40 p-3 hover:bg-sunken/70">
      <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-elevated">
        {featuredImage ? (
          <img src={featuredImage} alt="" className="h-full w-full object-cover" />
        ) : (
          <Icon name="boxes" className="size-5 text-muted" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="truncate-safe text-sm font-medium text-fg">{project.title}</p>
          {project.featured ? <Badge tone="accent">Featured</Badge> : null}
        </div>
        <p className="mono-label mt-0.5">{project.slug}</p>
      </div>
      <div className="hidden items-center gap-1.5 sm:flex">
        <span className="tnum text-[0.72rem] text-muted">{project.technologyCount ?? 0} tech</span>
        <span className="tnum text-[0.72rem] text-muted">v{project.versionCount ?? 0}</span>
      </div>
      <StatusDot status={project.status} />
      <div className="flex items-center gap-1">
        {project.status !== 'published' ? (
          <button
            onClick={() => run('publish')}
            disabled={busy !== null}
            title="Publish"
            className="rounded-md p-1.5 text-muted hover:bg-elevated hover:text-accent disabled:opacity-40"
          >
            <Icon name="rocket" className="size-4" />
          </button>
        ) : (
          <button
            onClick={() => run('unpublish')}
            disabled={busy !== null}
            title="Unpublish"
            className="rounded-md p-1.5 text-muted hover:bg-elevated hover:text-warn disabled:opacity-40"
          >
            <Icon name="eye" className="size-4" />
          </button>
        )}
        <Link to={`/admin/projects/${project.id}`} title="Edit" className="rounded-md p-1.5 text-muted hover:bg-elevated hover:text-fg">
          <Icon name="edit" className="size-4" />
        </Link>
        <button
          onClick={remove}
          disabled={busy !== null}
          title="Delete"
          className="rounded-md p-1.5 text-muted hover:bg-elevated hover:text-danger disabled:opacity-40"
        >
          <Icon name="trash" className="size-4" />
        </button>
      </div>
    </div>
  )
}

function ImportGithubModal({ open, onClose, onImported }) {
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [message, setMessage] = useState(null)
  const [generateDetails, setGenerateDetails] = useState(true)

  const reposQuery = useQuery({
    queryKey: ['github-repos'],
    queryFn: () => api.get('/admin/github/repos').then((j) => j),
    enabled: open,
    staleTime: 60_000,
  })

  const importMutation = useMutation({
    mutationFn: ({ repos, generate }) => api.post('/admin/projects/import-github', { repos, generate }),
    onSuccess: (json) => {
      setMessage({ tone: 'success', text: json?.message || 'Import complete.' })
      setSelected(new Set())
      onImported?.(json)
    },
    onError: (err) => {
      setMessage({ tone: 'danger', text: err?.message || 'Could not import repositories.' })
    },
  })

  const repos = reposQuery.data?.data ?? []
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return repos
    return repos.filter((r) =>
      [r.name, r.fullName, r.description, r.language, ...(r.topics || [])]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    )
  }, [repos, search])

  const importable = filtered.filter((r) => !r.imported)
  const allImportableSelected = importable.length > 0 && importable.every((r) => selected.has(r.htmlUrl))

  const toggle = (htmlUrl) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(htmlUrl)) next.delete(htmlUrl)
      else next.add(htmlUrl)
      return next
    })
  }

  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allImportableSelected) {
        for (const r of importable) next.delete(r.htmlUrl)
      } else {
        for (const r of importable) next.add(r.htmlUrl)
      }
      return next
    })
  }

  const submit = () => {
    const reposToImport = repos.filter((r) => selected.has(r.htmlUrl))
    if (reposToImport.length === 0) return
    setMessage(null)
    importMutation.mutate({ repos: reposToImport, generate: generateDetails })
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Import projects from GitHub">
      <button type="button" className="absolute inset-0 bg-black/50" aria-label="Close" onClick={onClose} />
      <div className="relative z-10 flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-lift">
        <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div>
            <p className="mono-label mb-1 text-accent">GitHub</p>
            <h2 className="text-lg font-semibold text-fg">Import repositories as projects</h2>
            <p className="mt-1 text-sm text-muted">
              Select repositories to create draft portfolio projects. You can edit details after import.
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-1.5 text-muted hover:bg-elevated hover:text-fg" aria-label="Close">
            <Icon name="close" className="size-5" />
          </button>
        </div>

        <div className="border-b border-line px-5 py-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="w-full max-w-sm">
              <Input
                placeholder="Search repositories..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="flex items-center gap-3">
              <button type="button" onClick={toggleAll} className="text-xs text-accent hover:underline" disabled={importable.length === 0}>
                {allImportableSelected ? 'Deselect all' : 'Select all importable'}
              </button>
              <span className="text-xs text-muted">{selected.size} selected</span>
            </div>
          </div>
          {message ? <Alert tone={message.tone} className="mt-3">{message.text}</Alert> : null}
          {reposQuery.isError ? (
            <Alert tone="danger" className="mt-3">{reposQuery.error?.message || 'Could not load GitHub repositories.'}</Alert>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {reposQuery.isLoading ? (
            <div className="space-y-2 p-2">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>
          ) : filtered.length ? (
            <div className="space-y-2">
              {filtered.map((repo) => {
                const checked = selected.has(repo.htmlUrl)
                return (
                  <label
                    key={repo.id || repo.htmlUrl}
                    className={cn(
                      'flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors',
                      repo.imported ? 'border-line bg-sunken/20 opacity-75' : checked ? 'border-accent-line bg-accent-soft/20' : 'border-line bg-sunken/40 hover:bg-sunken/70',
                    )}
                  >
                    <input
                      type="checkbox"
                      className="mt-1 size-4 rounded border-line bg-elevated accent-[var(--p-accent)]"
                      checked={checked}
                      disabled={repo.imported || importMutation.isPending}
                      onChange={() => toggle(repo.htmlUrl)}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-fg">{repo.name}</span>
                        {repo.private ? <Badge tone="warn">private</Badge> : null}
                        {repo.fork ? <Badge>fork</Badge> : null}
                        {repo.archived ? <Badge>archived</Badge> : null}
                        {repo.imported ? <Badge tone="success">already imported</Badge> : null}
                      </div>
                      <p className="mt-0.5 text-[0.78rem] text-muted line-clamp-2">
                        {repo.description || 'No description'}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.7rem] text-subtle">
                        {repo.language ? <span>{repo.language}</span> : null}
                        <span className="inline-flex items-center gap-1"><Icon name="star" className="size-3" />{repo.stars ?? 0}</span>
                        {repo.homepage ? <span className="truncate-safe max-w-[220px]">{repo.homepage}</span> : null}
                        {repo.updatedAt ? <span>Updated {new Date(repo.updatedAt).toLocaleDateString()}</span> : null}
                      </div>
                    </div>
                    <a
                      href={repo.htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="rounded-md p-1.5 text-muted hover:bg-elevated hover:text-fg"
                      title="Open on GitHub"
                    >
                      <Icon name="external" className="size-4" />
                    </a>
                  </label>
                )
              })}
            </div>
          ) : (
            <EmptyState
              icon="github"
              title={search ? 'No matching repositories' : 'No repositories found'}
              description={search ? 'Try a different search.' : 'Make sure GITHUB_USERNAME is configured on the server.'}
            />
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-line px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-2">
            <p className="text-xs text-muted">
              {repos.length ? `${repos.length} repositories loaded from GitHub.` : ' '}
            </p>
            <label className="flex items-center gap-2 text-xs text-muted">
              <input
                type="checkbox"
                className="size-4 rounded border-line bg-elevated accent-[var(--p-accent)]"
                checked={generateDetails}
                onChange={(e) => setGenerateDetails(e.target.checked)}
                disabled={importMutation.isPending}
              />
              Generate case-study details with AI (Groq) after import
            </label>
          </div>
          <div className="flex items-center gap-2">
            <AdminButton variant="secondary" onClick={onClose}>Cancel</AdminButton>
            <AdminButton
              onClick={submit}
              loading={importMutation.isPending}
              disabled={selected.size === 0}
              icon="download"
            >
              Import {selected.size ? `(${selected.size})` : ''}
            </AdminButton>
          </div>
        </div>
      </div>
    </div>
  )
}

export function ProjectsPage() {
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('all')
  const [debounced, setDebounced] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const [notice, setNotice] = useState(null)

  const { data, isLoading } = useQuery({
    queryKey: ['projects', debounced, status],
    queryFn: () => api.get(`/admin/projects?q=${encodeURIComponent(debounced)}&status=${status}`).then((j) => j),
  })

  // Debounce search input.
  const onSearch = (value) => {
    setQ(value)
    clearTimeout(onSearch._t)
    onSearch._t = setTimeout(() => setDebounced(value), 300)
  }

  const togglePublish = useMutation({
    mutationFn: ({ id, action }) => api.post(`/admin/projects/${id}/${action}`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['projects'] }),
  })

  const deleteProject = useMutation({
    mutationFn: (id) => api.delete(`/admin/projects/${id}`),
    onSuccess: (_json, id) => {
      qc.invalidateQueries({ queryKey: ['projects'] })
      setNotice({ tone: 'success', text: 'Project deleted.' })
    },
    onError: (err) => setNotice({ tone: 'danger', text: err?.message || 'Could not delete project.' }),
  })

  const projects = data?.data ?? []

  return (
    <div>
      <PageHeader
        eyebrow="Content"
        title="Projects"
        description="Manage your portfolio case studies. Drafts only appear once published."
        actions={
          <div className="flex items-center gap-2">
            <AdminButton variant="secondary" icon="github" onClick={() => { setNotice(null); setImportOpen(true) }}>
              Import from GitHub
            </AdminButton>
            <AdminLink to="/admin/projects/new" icon="plus">New project</AdminLink>
          </div>
        }
      />

      {notice ? <Alert tone={notice.tone} className="mb-4">{notice.text}</Alert> : null}

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="w-full max-w-xs">
          <Input
            placeholder="Search title or slug..."
            value={q}
            onChange={(e) => onSearch(e.target.value)}
          />
        </div>
        <div className="flex gap-2">
          <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-36">
            <option value="all">All statuses</option>
            <option value="published">Published</option>
            <option value="draft">Draft</option>
            <option value="archived">Archived</option>
          </Select>
        </div>
      </div>

      {isLoading ? (
        <Card className="p-0">
          <div className="space-y-2 p-3">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
        </Card>
      ) : projects.length ? (
        <div className="space-y-2">
          {projects.map((p) => (
            <ProjectRow
              key={p.id}
              project={p}
              onTogglePublish={(id, action) => togglePublish.mutateAsync({ id, action })}
              onDelete={(id) => deleteProject.mutateAsync(id)}
            />
          ))}
        </div>
      ) : (
        <EmptyState
          icon="boxes"
          title="No projects found"
          description={q || status !== 'all' ? 'Try adjusting your filters.' : 'Create your first project or import repositories from GitHub.'}
          action={
            <div className="flex items-center gap-2">
              <AdminButton variant="secondary" icon="github" onClick={() => { setNotice(null); setImportOpen(true) }}>Import from GitHub</AdminButton>
              <AdminLink to="/admin/projects/new" icon="plus">New project</AdminLink>
            </div>
          }
        />
      )}

      {data?.total > (data?.data?.length ?? 0) ? (
        <p className="mt-4 text-center text-xs text-muted">
          Showing {data.data.length} of {data.total} - refine your search for more.
        </p>
      ) : null}

      <ImportGithubModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(json) => {
          qc.invalidateQueries({ queryKey: ['projects'] })
          setNotice({ tone: 'success', text: json?.message || 'Projects imported.' })
        }}
      />
    </div>
  )
}
