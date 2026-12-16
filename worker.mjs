// Cloudflare entry point: sign-in to this app, the API, and the every-minute run.
import { DurableObject } from 'cloudflare:workers';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Tracker as Core } from './tracker.mjs';

// One object holds everything, so two runs can never submit at the same time.
export class Tracker extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.core = new Core(await ctx.storage.get('state'), env, (state) => ctx.storage.put('state', state));
    });
  }
  tick() { return this.core.tick(); }
  // Errors are returned, so the message reaches the app.
  async act(name, args, origin) {
    try {
      if (name === 'subscribe') this.core.s.contact = origin;
      const result = name === 'view' ? null : await this.core.act(name, args);
      return { result, view: this.core.view() };
    } catch (error) { return { error: error.message }; }
  }
}

const tracker = (env) => env.TRACKER.get(env.TRACKER.idFromName('me'), { locationHint: 'apac' });
const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
const plain = (code) => String(code).toLowerCase().replace(/[^a-z0-9]/g, '');

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Requiring JSON stops other websites from posting here.
    if (request.method !== 'POST' || !url.pathname.startsWith('/api/') || request.headers.get('content-type') !== 'application/json') {
      return new Response('Not found', { status: 404 });
    }
    const name = url.pathname.slice(5);
    const args = await request.json().catch(() => ({}));
    const session = createHmac('sha256', env.APP_CODE).update('session').digest('hex');
    if (name === 'login') {
      // The code is 80 random bits, so guessing is not practical.
      if (!same(plain(args?.code), plain(env.APP_CODE))) return Response.json({ error: 'That code is not right. Check it and try again.' }, { status: 401 });
      return Response.json({}, { headers: { 'set-cookie': `__Host-session=${session}; Path=/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict` } });
    }
    const cookie = request.headers.get('cookie')?.match(/__Host-session=([a-f0-9]+)/)?.[1] ?? '';
    if (!same(cookie, session)) return Response.json({ error: 'Enter your app code.' }, { status: 401 });
    const reply = await tracker(env).act(name, args, url.origin);
    return Response.json(reply, { status: reply.error ? 400 : 200, headers: { 'cache-control': 'no-store' } });
  },
  async scheduled(_event, env) { await tracker(env).tick(); },
};
