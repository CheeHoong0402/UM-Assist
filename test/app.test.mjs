// Run: npm test
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import test from 'node:test';
import { encrypt, publicKey } from '../push.mjs';
import { parseForm, sessionTimes, SITE, text, tokenFromLink } from '../spectrum.mjs';
import { Tracker } from '../tracker.mjs';
import { FakeSpectrum } from './fake-spectrum.mjs';

console.log = () => {};
const MIN = 60_000;
const ENV = { TOKEN_KEY: Buffer.alloc(32, 7).toString('base64'), VAPID_KEY: JSON.stringify(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' })) };
const link = (passport, token) => `moodlemobile://token=${Buffer.from(`${createHash('md5').update(SITE + passport).digest('hex')}:::${token}`).toString('base64')}`;
const LECTURE = 'Lecture Attendance', L = ['2026-12-16T12:00+08:00', '2026-12-16T14:00+08:00'];

async function start(time, setup = () => {}) {
  let now = Date.parse(time), saved;
  const clock = () => now;
  const site = new FakeSpectrum(clock);
  await setup(site);
  globalThis.fetch = (_url, { body }) => site.handle(body);
  const app = new Tracker(undefined, ENV, async (state) => { saved = structuredClone(state); }, clock);
  const alerts = [];
  app.push = async (x) => { alerts.push({ ...x, at: now }); return true; };
  const { url } = await app.act('signinStart');
  await app.act('signinFinish', { link: link(new URL(url).searchParams.get('passport'), site.token) });
  return {
    app, site, alerts, saved: () => saved,
    titles: () => alerts.map((a) => a.title),
    async until(end) { while (now < Date.parse(end)) { now += MIN; await app.tick(); } },
    today: (id) => app.view().days[0].classes.find((c) => c.id === id),
  };
}

test('submits Present once, just after class starts', async () => {
  const t = await start('2026-12-16T11:30+08:00', (s) => s.session(LECTURE, ...L, { opens: '2026-12-16T11:40+08:00' }));
  await t.until('2026-12-16T12:00+08:00');
  assert.equal(t.site.opened.length, 0, 'nothing is opened before class, even if attendance is already open');
  await t.until('2026-12-16T14:30+08:00');
  assert.deepEqual(t.site.submitted.map((x) => [x.status, x.at]), [['Present', Date.parse('2026-12-16T12:01+08:00')]]);
  assert.deepEqual(t.titles(), ['Present: WIA1007 lecture']);
  assert.equal(t.today('wia1007-l').state, 'done');
});

test('auto-marked attendance is confirmed, not submitted again', async () => {
  const t = await start('2026-12-16T11:55+08:00', (s) => s.session(LECTURE, ...L, { auto: true }));
  await t.until('2026-12-16T14:30+08:00');
  assert.equal(t.site.submitted.length, 0);
  assert.deepEqual(t.titles(), ['Present: WIA1007 lecture']);
});

test('keeps trying when attendance opens late', async () => {
  const t = await start('2026-12-16T11:55+08:00', (s) => s.session(LECTURE, ...L, { opens: '2026-12-16T13:00+08:00' }));
  await t.until('2026-12-16T14:30+08:00');
  assert.deepEqual(t.titles(), ['Present: WIA1007 lecture']);
  assert.ok(t.site.submitted[0].at <= Date.parse('2026-12-16T13:03+08:00'));
});

test('one alert, 20 minutes before the end, when attendance never opens', async () => {
  const t = await start('2026-12-16T11:55+08:00');
  await t.until('2026-12-16T14:30+08:00');
  assert.deepEqual(t.titles(), ['Not submitted: WIA1007 lecture']);
  assert.ok(Math.abs(t.alerts[0].at - Date.parse('2026-12-16T13:40+08:00')) <= 3 * MIN);
  assert.equal(t.today('wia1007-l').state, 'failed');
});

for (const [name, options, reason] of [
  ['password or QR code', { password: true }, /password or QR/],
  ['only Late left', { statuses: ['Late'] }, /"Present" is not available.*Late/],
  ['campus network only', { subnet: true }, /campus network/],
]) {
  test(`${name}: never submits, alerts at once`, async () => {
    const t = await start('2026-12-16T11:55+08:00', (s) => s.session(LECTURE, ...L, options));
    await t.until('2026-12-16T14:30+08:00');
    assert.equal(t.site.submitted.length, 0);
    assert.deepEqual(t.titles(), ['Not submitted: WIA1007 lecture']);
    assert.match(t.alerts[0].body, reason);
    assert.equal(t.alerts[0].at, Date.parse('2026-12-16T12:01+08:00'));
  });
}

test('does not claim success when SPeCTRUM did not save it', async () => {
  const t = await start('2026-12-16T11:55+08:00', (s) => s.session(LECTURE, ...L, { lost: true }));
  await t.until('2026-12-16T14:30+08:00');
  assert.deepEqual(t.titles(), ['Not submitted: WIA1007 lecture']);
});

test('warns when SPeCTRUM shows another status', async () => {
  const t = await start('2026-12-16T11:55+08:00', (s) => s.session(LECTURE, ...L, { status: 'Absent' }));
  await t.until('2026-12-16T14:30+08:00');
  assert.deepEqual(t.titles(), ['Check WIA1007 lecture']);
});

test('only touches the session in the class time, and not two at the same time', async () => {
  const t = await start('2026-12-16T11:55+08:00', (s) => {
    s.session(LECTURE, ...L);
    s.session(LECTURE, '2026-12-16T09:00+08:00', '2026-12-16T18:00+08:00');
  });
  await t.until('2026-12-16T14:30+08:00');
  assert.deepEqual(t.site.submitted.map((x) => x.id), [1]);

  const twice = await start('2026-12-16T11:55+08:00', (s) => { s.session(LECTURE, ...L); s.session(LECTURE, ...L); });
  await twice.until('2026-12-16T14:30+08:00');
  assert.equal(twice.site.submitted.length, 0);
  assert.match(twice.alerts[0].body, /two sessions/);
});

test('a class split into two sessions gets both', async () => {
  const t = await start('2026-12-15T10:50+08:00', (s) => {
    s.session('Attendance for T10', '2026-12-15T11:00+08:00', '2026-12-15T12:00+08:00');
    s.session('Attendance for T10', '2026-12-15T12:00+08:00', '2026-12-15T14:00+08:00');
  });
  await t.until('2026-12-15T14:30+08:00');
  assert.deepEqual(t.site.submitted.map((x) => x.id), [1, 2]);
  assert.ok(t.site.submitted[1].at >= Date.parse('2026-12-15T12:00+08:00'));
  assert.equal(t.titles().filter((x) => x.startsWith('Not')).length, 0);
});

test('"Not attending" never opens the item, for one class or a whole day', async () => {
  for (const id of ['wia1007-l', undefined]) {
    const t = await start('2026-12-16T11:55+08:00', (s) => s.session(LECTURE, ...L, { auto: true }));
    await t.app.act('skip', { date: '2026-12-16', id, on: true });
    await t.until('2026-12-16T14:30+08:00');
    assert.equal(t.site.opened.length, 0);
    assert.deepEqual(t.titles(), []);
    assert.equal(t.today('wia1007-l').state, 'skipped');
  }
});

test('"Not attending" set while a check is running stops it', async () => {
  const t = await start('2026-12-16T11:55+08:00', (s) => s.session(LECTURE, ...L));
  const handle = t.site.handle.bind(t.site);
  t.site.handle = async (body) => {
    const reply = await handle(body);
    if (body.get('method') === 'mobile_user_form') await t.app.act('skip', { date: '2026-12-16', id: 'wia1007-l', on: true });
    return reply;
  };
  await t.until('2026-12-16T14:30+08:00');
  assert.equal(t.site.submitted.length, 0);
  assert.deepEqual(t.titles(), []);
});

test('short outage is silent, a longer one alerts, and it still submits', async () => {
  const t = await start('2026-12-16T11:55+08:00', (s) => s.session(LECTURE, ...L));
  t.site.down = true;
  await t.until('2026-12-16T12:05+08:00');
  assert.deepEqual(t.titles(), []);
  await t.until('2026-12-16T12:10+08:00');
  t.site.down = false;
  await t.until('2026-12-16T14:30+08:00');
  assert.deepEqual(t.titles(), ['Not submitted: WIA1007 lecture', 'Present: WIA1007 lecture']);
});

test('expired sign-in alerts once, and again only when a class is missed', async () => {
  const t = await start('2026-12-16T10:30+08:00', (s) => s.session(LECTURE, ...L));
  const old = t.site.token;
  t.site.token = 'new';
  await t.until('2026-12-16T14:30+08:00');
  assert.deepEqual(t.titles(), ['Sign in to SPeCTRUM again', 'Not submitted: WIA1007 lecture']);
  assert.notEqual(old, t.site.token);
  assert.equal(t.app.view().auth, 'expired');
});

test('a full week opens only chosen items, in class time, and never WIX1003 or unconfirmed GIG1003', async () => {
  const t = await start('2026-12-13T22:00+08:00', (s) => {
    for (const i of s.items) for (const day of [14, 15, 16, 17, 18]) s.session(i.name, `2026-12-${day}T07:00+08:00`, `2026-12-${day}T21:00+08:00`);
  });
  await t.until('2026-12-18T23:00+08:00');
  const byItem = new Map(t.site.items.map((i) => [i.id, i.name]));
  const opened = new Set(t.site.opened.map((x) => `${new Date(x.at + 8 * 60 * MIN).getUTCDay()} ${byItem.get(x.cmid)}`));
  assert.deepEqual([...opened], [
    '1 Attendance (Lectures)', '1 Attendance k ( L) @ Bilik Kuliah Monday 12:00 - 02:00 (Rasha Atallah)',
    '2 Attendance for T10', '2 OCC 2', '3 Lecture Attendance',
    '3 Tutorial Attendance OCC 2 - Wednesday (4pm to 5pm) with Ms. Fatima Moosa Husain',
    '4 Attendance (Tutorials, OCC 5, 8, 11, 15)', '5 Attendance OCC29 - Audi FSSS (10 - 12pm)',
  ]);
  assert.equal(t.site.submitted.length, 0, 'sessions that start at another time are left alone');
  await assert.rejects(t.app.act('auto', { id: 'wix1003-l', on: true }));
  assert.ok(!t.app.view().items.some((i) => i.code === 'WIX1003'));
});

test('assignments, announcements, deadlines and quiet hours', async () => {
  const at = (s) => Date.parse(s) / 1000;
  const t = await start('2026-12-19T20:00+08:00', (s) => {
    s.assignments.push({ id: 1, cmid: 11, course: 1, name: 'Tutorial &amp; Lab', duedate: at('2026-12-22T00:00+08:00'), timemodified: 1 });
    s.assignments.push({ id: 2, cmid: 12, course: 1, name: 'Handed in', duedate: at('2026-12-21T15:00+08:00'), timemodified: 1 });
    s.announcements.push({ discussion: 1, course: 1, name: 'Old', message: '<p>Hi</p>', created: 1 });
    s.done.add(2);
  });
  await t.until('2026-12-19T22:00+08:00');
  assert.deepEqual(t.titles(), [], 'what was there at sign-in is not announced');
  t.site.assignments[0] = { ...t.site.assignments[0], duedate: at('2026-12-23T00:00+08:00'), timemodified: 2 };
  t.site.announcements.push({ discussion: 2, course: 6, name: 'Class moved', message: '', created: 2 });
  await t.until('2026-12-19T22:20+08:00');
  assert.deepEqual(t.titles().sort(), ['Announcement: WIA1007', 'Deadline changed: WIX1001']);
  t.alerts.length = 0;
  t.site.assignments.push({ id: 3, cmid: 13, course: 2, name: 'Week 11', duedate: at('2026-12-29T00:00+08:00'), timemodified: 3 });
  await t.until('2026-12-20T06:59+08:00');
  assert.equal(t.alerts.length, 1, 'found before 11pm, so it is sent the same evening');
  t.alerts.length = 0;
  t.site.assignments.push({ id: 4, cmid: 14, course: 2, name: 'Night', duedate: 0, timemodified: 3 });
  await t.until('2026-12-20T23:30+08:00');
  t.alerts.length = 0;
  t.site.announcements.push({ discussion: 3, course: 1, name: 'Late night', message: '', created: 3 });
  await t.until('2026-12-21T06:59+08:00');
  assert.deepEqual(t.titles(), []);
  await t.until('2026-12-21T07:01+08:00');
  assert.deepEqual(t.alerts.map((a) => [a.title, a.at]), [['Announcement: WIX1001', Date.parse('2026-12-21T07:00+08:00')]]);
  t.alerts.length = 0;
  await t.until('2026-12-22T08:00+08:00');
  assert.deepEqual(t.alerts.filter((a) => a.title.startsWith('Due')).map((a) => a.body), ['Tutorial & Lab. Due Wed 23 Dec, 12:00 am.'], 'one reminder, none for the one handed in');
});

test('a new course asks, and submits nothing until it is set up', async () => {
  const t = await start('2026-12-16T08:00+08:00');
  t.site.courses.push({ id: 9, fullname: 'WIX2001 NEW', shortname: 'WIX2001', enddate: 0 });
  t.site.items.push({ id: 300, course: 9, name: 'Attendance' });
  t.site.session('Attendance', '2026-12-16T09:00+08:00', '2026-12-16T11:00+08:00');
  await t.until('2026-12-16T09:30+08:00');
  assert.deepEqual(t.titles(), ['New course: WIX2001']);
  assert.equal(t.site.opened.length, 0);
  assert.deepEqual(t.app.view().newCourses.map((c) => c.code), ['WIX2001']);
  await t.app.act('addClass', { cmid: 300, kind: 'Lecture', day: 3, start: '09:00', end: '11:00' });
  await t.until('2026-12-16T09:33+08:00');
  assert.equal(t.site.submitted.length, 1);
  assert.equal(t.app.view().newCourses.length, 0);
});

test('a finished course stops being checked', async () => {
  const t = await start('2026-12-16T11:00+08:00');
  t.site.courses.find((c) => c.shortname === 'WIA1007').enddate = Date.parse('2026-12-16T11:10+08:00') / 1000;
  await t.until('2026-12-16T14:30+08:00');
  assert.deepEqual(t.titles(), []);
  assert.equal(t.site.opened.length, 0);
});

test('the access key is never stored or shown in readable form', async () => {
  const t = await start('2026-12-16T11:00+08:00');
  assert.ok(!JSON.stringify(t.saved()).includes('secrettoken'));
  assert.ok(!JSON.stringify(t.app.view()).includes(t.saved().token[1]));
  assert.equal(await t.app.token(), 'secrettoken');
  await t.app.act('disconnect');
  assert.equal(t.saved().token, null);
});

test('sign-in link', () => {
  assert.equal(tokenFromLink(link('p', 'abc:::private'), 'p'), 'abc');
  assert.throws(() => tokenFromLink(link('other', 'abc'), 'p'), /different sign-in/);
  assert.throws(() => tokenFromLink(link('null', 'abc'), null), /different sign-in/);
  assert.throws(() => tokenFromLink('hello', 'p'), /not the sign-in link/);
});

test('reading SPeCTRUM text', () => {
  const ms = (s) => Date.parse(s);
  assert.deepEqual(sessionTimes('Wed 16 Dec 2026 12PM - 2PM'), { start: ms(L[0]), end: ms(L[1]) });
  assert.deepEqual(sessionTimes('Mon 04 Jan 2027 08:30AM - 12:00PM'), { start: ms('2027-01-04T08:30+08:00'), end: ms('2027-01-04T12:00+08:00') });
  assert.equal(sessionTimes('tomorrow'), null);
  assert.equal(text('<p>A &amp; B&#39;s</p><p>C</p>'), "A & B's\nC");
  assert.equal(parseForm('<ion-input type="text" name="studentpass">').needsPassword, true);
});

test('alert encryption matches the worked example in RFC 8291', async () => {
  const raw = (s) => new Uint8Array(Buffer.from(s, 'base64url')), b64 = (x) => Buffer.from(x).toString('base64url');
  const own = raw('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const alg = { name: 'ECDH', namedCurve: 'P-256' };
  const jwk = { kty: 'EC', crv: 'P-256', x: b64(own.slice(1, 33)), y: b64(own.slice(33)), d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' };
  const pair = { publicKey: await crypto.subtle.importKey('raw', own, alg, true, []), privateKey: await crypto.subtle.importKey('jwk', jwk, alg, false, ['deriveBits']) };
  const body = await encrypt('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, raw('DGv6ra1nlYgDCS1FRnbzlw'), pair);
  assert.equal(b64(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('alerts are signed for the right push service, and a removed phone is forgotten', async () => {
  const t = await start('2026-12-16T15:00+08:00');
  delete t.app.push; // use the real sender
  const subscription = { endpoint: 'https://web.push.example/abc', keys: { p256dh: publicKey(ENV.VAPID_KEY), auth: 'BTBZMqHH6r4Tts7J_aSIgg' } };
  t.app.s.contact = 'https://app.example';
  await t.app.act('subscribe', { subscription });
  let sent, status = 201;
  globalThis.fetch = async (url, options) => { sent = { url, ...options }; return new Response(null, { status }); };
  await t.app.act('testAlert');
  const [, jwt, key] = sent.headers.authorization.match(/^vapid t=(\S+), k=(\S+)$/);
  const [head, claims, signature] = jwt.split('.');
  const { x, y } = JSON.parse(ENV.VAPID_KEY);
  assert.ok(verify('sha256', `${head}.${claims}`, { key: createPublicKey({ key: { kty: 'EC', crv: 'P-256', x, y }, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  assert.equal(key, t.app.view().vapid);
  const { aud, sub, exp } = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.deepEqual([aud, sub], ['https://web.push.example', 'https://app.example']);
  assert.ok(exp * 1000 > Date.now() && exp * 1000 < Date.now() + 24 * 60 * MIN);
  status = 410;
  await assert.rejects(t.app.act('testAlert'), /could not be sent/);
  assert.equal(t.app.view().phones.length, 0);
});

test('offers marking by hand only when SPeCTRUM has something to mark', async () => {
  const waiting = async (options) => {
    const t = await start('2026-12-16T11:55+08:00', (s) => options && s.session(LECTURE, ...L, options));
    await t.until('2026-12-16T13:50+08:00');
    return t.today('wia1007-l').byHand;
  };
  assert.equal(await waiting({ password: true }), true);
  assert.equal(await waiting(null), false);
});

test('shows Monday to Friday, and next week from Saturday', async () => {
  const week = async (time) => (await start(time)).app.view().week.map((d) => d.date.slice(8));
  for (const day of ['14', '16', '18']) assert.deepEqual(await week(`2026-12-${day}T09:00+08:00`), ['14', '15', '16', '17', '18']);
  for (const day of ['19', '20']) assert.deepEqual(await week(`2026-12-${day}T09:00+08:00`), ['21', '22', '23', '24', '25']);
  const t = await start('2026-12-18T09:00+08:00');
  await t.app.act('addClass', { cmid: t.app.view().items[0].cmid, kind: 'Class', day: 6, start: '10:00', end: '11:00' });
  assert.deepEqual(t.app.view().week.map((d) => d.date.slice(8)), ['14', '15', '16', '17', '18', '19'], 'a weekend class is still shown the day before');
});

test('a class not attended still says so later in the week', async () => {
  const t = await start('2026-12-16T11:55+08:00');
  await t.app.act('skip', { date: '2026-12-16', id: 'wia1007-l', on: true });
  await t.until('2026-12-18T00:05+08:00');
  assert.equal(t.app.view().week[2].classes.find((c) => c.id === 'wia1007-l').state, 'skipped');
});
