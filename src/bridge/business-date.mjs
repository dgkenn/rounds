// A venue's business date: local wall-clock date in the venue time zone, where hours before the
// closeout hour still belong to the previous night. DST is handled by Intl, never by fixed offsets.
const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const formatters = new Map();

function formatter(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone) throw new RangeError('A venue time zone is required.');
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' }));
  }
  return formatters.get(timeZone);
}

function parseDate(value) {
  const match = typeof value === 'string' && datePattern.exec(value);
  const date = match && new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (!date || date.toISOString().slice(0, 10) !== value) throw new RangeError(`Invalid business date: ${value}`);
  return date;
}

export function isBusinessDate(value) {
  try { parseDate(value); return true; } catch { return false; }
}

export function businessDate(epochMs, { timeZone, closeoutHour }) {
  if (!Number.isInteger(closeoutHour) || closeoutHour < 0 || closeoutHour > 23) throw new RangeError('The closeout hour must be 0 to 23.');
  if (!Number.isFinite(epochMs)) throw new RangeError('A timestamp is required.');
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(new Date(epochMs)).map((part) => [part.type, part.value]));
  const local = `${parts.year}-${parts.month}-${parts.day}`;
  return Number(parts.hour) < closeoutHour ? addDays(local, -1) : local;
}

export function addDays(value, days) {
  const date = parseDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export const nextDate = (value) => addDays(value, 1);

export function toToastDate(value) {
  parseDate(value);
  return value.replaceAll('-', '');
}

export function fromToastDate(value) {
  const text = String(value);
  if (!/^\d{8}$/.test(text)) throw new RangeError(`Invalid Toast business date: ${value}`);
  const result = `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}`;
  parseDate(result);
  return result;
}

const minuteFormatters = new Map();
// The first instant strictly after epochMs at which the venue's wall clock reaches hour:00. Steps in quarter hours, so it is
// right for zones with 30- and 45-minute offsets. Across DST: when the hour is skipped (spring forward, 01:59 → 03:00) it is
// the first instant past it, that same night; when an hour repeats (fall back) it is the first of the two.
export function nextLocalHour(epochMs, timeZone, hour) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new RangeError('The hour must be 0 to 23.');
  if (!minuteFormatters.has(timeZone)) {
    minuteFormatters.set(timeZone, new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }));
  }
  const format = minuteFormatters.get(timeZone);
  const minuteOfDay = (t) => {
    const parts = Object.fromEntries(format.formatToParts(new Date(t)).map((part) => [part.type, part.value]));
    return Number(parts.hour) * 60 + Number(parts.minute);
  };
  const quarter = 15 * 60 * 1000;
  const target = hour * 60;
  let t = Math.floor(epochMs / quarter) * quarter;
  let previous = minuteOfDay(t);
  for (t += quarter; t <= epochMs + 49 * 3600 * 1000; t += quarter) {
    const current = minuteOfDay(t);
    // How far the wall clock moved this step (15 minutes normally, more when it springs forward; a fall back moves it
    // backwards, which never counts), and how far ahead the target was.
    const moved = (current - previous + 1440) % 1440;
    const ahead = (target - previous + 1440) % 1440;
    if (moved <= 180 && ahead > 0 && ahead <= moved) return t;
    previous = current;
  }
  throw new RangeError('No such local time in the next two days.');
}
