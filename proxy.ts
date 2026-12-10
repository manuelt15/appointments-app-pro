import NextAuth from 'next-auth'
import { authConfig } from './auth.config'
import { NextResponse } from 'next/server'
import { buildCsp, generateNonce } from '@/lib/security/csp'

const { auth } = NextAuth(authConfig)

// Pasa la petición con el nonce: Next lo lee del encabezado CSP de la petición
// para sus scripts, y `x-nonce` lo lleva al script del tema. La respuesta
// lleva el mismo CSP.
function nextWithCsp(req: Request) {
  const nonce = generateNonce()
  const csp = buildCsp(nonce, process.env.NODE_ENV !== 'production')
  const headers = new Headers(req.headers)
  headers.set('x-nonce', nonce)
  headers.set('Content-Security-Policy', csp)
  const res = NextResponse.next({ request: { headers } })
  res.headers.set('Content-Security-Policy', csp)
  return res
}

export default auth((req) => {
  const { pathname } = req.nextUrl
  const isAuthenticated = !!req.auth

  // All /api/ routes handle their own auth (session or API key)
  if (pathname.startsWith('/api/')) return NextResponse.next()  // JSON, sin scripts

  // /privacy is the legal notice linked from /register: it must be readable without an account.
  // The root shows the public landing when there is no session; the page itself
  // keeps sending signed-in users to /home or the business setup.
  const publicPaths = ['/login', '/register', '/privacy']
  const isPublic = pathname === '/' || publicPaths.some((p) => pathname.startsWith(p))

  if (!isAuthenticated && !isPublic) {
    return NextResponse.redirect(new URL('/login', req.url))
  }

  if (isAuthenticated && (pathname === '/login' || pathname === '/register')) {
    return NextResponse.redirect(new URL('/home', req.url))
  }

  return nextWithCsp(req)
})

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|shift-app/).*)'],
}
