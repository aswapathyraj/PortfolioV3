import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api.js'
import { PageHeader, Card, CardHeader, Badge, EmptyState, Skeleton, Alert } from '../components/ui.jsx'
import { AdminButton } from '../components/Button.jsx'
import { Field, Input } from '../components/fields.jsx'
import { Icon } from '../../components/ui/Icon.jsx'

function GithubStats({ d }) {
  const stats = [
    { label: 'Repos', value: d?.publicRepos },
    { label: 'Stars', value: d?.stars },
    { label: 'Forks', value: d?.forks },
    { label: 'Followers', value: d?.followers },
    { label: 'Commits (30d)', value: d?.commits },
    { label: 'Contributions', value: d?.contributions ?? '-' },
  ]
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {stats.map((s) => (
        <div key={s.label} className="rounded-lg border border-line bg-sunken/40 p-3">
          <p className="mono-label">{s.label}</p>
          <p className="tnum mt-1 text-xl font-semibold text-fg">{s.value ?? '-'}</p>
        </div>
      ))}
    </div>
  )
}

function GroqKeysCard() {
  const qc = useQueryClient()
  const [apiKey, setApiKey] = useState('openai/gpt-oss-20b')
  const [model, setModel] = useState('')
  const [msg, setMsg] = useState(null)

  const { data, isLoading } = useQuery({
    queryKey: ['integration-keys'],
    queryFn: () => api.get('/admin/integrations/keys').then((j) => j),
  })

  useEffect(() => {
    if (data?.data?.groqModel && !model) setModel(data.data.groqModel)
  }, [data, model])

  const save = useMutation({
    mutationFn: (payload) => api.put('/admin/integrations/keys', payload),
    onSuccess: (json) => {
      setMsg({ tone: 'success', text: json?.message || 'Saved.' })
      setApiKey('')
      qc.invalidateQueries({ queryKey: ['integration-keys'] })
    },
    onError: (err) => setMsg({ tone: 'danger', text: err?.message || 'Could not save key.' }),
  })

  const d = data?.data

  return (
    <Card className="mt-6">
      <CardHeader
        title="AI (Groq)"
        description="Used for generating project case-study details in the admin. The key is stored server-side; the UI only shows a masked value."
      />

      {isLoading ? <Skeleton className="h-28" /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={d?.groqApiKeyConfigured ? 'success' : 'warn'}>
              {d?.groqApiKeyConfigured ? 'configured' : 'not configured'}
            </Badge>
            {d?.groqApiKeyMasked ? <span className="text-xs text-muted">Current key: {d.groqApiKeyMasked}</span> : null}
          </div>

          {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Groq API key" description="Paste a new key to replace the saved one. Leave blank to keep the current key.">
              <Input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="gsk_..."
                autoComplete="off"
              />
            </Field>
            <Field label="Groq model" description="Pick a model available in your Groq account.">
              <select
                value={['openai/gpt-oss-20b','openai/gpt-oss-120b','qwen/qwen3-32b','llama-3.1-8b-instant'].includes(model) ? model : '__custom__'}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v !== '__custom__') setModel(v);
                  else setModel('');
                }}
                className="w-full rounded-lg border border-line bg-sunken/60 px-3 py-2 text-sm text-fg outline-none transition focus:border-accent"
              >
                <option value="openai/gpt-oss-20b">openai/gpt-oss-20b (recommended)</option>
                <option value="openai/gpt-oss-120b">openai/gpt-oss-120b</option>
                <option value="qwen/qwen3-32b">qwen/qwen3-32b</option>
                <option value="llama-3.1-8b-instant">llama-3.1-8b-instant</option>
                <option value="__custom__">Custom model ID...</option>
              </select>
              {!['openai/gpt-oss-20b','openai/gpt-oss-120b','qwen/qwen3-32b','llama-3.1-8b-instant'].includes(model) ? (
                <div className="mt-2">
                  <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="Enter exact Groq model ID" />
                </div>
              ) : null}
            </Field>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <AdminButton
              onClick={() => save.mutate({ ...(apiKey.trim() ? { groqApiKey: apiKey.trim() } : {}), groqModel: model.trim() || 'openai/gpt-oss-20b' })}
              loading={save.isPending}
              icon="save"
            >
              Save AI settings
            </AdminButton>
            {d?.groqApiKeyConfigured ? (
              <AdminButton
                variant="outline"
                onClick={() => {
                  if (window.confirm('Remove the saved Groq API key?')) save.mutate({ groqApiKey: '' })
                }}
                disabled={save.isPending}
              >
                Remove key
              </AdminButton>
            ) : null}
          </div>
        </div>
      )}
    </Card>
  )
}

export function IntegrationsPage() {
  const qc = useQueryClient()

  const { data, isLoading, isError } = useQuery({
    queryKey: ['github'],
    queryFn: () => api.get('/admin/github').then((j) => j),
  })

  const sync = useMutation({
    mutationFn: () => api.post('/admin/github/sync', {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['github'] }),
    onError: (err) => {
      // failed sync still refreshes cache status
      qc.invalidateQueries({ queryKey: ['github'] })
      void err
    },
  })

  if (isLoading) {
    return (
      <div>
        <PageHeader eyebrow="Analyze" title="Integrations" />
        <Skeleton className="h-64" />
      </div>
    )
  }

  const connected = data?.connected
  const d = data?.data

  return (
    <div>
      <PageHeader
        eyebrow="Analyze"
        title="Integrations"
        description="External services the site reads from."
      />

      {isError ? <Alert tone="danger" className="mb-4">Could not reach the integrations API.</Alert> : null}

      <Card>
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            {d?.avatar ? (
              <img src={d.avatar} alt="" className="size-12 rounded-full border border-line" />
            ) : (
              <div className="flex size-12 items-center justify-center rounded-full border border-line bg-elevated">
                <Icon name="github" className="size-6 text-muted" />
              </div>
            )}
            <div>
              <h3 className="flex items-center gap-2 text-base font-semibold text-fg">
                GitHub
                {connected ? <Badge tone="success">connected</Badge> : <Badge tone="warn">not connected</Badge>}
              </h3>
              <p className="text-sm text-muted">{d?.name ?? d?.username ?? '-'}</p>
              {data?.degraded ? (
                <p className="mt-1 text-xs text-warn">{data.message}</p>
              ) : null}
            </div>
          </div>
          {connected ? (
            <AdminButton variant="secondary" loading={sync.isPending} onClick={() => sync.mutate()} icon="retry">
              Sync
            </AdminButton>
          ) : null}
        </div>

        <div className="mt-6">
          {!connected ? (
            <EmptyState
              icon="unplug"
              title={d ? 'GitHub is temporarily unavailable' : 'GitHub not enabled'}
              description={
                data?.degraded
                  ? 'We are showing cached data while the API recovers.'
                  : 'Set GITHUB_USERNAME in the server environment to connect.'
              }
              action={data?.degraded ? <AdminButton variant="outline" icon="retry" onClick={() => sync.mutate()}>Retry sync</AdminButton> : null}
            />
          ) : (
            <GithubStats d={d} />
          )}
        </div>
      </Card>

      <GroqKeysCard />
    </div>
  )
}
