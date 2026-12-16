// Uploads one file to the media library with progress, from the browser.
// Large photos are made smaller first: a phone photo of 4000 × 3000 becomes
// 2560 pixels wide. That also drops its metadata, such as the place where it
// was taken.

const LARGEST = 2560;
const SHRINKABLE = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * @param {File} file
 * @returns {Promise<File>} the same file when it is small enough or cannot be read
 */
export async function shrink(file) {
	if (!SHRINKABLE.has(file.type)) return file;
	try {
		const image = await createImageBitmap(file);
		const scale = LARGEST / Math.max(image.width, image.height);
		if (scale >= 1) return file;
		const canvas = document.createElement('canvas');
		canvas.width = Math.round(image.width * scale);
		canvas.height = Math.round(image.height * scale);
		canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
		image.close();
		// PNG and WebP can be transparent; JPEG cannot.
		const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
		const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.85));
		return blob && blob.size < file.size ? new File([blob], type === file.type ? file.name : file.name.replace(/\.\w+$/, '.webp'), { type: blob.type }) : file;
	} catch {
		return file;
	}
}

/**
 * @param {File} file
 * @param {{ folder?: string, original?: boolean, onprogress?: (part: number) => void }} [options]
 * @returns {Promise<{ ok: true, media: any } | { ok: false, error: string }>}
 */
export async function uploadMedia(file, options = {}) {
	const body = new FormData();
	body.append('file', options.original ? file : await shrink(file));
	body.append('folder', options.folder ?? '');
	// fetch cannot report how much was sent.
	return new Promise((resolve) => {
		const request = new XMLHttpRequest();
		request.open('POST', '/admin/api/media');
		request.setRequestHeader('accept', 'application/json');
		request.responseType = 'json';
		request.upload.onprogress = (e) => e.lengthComputable && options.onprogress?.(e.loaded / e.total);
		request.onload = () => {
			if (request.status < 300) resolve({ ok: true, media: request.response });
			else resolve({ ok: false, error: request.response?.message ?? `${file.name}: the upload failed` });
		};
		request.onerror = () => resolve({ ok: false, error: `${file.name}: no connection` });
		request.send(body);
	});
}
