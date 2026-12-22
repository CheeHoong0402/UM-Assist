const main = document.querySelector('#main'), tabs = document.querySelector('#tabs');
const notice = document.querySelector('#notice'), sheet = document.querySelector('#sheet');
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SITE = 'https://spectrum.um.edu.my';
let view, noticeTimer;
const stamped = new Set(); // stamps already shown, so each is pressed on only once

// Text is always added as text, never as HTML, because much of it comes from SPeCTRUM.
function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'style') node.style.setProperty(...value);
    else if (value === true) node.setAttribute(key, '');
    else if (value !== false && value != null) node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((x) => x || x === 0));
  return node;
}

const ICONS = {
  today: 'M4 9.5h16M8 3v4M16 3v4M6.5 5h11A2.5 2.5 0 0 1 20 7.5v10a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5v-10A2.5 2.5 0 0 1 6.5 5ZM9 14.5l2.2 2.2L15.5 12.5',
  updates: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15L6 16.5ZM10 21h4M12 5V3.5',
  settings: 'M4 7h10M18 7h2M4 12h2M10 12h10M4 17h8M16 17h4M16 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM14 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  next: 'M9 5l7 7-7 7',
  refresh: 'M20 11.5A8 8 0 1 0 18 17M20 5v6.5h-6.5',
  done: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8 12.5l2.8 2.8L16 9.5',
  todo: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z',
  remove: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8 12h8',
};
function icon(name, look) {
  const make = (tag) => document.createElementNS('http://www.w3.org/2000/svg', tag);
  const svg = make('svg'), path = make('path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  if (look) svg.setAttribute('class', look);
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

const format = (options) => {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', ...options });
  return (ms) => f.format(ms);
};
const time = format({ hour: 'numeric', minute: '2-digit', hour12: true });
const clock = (ms) => time(ms).replace(':00', '').replace(/\s/g, '').toLowerCase();
const clockOf = (hhmm) => clock(Date.parse(`2026-01-01T${hhmm}:00+08:00`));
const weekday = format({ weekday: 'long' }), dayMonth = format({ day: 'numeric', month: 'long' });
const shortDay = format({ weekday: 'short', day: 'numeric', month: 'short' });
const shortWeekday = format({ weekday: 'short' }), dayNumber = format({ day: 'numeric' }), month = format({ month: 'short' });
const noon = (date) => Date.parse(`${date}T12:00:00+08:00`);
const className = (c) => `${c.code} ${c.kind.toLowerCase()}`;

// Each course keeps one colour. There are seven, set in app.css.
function tone(code) {
  const at = [...new Set(view.classes.map((c) => c.code))].indexOf(code);
  return at < 0 ? '' : String(at % 7);
}

// Messages go inside an open form, because the form covers everything else.
function tell(message) {
  const spot = sheet.open ? sheet.querySelector('[role=alert]') : notice;
  spot.textContent = message;
  if (sheet.open) return spot.scrollIntoView({ block: 'nearest' });
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.textContent = ''; }, 5000);
}

async function api(name, args = {}) {
  let response;
  try {
    response = await fetch(`/api/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args) });
  } catch { throw new Error('No connection. Check your internet and try again.'); }
  const reply = await response.json().catch(() => ({ error: 'The app is not responding. Try again in a minute.' }));
  if (response.status === 401 && name !== 'login') { view = null; sheet.close(); draw(); }
  if (reply.error) throw new Error(reply.error);
  if (reply.view) view = reply.view;
  return reply.result;
}

// Runs an action from a button, switch or form, then redraws. After an error a form keeps what was typed.
const run = (work, done) => async (event) => {
  if (event.type !== 'change') event.preventDefault();
  const control = event.submitter ?? event.currentTarget;
  control.disabled = true;
  try {
    await work(event);
    draw();
    if (done) tell(done);
  } catch (error) {
    tell(error.message);
    if (event.type === 'change') draw(); // puts the switch back
  } finally { control.disabled = false; }
};
const toggle = (id, checked, work) => h('input', { id, type: 'checkbox', role: 'switch', checked, onchange: run((e) => work(e.target.checked)) });

function openSheet(title, ...content) {
  notice.textContent = '';
  sheet.replaceChildren(
    h('div', { class: 'top' }, h('h2', { id: 'sheet-title' }, title), h('button', { class: 'plain', onclick: () => sheet.close() }, 'Cancel')),
    h('p', { role: 'alert' }), ...content.flat());
  sheet.showModal();
  sheet.scrollTop = 0;
}

// ---- Grouped lists

const group = (title, rows, action) => h('section', { class: 'group' },
  h('header', {}, h('h2', {}, title), action),
  h('ul', { class: 'rows' }, rows.filter(Boolean).map((row) => h('li', {}, row))));
const button = (label, onclick, look = '') => h('button', { class: `item ${look}`, onclick }, label);
const empty = (words) => h('p', { class: 'empty' }, words);

// ---- Today

let shownDate = null; // null follows today, or Monday at the weekend

// Shown only where the class is not simply handled by the app.
const LABELS = { failed: 'Not marked', skipped: 'Not attending', off: 'Mark it yourself', ended: 'Not marked by the app', qr: 'Scan QR code' };

function classRow(c, day) {
  const id = `${day.date}|${c.id}`, now = view.now >= c.start && view.now < c.end;
  const fresh = c.state === 'done' && !stamped.has(id);
  if (fresh) stamped.add(id);
  const look = { qr: 'yours', off: 'yours', ended: 'yours', skipped: 'skipped', failed: 'failed' }[c.state];
  const byHand = c.cmid && day.date === view.days[0].date && view.now >= c.start && (['failed', 'off', 'ended'].includes(c.state) || (c.state === 'waiting' && c.byHand));
  return h('li', { class: look, 'data-tone': tone(c.code), style: ['--h', (c.end - c.start) / 3_600_000] },
    h('div', { class: 'hours' }, h('span', {}, clock(c.start)), h('span', {}, clock(c.end))),
    h('div', { class: 'paper' },
      h('div', {},
        h('div', { class: 'head' }, h('h3', {}, className(c)), now && h('span', { class: 'now' }, 'Now')),
        LABELS[c.state] && h('p', {}, LABELS[c.state])),
      c.state === 'done' && h('div', { class: `stamp${fresh ? ' fresh' : ''}${c.shown === 'Present' ? '' : ' wrong'}` }, c.shown, h('small', {}, clock(c.at))),
      byHand && h('a', { class: `button${c.state === 'failed' ? ' danger' : ''}`, href: `${SITE}/mod/attendance/view.php?id=${c.cmid}`, target: '_blank', rel: 'noopener' }, 'Mark it on SPeCTRUM')));
}

// Shown until both steps are done.
function setup() {
  if (view.auth === 'expired') {
    return h('div', { class: 'notice bad' }, h('h3', {}, 'Your SPeCTRUM sign-in has expired'), h('p', {}, 'Attendance is not being marked until you sign in again.'),
      h('button', { class: 'main', onclick: startSignIn }, 'Sign in again'));
  }
  const signedIn = view.auth === 'ok', alerted = view.phones.length > 0;
  if (signedIn && alerted) return null;
  const step = (done, title, onclick) => h(done ? 'div' : 'button', { class: 'item', ...(done ? {} : { onclick }) },
    icon(done ? 'done' : 'todo', done ? 'good' : ''), h('span', { class: 'words' }, h('h3', {}, title), done && h('p', { class: 'soft' }, 'Done')), !done && icon('next', 'next'));
  return group('Finish setting up', [
    step(signedIn, 'Sign in to SPeCTRUM', startSignIn),
    step(alerted, 'Turn on alerts', startAlerts),
  ]);
}

const newCourses = () => view.newCourses.map((c) => h('div', { class: 'notice' },
  h('h3', {}, `New course: ${c.code}`), h('p', {}, `Should the app mark your attendance for ${c.name}? Nothing is marked until you choose.`),
  h('div', { class: 'actions' }, h('button', { class: 'main', onclick: () => addClass(c.id) }, 'Set it up'),
    h('button', { onclick: run(() => api('ignoreCourse', { id: c.id })) }, 'No, I will do it'))));

function today() {
  const [now, next] = view.days.map((d) => d.date), steps = setup();
  const first = view.week.find((d) => d.date >= now), day = view.week.find((d) => d.date === shownDate) ?? first;
  const near = { [now]: 'Today, ', [next]: 'Tomorrow, ' }[day.date] ?? '';
  const pick = (d) => h('button', { id: `day-${d.date}`, 'aria-label': shortDay(noon(d.date)), 'aria-pressed': String(d === day), 'aria-current': d.date === now && 'date',
    onclick: () => { shownDate = d === first ? null : d.date; draw(); } }, h('small', {}, shortWeekday(noon(d.date))), dayNumber(noon(d.date)));
  return [
    h('div', { class: 'top' }, h('div', {}, h('h1', {}, weekday(noon(day.date))), h('p', { class: 'soft' }, near + dayMonth(noon(day.date))))),
    view.auth === 'expired' && steps,
    newCourses(),
    h('div', { class: 'segments' }, view.week.map(pick)),
    view.auth === 'none' && steps,
    day.classes.length ? h('ol', { class: 'day' }, day.classes.map((c) => classRow(c, day))) : h('div', { class: 'rows' }, empty('No classes')),
    view.auth === 'ok' && steps,
  ];
}

// ---- Updates

function timeLeft(ms) {
  const hours = Math.floor((ms - view.now) / 3_600_000);
  if (hours < 1) return 'Less than an hour left';
  return hours < 48 ? `${hours} ${hours === 1 ? 'hour' : 'hours'} left` : `${Math.floor(hours / 24)} days left`;
}

function assignment(a) {
  const look = a.submitted ? 'good' : a.due - view.now < 86_400_000 ? 'bad' : '';
  return h('a', { class: 'item', 'data-tone': tone(a.code), href: `${SITE}/mod/assign/view.php?id=${a.cmid}`, target: '_blank', rel: 'noopener' },
    h('span', { class: 'date' }, dayNumber(a.due), h('small', {}, month(a.due))),
    h('span', { class: 'words' }, h('h3', {}, a.name), h('p', { class: 'soft' }, `${a.code}, ${shortDay(a.due)} at ${clock(a.due)}`),
      h('p', { class: `soft ${look}` }, a.submitted ? 'Submitted' : timeLeft(a.due))),
    icon('next', 'next'));
}

const announcement = (a) => h('details', { 'data-tone': tone(a.code) },
  h('summary', { class: 'item' }, h('span', { class: 'chip' }),
    h('span', { class: 'words' }, h('h3', {}, a.title), h('p', { class: 'soft' }, `${a.code}, ${shortDay(a.at)}`)), icon('next', 'next')),
  h('div', { class: 'body' }, h('p', {}, a.body), h('a', { href: `${SITE}/mod/forum/discuss.php?d=${a.id}`, target: '_blank', rel: 'noopener' }, 'Open in SPeCTRUM')));

const material = (m) => h('a', { class: 'item', 'data-tone': tone(m.code), href: `${SITE}/mod/${m.type}/view.php?id=${m.cmid}`, target: '_blank', rel: 'noopener' },
  h('span', { class: 'chip' }),
  h('span', { class: 'words' }, h('h3', {}, m.name), h('p', { class: 'soft' }, [m.code, m.section, m.at && shortDay(m.at)].filter(Boolean).join(', '))), icon('next', 'next'));

const RESULTS = { done: (m) => m.shown.join(', '), failed: () => 'Not marked', skipped: () => 'Not attending' };
function past(m) {
  const wrong = m.status === 'failed' || m.shown.some((x) => x !== 'Present');
  return h('div', { class: 'item' }, h('span', { class: 'words' }, h('h3', {}, m.label), h('p', { class: 'soft' }, `${shortDay(m.start)} at ${clock(m.start)}`),
    h('p', { class: `soft ${wrong ? 'bad' : m.status === 'done' ? 'good' : ''}` }, RESULTS[m.status](m))));
}

// Set aside, not removed, because a title can be misread.
function otherGroups(rows) {
  return rows.length > 0 && group('For other groups', [h('details', {},
    h('summary', { class: 'item' }, h('span', { class: 'words' }, `${rows.length} ${rows.length === 1 ? 'update' : 'updates'} not for your group`), icon('next', 'next')),
    h('ul', { class: 'rows' }, rows.map((row) => h('li', {}, row))))]);
}

const mine = (list) => list.filter((x) => !x.other), others = (list) => list.filter((x) => x.other);

let category = 'all'; // what the Updates screen shows
const CATEGORIES = [['deadlines', 'Deadlines'], ['announcements', 'Announcements'], ['materials', 'Materials'], ['attendance', 'Attendance record']];

function updates() {
  const lists = {
    deadlines: [view.assignments, assignment, 'No deadlines coming up.'], announcements: [view.announcements, announcement, 'No announcements yet.'],
    materials: [view.materials, material, 'No materials yet.'], attendance: [view.history, past, 'Nothing yet.'],
  };
  const shown = CATEGORIES.filter(([id]) => category === 'all' || category === id).map(([id, name]) => [id, name, ...lists[id]]);
  return [
    h('div', { class: 'top' },
      h('div', {}, h('h1', {}, 'Updates'), h('p', { class: `soft${view.pollError ? ' bad' : ''}` }, view.pollError || (view.lastOk ? `Checked at ${clock(view.lastOk)}` : 'Not checked yet'))),
      view.auth === 'ok' && h('button', { class: 'round', id: 'check', 'aria-label': 'Check SPeCTRUM now', onclick: run(async () => { await api('checkNow'); if (!view.pollError) tell('Up to date.'); }) }, icon('refresh'))),
    h('label', { class: 'field' }, 'Show', h('select', { id: 'category', onchange: (e) => { category = e.target.value; draw(); } },
      [['all', 'Everything'], ...CATEGORIES].map(([id, name]) => h('option', { value: id, selected: id === category }, name)))),
    shown.map(([id, name, list, row, none]) => {
      const rows = mine(list), more = category === 'all' && rows.length > 6;
      return group(name, rows.length ? [...(more ? rows.slice(0, 6) : rows).map(row), more && button(`Show all ${rows.length}`, () => { category = id; draw(); scrollTo(0, 0); })]
        : [empty(view.auth === 'none' ? 'Sign in to SPeCTRUM to see this.' : none)]);
    }),
    otherGroups(shown.flatMap(([, , list, row]) => others(list).map(row))),
  ];
}

// ---- Settings

let removing = false;

// Today and tomorrow only, because that is as far ahead as the app can skip.
function notAttending() {
  const rows = view.days.flatMap((day, index) => {
    const name = ['Today', 'Tomorrow'][index];
    const classes = day.classes.filter((c) => ['upcoming', 'waiting', 'skipped', 'signin'].includes(c.state) && view.now < c.end);
    if (!classes.length && !day.skipped) return [];
    const row = (key, title, when, on, args, code) => h('label', { class: 'item switch', 'data-tone': code ? tone(code) : null }, code && h('span', { class: 'chip' }),
      h('span', { class: 'words' }, h('h3', {}, title), when && h('p', { class: 'soft' }, when)), toggle(`skip-${key}`, on, (value) => api('skip', { date: day.date, on: value, ...args })));
    return [
      row(day.date, `${name}, all day`, null, day.skipped, {}),
      ...(day.skipped ? [] : classes.map((c) => row(`${day.date}|${c.id}`, className(c), `${name} at ${clock(c.start)}`, c.skipped, { id: c.id }, c.code))),
    ];
  });
  return group('Not attending', rows.length ? rows : [empty('No classes left today or tomorrow')]);
}

const startSignIn = run(async () => {
  const { url } = await api('signinStart');
  openSheet('Sign in to SPeCTRUM',
    h('ol', { class: 'steps' },
      h('li', {}, 'Open SPeCTRUM and sign in as usual. If it offers to open an app, cancel that.'),
      h('li', {}, 'On the last page, press and hold “Click here if the app does not open automatically”, then choose Copy Link. On a computer, right-click it and copy the link address.'),
      h('li', {}, 'Come back here and paste the link. Do not share it: it gives access to your account.')),
    h('form', { onsubmit: run(async (e) => { await api('signinFinish', { link: e.target.link.value }); sheet.close(); }, 'Signed in to SPeCTRUM.') },
      h('a', { class: 'button', href: url, target: '_blank', rel: 'noopener' }, 'Open SPeCTRUM'),
      h('label', { class: 'field' }, 'Copied link', h('input', { name: 'link', type: 'password', autocomplete: 'off', required: true })),
      h('button', { class: 'main' }, 'Finish sign-in')));
});

function spectrum() {
  if (view.auth !== 'ok') {
    return group('SPeCTRUM', [button(view.auth === 'expired' ? 'Sign in again' : 'Sign in to SPeCTRUM', startSignIn)]);
  }
  const disconnect = run(async () => { if (confirm('Disconnect SPeCTRUM? The app will stop marking attendance.')) await api('disconnect'); });
  return group('SPeCTRUM', [
    h('div', { class: 'item' }, 'Signed in as', h('span', { class: 'words value' }, view.name)),
    button('Sign in again', startSignIn), button('Disconnect', disconnect, 'bad'),
  ]);
}

const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
let phone; // this device's alert address, if alerts are on

async function alertsOn() {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Alerts are blocked. Allow them in your phone’s Settings, under Notifications.');
  const worker = await navigator.serviceWorker.ready;
  const key = Uint8Array.from(atob(view.vapid.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  await (await worker.pushManager.getSubscription())?.unsubscribe(); // it may belong to an older setup
  const subscription = (await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })).toJSON();
  await api('subscribe', { subscription });
  phone = subscription.endpoint;
  await api('testAlert');
}

function startAlerts(event) {
  if ('PushManager' in window) return run(alertsOn, 'Alerts are on.')(event);
  if (installed()) return tell('This device cannot receive alerts. They need iOS 16.4 or later.');
  openSheet('Add it to your Home Screen', h('p', { class: 'lead' }, 'iPhones only allow alerts from apps on the Home Screen.'),
    h('ol', { class: 'steps' }, h('li', {}, 'Open this page in Safari.'), h('li', {}, 'Tap Share, then Add to Home Screen.'),
      h('li', {}, 'Open UM Assist from its new icon, enter your app code, then turn on alerts.')));
}

const alerts = () => (phone && view.phones.includes(phone)
  ? group('Alerts', [h('div', { class: 'item' }, 'This device', h('span', { class: 'words value' }, 'On')), button('Send a test alert', run(() => api('testAlert'), 'Test alert sent.'))])
  : group('Alerts', [button('Turn on alerts', startAlerts)]));

function classSettings(c) {
  const lost = c.missing && !c.qr && !c.ended;
  const note = c.qr ? 'QR code' : c.ended ? 'This course is no longer current' : lost ? `“${c.item}” was not found on SPeCTRUM` : c.item;
  const words = h('span', { class: 'words' }, h('h3', {}, className(c)),
    h('p', { class: 'soft' }, `${DAYS[c.day]}, ${clockOf(c.start)} to ${clockOf(c.end)}`), h('p', { class: `soft${lost ? ' bad' : ''}` }, note));
  if (removing) {
    const remove = run(async () => { if (confirm(`Remove ${className(c)} from your timetable?`)) await api('removeClass', { id: c.id }); });
    return h('div', { class: 'item' }, h('button', { class: 'remove', 'aria-label': `Remove ${className(c)}`, onclick: remove }, icon('remove')), words);
  }
  return h(c.qr ? 'div' : 'label', { class: 'item', 'data-tone': tone(c.code) }, h('span', { class: 'chip' }), words,
    !c.qr && toggle(`auto-${c.id}`, c.auto, (on) => api('auto', { id: c.id, on })));
}

function addClass(course) {
  if (!view.items.length) return tell('Sign in to SPeCTRUM first.');
  const items = view.items.filter((i) => !course || i.courseid === course);
  const field = (label, control) => h('label', { class: 'field' }, label, control);
  const save = async (e) => {
    const f = e.target.elements;
    await api('addClass', { cmid: f.cmid.value, kind: f.kind.value, day: Number(f.day.value), start: f.start.value, end: f.end.value });
    sheet.close();
  };
  openSheet('Add a class', h('form', { onsubmit: run(save, 'Class added.') },
    field('Your attendance item on SPeCTRUM', h('select', { name: 'cmid', required: true }, h('option', { value: '' }, 'Choose one'),
      items.map((i) => h('option', { value: i.cmid }, `${i.code}: ${i.name} (${i.section})`)))),
    h('p', { class: 'soft' }, 'Choose the one for your own group.'),
    h('div', { class: 'pair' },
      field('Type', h('select', { name: 'kind' }, ['Lecture', 'Tutorial', 'Lab', 'Online class'].map((k) => h('option', {}, k)))),
      field('Day', h('select', { name: 'day' }, [1, 2, 3, 4, 5, 6, 0].map((d) => h('option', { value: String(d) }, DAYS[d]))))),
    h('div', { class: 'pair' },
      field('Starts', h('input', { name: 'start', type: 'time', required: true })),
      field('Ends', h('input', { name: 'end', type: 'time', required: true }))),
    h('button', { class: 'main' }, 'Add class')));
}

const settings = () => [
  h('div', { class: 'top' }, h('h1', {}, 'Settings')),
  newCourses(), notAttending(), spectrum(), alerts(),
  group('Classes marked for you', [...view.classes.map(classSettings), button('Add a class', () => addClass())],
    h('button', { class: 'plain', id: 'edit', onclick: () => { removing = !removing; draw(); } }, removing ? 'Done' : 'Edit')),
];

// ---- Frame

const login = () => [h('div', { class: 'welcome' },
  h('img', { src: '/icon-180.png', alt: '' }), h('h1', {}, 'UM Assist'), h('p', {}, 'Enter the app code you were shown when you set this up.'),
  h('form', { onsubmit: run(async (e) => { await api('login', { code: e.target.code.value }); await api('view'); }) },
    h('label', { class: 'field' }, 'App code', h('input', { name: 'code', autocomplete: 'current-password', autocapitalize: 'none', spellcheck: 'false', required: true })),
    h('button', { class: 'main' }, 'Open UM Assist')))];

const SCREENS = { today, updates, settings };
const screen = () => (Object.hasOwn(SCREENS, location.hash.slice(1)) ? location.hash.slice(1) : 'today');

function draw() {
  tabs.hidden = !view;
  for (const link of tabs.children) link.hash === `#${screen()}` ? link.setAttribute('aria-current', 'page') : link.removeAttribute('aria-current');
  const focused = main.contains(document.activeElement) && document.activeElement.id;
  main.replaceChildren(...(view ? SCREENS[screen()]() : login()).flat(3).filter(Boolean));
  const again = focused && document.getElementById(focused);
  // An iPhone opens a dropdown whenever it gets focus, so on touch screens it is left alone.
  if (again && !(again.matches('select') && matchMedia('(pointer: coarse)').matches)) again.focus({ preventScroll: true });
}

async function refresh() {
  try { await api('view'); } catch (error) {
    if (view || error.message !== 'Enter your app code.') tell(error.message);
  }
  draw();
}

// Redrawing would clear a half-filled form or close an announcement being read.
const busy = () => Boolean(document.hidden || sheet.open || main.querySelector('form, details[open]'));

for (const link of tabs.children) link.prepend(icon(link.hash.slice(1)));
sheet.addEventListener('click', (event) => { // a tap outside the form closes it
  if (event.target === sheet && event.clientY < sheet.getBoundingClientRect().top) sheet.close();
});
addEventListener('hashchange', () => { removing = false; draw(); scrollTo(0, 0); });
document.addEventListener('visibilitychange', () => { if (!busy()) refresh(); });
setInterval(() => { if (view && !busy()) refresh(); }, 60_000);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js');
  navigator.serviceWorker.addEventListener('message', ({ data }) => { sheet.close(); category = 'all'; location.hash = data; refresh(); });
  navigator.serviceWorker.ready.then(async (worker) => {
    phone = (await worker.pushManager?.getSubscription())?.endpoint;
    if (view && !busy()) draw();
  });
}
refresh();
