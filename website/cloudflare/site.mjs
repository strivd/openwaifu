// Keep both domain names visible while fetching the same GitHub Pages build.
// Filter headers so cookies, credentials and visitor query strings stay off the upstream request.
const base = 'https://strivd.github.io/openwaifu/'
const asset = /^\/(?:assets|fonts)\/(?:[\w-]+\/)*[\w.-]+\.(?:js|css|svg|webp|avif|mp4|woff2|txt)$/

export default {
  async fetch(request) {
    const url = new URL(request.url)
    if (!['openwaifu.app', 'openhusbando.app'].includes(url.hostname))
      return new Response('Unknown domain', { status: 404 })
    if (!['GET', 'HEAD'].includes(request.method))
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } })
    if (url.protocol === 'http:') {
      url.protocol = 'https:'
      return Response.redirect(url.href, 308)
    }
    const page = url.pathname === '/' || url.pathname === '/index.html'
    if (!page && !asset.test(url.pathname))
      return new Response('Not found', { status: 404 })
    const headers = new Headers()
    for (const name of ['Range', 'If-Range', 'If-Modified-Since', 'If-None-Match']) {
      if (request.headers.has(name)) headers.set(name, request.headers.get(name))
    }
    const upstream = await fetch(page ? base : base + url.pathname.slice(1), {
      headers, method: request.method, redirect: 'manual',
    })
    if (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304)
      return new Response('Origin unavailable', { status: 502 })
    const response = new Response(upstream.body, upstream)
    response.headers.delete('Set-Cookie')
    response.headers.set('X-Content-Type-Options', 'nosniff')
    response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
    if (page) response.headers.set('Cache-Control', 'no-cache')
    return response
  },
}
