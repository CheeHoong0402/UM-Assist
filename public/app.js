const main = document.querySelector('#main'), tabs = document.querySelector('#tabs'), notice = document.querySelector('#notice');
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

const format = (options) => {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', ...options });
  return (ms) => f.format(ms);
};
const time = format({ hour: 'numeric', minute: '2-digit', hour12: true });
const clock = (ms) => time(ms).replace(':00', '').replace(/\s/g, '').toLowerCase();
const clockOf = (hhmm) => clock(Date.parse(`2026-01-01T${hhmm}:00+08:00`));
const longDay = format({ weekday: 'long', day: 'numeric', month: 'long' });
const shortDay = format({ weekday: 'short', day: 'numeric', month: 'short' });
const dayNumber = format({ day: 'numeric' }), month = format({ month: 'short' });
const noon = (date) => Date.parse(`${date}T12:00:00+08:00`);
const className = (c) => `${c.code} ${c.kind.toLowerCase()}`;

function tell(message) {
  notice.textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.textContent = ''; }, 5000);
}

async function api(name, args = {}) {
  let response;
  try {
    response = await fetch(`/api/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args) });
  } catch { throw new Error('No connection. Check your internet and try again.'); }
  const reply = await response.json().catch(() => ({ error: 'The app is not responding. Try again in a minute.' }));
  if (response.status === 401 && name !== 'login') { view = null; draw(); }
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
const toggle = (checked, work) => h('input', { type: 'checkbox', role: 'switch', checked, onchange: run((e) => work(e.target.checked)) });

// ---- Today

const STATES = {
  upcoming: () => 'Present will be submitted when class starts.',
  waiting: (c) => (c.why ? `${c.why} Still trying.` : 'Submitting now.'),
  failed: (c) => `Not submitted. ${c.why ?? ''}`,
  skipped: () => 'Nothing will be submitted.',
  off: () => 'Mark this one yourself. Automatic submission is off.',
  qr: () => 'Scan the QR code in class yourself.',
  signin: () => 'Sign in to SPeCTRUM so the app can submit this.',
  ended: () => 'Not submitted by the app.',
  done: () => '',
};

function classRow(c, day) {
  const id = `${day.date}|${c.id}`, note = STATES[c.state](c);
  const fresh = c.state === 'done' && !stamped.has(id);
  if (fresh) stamped.add(id);
  const canSkip = ['upcoming', 'waiting', 'skipped', 'signin'].includes(c.state) && view.now < c.end && !day.skipped;
  const look = [view.now >= c.start && view.now < c.end && 'now', c.state === 'failed' && 'failed', c.state === 'skipped' && 'off'];
  return h('li', { class: look.filter(Boolean).join(' '), style: ['--h', (c.end - c.start) / 3_600_000] },
    h('div', { class: 'time' }, h('span', {}, clock(c.start)), h('span', {}, clock(c.end))),
    h('div', { class: 'class' },
      h('div', {}, h('h3', {}, className(c)), note && h('p', { class: `soft${c.state === 'failed' ? ' bad' : ''}` }, note)),
      c.state === 'done' && h('div', { class: `stamp${fresh ? ' fresh' : ''}${c.shown === 'Present' ? '' : ' bad'}` }, c.shown, h('small', {}, clock(c.at))),
      canSkip && h('label', { class: 'switch soft' }, 'Not attending', toggle(c.skipped, (on) => api('skip', { date: day.date, id: c.id, on })))));
}

function dayBlock(day) {
  const left = day.classes.some((c) => view.now < c.end && ['upcoming', 'waiting', 'skipped', 'signin'].includes(c.state));
  return [
    day.classes.length ? h('ol', { class: 'timetable' }, day.classes.map((c) => classRow(c, day))) : h('p', { class: 'soft' }, 'No classes.'),
    (left || day.skipped) && h('label', { class: 'switch' }, 'Not attending all day', toggle(day.skipped, (on) => api('skip', { date: day.date, on }))),
  ];
}

function today() {
  const [first, second] = view.days;
  return [
    h('h1', {}, longDay(noon(first.date))),
    h('p', { class: `soft${view.pollError ? ' bad' : ''}` }, view.pollError || (view.lastOk ? `SPeCTRUM last checked at ${clock(view.lastOk)}.` : 'SPeCTRUM has not been checked yet.')),
    view.auth !== 'ok' && h('div', { class: 'message bad' },
      h('p', {}, view.auth === 'expired' ? 'Your SPeCTRUM sign-in has expired, so attendance is not being submitted.' : 'Sign in to SPeCTRUM to start submitting attendance.'),
      h('a', { class: 'button main', href: '#settings' }, 'Go to sign-in')),
    view.newCourses.length > 0 && h('div', { class: 'message' },
      h('p', {}, `New course: ${view.newCourses.map((c) => c.code).join(', ')}. Nothing is submitted for it until you set it up.`),
      h('a', { href: '#settings' }, 'Set it up in Settings')),
    !view.phones.length && view.auth === 'ok' && h('div', { class: 'message' },
      h('p', {}, 'Alerts are off, so you will not hear if attendance fails.'), h('a', { href: '#settings' }, 'Turn on alerts in Settings')),
    dayBlock(first),
    h('h2', {}, `Tomorrow, ${shortDay(noon(second.date))}`),
    dayBlock(second),
  ];
}

// ---- Updates

function timeLeft(ms) {
  const hours = Math.floor((ms - view.now) / 3_600_000);
  if (hours < 1) return 'Less than an hour left';
  return hours < 48 ? `${hours} ${hours === 1 ? 'hour' : 'hours'} left` : `${Math.floor(hours / 24)} days left`;
}

const assignment = (a) => h('li', {}, h('a', { class: 'due', href: `${SITE}/mod/assign/view.php?id=${a.cmid}`, target: '_blank', rel: 'noopener' },
  h('div', { class: 'day' }, dayNumber(a.due), h('small', {}, month(a.due))),
  h('div', {}, h('h3', {}, a.name), h('p', { class: 'soft' }, `${a.code}, due ${shortDay(a.due)} at ${clock(a.due)}`),
    h('p', { class: `soft${!a.submitted && a.due - view.now < 86_400_000 ? ' bad' : ''}` }, a.submitted ? 'Submitted' : timeLeft(a.due)))));

const announcement = (a) => h('li', {}, h('details', {},
  h('summary', {}, h('h3', {}, a.title), h('p', { class: 'soft' }, `${a.code}, ${shortDay(a.at)}`)),
  h('p', { class: 'body' }, a.body),
  h('a', { href: `${SITE}/mod/forum/discuss.php?d=${a.id}`, target: '_blank', rel: 'noopener' }, 'Open in SPeCTRUM')));

const updates = () => [
  h('h1', {}, 'Updates'),
  h('div', { class: 'row' },
    h('span', { class: `soft${view.pollError ? ' bad' : ''}` }, view.pollError || (view.lastOk ? `Last checked at ${clock(view.lastOk)}.` : 'Not checked yet.')),
    view.auth === 'ok' && h('button', { class: 'quiet', onclick: run(() => api('checkNow')) }, 'Check now')),
  h('h2', {}, 'Assignments due'),
  view.assignments.length ? h('ul', { class: 'list' }, view.assignments.map(assignment)) : h('p', { class: 'soft' }, 'No deadlines coming up.'),
  h('h2', {}, 'Announcements'),
  view.announcements.length ? h('ul', { class: 'list' }, view.announcements.map(announcement)) : h('p', { class: 'soft' }, 'No announcements yet.'),
];

// ---- Settings

let signInUrl, editing; // which form is open on this screen

function signIn() {
  const start = run(async () => { signInUrl = (await api('signinStart')).url; });
  if (signInUrl) {
    return [
      h('ol', { class: 'steps' },
        h('li', {}, 'Open SPeCTRUM and sign in as usual. If it offers to open an app, cancel that.'),
        h('li', {}, 'On the last page, press and hold “Click here if the app does not open automatically”, then choose Copy Link. On a computer, right-click it and copy the link address.'),
        h('li', {}, 'Come back here and paste the link. Do not share it: it gives access to your account.')),
      h('form', { onsubmit: run(async (e) => { await api('signinFinish', { link: e.target.link.value }); signInUrl = null; }, 'Signed in to SPeCTRUM.') },
        h('a', { class: 'button', href: signInUrl, target: '_blank', rel: 'noopener' }, 'Open SPeCTRUM'),
        h('label', {}, 'Copied link', h('input', { name: 'link', type: 'password', autocomplete: 'off', required: true })),
        h('div', { class: 'row' }, h('button', { class: 'main' }, 'Finish sign-in'),
          h('button', { type: 'button', class: 'quiet', onclick: run(() => { signInUrl = null; }) }, 'Cancel'))),
    ];
  }
  if (view.auth === 'ok') {
    const disconnect = async () => { if (confirm('Disconnect SPeCTRUM? The app will stop submitting attendance.')) await api('disconnect'); };
    return [h('p', {}, `Signed in as ${view.name}.`),
      h('div', { class: 'row' }, h('button', { onclick: start }, 'Sign in again'), h('button', { class: 'quiet', onclick: run(disconnect) }, 'Disconnect'))];
  }
  return [h('p', {}, view.auth === 'expired' ? 'Your sign-in has expired. Sign in again to keep submitting attendance.' : 'Connect your SPeCTRUM account. The app never sees your password.'),
    h('button', { class: 'main', onclick: start }, 'Sign in to SPeCTRUM')];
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

function alerts() {
  if (!('PushManager' in window)) {
    return h('p', {}, installed() ? 'This device cannot receive alerts. They need iOS 16.4 or later.'
      : 'On your iPhone, open this page in Safari, tap Share, then Add to Home Screen. Open the app from there to turn on alerts.');
  }
  if (phone && view.phones.includes(phone)) {
    return [h('p', {}, 'Alerts are on for this device. Attendance alerts always come through. Others that arrive after 11pm wait until 7am.'),
      h('button', { onclick: run(() => api('testAlert'), 'Test alert sent.') }, 'Send a test alert')];
  }
  return [h('p', {}, 'Get told when attendance is submitted or fails, and when SPeCTRUM has something new.'),
    h('button', { class: 'main', onclick: run(alertsOn, 'Alerts are on.') }, 'Turn on alerts')];
}

function classSettings(c) {
  const lost = c.missing && !c.qr && !c.ended;
  const note = c.qr ? 'Uses a QR code, so the app never touches it.' : c.ended ? 'This course is no longer current.' : lost ? `“${c.item}” was not found on SPeCTRUM.` : c.item;
  const remove = async () => { if (confirm(`Remove ${className(c)} from your timetable?`)) await api('removeClass', { id: c.id }); };
  const about = h('span', {}, h('h3', {}, className(c)), h('p', { class: 'soft' }, `${DAYS[c.day]}, ${clockOf(c.start)} to ${clockOf(c.end)}`));
  return h('li', {},
    c.qr ? about : h('label', { class: 'switch' }, about, toggle(c.auto, (on) => api('auto', { id: c.id, on }))),
    h('p', { class: `soft${lost ? ' bad' : ''}` }, note),
    editing === 'remove' && h('button', { class: 'quiet bad', onclick: run(remove) }, 'Remove'));
}

function addClass() {
  const items = view.items.filter((i) => !editing.course || i.courseid === editing.course);
  const field = (label, control) => h('label', {}, label, control);
  const save = async (e) => {
    const f = e.target.elements;
    await api('addClass', { cmid: f.cmid.value, kind: f.kind.value, day: Number(f.day.value), start: f.start.value, end: f.end.value });
    editing = null;
  };
  return h('form', { onsubmit: run(save, 'Class added.') },
    field('Your attendance item on SPeCTRUM', h('select', { name: 'cmid', required: true }, h('option', { value: '' }, 'Choose one'),
      items.map((i) => h('option', { value: i.cmid }, `${i.code}: ${i.name} (${i.section})`)))),
    h('p', { class: 'soft' }, 'Choose the one for your own group. The app marks you present there every week.'),
    h('div', { class: 'pair' },
      field('Type', h('select', { name: 'kind' }, ['Lecture', 'Tutorial', 'Lab', 'Online class'].map((k) => h('option', {}, k)))),
      field('Day', h('select', { name: 'day' }, [1, 2, 3, 4, 5, 6, 0].map((d) => h('option', { value: String(d) }, DAYS[d]))))),
    h('div', { class: 'pair' },
      field('Starts', h('input', { name: 'start', type: 'time', required: true })),
      field('Ends', h('input', { name: 'end', type: 'time', required: true }))),
    h('div', { class: 'row' }, h('button', { class: 'main' }, 'Add class'),
      h('button', { type: 'button', class: 'quiet', onclick: run(() => { editing = null; }) }, 'Cancel')));
}

function newCourse(c) {
  return h('div', { class: 'message' }, h('p', {}, `${c.name} is new. Should the app submit its attendance?`),
    h('div', { class: 'row' }, h('button', { onclick: run(() => { editing = { course: c.id }; }) }, 'Set it up'),
      h('button', { class: 'quiet', onclick: run(() => api('ignoreCourse', { id: c.id })) }, 'No, I will do it')));
}

const RESULTS = { done: (m) => m.shown.join(', '), failed: (m) => `Not submitted. ${m.why ?? ''}`, skipped: () => 'Not attending' };
const past = (m) => h('li', {}, h('h3', {}, m.label), h('p', { class: 'soft' }, `${shortDay(m.start)}, ${clock(m.start)}`),
  h('p', { class: m.status === 'failed' ? 'bad' : 'soft' }, RESULTS[m.status](m)));

const settings = () => [
  h('h1', {}, 'Settings'),
  h('h2', {}, 'SPeCTRUM'), signIn(),
  h('h2', {}, 'Alerts'), alerts(),
  h('h2', {}, 'Submit automatically'),
  view.newCourses.map(newCourse),
  h('ul', { class: 'list' }, view.classes.map(classSettings)),
  editing && editing !== 'remove' ? addClass() : h('div', { class: 'row gap' },
    !editing && h('button', { onclick: run(() => { if (!view.items.length) throw new Error('Sign in to SPeCTRUM first.'); editing = {}; }) }, 'Add a class'),
    h('button', { class: 'quiet', onclick: run(() => { editing = editing ? null : 'remove'; }) }, editing ? 'Done' : 'Remove classes')),
  h('h2', {}, 'Attendance history'),
  view.history.length ? h('ul', { class: 'list' }, view.history.map(past)) : h('p', { class: 'soft' }, 'Each class appears here once it is marked or has ended.'),
];

// ---- Frame

const login = () => [
  h('h1', {}, 'UM Assist'), h('p', {}, 'Enter the app code you were shown when you set this up.'),
  h('form', { onsubmit: run(async (e) => { await api('login', { code: e.target.code.value }); await api('view'); }) },
    h('label', {}, 'App code', h('input', { name: 'code', autocomplete: 'current-password', autocapitalize: 'none', spellcheck: 'false', required: true })),
    h('button', { class: 'main' }, 'Open the app')),
];

const SCREENS = { today, updates, settings };
const screen = () => (Object.hasOwn(SCREENS, location.hash.slice(1)) ? location.hash.slice(1) : 'today');

function draw() {
  tabs.hidden = !view;
  for (const link of tabs.children) link.hash === `#${screen()}` ? link.setAttribute('aria-current', 'page') : link.removeAttribute('aria-current');
  main.replaceChildren(...(view ? SCREENS[screen()]() : login()).flat(3).filter(Boolean));
}

async function refresh() {
  try { await api('view'); } catch (error) {
    if (view || error.message !== 'Enter your app code.') tell(error.message);
  }
  draw();
}

// Redrawing would clear a half-filled form or close an announcement being read.
const busy = () => Boolean(document.hidden || main.querySelector('form, details[open]'));

addEventListener('hashchange', () => { draw(); scrollTo(0, 0); });
document.addEventListener('visibilitychange', () => { if (!busy()) refresh(); });
setInterval(() => { if (view && !busy()) refresh(); }, 60_000);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js');
  navigator.serviceWorker.addEventListener('message', ({ data }) => { location.hash = data; refresh(); });
  navigator.serviceWorker.ready.then(async (worker) => {
    phone = (await worker.pushManager?.getSubscription())?.endpoint;
    if (view && !busy()) draw();
  });
}
refresh();
