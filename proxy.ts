import { NextResponse, type NextRequest } from "next/server";
import { pageGate } from "./lib/edition/request";

export async function proxy(request: NextRequest) {
  const instead = await pageGate(request.headers, request.nextUrl.pathname);
  if (instead) return instead;
  const nonce = btoa(crypto.randomUUID());
  const policy = [
    "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'",
    "form-action 'self'", "img-src 'self' data: blob:", "font-src 'self'", "style-src 'self' 'unsafe-inline'",
    "script-src 'nonce-" + nonce + "' 'strict-dynamic'" + (process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""),
    "connect-src 'self'" + (process.env.NODE_ENV === "development" ? " ws:" : ""),
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = { matcher: ["/((?!api/|_next/static/|_next/image/|favicon.ico).*)"] };
