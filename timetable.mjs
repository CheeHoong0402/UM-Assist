// Starting timetable, Semester 1 2026/2027. Later changes are made in the app's Settings.
// `item` is the exact name of the attendance activity on SPeCTRUM. Days: 0 is Sunday.

// These courses take attendance by QR code. The app never opens their attendance.
export const QR_COURSES = ['WIX1003'];

// Your OCC or tutorial group in each course. Updates that name only other groups are set aside.
// A course that is not listed here shows everything.
export const MY_GROUPS = { WIX1001: 5, WIX1002: 10, WIX1003: 11, WIA1007: 2, GIG1003: 2, GIG1017: 2, GUL1001: 29 };

export const TIMETABLE = [
  { id: 'wix1001-l', code: 'WIX1001', kind: 'Lecture', day: 1, start: '08:00', end: '10:00', auto: true, item: 'Attendance (Lectures)' },
  { id: 'wix1002-l', code: 'WIX1002', kind: 'Lecture', day: 1, start: '12:00', end: '14:00', auto: true, item: 'Attendance k ( L) @ Bilik Kuliah Monday 12:00 - 02:00 (Rasha Atallah)' },
  // Off until the user confirms this is the item in their own lecturer's section.
  { id: 'gig1003', code: 'GIG1003', kind: 'Online class', day: 1, start: '17:00', end: '19:00', auto: false, item: 'Attendance FOR OCC 2' },
  { id: 'wix1002-t', code: 'WIX1002', kind: 'Tutorial', day: 2, start: '11:00', end: '14:00', auto: true, item: 'Attendance for T10' },
  { id: 'gig1017', code: 'GIG1017', kind: 'Online class', day: 2, start: '17:00', end: '19:00', auto: true, item: 'OCC 2' },
  { id: 'wix1003-l', code: 'WIX1003', kind: 'Lecture', day: 3, start: '08:00', end: '10:00', auto: false, item: null },
  { id: 'wia1007-l', code: 'WIA1007', kind: 'Lecture', day: 3, start: '12:00', end: '14:00', auto: true, item: 'Lecture Attendance' },
  { id: 'wia1007-t', code: 'WIA1007', kind: 'Tutorial', day: 3, start: '16:00', end: '17:00', auto: true, item: 'Tutorial Attendance OCC 2 - Wednesday (4pm to 5pm) with Ms. Fatima Moosa Husain' },
  { id: 'wix1001-t', code: 'WIX1001', kind: 'Tutorial', day: 4, start: '09:00', end: '10:00', auto: true, item: 'Attendance (Tutorials, OCC 5, 8, 11, 15)' },
  { id: 'wix1003-t', code: 'WIX1003', kind: 'Tutorial', day: 4, start: '11:00', end: '12:00', auto: false, item: null },
  { id: 'gul1001', code: 'GUL1001', kind: 'Class', day: 5, start: '10:00', end: '12:00', auto: true, item: 'Attendance OCC29 - Audi FSSS (10 - 12pm)' },
];
