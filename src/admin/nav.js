/** Single source of truth for the admin navigation tree. */

export const NAV = [
  { section: 'Content', items: [
    { path: '/admin', label: 'Overview', icon: 'dashboard', end: true },
    { path: '/admin/projects', label: 'Projects', icon: 'boxes' },
    { path: '/admin/skills', label: 'Skills', icon: 'zap' },
    { path: '/admin/experience', label: 'Experience', icon: 'clipboard' },
    { path: '/admin/security', label: 'Security & Trust', icon: 'shieldCheck' },
    { path: '/admin/engineering', label: 'Engineering', icon: 'workflow' },
    { path: '/admin/api', label: 'API Docs', icon: 'terminal' },
  ] },
  { section: 'Engage', items: [
    { path: '/admin/messages', label: 'Messages', icon: 'message', adminOnly: true },
    { path: '/admin/contact', label: 'Contact Form', icon: 'send', adminOnly: true },
  ] },
  { section: 'Analyze', items: [
    { path: '/admin/analytics', label: 'Analytics', icon: 'chart', adminOnly: true },
    { path: '/admin/integrations', label: 'Integrations', icon: 'unplug', adminOnly: true },
  ] },
  { section: 'System', items: [
    { path: '/admin/seo', label: 'SEO', icon: 'search', adminOnly: true },
    { path: '/admin/appearance', label: 'Appearance', icon: 'palette', adminOnly: true },
    { path: '/admin/settings', label: 'Settings', icon: 'settings', adminOnly: true },
    { path: '/admin/users', label: 'Users & Access', icon: 'users', adminOnly: true },
    { path: '/admin/activity', label: 'Activity Log', icon: 'activity', adminOnly: true },
  ] },
]

const ADMIN_ONLY_PATHS = NAV.flatMap((section) => section.items)
  .filter((item) => item.adminOnly)
  .map((item) => item.path)

/** True when the current admin path requires an admin/owner role. */
export function isAdminOnlyPath(pathname) {
  return ADMIN_ONLY_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))
}

/** Navigation filtered for the signed-in role (UX only — the API enforces access). */
export function navFor(isAdmin) {
  return NAV.map((section) => ({
    ...section,
    items: section.items.filter((item) => !item.adminOnly || isAdmin),
  })).filter((section) => section.items.length > 0)
}

export const TITLES = {
  '/admin': 'Overview',
  '/admin/projects': 'Projects',
  '/admin/projects/new': 'New Project',
  '/admin/skills': 'Skills',
  '/admin/experience': 'Experience',
  '/admin/security': 'Security & Trust',
  '/admin/engineering': 'Engineering',
  '/admin/api': 'API Docs',
  '/admin/messages': 'Messages',
  '/admin/contact': 'Contact Form',
  '/admin/analytics': 'Analytics',
  '/admin/integrations': 'Integrations',
  '/admin/seo': 'SEO',
  '/admin/appearance': 'Appearance',
  '/admin/settings': 'Settings',
  '/admin/users': 'Users & Access',
  '/admin/activity': 'Activity Log',
}
