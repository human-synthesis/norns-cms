// Which part of the site a request is for, for guards and headers.
//
// SvelteKit decodes the path before it picks a route, but event.url.pathname
// stays as the browser sent it: "/%61dmin/users" runs the /admin/users route
// while its pathname does not start with "/admin". So anything that protects
// a path must ask here and never compare event.url.pathname itself.

/** The path of the route that runs, without its (groups); the decoded path when there is none. */
export function routePath(event) {
	const id = event.route?.id;
	if (id) return id.replace(/\/\([^/]+\)/g, '') || '/';
	return decodedPath(event);
}

function decodedPath(event) {
	const path = event.url.pathname;
	try {
		return decodeURI(path);
	} catch {
		return path;
	}
}

/** True when the request's route or its decoded path is `base` or below it. */
export function isUnder(event, base) {
	return [routePath(event), decodedPath(event)].some((p) => p === base || p.startsWith(base + '/'));
}
