// Headless FlowController tests — no DOM required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFlow, FramedError } from '../src/index.js';

const ok = (data) => Promise.resolve({ result: 'success', data });

// A scripted User:flow: identifier -> password -> complete, plus oauth + a
// reset_password branch reachable via switchAction.
function scriptedRest() {
  let step = 0;
  return (name, verb, params) => {
    assert.equal(name, 'User:flow');
    if (params.oauth2) return ok({ url: 'https://provider.example/auth?x=1' });
    if (params.action === 'reset_password') {
      return ok({ initial: true, session: 'r1', message: 'Reset', req: ['email'],
        fields: [{ cat: 'input', name: 'email', type: 'email', label: 'Email' }] });
    }
    if (params.action) { // fresh login start
      step = 1;
      return ok({ initial: true, session: 's1', message: 'Login', req: ['email'],
        fields: [{ cat: 'input', name: 'email', type: 'email', label: 'Email' }] });
    }
    if (step === 1) {
      step = 2;
      return ok({ session: 's2', req: ['password'],
        fields: [{ cat: 'input', name: 'password', type: 'password', label: 'Password' }] });
    }
    return ok({ complete: true, user: { Email: 'a@b.c' }, Redirect: '/dash', Token: 'tok' });
  };
}

test('walks login -> password -> complete and advances the session', async () => {
  const states = [];
  let completed = null;
  const f = createFlow({
    rest: scriptedRest(),
    onStateChange: (s) => states.push(s.status),
    onComplete: (r) => { completed = r; },
  });

  await f.start('login');
  assert.equal(f.getState().status, 'ready');
  assert.equal(f.getState().session, 's1');

  f.setValue('email', 'a@b.c');
  await f.submit();
  assert.equal(f.getState().session, 's2');

  f.setValue('password', 'pw');
  await f.submit();

  assert.equal(f.getState().status, 'complete');
  assert.deepEqual(completed, { user: { Email: 'a@b.c' }, token: 'tok', redirect: '/dash', data: completed.data });
  assert.deepEqual(states, ['loading', 'ready', 'submitting', 'ready', 'submitting', 'complete']);
});

test('email is preserved across steps, other values are dropped', async () => {
  const f = createFlow({ rest: scriptedRest() });
  await f.start('login');
  f.setValue('email', 'keep@me.com');
  f.setValue('junk', 'x');
  await f.submit();
  assert.equal(f.getState().values.email, 'keep@me.com');
  assert.equal(f.getState().values.junk, undefined);
});

test('oauth response triggers a redirect via onRedirect', async () => {
  let redirected = null;
  const f = createFlow({ rest: scriptedRest(), onRedirect: (url) => { redirected = url; } });
  await f.start('login');
  await f.oauth('google');
  assert.equal(redirected, 'https://provider.example/auth?x=1');
  assert.equal(f.getState().status, 'redirecting');
});

test('switchAction restarts the flow under a new action', async () => {
  const f = createFlow({ rest: scriptedRest() });
  await f.start('login');
  await f.switchAction('reset_password');
  assert.equal(f.getState().action, 'reset_password');
  assert.equal(f.getState().session, 'r1');
});

test('a rejected call surfaces an error state without throwing', async () => {
  const f = createFlow({
    rest: () => Promise.reject({ result: 'error', token: 'error_invalid_value', error: 'nope' }),
    onError: () => {},
  });
  await f.start('login');
  assert.equal(f.getState().status, 'error');
  assert.match(f.getState().error, /invalid|nope/i);
});

test('a result:"redirect" response is followed, not shown as an error', async () => {
  const redirectResponse = {
    result: 'redirect', exception: 'Exception\\Redirect', error: 'Invalid page, currently being redirected',
    code: 200, token: 'unknown_error', redirect_url: '/oauth2_return', redirect_code: 302,
  };
  for (const rest of [() => Promise.reject(redirectResponse), () => Promise.resolve(redirectResponse)]) {
    let redirected = null;
    let errored = false;
    const f = createFlow({ rest, onRedirect: (url) => { redirected = url; }, onError: () => { errored = true; } });
    await f.start('login');
    assert.equal(redirected, '/oauth2_return');
    assert.equal(errored, false);
    assert.equal(f.getState().status, 'redirecting');
    assert.equal(f.getState().error, null);
  }
});

test('requires a rest function', () => {
  assert.throws(() => createFlow({}), /rest/);
});

// Run `fn` with a fake framed `window` (top/parent are other windows).
async function whileFramed(fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  const parent = {};
  globalThis.window = { top: parent, parent, frameElement: null };
  try {
    await fn();
  } finally {
    if (had) globalThis.window = prev;
    else delete globalThis.window;
  }
}

test('refuses to run inside a frame: no server call, FramedError, error state', async () => {
  await whileFramed(async () => {
    const calls = [];
    let error = null;
    const f = createFlow({
      rest: (...args) => { calls.push(args); return ok({ session: 's1', fields: [] }); },
      t: (k) => k,
      onError: (e) => { error = e; },
    });
    for (const op of [() => f.start('login'), () => f.resume('s0'), () => f.submit(), () => f.oauth('google'), () => f.submitKeyed('k', 'v')]) {
      error = null;
      await op();
      assert.ok(error instanceof FramedError);
      assert.equal(error.code, 'framed');
      assert.equal(f.getState().status, 'error');
      assert.equal(f.getState().error, 'login_framed');
    }
    assert.equal(calls.length, 0, 'never talks to the server');
  });
});

test('exported version matches package.json', async () => {
  const { readFile } = await import('node:fs/promises');
  const { version } = await import('../src/index.js');
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(version, pkg.version);
});

test('show_code completion ends in complete without firing onComplete', async () => {
  let completed = null;
  const f = createFlow({
    rest: () => ok({ complete: true, Redirect: null, show_code: { code: 'abc', expires_in: 300 } }),
    onComplete: (r) => { completed = r; },
  });
  await f.start();
  assert.equal(f.getState().status, 'complete');
  assert.equal(f.getState().flowData.show_code.code, 'abc');
  assert.equal(completed, null);
});

test('translator handles positional @token args', async () => {
  const { createTranslator } = await import('../src/i18n.js');
  const t = createTranslator({ messages: { 'en-US': { two: '{0} and {1}', pct: 'hi %s' } } });
  assert.equal(t({ '@token': ['two', 'a', 'b'] }), 'a and b');
  assert.equal(t({ '@token': ['pct', 'bob'] }), 'hi bob');
  assert.equal(t({ '@token': ['btn_login_with_generic', { provider: 'X' }] }), 'Sign in with X');
});
