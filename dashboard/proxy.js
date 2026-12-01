import { NextResponse } from 'next/server';
import { SESSION_COOKIE, sessionSecret, verifySessionToken } from './lib/token';

// Optimistic check: unauthenticated visitors are sent to /login before any
// page renders. Pages and server actions still verify the session themselves.
export async function proxy(request) {
  const session = await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value, sessionSecret());
  const { pathname, search } = request.nextUrl;

  if (pathname === '/login') {
    return session ? NextResponse.redirect(new URL('/', request.url)) : NextResponse.next();
  }
  if (!session) {
    const login = new URL('/login', request.url);
    if (pathname !== '/') login.searchParams.set('next', `${pathname}${search}`);
    return NextResponse.redirect(login);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|robots.txt).*)'],
};
