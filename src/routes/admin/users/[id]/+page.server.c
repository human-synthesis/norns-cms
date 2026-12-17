import { page } from '@human-synthesis/norns/server'
import { error, fail, redirect } from '@sveltejs/kit'
import { auth, requireCap, can, audit } from '$lib/norns/auth/server/public'
import { cms } from '$lib/norns/content/server/public'
import { twoFactor } from '$lib/norns/twofactor/server/public'

userOr404 := async (container: any, id: string) =>
	u := await auth(container).getUser Number(id)
	unless u && u.status !== 'deleted'
		throw error 404, 'User not found'
	u

// The roles this person may give, and the one the user has.
grantable := async (container: any, user: any, u: any) =>
	out := [] as any[]
	for role of await auth(container).roles(u.kind)
		out.push role if role.id === u.role || !(await auth(container).grantProblem(user, role.id))
	out

// An error for someone this person may not change (see AuthService.guard).
refused := async (container: any, user: any, u: any) =>
	if user.id === u.id then null else await auth(container).guard(user, u.id)

export load := page.load
	handler: async ({ container, params, url, user }) =>
		requireCap user, 'users.view'
		u := await userOr404 container, params.id
		staff := u.kind === 'staff' ? await auth(container).listUsers({ kind: 'staff', status: 'active', limit: 500 }) : []
		{
			u
			twoFactor: await twoFactor(container).status(u)
			roles: await grantable(container, user, u)
			sessions: await auth(container).sessions(u.id)
			// Only what the page shows: details are for those who may read the audit log.
			activity: (await audit(container).list({ actorId: u.id, limit: 15 })).map((a: any) => ({ id: a.id, action: a.action, target: a.target, created_at: a.created_at }))
			entries: u.kind === 'staff' ? await cms(container).count(null, { authorId: u.id }) : 0
			others: staff.filter((s) => s.id !== u.id).map((s) => ({ id: s.id, label: s.name || s.email }))
			canManage: can(user, 'users.manage')
			isSelf: user.id === u.id
			isOwner: user.role === 'owner'
			created: url.searchParams.has('created')
		}

fieldFail := (r: any, values: any) => fail(400, { errors: [{ path: [{ key: r.field ?? 'name' }], message: r.error }], values, error: r.field ? undefined : r.error })

export actions := page.actions
	save:
		run: async ({ container, event, user }) =>
			requireCap user, 'users.manage'
			values := Object.fromEntries(await event.request.formData()) as Record<string, string>
			u := await userOr404 container, event.params.id
			if u.id === user.id && String(values.email ?? u.email).trim().toLowerCase() !== u.email
				return fieldFail({ field: 'email', error: 'Change your own email on your profile page, with your password' }, values)
			r := await auth(container).updateUser u.id, values, user
			return fieldFail(r, values) unless r.ok
			{ saved: 'Saved.' }
	reset:
		run: async ({ container, event, user }) =>
			requireCap user, 'users.manage'
			u := await userOr404 container, event.params.id
			problem := await refused container, user, u
			return fail(400, { error: problem }) if problem
			await auth(container).requestReset u.email, 'admin'
			await audit(container).log user, 'user.reset_sent', u.email, {}
			{ saved: `A password reset link was sent to ${u.email}.` }
	resend:
		run: async ({ container, event, user }) =>
			requireCap user, 'users.manage'
			u := await userOr404 container, event.params.id
			return fail(400, { error: 'This user already accepted.' }) unless u.status === 'invited'
			// Re-inviting replaces the old token.
			gone := await auth(container).deleteUser u.id, user
			return fail(400, { error: gone.error }) unless gone.ok
			r := await auth(container).invite { email: u.email, name: u.name, role: u.role }, user
			return fail(400, { error: r.error }) unless r.ok
			throw redirect 303, `/admin/users/${r.id}?created=1`
	revoke:
		run: async ({ container, event, user }) =>
			requireCap user, 'users.manage'
			u := await userOr404 container, event.params.id
			problem := await refused container, user, u
			return fail(400, { error: problem }) if problem
			sid := String((await event.request.formData()).get('session') ?? '')
			if sid
				await auth(container).revokeSession u.id, sid
			else
				await auth(container).revokeAll u.id, (u.id === user.id ? user.sessionId : null)
			await audit(container).log user, 'user.sessions_revoked', u.email, { all: !sid }
			{ saved: 'Signed out.' }
	reset2fa:
		run: async ({ container, event, user }) =>
			requireCap user, 'users.manage'
			r := await twoFactor(container).reset Number(event.params.id), user
			return fail(400, { error: r.error }) unless r.ok
			{ saved: 'Two-factor sign-in was removed; they set it up again from their profile or account page.' }
	remove:
		run: async ({ container, event, user }) =>
			requireCap user, 'users.manage'
			u := await userOr404 container, event.params.id
			to := Number((await event.request.formData()).get('reassign')) || null
			r := await auth(container).deleteUser u.id, user
			return fail(400, { error: r.error }) unless r.ok
			await cms(container).reassignAuthor u.id, to
			throw redirect 303, `/admin/users?kind=${u.kind}`
