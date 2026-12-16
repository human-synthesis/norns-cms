import { page } from '@human-synthesis/norns/server'
import { fail } from '@sveltejs/kit'
import * as v from 'valibot'
import { comments } from '$lib/norns/comments/server/public'

TABS := { pending: 'Waiting', approved: 'Approved', spam: 'Spam', trash: 'Trash' }
can := 'comments.moderate'

query := v.object {
	status: v.fallback v.picklist(Object.keys(TABS)), 'pending'
	q: v.optional v.string(), ''
	page: v.fallback v.pipe(v.string(), v.toNumber(), v.integer(), v.minValue(1)), 1
}
id := v.pipe v.string(), v.toNumber(), v.integer()
byId := v.object { id }
withText := v.object { id, body: v.pipe(v.string(), v.trim(), v.minLength(1, 'The text cannot be empty.')) }

export load := page.load {
	can, query
	handler: async ({ container, query: { status, q, page: pageNo } }) =>
		r := await comments(container).list { status, q, page: pageNo, perPage: 30 }
		{ enabled, types } := await comments(container).config()
		{
			...r, status, q, enabled, types
			pages: Math.max 1, Math.ceil(r.total / r.perPage)
			tabs: Object.entries(TABS).map ([id, label]) => ({ id, label, count: r.counts[id] ?? 0 })
		}
}

logged := (action: string, detail: any = {}) => ({ input }: any) => ({ action, target: `comment#${input.id}`, detail })

moderate := (status: string, saved: string) => ({
	input: byId
	audit: logged 'comments.moderate', { status }
	run: async ({ container, input, user }: any) =>
		if await comments(container).setStatus(input.id, status, user) then { saved } else fail(404, { error: 'Comment not found' })
})

export actions := page.actions {
	approve: moderate 'approved', 'Comment approved.'
	unapprove: moderate 'pending', 'Comment moved back to Waiting.'
	spam: moderate 'spam', 'Marked as spam.'
	trash: moderate 'trash', 'Moved to Trash.'
	restore: moderate 'pending', 'Restored to Waiting.'
	remove:
		input: byId
		audit: logged 'comments.delete'
		run: async ({ container, input }) =>
			await comments(container).remove input.id
			{ saved: 'Comment deleted.' }
	edit:
		input: withText
		audit: logged 'comments.moderate', { edited: true }
		run: async ({ container, input }) =>
			if await comments(container).edit(input.id, input.body) then { saved: 'Comment updated.' } else fail(404, { error: 'Comment not found' })
	reply:
		input: withText
		audit: logged 'comments.reply'
		run: async ({ container, input, user }) =>
			r := await comments(container).reply input.id, input.body, user
			if r.ok then { saved: 'Your answer is published.' } else fail(r.status ?? 400, { error: r.error })
}, { can }
