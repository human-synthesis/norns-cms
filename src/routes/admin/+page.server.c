import { page } from '@human-synthesis/norns/server'
import { redirect } from '@sveltejs/kit'
import { auth, COOKIE, can } from '$lib/norns/auth/server/public'
import { cms } from '$lib/norns/content/server/public'
import { comments } from '$lib/norns/comments/server/public'
import { forms } from '$lib/norns/forms/server/public'
import { jobs } from '$lib/norns/jobs/server/public'
import { mail } from '$lib/norns/mail/server/public'
import { settings } from '$lib/norns/settings/server/public'

export load := page.load
	handler: async ({ container, user }) =>
		may := (cap: string) => can(user, cap)
		only := (cap: string, ask: () => Promise<any>, otherwise: any = 0) => if may(cap) then ask() else otherwise
		reviews := may 'content.publish'
		[counts, review, scheduled, recent, waiting, submissions, failed, site] := await Promise.all [
			only 'content.view', (=> cms(container).counts()), []
			if reviews then cms(container).list(null, { status: 'in_review', limit: 10, brief: true }) else []
			only 'content.view', (=> cms(container).list(null, { status: 'scheduled', limit: 5, order: 'published', brief: true })), []
			if may('content.edit_any') then cms(container).recent(8) else cms(container).list(null, { authorId: user.id, limit: 8, brief: true })
			only 'comments.moderate', => comments(container).pending()
			only 'forms.view', => forms(container).count({ status: 'new' })
			only 'settings.manage', => jobs(container).failed()
			only 'settings.manage', (=> settings(container).get('site')), null
		]
		n := (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
		inReview := counts.reduce ((sum, c) => sum + c.review), 0
		todo := [
			{ count: failed, label: `${n failed, 'task', 'tasks'} failed and will not be tried again`, href: '/admin/jobs', icon: 'lucide:circle-alert' }
			{ count: (reviews ? inReview : 0), label: `${n inReview, 'entry', 'entries'} waiting for review`, href: '#review', icon: 'lucide:eye' }
			{ count: waiting, label: `${n waiting, 'comment', 'comments'} to approve`, href: '/admin/comments', icon: 'lucide:message-square' }
			{ count: submissions, label: `${n submissions, 'new form submission', 'new form submissions'}`, href: '/admin/forms/submissions', icon: 'lucide:inbox' }
		].filter (t) => t.count > 0
		// Steps of a new site, until each is done.
		setup := if site then [
			{ done: site.title !== 'Norns CMS', label: 'Name your site', href: '/admin/settings/site', icon: 'lucide:globe' }
			{ done: counts.some((c) => c.published > 0), label: 'Publish your first page or article', href: '/admin/content/article/new', icon: 'lucide:file-text' }
			{ done: mail(container).provider() !== 'missing', label: 'Connect email, so invitations and messages can be sent', href: '/admin/mail', icon: 'lucide:mail' }
		].filter((s) => !s.done) else []
		{
			counts: counts.map (c) => ({ id: c.ct.id, label: c.ct.label, labelPlural: c.ct.labelPlural, icon: c.ct.icon, total: c.total, published: c.published })
			canCreate: may('content.create')
			ownOnly: !may('content.edit_any')
			todo, setup, review, scheduled, recent
		}

export actions := page.actions
	logout:
		run: async ({ container, event }) =>
			sid := event.cookies.get COOKIE
			if sid
				await auth(container).logout sid
			event.cookies.delete COOKIE, { path: '/' }
			throw redirect 303, '/login'
