/**
 * Private keys are kept in the browser, so nothing but the app's own code may run on its pages.
 * Posts can hold pictures and videos from anywhere, and zaps can involve any lightning service,
 * which is why those are open.
 */
export const contentSecurityPolicy = [
  "default-src 'self'",
  // WebAssembly checks signatures. Google Analytics only loads for people who haven't signed in with a key.
  "script-src 'self' 'wasm-unsafe-eval' https://www.googletagmanager.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: http: data: blob:",
  "media-src 'self' https: http: data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https: wss:",
  'frame-src https://www.youtube.com https://www.youtube-nocookie.com',
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');
