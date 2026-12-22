// Signing in to SPeCTRUM and reading its replies.
import { createHash } from 'node:crypto';

export const SITE = process.env.SPECTRUM_SITE || 'https://spectrum.um.edu.my';

const md5 = (s) => createHash('md5').update(s).digest('hex');

export class LoginExpired extends Error {}

export const signInUrl = (passport) =>
  `${SITE}/admin/tool/mobile/launch.php?service=moodle_mobile_app&passport=${passport}&urlscheme=moodlemobile&confirmed=1`;

// The sign-in link holds base64("md5(site + passport):::token[:::privatetoken]").
export function tokenFromLink(link, passport) {
  const encoded = link.match(/:\/\/token=([A-Za-z0-9+/=]+)/)?.[1];
  if (!encoded) throw new Error('That is not the sign-in link. Copy the link address from the last SPeCTRUM page and paste it here.');
  const [signature, token] = Buffer.from(encoded, 'base64').toString().split(':::');
  if (!passport || signature !== md5(SITE + passport) || !token) {
    throw new Error('That link is from a different sign-in. Open the SPeCTRUM sign-in again and copy the new link.');
  }
  return token;
}

export async function call(token, wsfunction, params = {}) {
  const response = await fetch(`${SITE}/webservice/rest/server.php`, {
    method: 'POST',
    body: new URLSearchParams({ wstoken: token, wsfunction, moodlewsrestformat: 'json', moodlewssettinglang: 'en', ...params }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${wsfunction}: HTTP ${response.status}`);
  const data = await response.json();
  if (data?.exception) {
    if (data.errorcode === 'invalidtoken') throw new LoginExpired(data.message);
    throw new Error(`${wsfunction}: ${data.errorcode}: ${data.message}`);
  }
  return data;
}

export async function attendancePage(token, method, args) {
  const params = { component: 'mod_attendance', method };
  // 44000 or later selects the page layout that parseAttendance and parseForm read.
  Object.entries({ ...args, appversioncode: 50000 }).forEach(([name, value], i) => {
    params[`args[${i}][name]`] = name;
    params[`args[${i}][value]`] = value;
  });
  return (await call(token, 'tool_mobile_get_content', params)).templates[0].html;
}

// Attendance pages arrive as app HTML. These match the templates in mod_attendance 2024072401 (4.4 branch).
export function parseAttendance(html) {
  const row = /<h2>(.*?)<\/h2>\s*<h3>(.*?)<\/h3>\s*<h3>(.*?)<\/h3>(.*?)<\/ion-item>/gs;
  return {
    messages: parseMessages(html),
    sessions: [...html.matchAll(row)].map(([, time, , status, rest]) => ({
      time: text(time), status: text(status), sessid: rest.match(/sessid: (\d+)/)?.[1],
    })),
  };
}

export function parseForm(html) {
  return {
    messages: parseMessages(html),
    needsPassword: html.includes('name="studentpass"'),
    statuses: [...html.matchAll(/<ion-radio value="(\d+)">(.*?)<\/ion-radio>/gs)].map(([, id, name]) => ({ id, name: text(name) })),
  };
}

const parseMessages = (html) =>
  [...html.matchAll(/class="messages".*?plugin\.mod_attendance\.(\w+)/gs)].map(([, key]) => key);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// "Wed 16 Dec 2026 12PM - 2PM", Malaysian time, to { start, end } in milliseconds. Null if it is written another way.
export function sessionTimes(written) {
  const m = written.match(/(\d{1,2}) ([a-z]{3})[a-z]* (\d{4})\s+(\d{1,2})(?::(\d\d))?\s*([ap])m(?:\s*-\s*(\d{1,2})(?::(\d\d))?\s*([ap])m)?/i);
  const month = MONTHS.indexOf(m?.[2].toLowerCase());
  if (month < 0) return null;
  const at = (hour, minute, half) =>
    Date.UTC(m[3], month, m[1], (hour % 12) + (half.toLowerCase() === 'p' ? 12 : 0) - 8, minute ?? 0);
  const start = at(m[4], m[5], m[6]);
  let end = m[7] ? at(m[7], m[8], m[9]) : start;
  if (end < start) end += 86_400_000;
  return { start, end };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// Moodle HTML to plain text.
export const text = (html) => (html ?? '')
  .replace(/<(br|\/p|\/li|\/div|\/h\d)[^>]*>/gi, '\n').replace(/<[^>]*>/g, '')
  .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, name) =>
    name ? ENTITIES[name.toLowerCase()] ?? all : String.fromCodePoint(Math.min(dec ? +dec : parseInt(hex, 16), 0x10FFFF)))
  .replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n').trim();

// Numbers that are times, years or dates like "3rd" are not groups.
const NUMBER = String.raw`\d{1,2}(?!\d|[:.]\d|\s*[ap]\.?m\b)[a-z]?\b`;
const GROUPS = new RegExp(String.raw`\b(?:(?:occ(?:urrence)?s?|groups?|grp|kumpulan)[\s.:#-]*|t(?=\d))(${NUMBER}(?:(?:[\s,&/+–-]|and\b|dan\b|to\b|hingga\b)+${NUMBER})*)`, 'gi');
const EVERYONE = /\ball (?:occs?|groups?|classes|tutorials?)\b(?![\s.]*\d)|\bsemua (?:occ|kumpulan|kelas)\b|\bothers\b|\bother (?:occs?|groups?|classes)\b|\bexcept\b|\bkecuali\b/i;

// The groups named in a title or message: "OCC 1, 3 & 5-7" to [1, 3, 5, 6, 7]. Null if it says it is for everyone.
export function groupsIn(words) {
  if (EVERYONE.test(words)) return null;
  return [...words.matchAll(GROUPS)].flatMap(([, list]) =>
    [...list.matchAll(/(\d+)[a-z]?(?:\s*(?:[–-]|to|hingga)\s*(\d+))?/gi)].flatMap(([, from, to]) =>
      Array.from({ length: Math.max(1, (to ?? from) - from + 1) }, (_, i) => Number(from) + i)));
}
