import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import { getProjects, resolveSkillNames } from '../lib/publicData.js'
import { usePublicData } from '../lib/usePublicData.js'
import { Seo } from '../components/ui/Seo.jsx'
import { Container } from '../components/ui/Section.jsx'
import { ProjectCard } from '../components/Projects/ProjectCard.jsx'
import { Icon } from '../components/ui/Icon.jsx'
import { staggerContainer } from '../animations/variants.js'

/**
 * All projects — searchable index of documented projects.
 */
export function AllProjectsPage() {
  usePublicData()
  const all = getProjects().filter((project) => project.status !== 'placeholder')
  const [query, setQuery] = useState('')
  const [tech, setTech] = useState('all')

  const techOptions = useMemo(() => {
    const names = new Set()
    for (const project of all) {
      for (const name of resolveSkillNames(project.technologies || [])) names.add(name)
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b))
  }, [all])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return all.filter((project) => {
      const stack = resolveSkillNames(project.technologies || [])
      const haystack = [project.title, project.subtitle, project.summary, project.category, ...stack].filter(Boolean).join(' ').toLowerCase()
      const matchesQuery = !q || haystack.includes(q)
      const matchesTech = tech === 'all' || stack.includes(tech)
      return matchesQuery && matchesTech
    })
  }, [all, query, tech])

  return (
    <>
      <Seo
        title="All projects"
        path="/projects"
        description="All documented projects by Aswapathy Raj — case studies with architecture, decisions, and source links."
      />

      <Container className="py-16 sm:py-24">
        <div className="mb-10 max-w-3xl sm:mb-12">
          <div className="mb-4 flex items-center gap-3">
            <span className="mono-label tnum text-accent">INDEX</span>
            <span className="h-px w-6 bg-line-strong" aria-hidden="true" />
            <span className="mono-label">All projects</span>
          </div>
          <h1 className="text-balance text-4xl leading-[1.08] sm:text-5xl lg:text-[3rem]">
            All projects.
          </h1>
          <p className="mt-5 max-w-2xl text-pretty text-base leading-relaxed text-muted sm:text-[1.0625rem]">
            {all.length} documented project{all.length === 1 ? '' : 's'}. Each one has a case study with the problem, implementation details, and source/demo links where available.
          </p>
        </div>

        <div className="mb-8 grid gap-3 rounded-panel border border-line bg-surface p-4 sm:grid-cols-[1fr_220px_auto] sm:items-end">
          <label className="block">
            <span className="mono-label mb-2 block">Search</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name, stack, or summary..."
              className="w-full rounded-lg border border-line bg-sunken px-3 py-2.5 text-sm text-fg outline-none transition-colors placeholder:text-subtle focus:border-accent-line"
            />
          </label>
          <label className="block">
            <span className="mono-label mb-2 block">Technology</span>
            <select
              value={tech}
              onChange={(e) => setTech(e.target.value)}
              className="w-full rounded-lg border border-line bg-sunken px-3 py-2.5 text-sm text-fg outline-none transition-colors focus:border-accent-line"
            >
              <option value="all">All technologies</option>
              {techOptions.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </label>
          <div className="mono-label pb-2 text-muted sm:text-right">
            {filtered.length} / {all.length} shown
          </div>
        </div>

        {filtered.length ? (
          <motion.div
            variants={staggerContainer(0.08)}
            initial="hidden"
            animate="visible"
            className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
          >
            {filtered.map((project) => (
              <ProjectCard key={project.slug} project={project} />
            ))}
          </motion.div>
        ) : (
          <div className="rounded-panel border border-dashed border-line bg-sunken p-8 text-center">
            <p className="font-display text-lg text-fg">No matching projects</p>
            <p className="mt-2 text-sm text-muted">Try a different search or technology filter.</p>
          </div>
        )}

        <p className="mt-14 border-t border-line pt-6 text-[0.8125rem] text-subtle">
          Want the details behind a build?
          <Link to="/#contact" className="ml-1.5 text-accent transition-colors duration-200 hover:text-accent-hover">
            Get in touch →
          </Link>
        </p>
      </Container>
    </>
  )
}

export default AllProjectsPage
