import { page } from '@human-synthesis/norns/server'
import { fail } from '@sveltejs/kit'
import { media } from '$lib/norns/media/server/public'
import { requireCap, can, audit } from '$lib/norns/auth/server/public'

PER_PAGE := 60

export load := page.load
	handler: async ({ container, url, user }) =>
		requireCap user, 'media.view'
		q := url.searchParams.get('q') ?? ''
		kind := url.searchParams.get('kind') ?? ''
		folder := url.searchParams.get('folder') ?? ''
		pageNo := Math.max 1, Number(url.searchParams.get('page')) || 1
		find := { q, kind, folder: folder || undefined }
		[items, total, folders] := await Promise.all [
			media(container).list { ...find, limit: PER_PAGE, offset: (pageNo - 1) * PER_PAGE }
			media(container).count find
			media(container).folders()
		]
		{ items, q, kind, folder, folders, canUpload: can(user, 'media.upload'), total, page: pageNo, pages: Math.max(1, Math.ceil(total / PER_PAGE)) }

export actions := page.actions
	upload:
		run: async ({ container, event, user }) =>
			requireCap user, 'media.upload'
			fd := await event.request.formData()
			files := fd.getAll('files').filter((f) => typeof f === 'object' && (f as File).size > 0) as File[]
			return fail(400, { error: 'Choose one or more files' }) unless files.length
			errors := [] as string[]
			n .= 0
			for file of files
				r := await media(container).upload file, { authorId: user.id, folder: String(fd.get('folder') ?? '') }
				if r.ok
					n++
					await audit(container).log user, 'media.upload', r.media.filename, { id: r.media.id }
				else
					errors.push r.error
			{ uploaded: n, errors }
