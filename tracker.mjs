// The app's rules: when to submit attendance, what to check on SPeCTRUM, and when to send alerts.
import { attendancePage, call, groupsIn, LoginExpired, parseAttendance, parseForm, sessionTimes, signInUrl, text, tokenFromLink } from './spectrum.mjs';
import { publicKey, send } from './push.mjs';
import { MY_GROUPS, QR_COURSES, TIMETABLE } from './timetable.mjs';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const malaysia = (ms) => new Date(ms + 8 * HOUR); // read with getUTC* methods
const dateOf = (ms) => malaysia(ms).toISOString().slice(0, 10);
const at = (date, time) => Date.parse(`${date}T${time}:00+08:00`);
const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const when = (ms) => malaysia(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' });
const ids = (name, list) => Object.fromEntries(list.map((id, i) => [`${name}[${i}]`, id]));
const label = (cls) => `${cls.code} ${cls.kind.toLowerCase()}`;

const MATERIALS = ['resource', 'folder', 'url', 'page', 'book']; // Moodle's names for files, links and pages

// True if it names only other groups. The title decides; the message is read only when the title names none.
function forOthers({ code, title, name, body }) {
  if (!MY_GROUPS[code]) return false;
  for (const words of [title ?? name, body ?? '']) {
    const groups = groupsIn(words);
    if (!groups) return false;
    if (groups.length) return !groups.includes(MY_GROUPS[code]);
  }
  return false;
}

// The same for two copies of one announcement. Short ones like "No class" must also be in the same course.
function copyKey({ code, title, body }) {
  const plain = (words) => words.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const words = plain(body);
  return `${words.length < 40 ? code : ''}|${plain(title.replace(/^\W*(?:(?:gentle )?reminder|repost|re|fwd?)\b/i, ''))}|${words}`;
}

const blank = () => ({
  auth: 'none', token: null, passport: null, userid: null, name: '', since: 0,
  courses: [], choices: {}, items: [], materials: [], itemsAt: 0, classes: structuredClone(TIMETABLE),
  marks: {}, skips: {}, assignments: [], seen: {}, reminded: {}, announcements: [], started: {},
  outbox: [], subs: [], contact: '', lastPoll: 0, lastOk: 0, pollError: '',
});

// A reason attendance could not be submitted. `kind` decides when the user is told.
class Problem extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

export class Tracker {
  // `clock` is replaced in tests.
  constructor(saved, env, save, clock = Date.now) {
    this.s = { ...blank(), ...saved };
    this.env = env;
    this.save = () => save(this.s);
    this.clock = clock;
  }

  // Runs every minute.
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const { s } = this, now = this.clock();
      const classes = this.today(now).filter((c) => this.active(c));
      const inClass = classes.some((c) => now >= c.startMs && now < c.endMs);
      for (const c of classes) await this.mark(c);
      this.closeEnded(now);
      if (s.auth === 'ok' && now - s.lastPoll >= (inClass ? 5 : 15) * MIN - 5_000) await this.poll();
      await this.deadlines();
      await this.flush();
      for (const [key, m] of Object.entries(s.marks)) if (m.start < now - 180 * DAY) delete s.marks[key];
      for (const key of Object.keys(s.skips)) if (key < dateOf(now - DAY)) delete s.skips[key];
    } finally {
      this.busy = false;
      await this.save();
    }
  }

  // ---- Attendance

  on(date) {
    return this.s.classes.filter((c) => c.day === weekday(date) && (this.s.auth === 'none' || c.courseid))
      .map((c) => ({ ...c, date, key: `${date}|${c.id}`, startMs: at(date, c.start), endMs: at(date, c.end) }))
      .sort((a, b) => a.startMs - b.startMs);
  }

  today(now) { return this.on(dateOf(now)); }

  skipped(c) { return Boolean(this.s.skips[c.date] || this.s.skips[c.key]); }

  // Read from the saved state each time, because the user can change it while a check is running.
  active(c) {
    const cls = this.s.classes.find((x) => x.id === c.id);
    return Boolean(this.s.auth !== 'none' && cls?.auto && !QR_COURSES.includes(cls.code) && !this.skipped(c));
  }

  async mark(c) {
    const { s } = this, now = this.clock();
    if (now < c.startMs + MIN || now >= c.endMs) return;
    const m = s.marks[c.key] ??= { key: c.key, label: label(c), start: c.startMs, end: c.endMs, status: 'waiting', sessions: {}, tries: 0, next: 0, told: [] };
    if (m.status !== 'waiting' || now < m.next) return;
    m.next = now + 3 * MIN - 5_000;
    try {
      if (s.auth !== 'ok') throw new Problem('login', 'SPeCTRUM needs you to sign in again. Open Settings.');
      if (!c.cmid) throw new Problem('item', `The attendance item "${c.item}" is not on SPeCTRUM any more.`);
      await this.submit(c, m);
      m.why = '';
      m.tries = 0;
    } catch (error) {
      if (error instanceof LoginExpired) return this.loginExpired(m);
      if (error.kind === 'stopped') return;
      m.why = error instanceof Problem ? error.message : 'SPeCTRUM is not responding.';
      m.tries++;
      console.log(`${m.label}: ${error.message}`);
      const kind = error.kind ?? 'down';
      // Lecturers often open attendance late and the site has short outages, so those wait before alerting.
      const tell = kind === 'notopen' ? now >= c.endMs - 20 * MIN : kind === 'down' ? m.tries >= 3 : true;
      if (tell && !m.told.includes(kind)) {
        m.told.push(kind);
        this.alert(`Not submitted: ${m.label}`, `${m.why} Mark it yourself if you can. The app keeps trying until class ends.`, { tab: 'today', now: true });
      }
    }
  }

  loginExpired(m) {
    const { s } = this;
    if (m) { m.why = 'SPeCTRUM needs you to sign in again. Open Settings.'; m.told.push('login'); }
    if (s.auth !== 'ok') return;
    s.auth = 'expired';
    this.alert('Sign in to SPeCTRUM again', `Your sign-in has expired, so attendance cannot be submitted.${m ? ` Mark ${m.label} yourself now.` : ''}`, { tab: 'settings', now: true });
  }

  // Only ever called during the class, for an item the user chose: opening an item can itself submit it.
  async submit(c, m) {
    const token = await this.token();
    const { cmid, courseid } = c;
    const open = async (extra) => {
      if (!this.active(c) || this.clock() >= c.endMs) throw new Problem('stopped', 'Stopped before submitting.');
      const page = parseAttendance(await attendancePage(token, 'mobile_view_activity', { cmid, courseid, ...extra }));
      const found = page.sessions.map((x) => ({ ...x, ...sessionTimes(x.time) }))
        .filter((x) => x.start >= c.startMs - 30 * MIN && x.start < c.endMs && x.start <= this.clock());
      return { found, messages: page.messages };
    };
    const record = (found) => {
      for (const x of found) {
        if (!x.status || m.sessions[x.time] === x.status) continue;
        m.sessions[x.time] = x.status;
        m.at = this.clock();
        if (x.status.toLowerCase() === 'present') this.alert(`Present: ${m.label}`, `SPeCTRUM saved it at ${when(m.at).split(', ').pop()}.`, { tab: 'today', now: true });
        else this.alert(`Check ${m.label}`, `SPeCTRUM shows "${x.status}", not "Present".`, { tab: 'today', now: true });
      }
    };

    let { found, messages } = await open();
    record(found);
    const todo = found.filter((x) => !x.status);
    for (const x of todo) {
      if (found.filter((y) => y.start === x.start).length > 1) throw new Problem('ambiguous', 'SPeCTRUM shows two sessions at the same time, so the app cannot tell which is yours.');
      if (!x.sessid) {
        throw new Problem('blocked', messages.includes('subnetwrong')
          ? 'SPeCTRUM only accepts this class from the campus network.' : 'SPeCTRUM will not accept this session from the app.');
      }
      const form = parseForm(await attendancePage(token, 'mobile_user_form', { cmid, courseid, sessid: x.sessid }));
      if (form.needsPassword) throw new Problem('password', 'This class needs a password or QR code.');
      const present = form.statuses.filter((y) => y.name.toLowerCase() === 'present');
      if (present.length !== 1) {
        throw new Problem('nopresent', `"Present" is not available. SPeCTRUM offers: ${form.statuses.map((y) => y.name).join(', ') || 'nothing'}.`);
      }
      await open({ sessid: x.sessid, status: present[0].id });
    }
    if (todo.length) {
      ({ found } = await open()); // ask again, so the answer is what SPeCTRUM saved
      record(found);
      if (todo.some((x) => !m.sessions[x.time])) throw new Problem('unsaved', 'SPeCTRUM did not save "Present".');
    }
    const marked = found.filter((x) => x.status);
    if (!found.length && messages.includes('preventsharederror')) throw new Problem('blocked', 'SPeCTRUM will not accept this session from the app, because its connection was already used.');
    if (!marked.length && !Object.keys(m.sessions).length) throw new Problem('notopen', 'The lecturer has not opened attendance for this class.');
    // A long class can be split into several sessions, so keep looking until the last one is marked.
    if (marked.some((x) => x.end >= c.endMs - 15 * MIN)) m.status = 'done';
  }

  closeEnded(now) {
    const { s } = this;
    for (const c of this.today(now)) {
      if (now < c.endMs || s.marks[c.key] || s.auth === 'none' || c.startMs < Math.max(s.since, c.since ?? 0)) continue;
      const base = { key: c.key, label: label(c), start: c.startMs, end: c.endMs, sessions: {}, told: [] };
      if (c.auto && this.skipped(c)) s.marks[c.key] = { ...base, status: 'skipped' };
      else if (this.active(c)) s.marks[c.key] = { ...base, status: 'waiting', why: 'The app could not run during this class.' };
    }
    for (const m of Object.values(s.marks)) {
      if (m.status !== 'waiting' || now < m.end) continue;
      m.status = Object.keys(m.sessions).length ? 'done' : 'failed';
      if (m.status === 'failed' && !m.told.length) this.alert(`Not submitted: ${m.label}`, m.why || 'The app could not submit it before class ended.', { tab: 'today', now: true });
    }
  }

  // Drops unfinished attempts, so a class that was switched off is not reported as failed.
  forget(classIds) {
    for (const [key, m] of Object.entries(this.s.marks)) {
      if (m.status === 'waiting' && !Object.keys(m.sessions).length && classIds.includes(key.split('|')[1])) delete this.s.marks[key];
    }
  }

  // ---- Assignments, announcements and courses

  async poll() {
    const { s } = this;
    s.lastPoll = this.clock();
    try {
      const token = await this.token();
      await this.readCourses(token);
      if (s.courses.length) {
        await this.readAssignments(token);
        await this.readAnnouncements(token);
      }
      for (const c of s.courses) s.started[c.id] = true;
      s.lastOk = this.clock();
      s.pollError = '';
    } catch (error) {
      if (error instanceof LoginExpired) return this.loginExpired();
      console.log(`check: ${error.message}`);
      s.pollError = 'SPeCTRUM is not responding. The app will try again soon.';
      if (!s.courses.length) s.lastPoll = 0; // classes cannot be submitted until this first works
    }
  }

  async readCourses(token) {
    const { s } = this, now = this.clock();
    const enrolled = await call(token, 'core_enrol_get_users_courses', { userid: s.userid });
    const courses = enrolled.filter((c) => !c.hidden && (!c.enddate || c.enddate * 1000 > now))
      .map((c) => ({ id: c.id, name: text(c.fullname), code: text(c.fullname).split(' ')[0] }));
    const changed = courses.map((c) => c.id).join() !== s.courses.map((c) => c.id).join();
    s.courses = courses;
    if (changed) s.itemsAt = 0;
    if (now - s.itemsAt > HOUR) await this.readItems(token);
    for (const c of courses) {
      if (s.choices[c.id]) continue;
      s.choices[c.id] = QR_COURSES.includes(c.code) || s.classes.some((x) => x.code === c.code) ? 'set' : 'ask';
      if (s.choices[c.id] === 'ask') this.alert(`New course: ${c.code}`, 'Open Settings to choose whether the app submits its attendance.', { tab: 'settings' });
    }
  }

  // Lists attendance items and course materials by name. This does not open them.
  async readItems(token) {
    const { s } = this;
    const items = [], materials = [];
    let complete = true;
    for (const c of s.courses) {
      let sections;
      try {
        sections = await call(token, 'core_course_get_contents', { courseid: c.id, 'options[0][name]': 'excludecontents', 'options[0][value]': 1 });
      } catch (error) {
        if (error instanceof LoginExpired) throw error;
        console.log(`${c.code} items: ${error.message}`);
        // Keep what was known and read it again next time.
        items.push(...s.items.filter((x) => x.courseid === c.id));
        materials.push(...s.materials.filter((x) => x.courseid === c.id));
        complete = false;
        continue;
      }
      for (const section of sections) for (const x of section.modules) {
        const found = { cmid: x.id, courseid: c.id, code: c.code, name: text(x.name), section: text(section.name) };
        if (x.modname === 'attendance' && !QR_COURSES.includes(c.code)) items.push(found);
        if (MATERIALS.includes(x.modname) && x.uservisible !== false) materials.push({ ...found, type: x.modname, at: (x.contentsinfo?.lastmodified ?? 0) * 1000 });
      }
    }
    s.items = items;
    s.materials = materials.sort((a, b) => b.at - a.at).slice(0, 100);
    s.itemsAt = complete ? this.clock() : 0;
    for (const cls of s.classes) {
      const named = items.filter((x) => x.code === cls.code && x.name === cls.item);
      const item = items.find((x) => x.cmid === cls.cmid) ?? (named.length === 1 ? named[0] : null);
      cls.cmid = item?.cmid ?? null;
      cls.courseid = item?.courseid ?? s.courses.find((x) => x.code === cls.code)?.id ?? null;
    }
  }

  async readAssignments(token) {
    const { s } = this;
    const { courses } = await call(token, 'mod_assign_get_assignments', ids('courseids', s.courses.map((c) => c.id)));
    const now = this.clock(), old = new Map(s.assignments.map((a) => [a.id, a]));
    s.assignments = courses.flatMap((c) => c.assignments.map((a) => ({
      id: a.id, cmid: a.cmid, course: c.id, code: s.courses.find((x) => x.id === c.id)?.code ?? text(c.shortname),
      name: text(a.name), due: a.duedate * 1000, changed: a.timemodified, submitted: old.get(a.id)?.submitted,
    })));
    for (const a of s.assignments) {
      const before = s.seen[`a${a.id}`];
      s.seen[`a${a.id}`] = { name: a.name, due: a.due, changed: a.changed };
      if (!s.started[a.course] || forOthers(a)) continue;
      const due = a.due ? `Due ${when(a.due)}.` : 'No deadline set.';
      const tell = (title) => this.alert(`${title}: ${a.code}`, `${a.name}. ${due}`, { tab: 'updates' });
      if (!before) tell('New assignment');
      else if (before.due !== a.due) tell('Deadline changed');
      else if ((before.name !== a.name || before.changed !== a.changed) && (!a.due || a.due > now)) tell('Assignment updated');
    }
  }

  async readAnnouncements(token) {
    const { s } = this;
    const forums = await call(token, 'mod_forum_get_forums_by_courses', ids('courseids', s.courses.map((c) => c.id)));
    const all = [];
    for (const forum of forums.filter((f) => f.type === 'news').slice(0, 15)) {
      const { discussions } = await call(token, 'mod_forum_get_forum_discussions', { forumid: forum.id, page: 0, perpage: 10 });
      for (const d of discussions) {
        const a = { id: d.discussion, course: forum.course, code: s.courses.find((c) => c.id === forum.course)?.code ?? '', title: text(d.name), body: text(d.message).slice(0, 1500), at: d.created * 1000 };
        all.push(a);
      }
    }
    all.sort((a, b) => b.at - a.at);
    const keys = new Map(all.map((a) => [a, copyKey(a)]));
    for (const a of all) {
      // The same words more than 3 days later are news again, such as a second "No class".
      const repeat = all.some((b) => b !== a && s.seen[`d${b.id}`] && !forOthers(b) && keys.get(b) === keys.get(a) && Math.abs(a.at - b.at) < 3 * DAY);
      if (!s.seen[`d${a.id}`] && s.started[a.course] && !forOthers(a) && !repeat) this.alert(`Announcement: ${a.code}`, a.title, { tab: 'updates' });
      s.seen[`d${a.id}`] = 1;
    }
    s.announcements = all.slice(0, 60);
  }

  async deadlines() {
    const { s } = this, now = this.clock();
    if (s.auth === 'none') return;
    const soon = s.assignments.filter((a) => a.due > now && a.due - now <= DAY && s.reminded[a.id] !== a.due && !forOthers(a));
    for (const a of soon.slice(0, 5)) {
      try {
        const { lastattempt } = await call(await this.token(), 'mod_assign_get_submission_status', { assignid: a.id });
        a.submitted = [lastattempt?.submission, lastattempt?.teamsubmission].some((x) => x?.status === 'submitted');
      } catch (error) { console.log(`submission status: ${error.message}`); } // remind anyway
      s.reminded[a.id] = a.due;
      if (!a.submitted) this.alert(`Due soon: ${a.code}`, `${a.name}. Due ${when(a.due)}.`, { tab: 'updates' });
    }
  }

  // ---- Alerts

  // Attendance alerts go out at once. Others that fall between 11pm and 7am wait until 7am.
  alert(title, body, { tab, now: urgent = false }) {
    const now = this.clock(), hour = malaysia(now).getUTCHours();
    let sendAt = now;
    if (!urgent && hour >= 23) sendAt = at(dateOf(now + DAY), '07:00');
    if (!urgent && hour < 7) sendAt = at(dateOf(now), '07:00');
    this.s.outbox.push({ title, body, tab, sendAt, urgent, tries: 0 });
  }

  async flush() {
    const { s } = this, now = this.clock();
    // At most 5 a minute, attendance first: the free plan limits how many requests one run can make.
    const ready = s.outbox.filter((x) => x.sendAt <= now).sort((a, b) => b.urgent - a.urgent).slice(0, 5);
    for (const x of ready) {
      const delivered = await this.push(x);
      if (delivered || !s.subs.length || ++x.tries >= 10) s.outbox = s.outbox.filter((y) => y !== x);
    }
  }

  async push({ title, body, tab }) {
    const { s } = this;
    let delivered = false;
    for (const sub of [...s.subs]) {
      try {
        const status = await send(sub, JSON.stringify({ title, body, tab }), this.env.VAPID_KEY, s.contact);
        if (status === 404 || status === 410) s.subs = s.subs.filter((y) => y !== sub);
        else if (status < 300) delivered = true;
        else console.log(`alert refused: ${status}`);
      } catch (error) { console.log(`alert failed: ${error.message}`); }
    }
    return delivered;
  }

  // ---- SPeCTRUM access key, stored encrypted

  key() {
    return crypto.subtle.importKey('raw', Buffer.from(this.env.TOKEN_KEY, 'base64'), 'AES-GCM', false, ['encrypt', 'decrypt']);
  }

  async token() {
    if (!this.s.token) throw new LoginExpired('not signed in');
    const [iv, sealed] = this.s.token.map((x) => Buffer.from(x, 'base64'));
    const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await this.key(), sealed)
      .catch(() => { throw new LoginExpired('the saved access key cannot be opened'); });
    return new TextDecoder().decode(opened);
  }

  // ---- What the user can do in the app

  async act(name, args = {}) {
    if (!Object.hasOwn(ACTIONS, name)) throw new Error('Unknown action.');
    try { return await ACTIONS[name].call(this, args); } finally { await this.save(); }
  }

  view() {
    const { s } = this, now = this.clock(), copies = new Set(); // newest first, so the newest copy is kept
    const days = [now, now + DAY].map(dateOf), today = weekday(days[0]);
    const monday = now + (today === 6 ? 2 : 1 - today) * DAY; // from Saturday, next week's
    // A weekend day is added only when it is today or tomorrow and has a class.
    const week = [...new Set([...days.filter((date) => this.on(date).length), ...[0, 1, 2, 3, 4].map((i) => dateOf(monday + i * DAY))])].sort();
    const show = (date) => ({ date, skipped: Boolean(s.skips[date]), classes: this.on(date).map((c) => ({
      id: c.id, code: c.code, kind: c.kind, cmid: c.cmid, start: c.startMs, end: c.endMs, skipped: Boolean(s.skips[c.key]), ...this.status(c, now),
    })) });
    return {
      now, auth: s.auth, name: s.name, lastOk: s.lastOk, pollError: s.pollError, days: days.map(show), week: week.map(show),
      phones: s.subs.map((x) => x.endpoint), vapid: publicKey(this.env.VAPID_KEY),
      assignments: s.assignments.filter((a) => a.due > now).sort((a, b) => a.due - b.due).map((a) => ({ ...a, other: forOthers(a) })),
      announcements: s.announcements.map((a) => ({ ...a, other: forOthers(a) })).filter((a) => a.other || (!copies.has(copyKey(a)) && copies.add(copyKey(a)))),
      classes: s.classes.map(({ id, code, kind, day, start, end, auto, item, cmid, courseid }) =>
        ({ id, code, kind, day, start, end, auto, item, missing: s.auth !== 'none' && !cmid, ended: s.auth !== 'none' && !courseid, qr: QR_COURSES.includes(code) })),
      newCourses: s.courses.filter((c) => s.choices[c.id] === 'ask'),
      items: s.items,
      materials: s.materials.map((m) => ({ ...m, other: forOthers({ ...m, body: m.section }) })),
      history: Object.values(s.marks).filter((m) => m.status !== 'waiting').sort((a, b) => b.start - a.start)
        .map((m) => ({ label: m.label, start: m.start, status: m.status, why: m.why, shown: Object.values(m.sessions) })),
    };
  }

  status(c, now) {
    const m = this.s.marks[c.key];
    const shown = Object.values(m?.sessions ?? {});
    if (QR_COURSES.includes(c.code)) return { state: 'qr' };
    if (shown.length) return { state: 'done', shown: shown.find((x) => x.toLowerCase() !== 'present') ?? 'Present', at: m.at };
    if (this.skipped(c) || m?.status === 'skipped') return { state: 'skipped' };
    if (m?.status === 'failed') return { state: 'failed', why: m.why };
    if (!c.auto) return { state: 'off' };
    if (this.s.auth !== 'ok') return { state: 'signin' };
    if (now >= c.endMs) return { state: 'ended' };
    if (now >= c.startMs) return { state: 'waiting', why: m?.why, byHand: m?.told.some((kind) => kind !== 'notopen') };
    return { state: 'upcoming' };
  }
}

const ACTIONS = {
  signinStart() {
    this.s.passport = crypto.randomUUID();
    return { url: signInUrl(this.s.passport) };
  },

  async signinFinish({ link }) {
    const { s } = this;
    const token = tokenFromLink(String(link), s.passport);
    const site = await call(token, 'core_webservice_get_site_info');
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await this.key(), new TextEncoder().encode(token));
    s.token = [iv, sealed].map((x) => Buffer.from(x).toString('base64'));
    Object.assign(s, { auth: 'ok', userid: site.userid, name: text(site.fullname), passport: null, since: this.clock(), lastPoll: 0, itemsAt: 0 });
    await this.tick();
  },

  disconnect() { Object.assign(this.s, { auth: 'none', token: null, pollError: '' }); },

  // "Not attending", for one class or, without `id`, the whole day.
  skip({ date, id, on }) {
    const now = this.clock();
    if (![dateOf(now), dateOf(now + DAY)].includes(date)) throw new Error('You can change today and tomorrow only.');
    const classes = this.on(date).filter((c) => !id || c.id === id);
    if (!classes.length) throw new Error('That class is not on this day.');
    const key = id ? classes[0].key : date;
    if (on) {
      this.s.skips[key] = true;
      this.forget(classes.map((c) => c.id));
    } else delete this.s.skips[key];
  },

  auto({ id, on }) {
    const cls = this.s.classes.find((c) => c.id === id);
    if (!cls || QR_COURSES.includes(cls.code)) throw new Error('The app cannot submit this class.');
    cls.auto = Boolean(on);
    cls.since = this.clock();
    if (!on) this.forget([id]);
  },

  addClass({ cmid, kind, day, start, end }) {
    const item = this.s.items.find((x) => x.cmid === Number(cmid));
    if (!item) throw new Error('Choose an attendance item.');
    const time = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!time.test(start) || !time.test(end) || start >= end) throw new Error('The end time must be after the start time.');
    if (!Number.isInteger(day) || day < 0 || day > 6) throw new Error('Choose a day.');
    this.s.classes.push({ id: crypto.randomUUID(), code: item.code, kind: String(kind || 'Class').slice(0, 30), day, start, end, auto: true, item: item.name, cmid: item.cmid, courseid: item.courseid, since: this.clock() });
    this.s.choices[item.courseid] = 'set';
  },

  removeClass({ id }) {
    this.s.classes = this.s.classes.filter((c) => c.id !== id);
    this.forget([id]);
  },

  ignoreCourse({ id }) { this.s.choices[id] = 'no'; },

  async checkNow() {
    Object.assign(this.s, { lastPoll: 0, itemsAt: 0 });
    await this.tick();
  },

  subscribe({ subscription: x }) {
    if (!/^https:/.test(x?.endpoint) || !x.keys?.p256dh || !x.keys?.auth) throw new Error('This phone did not allow alerts.');
    const { endpoint, keys: { p256dh, auth } } = x;
    this.s.subs = [...this.s.subs.filter((y) => y.endpoint !== endpoint), { endpoint, keys: { p256dh, auth } }].slice(-3);
  },

  async testAlert() {
    if (!(await this.push({ title: 'Alerts are working', body: 'Attendance and SPeCTRUM updates will appear like this.', tab: 'today' }))) throw new Error('The alert could not be sent. Turn alerts on again, then retry.');
  },
};
