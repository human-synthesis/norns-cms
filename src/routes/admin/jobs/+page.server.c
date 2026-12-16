import { page } from '@human-synthesis/norns/server'
import { fail } from '@sveltejs/kit'
import { jobs } from '$lib/norns/jobs/server/public'
import { audit } from '$lib/norns/auth/server/public'

can := 'settings.manage'
idOf := async (event: any) => Number (await event.request.formData()).get('id')

export load := page.load {
	can
	handler: async ({ container }) => ({ jobs: await jobs(container).list() })
}

export actions := page.actions {
	retry:
		run: async ({ container, event, user }) =>
			id := await idOf event
			r := await jobs(container).retry id
			return fail(404, { error: 'This task is gone or already running.' }) unless r
			await audit(container).log user, 'jobs.retry', `job#${id}`, { ok: r.ok }
			return fail(400, { error: `It failed again: ${r.error}` }) unless r.ok
			{ saved: 'Done.' }
	discard:
		run: async ({ container, event, user }) =>
			id := await idOf event
			return fail(404, { error: 'This task is already gone.' }) unless await jobs(container).discard(id)
			await audit(container).log user, 'jobs.discard', `job#${id}`, {}
			{ saved: 'Removed.' }
}, { can }
