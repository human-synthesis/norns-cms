import { page } from '@human-synthesis/norns/server'
import { seo } from '$lib/norns/seo/server/public'

export load := page.load
	can: 'seo.manage'
	handler: async ({ container }) => { report: await seo(container).report() }
