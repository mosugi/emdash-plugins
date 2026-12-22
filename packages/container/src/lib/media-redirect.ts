/**
 * Workaround for EmDash 1.5: a section's `previewUrl` is built as
 * `/_emdash/media/<storage key>`, but media files are served at
 * `/_emdash/api/media/file/<storage key>`, so section previews in the
 * editor's picker 404. This route sends the former to the latter.
 *
 * Remove it (and its injectRoute in integration.ts) once EmDash serves or
 * builds the right URL; a build that fails on a route collision there is
 * the sign.
 */
import type { APIRoute } from "astro";

export const prerender = false;

export const GET: APIRoute = ({ params, redirect }) => {
	const key = params.key ?? "";
	if (!key || key.split("/").some((part) => part === ".." || part === ".")) {
		return new Response("Not found", { status: 404 });
	}
	return redirect(`/_emdash/api/media/file/${key}`, 302);
};
