import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config, type Config, phone } from './config.ts';
import { routerCoach, type Coach } from './coach.ts';
import { parseGithubUsername, projects } from './projects.ts';
import { dialer, type Dialer, Sessions, validSignature, voice } from './calls.ts';
import { attachRelay } from './relay.ts';

const setup = z
  .object({
    role: z
      .string()
      .trim()
      .min(2)
      .max(90)
      .regex(/^[\p{L}\p{N} .+/#&()-]+$/u),
    profile: z.string().trim().max(180).default(''),
    count: z.union([z.literal(3), z.literal(5), z.literal(8)]),
    mode: z.enum(['inbound', 'outbound']),
    number: phone.optional(),
    access: z.string().max(256).optional(),
    consent: z.boolean().optional(),
  })
  .strict();
const assets = new Map([
  ['/', 'index.html'],
  ['/app.js', 'app.js'],
  ['/app.css', 'app.css'],
  ['/icon.svg', 'icon.svg'],
  ['/handset.webp', 'handset.webp'],
  [
    '/dm-sans.woff2',
    '../node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2',
  ],
]);
const mime: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  woff2: 'font/woff2',
};
async function body(req: IncomingMessage) {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32768) throw new RangeError();
    parts.push(chunk);
  }
  return Buffer.concat(parts).toString('utf8');
}
function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}
function same(a: string, b: string) {
  const left = Buffer.from(a),
    right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
type Integrations = { coach?: Coach; dialer?: Dialer; lookup?: typeof projects };

export function createApp(c: Config, dependencies: Integrations = {}) {
  const sessions = new Sessions();
  const coach = dependencies.coach ?? (c.live ? routerCoach(c) : undefined);
  const calls = dependencies.dialer ?? (c.live ? dialer(c) : undefined);
  const lookup = dependencies.lookup ?? projects;
  const recent = new Map<string, number>();
  const sweep = setInterval(() => {
    sessions.sweep();
    for (const [key, until] of recent) if (until < Date.now()) recent.delete(key);
  }, 15000).unref();
  let requests = 0;
  const budget = setInterval(() => {
    requests = 0;
  }, 60000).unref();
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
    );
    const path = req.url ?? '/';
    const error = (code: number, message: string) => json(res, code, { error: message });
    try {
      if (req.method === 'GET') {
        if (path === '/health') return json(res, 200, { ok: true, live: c.live });
        if (path === '/api/config')
          return json(res, 200, {
            live: c.live,
            outbound: c.outbound,
            number: c.live ? c.TWILIO_PHONE_NUMBER : undefined,
          });
        const asset = assets.get(path);
        if (asset) {
          const file = await readFile(new URL('../public/' + asset, import.meta.url));
          res.writeHead(200, { 'Content-Type': mime[asset.split('.').pop()!] });
          res.end(file);
          return;
        }
      }
      if (!c.live || !coach || !calls)
        return error(503, 'Phone calls are not configured on this server.');
      if (
        req.method === 'POST' &&
        /^\/twilio\/(incoming|join|(?:answer|status|finish|join)\/[a-f0-9]{48})$/.test(path)
      ) {
        const signature = req.headers['x-twilio-signature'];
        const params = Object.fromEntries(new URLSearchParams(await body(req)));
        if (typeof signature !== 'string' || !validSignature(c, path, signature, params))
          return error(403, 'Invalid signature.');
        const xml = await voice(c, sessions, coach, path, params);
        res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
        res.end(xml);
        return;
      }
      if (
        req.method === 'POST' &&
        (!req.headers['content-type']?.startsWith('application/json') ||
          (req.headers.origin && req.headers.origin !== c.PUBLIC_URL))
      )
        return error(403, 'Invalid request origin or type.');
      if (path === '/api/sessions' && req.method === 'POST') {
        if (++requests > 40) return error(429, 'Too many calls requested. Try again in a minute.');
        const parsed = setup.safeParse(JSON.parse(await body(req)));
        if (!parsed.success)
          return error(400, 'Check the role, length and phone number including country code.');
        const { role, count, profile, number, access, consent, mode } = parsed.data;
        if (profile && !parseGithubUsername(profile))
          return error(400, 'Enter a GitHub username or a link to a profile.');
        if (mode === 'outbound') {
          if (
            !c.outbound ||
            !number ||
            !consent ||
            !same(access ?? '', c.CALL_ACCESS_CODE!) ||
            !c.ALLOWED_NUMBERS.includes(number)
          )
            return error(403, 'Check your approval code, phone number and consent.');
          if ((recent.get(number) ?? 0) > Date.now())
            return error(429, 'Please wait one minute between calls.');
          recent.set(number, Date.now() + 60000);
        }
        let repos;
        try {
          repos = await lookup(profile, c.GITHUB_TOKEN);
        } catch {
          if (mode === 'outbound') recent.delete(number!);
          return error(422, 'Could not load that profile. Check the username or leave it blank.');
        }
        const s = sessions.create({ role, count, projects: repos }, coach);
        if (profile && !repos.length)
          s.notice = 'No original public projects found. Questions will focus on the role.';
        if (mode === 'outbound') {
          s.inbound = false;
          s.phase = 'ringing';
          s.pin = '';
          try {
            s.sid = await calls.call(number!, s.key);
          } catch {
            s.fail('Could not place the call. Check the Twilio number and voice permissions.');
          }
        }
        return json(res, 201, { id: s.id, ...s.snapshot() });
      }
      if (path === '/api/session' && (req.method === 'GET' || req.method === 'POST')) {
        const id = /^Bearer ([0-9a-f]{48})$/.exec(req.headers.authorization ?? '')?.[1];
        const s = id ? sessions.byId(id) : undefined;
        if (!s) return error(404, 'This session has expired.');
        if (req.method === 'POST' && !s.ended) {
          if (s.phase === 'ringing' && s.sid) {
            try {
              await calls.stop(s.sid);
            } catch {
              return error(502, 'Please hang up on your phone.');
            }
          }
          void s.finish();
        }
        return json(res, 200, s.snapshot());
      }
      error(404, 'Unknown route.');
    } catch (e) {
      if (e instanceof SyntaxError || e instanceof RangeError)
        return error(400, 'Invalid request.');
      error(503, 'Service unavailable. Please try again shortly.');
    }
  });
  const sockets = attachRelay(server, c, sessions);
  server.on('close', () => {
    clearInterval(sweep);
    clearInterval(budget);
    sockets.close();
  });
  return server;
}
if (import.meta.main) {
  const c = config(process.env);
  createApp(c).listen(c.PORT, '0.0.0.0', () =>
    console.log('DialPrep on port ' + c.PORT + ' (' + (c.live ? 'live' : 'preview') + ')'),
  );
}
