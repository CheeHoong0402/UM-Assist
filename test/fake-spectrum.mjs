// A stand-in for SPeCTRUM. It copies how the attendance plugin lists, auto-marks and saves sessions.
import { TIMETABLE } from '../timetable.mjs';

const CODES = ['WIX1001', 'WIX1002', 'GIG1003', 'GIG1017', 'WIX1003', 'WIA1007', 'GUL1001'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const hour = (d) => `${d.getUTCHours() % 12 || 12}${d.getUTCMinutes() ? `:${String(d.getUTCMinutes()).padStart(2, '0')}` : ''}${d.getUTCHours() < 12 ? 'AM' : 'PM'}`;
const written = (start, end) => {
  const [a, b] = [start, end].map((ms) => new Date(ms + 8 * 3600_000));
  return `${DAYS[a.getUTCDay()]} ${a.getUTCDate()} ${MONTHS[a.getUTCMonth()]} ${a.getUTCFullYear()} ${hour(a)} - ${hour(b)}`;
};
const escaped = (s) => s.replaceAll('&', '&amp;');

export class FakeSpectrum {
  constructor(clock, token = 'secrettoken') {
    Object.assign(this, { clock, token, down: false, opened: [], submitted: [], calls: [], sessions: [], materials: [], assignments: [], announcements: [], done: new Set() });
    this.courses = CODES.map((code, i) => ({ id: i + 1, fullname: `${code} COURSE ${i}`, shortname: code, enddate: 0 }));
    this.items = TIMETABLE.filter((c) => c.item).map((c, i) => ({ id: 100 + i, course: CODES.indexOf(c.code) + 1, name: c.item }));
    this.items.push({ id: 200, course: 5, name: 'Attendance (Lecture: OCC 4, 5, 6, 9, 11, 12, 14)' }, { id: 201, course: 6, name: 'Tutorial Attendance OCC 3' });
  }

  // Options: opens, auto, password, subnet, statuses, lost (accepts but does not save).
  session(itemName, start, end, options = {}) {
    const s = { id: this.sessions.length + 1, cmid: this.items.find((i) => i.name === itemName).id, start: Date.parse(start), end: Date.parse(end), status: '', statuses: ['Present', 'Late', 'Absent'], ...options };
    s.opens = options.opens ? Date.parse(options.opens) : s.start;
    this.sessions.push(s);
    return s;
  }

  async handle(params) {
    if (this.down) return new Response('down', { status: 503 });
    const name = params.get('wsfunction');
    this.calls.push(name);
    if (params.get('wstoken') !== this.token) return Response.json({ exception: 'x', errorcode: 'invalidtoken', message: 'Invalid token' });
    return Response.json(this[name](params));
  }

  core_webservice_get_site_info() { return { userid: 7, fullname: 'Test Student' }; }
  core_enrol_get_users_courses() { return this.courses; }
  core_course_get_contents(p) {
    return [{ name: 'Attendance', modules: this.items.filter((i) => i.course === Number(p.get('courseid'))).map((i) => ({ id: i.id, modname: 'attendance', name: escaped(i.name) })) },
      ...this.materials.filter((m) => m.course === Number(p.get('courseid'))).map(({ id, modname, name, section, at, ...rest }) => ({ name: section, modules: [{ id, modname, name: escaped(name), contentsinfo: { lastmodified: at }, ...rest }] }))];
  }
  mod_assign_get_assignments() {
    return { courses: this.courses.map((c) => ({ id: c.id, shortname: c.shortname, assignments: this.assignments.filter((a) => a.course === c.id) })) };
  }
  mod_assign_get_submission_status(p) {
    return { lastattempt: { submission: { status: this.done.has(Number(p.get('assignid'))) ? 'submitted' : 'new' } } };
  }
  mod_forum_get_forums_by_courses() { return this.courses.map((c) => ({ id: c.id * 10, course: c.id, type: 'news' })); }
  mod_forum_get_forum_discussions(p) { return { discussions: this.announcements.filter((a) => a.course * 10 === Number(p.get('forumid'))) }; }

  tool_mobile_get_content(p) {
    const a = {};
    for (let i = 0; p.has(`args[${i}][name]`); i++) a[p.get(`args[${i}][name]`)] = p.get(`args[${i}][value]`);
    const now = this.clock(), session = this.sessions.find((s) => s.id === Number(a.sessid));
    const message = (key) => `<span class="messages"><ion-label>{{ 'plugin.mod_attendance.${key}' | translate }}</ion-label></span>`;
    let html = '';
    if (p.get('method') === 'mobile_user_form') {
      html = (session.password ? '<ion-input type="text" name="studentpass">' : '') + session.statuses.map((s, i) => `<ion-radio value="${i + 9}">${s}</ion-radio>`).join('');
    } else {
      this.opened.push({ cmid: Number(a.cmid), at: now });
      for (const s of this.sessions.filter((x) => x.cmid === Number(a.cmid) && now >= x.opens && now < x.end)) {
        if (!s.status && s.auto) s.status = 'Present';
        if (!s.status && s === session && a.status) {
          this.submitted.push({ id: s.id, status: s.statuses[a.status - 9], at: now });
          if (!s.lost) s.status = s.statuses[a.status - 9];
        }
        if (s.subnet) html += message('subnetwrong');
        const button = s.status || s.subnet ? '' : `<ion-button [args]="{cmid: ${s.cmid}, courseid: 1, sessid: ${s.id}, timestamp: 1}">`;
        html += `<ion-item>\n<ion-label>\n<h2>${written(s.start, s.end)}</h2>\n<h3></h3>\n<h3>${s.status}</h3>\n${button}</ion-label>\n</ion-item>`;
      }
    }
    return { templates: [{ id: 'main', html }] };
  }
}
