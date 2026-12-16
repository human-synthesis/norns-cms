import { page } from '@human-synthesis/norns/server'
import { settings } from '$lib/norns/settings/server/public'
import { can } from '$lib/norns/auth/server/public'

// The other cards come from the menu (data.nav), filtered by capability.
export load := page.load
	handler: ({ container, user }) =>
		groups := if can(user, 'settings.manage') then settings(container).groups() else []
		{ groups: groups.map((g) => ({ id: g.id, label: g.label, href: `/admin/settings/${g.id}`, icon: g.icon, description: g.description ?? '' })) }
