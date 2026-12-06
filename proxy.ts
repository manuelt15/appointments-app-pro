import NextAuth from 'next-auth'
import { authConfig } from './auth.config'
import { NextResponse } from 'next/server'

const { auth } = NextAuth(authConfig)

export default auth((req) => {
  const { pathname } = req.nextUrl
  const isAuthenticated = !!req.auth

  // All /api/ routes handle their own auth (session or API key)
  if (pathname.startsWith('/api/')) return NextResponse.next()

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

  return NextResponse.next()
})

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|shift-app/).*)'],
}
