const form = document.querySelector('form');
const place = document.querySelector('#place');
const submit = form.querySelector('button');
const statusLine = document.querySelector('#status');
const result = document.querySelector('section');

async function loadLocations() {
  if (window.location.protocol === 'file:') {
    const link = document.createElement('a');
    link.href = 'http://localhost:3100/';
    link.textContent = 'Open the local date calculator';
    statusLine.append('Locations need the running API. ', link);
    return;
  }
  try {
    const response = await fetch('/api/locations');
    if (!response.ok) throw new Error();
    for (const { name, id } of await response.json()) {
      if (id === 'tahiti') continue;
      place.add(new Option(name, id));
    }
    submit.disabled = false;
  } catch {
    statusLine.textContent = 'Could not load locations. Refresh to try again.';
  }
}

function calendarEvent({ selectedAt, endsAt }, location, label, description) {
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
    'PRODID:-//Maramataka//Date Calculator//EN',
    'BEGIN:VEVENT',
    'UID:' + utc(selectedAt) + '-' + escapeText(label) + '@maramataka.local',
    'DTSTAMP:' + utc(Date.now()),
    'DTSTART:' + utc(selectedAt),
    'DTEND:' + utc(endsAt),
    'SUMMARY:Maramataka date · ' + escapeText(label),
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

function showDate(data) {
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

  const label = mata + ' · ' + marama;
  const estimate = data.timeBasis === 'local-midnight';
  const dateTime = { dateStyle: 'medium', timeStyle: 'short' };
  function addInterval({ startsAt, endsAt }) {
    const row = add('p', '');
    row.className = 'interval';
    add('time', format(startsAt, dateTime), row).dateTime = startsAt;
    row.append(' – ');
    add('time', format(endsAt, dateTime), row).dateTime = endsAt;
  }

  add('p', 'Selected date').className = 'eyebrow';
  add('h2', mata);
  add('p', marama).className = 'marama';
  add(
    'strong',
    format(data.selectedAt, estimate ? { dateStyle: 'full' } : dateTime),
  );
  add(
    'p',
    place.selectedOptions[0].text +
      (estimate ? ' · Estimated from local midnight.' : ''),
  );
  add('small', 'Moonrise to moonrise');
  addInterval(data);
  function addSky() {
    const sky = data.selectedSky;
    const marker = data.birthMarker;
    if (sky) {
      const figure = add('figure', '');
      const moon = document.createElement('canvas');
      moon.width = moon.height = 400;
      moon.setAttribute('aria-hidden', 'true');
      figure.append(moon);
      drawMoon(moon.getContext('2d'), sky, 200, 200, 190);
      add(
        'figcaption',
        sky.phase +
          ' · ' +
          Math.round(sky.fractionIlluminated * 100) +
          '% illuminated at moonrise',
        figure,
      );
    } else {
      add('p', 'Moon and rise details are unavailable.');
    }
    if (!marker) return;
    const guide = add('div', '');
    guide.className = 'guide';
    add(
      'h3',
      marker.name + (marker.englishName ? ' (' + marker.englishName + ')' : ''),
      guide,
    );
    if (!sky) return;
    const rise = sky.rise;
    add(
      'p',
      rise
        ? 'Rises ' +
            rise.direction +
            ' (' +
            Math.round(rise.azimuthDegrees) +
            '°) · ' +
            format(rise.risesAt, dateTime)
        : 'No rise during this mata.',
      guide,
    );
  }
  addSky();
  add(
    'small',
    'Calendar event: ' +
      (estimate ? 'midnight' : 'selected time') +
      ' to next moonrise.',
  );
  const option = add('label', '');
  option.className = 'include-place';
  const includePlace = add('input', '', option);
  includePlace.type = 'checkbox';
  includePlace.autocomplete = 'off';
  option.append('Include location in calendar event');
  const calendar = add('button', 'Download selected date (.ics)');
  calendar.className = 'share-text';
  calendar.onclick = () => {
    const description = [
      'From the selected time until the end of this mata.',
      includePlace.checked
        ? 'Moonrise to next moonrise in ' + timezone + '.'
        : 'Moonrise to next moonrise.',
      format(data.startsAt, dateTime) + ' – ' + format(data.endsAt, dateTime),
      estimate && 'Estimated from local midnight.',
    ]
      .filter(Boolean)
      .join('\n');
    downloadFile(
      calendarEvent(
        data,
        includePlace.checked ? place.selectedOptions[0].text : '',
        label,
        description,
      ),
      'maramataka-date.ics',
    );
  };
  add(
    'p',
    nextBirthday?.isCurrent ? 'Happening now' : 'Next occurrence',
  ).className = 'eyebrow repeat';
  if (nextBirthday) {
    const { startsAt, isCurrent } = nextBirthday;
    const day = format(startsAt, { dateStyle: 'full' });
    add('h3', day);
    addInterval(nextBirthday);
    if (data.ruhanuiAbsentThisYear) {
      add(
        'p',
        'Ruhanui is the extra marama in a leap year. There’s no Ruhanui this year.',
      );
    }
    if (data.skippedShortMarama) {
      add(
        'p',
        'A shorter ' +
          marama +
          ' does not include ' +
          mata +
          '. Only an exact match is shown.',
      );
    }
    const text =
      label +
      (isCurrent ? ' is happening now.' : ' returns on ' + day + '.') +
      (estimate ? ' (estimated)' : '');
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
    add(
      'p',
      'We couldn’t confirm an exact repeat within the calendar search range.',
    );
  }
  result.replaceChildren(card);
  result.focus();
}

const privacy = form.querySelector('.privacy');
const privacyReminder = privacy.textContent;

function restoreReminder() {
  if (privacy.textContent !== privacyReminder)
    privacy.textContent = privacyReminder;
}

form.oninput = () => {
  restoreReminder();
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
  privacy.textContent =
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
  restoreReminder();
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
  statusLine.textContent = 'Finding your maramataka date…';
  const time = document.querySelector('#time').value;
  const body = {
    date: document.querySelector('#date').value,
    location: place.value,
    time: time || undefined,
  };
  for (const field of form.elements) field.disabled = true;
  try {
    const response = await fetch('/api/maramataka/date', {
      method: 'POST',
      signal: request.signal,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.status === 429)
      throw new Error('Too many searches. Please try again in a minute.');
    if (!response.ok)
      throw new Error(
        response.status === 400
          ? 'Check the date and local time for this location.'
          : 'Calendar data unavailable. Please try again.',
      );
    const data = await response.json();
    if (request.signal.aborted) return;
    showDate(data);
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
