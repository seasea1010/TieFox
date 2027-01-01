// TieFox site worker: serve static assets as-is; only when a path
// would 404 and it looks like a browser support link
// (tiefox.pages.dev/support/<topic>), land on the support top page
// instead of a bare 404. Everything else is untouched.
export default {
  async fetch(request, env) {
    const response = await env.ASSETS.fetch(request);
    if (response.status !== 404) {
      return response;
    }
    const url = new URL(request.url);
    if (url.pathname.startsWith("/support/") && url.pathname !== "/support/") {
      return Response.redirect(url.origin + "/support/", 302);
    }
    return response;
  },
};
