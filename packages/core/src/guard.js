// Anti-framing guard.
//
// A login form must only run when it is the top-level document the user is
// looking at. Inside a frame, the embedding page controls what the user sees
// (it can make the frame transparent, overlay decoys, crop it…) and can trick
// them into typing credentials or clicking Allow on an OAuth consent screen
// (clickjacking / UI redressing). So the flow refuses to talk to the server at
// all when framed, and the renderer offers to open the page top-level instead.
//
// This is defence in depth: sites should also send
// `Content-Security-Policy: frame-ancestors 'none'` (or X-Frame-Options: DENY),
// which stops the frame from loading in the first place.

export class FramedError extends Error {
  constructor() {
    super('klb-login: refusing to run inside a frame');
    this.name = 'FramedError';
    this.code = 'framed';
  }
}

// True when running in a browser context that is not the top-level window.
// `window` and `window.top` are [LegacyUnforgeable], so script on the page
// cannot spoof them; comparing them is allowed even across origins. Any
// exception is treated as framed (fail closed). Outside a browser (SSR, Node
// headless use) there is nothing to frame.
export function isFramed() {
  const win = typeof window !== 'undefined' ? window : undefined;
  if (!win) return false;
  try {
    return win.top !== win || win.parent !== win || win.frameElement != null;
  } catch {
    return true;
  }
}
