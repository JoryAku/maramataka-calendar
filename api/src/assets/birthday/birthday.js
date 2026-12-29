const form = document.querySelector('form');
const place = document.querySelector('#place');
const submit = form.querySelector('button');
const statusLine = document.querySelector('#status');
const result = document.querySelector('section');

async function loadLocations() {
  if (window.location.protocol === 'file:') {
    const link = document.createElement('a');
    link.href = 'http://localhost:3100/birthday/';
    link.textContent = 'Open the local birthday calculator';
    statusLine.append('Locations need the running API. ', link);
    return;
  }
  try {
    const response = await fetch('/api/locations');
    if (!response.ok) throw new Error();
    for (const { name, id } of await response.json()) {
      place.add(new Option(name, id));
    }
    submit.disabled = false;
  } catch {
    statusLine.textContent = 'Could not load locations. Refresh to try again.';
  }
}

function calendarEvent({ startsAt, endsAt }, location, label, description) {
  const utc = (date) =>
    new Date(date)
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}Z$/, 'Z');
  const escapeText = (value) =>
    value.replace(/[\\;,]/g, '\\$&').replace(/\r\n?|\n/g, '\\n');
  // Fold at 75 UTF-8 bytes without splitting a macron or other multibyte character.
  const encoder = new TextEncoder();
  function fold(line) {
    let result = '';
    let bytes = 0;
    for (const character of line) {
      const size = encoder.encode(character).length;
      if (bytes + size > 75) {
        result += '\r\n ';
        bytes = 1;
      }
      result += character;
      bytes += size;
    }
    return result;
  }
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Maramataka//Birthday//EN',
    'BEGIN:VEVENT',
    'UID:' + utc(startsAt) + '-' + escapeText(label) + '@maramataka.local',
    'DTSTAMP:' + utc(Date.now()),
    'DTSTART:' + utc(startsAt),
    'DTEND:' + utc(endsAt),
    'SUMMARY:My maramataka birthday · ' + escapeText(label),
    ...(location ? ['LOCATION:' + escapeText(location)] : []),
    'DESCRIPTION:' + escapeText(description),
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ];
  return new Blob([lines.map(fold).join('\r\n')], {
    type: 'text/calendar;charset=utf-8',
  });
}

function showBirthday(data) {
  const { nextBirthday, mata, marama, timezone } = data;
  const format = (instant, options) =>
    new Intl.DateTimeFormat('en-NZ', {
      timeZone: timezone,
      ...options,
    }).format(new Date(instant));
  const card = document.createElement('article');
  function add(tag, text, parent = card) {
    const element = document.createElement(tag);
    element.textContent = text;
    parent.append(element);
    return element;
  }

  const birthLabel = mata + ' · ' + marama;
  add('h2', mata);
  add('p', marama).className = 'marama';
  function addSky() {
    const sky = data.birthdaySky;
    const marker = data.birthMarker;
    if (!sky || !marker) {
      add('p', 'Moon and rise details are unavailable.');
      return;
    }
    const { fractionIlluminated: fraction, rise } = sky;
    const label =
      sky.phase + ' · ' + Math.round(fraction * 100) + '% illuminated';
    const figure = add('figure', '');
    const moon = document.createElement('canvas');
    moon.width = moon.height = 400;
    moon.setAttribute('aria-hidden', 'true');
    figure.append(moon);
    drawMoon(moon.getContext('2d'), sky, 200, 200, 190);
    add('figcaption', label + ' at moonrise', figure);
    const guide = add('div', '');
    guide.className = 'guide';
    add(
      'h3',
      marker.name + (marker.englishName ? ' (' + marker.englishName + ')' : ''),
      guide,
    );
    add(
      'p',
      rise
        ? 'Rises ' +
            rise.direction +
            ' (' +
            Math.round(rise.azimuthDegrees) +
            '°) · ' +
            format(rise.risesAt, { dateStyle: 'medium', timeStyle: 'short' })
        : 'No rise during this birthday.',
      guide,
    );
  }
  const notes = [];
  if (data.ruhanuiAbsentThisYear) {
    notes.push(
      'Ruhanui is the extra marama in a leap year. There’s no Ruhanui this year.' +
        (data.nextRuhanuiStartsAt
          ? ' It returns on ' +
            format(data.nextRuhanuiStartsAt, { dateStyle: 'long' }) +
            '.'
          : ''),
    );
  }
  if (nextBirthday) {
    const { startsAt, endsAt, isCurrent, observedOnWhiro } = nextBirthday;
    const day = format(startsAt, { dateStyle: 'full' });
    const clock = { timeStyle: 'short' };
    if (isCurrent) add('strong', 'It’s your maramataka birthday!');
    add('h3', day);
    const whiroNote =
      observedOnWhiro &&
      marama +
        ' ends before ' +
        mata +
        ' in this cycle. The birthday falls on Whiro, the first mata of the following marama.';
    if (whiroNote) {
      add('strong', 'Birthday observed on Whiro');
      notes.push(whiroNote);
    }
    for (const note of notes) add('p', note);
    add(
      'p',
      place.selectedOptions[0].text +
        ' · ' +
        format(startsAt, clock) +
        ' until ' +
        format(endsAt, { ...clock, dateStyle: 'medium' }),
    );
    addSky();
    const estimate = data.timeBasis === 'local-midnight';
    if (estimate) add('small', 'Estimated from local midnight.');
    const text =
      (isCurrent
        ? 'It’s my maramataka birthday!'
        : 'My next maramataka birthday begins on ' + day) +
      (observedOnWhiro ? ' · Whiro\nBorn under ' : ' · ') +
      birthLabel +
      (estimate ? ' (estimated)' : '') +
      (notes.length ? '\n' + notes.join('\n') : '');
    const option = add('label', '');
    option.className = 'include-place';
    const includePlace = add('input', '', option);
    includePlace.type = 'checkbox';
    includePlace.autocomplete = 'off';
    option.append('Include birthplace in calendar event');
    const calendar = add('button', 'Download calendar event (.ics)');
    calendar.className = 'share-text';
    calendar.onclick = () => {
      const description = [
        includePlace.checked
          ? 'Moonrise to next moonrise in ' + timezone + '.'
          : 'Moonrise to next moonrise.',
        data.nextRuhanuiStartsAt &&
          'Ruhanui, the extra marama in a leap year, begins on ' +
            format(data.nextRuhanuiStartsAt, { dateStyle: 'long' }) +
            '.',
        whiroNote,
        estimate && 'Estimated from local midnight.',
      ]
        .filter(Boolean)
        .join('\n');
      downloadFile(
        calendarEvent(
          nextBirthday,
          includePlace.checked ? place.selectedOptions[0].text : '',
          birthLabel,
          description,
        ),
        'maramataka-birthday.ics',
      );
    };
    const button = add(
      'button',
      navigator.share ? 'Share as text' : 'Copy as text',
    );
    button.className = 'share-text';
    button.onclick = async () => {
      try {
        if (navigator.share) await navigator.share({ text });
        else {
          await navigator.clipboard.writeText(text);
          button.textContent = 'Copied';
        }
      } catch (error) {
        if (error.name !== 'AbortError')
          button.replaceWith(document.createTextNode(text));
      }
    };
  } else {
    for (const note of notes) add('p', note);
    add(
      'p',
      'We couldn’t confirm your next birthday within the calendar search range.',
    );
  }
  result.replaceChildren(card);
  result.focus();
}

form.oninput = () => {
  result.replaceChildren();
  statusLine.textContent = '';
};

let activeRequest;
const idleLimit = 15 * 60 * 1000;
let expiresAt = 0;
let idleTimer;

function checkExpiry() {
  if (!expiresAt || Date.now() < expiresAt) return false;
  clearDetails();
  statusLine.textContent =
    'Your details were cleared after 15 minutes of inactivity.';
  return true;
}

function recordActivity() {
  if (checkExpiry()) return;
  expiresAt = Date.now() + idleLimit;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(checkExpiry, idleLimit);
}

for (const event of ['input', 'pointerdown', 'keydown', 'submit']) {
  document.addEventListener(event, recordActivity, true);
}
// Mobile browsers can suspend timers while the page is in the background.
document.addEventListener('visibilitychange', checkExpiry);
window.addEventListener('pageshow', checkExpiry);

function clearDetails() {
  clearTimeout(idleTimer);
  expiresAt = 0;
  activeRequest?.abort();
  activeRequest = undefined;
  form.reset();
  form.querySelector('details').open = false;
  result.replaceChildren();
  for (const field of form.elements) field.disabled = false;
  submit.disabled = place.options.length < 2;
  if (!submit.disabled) statusLine.textContent = '';
}
document.querySelector('#clear').onclick = () => {
  clearDetails();
  document.querySelector('#date').focus();
};
window.addEventListener('pagehide', clearDetails);

form.onsubmit = async (event) => {
  event.preventDefault();
  if (submit.disabled || !form.checkValidity()) return;
  const request = new AbortController();
  activeRequest = request;
  result.replaceChildren();
  statusLine.textContent = 'Finding your birthday…';
  const time = document.querySelector('#time').value;
  const body = {
    date: document.querySelector('#date').value,
    location: place.value,
    time: time || undefined,
  };
  for (const field of form.elements) field.disabled = true;
  try {
    const response = await fetch('/api/maramataka/birthday', {
      method: 'POST',
      signal: request.signal,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.status === 429)
      throw new Error(
        'Too many birthday searches. Please try again in a minute.',
      );
    if (!response.ok)
      throw new Error(
        response.status === 400
          ? 'Check your birth date and local time. They must be in the past.'
          : 'Calendar data unavailable. Please try again.',
      );
    const data = await response.json();
    if (request.signal.aborted) return;
    showBirthday(data);
    statusLine.textContent = '';
  } catch (error) {
    if (!request.signal.aborted) statusLine.textContent = error.message;
  } finally {
    if (activeRequest === request) {
      activeRequest = undefined;
      for (const field of form.elements) field.disabled = false;
    }
  }
};
loadLocations();

function drawMoon(ctx, sky, x, y, radius) {
  // Southern hemisphere: waxing on the left, waning on the right.
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = '#26332f';
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f1efe6';
  const half = Math.PI / 2;
  const fraction = sky.fractionIlluminated;
  if (fraction > 0) {
    if (sky.waxing) ctx.scale(-1, 1);
    ctx.beginPath();
    ctx.arc(0, 0, radius, -half, half);
    ctx.ellipse(
      0,
      0,
      radius * Math.abs(1 - 2 * fraction),
      radius,
      0,
      half,
      -half,
      fraction < 0.5,
    );
    ctx.fill();
  }
  ctx.restore();
}

function downloadFile(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
