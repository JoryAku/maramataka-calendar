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
    'LOCATION:' + escapeText(location),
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
    if (data.birthdaySky) {
      const open = add('button', 'Share birthday card');
      open.className = 'open-card';
      open.setAttribute('aria-haspopup', 'dialog');
      const preview = add('dialog', '');
      preview.className = 'share-card';
      preview.setAttribute('aria-labelledby', 'preview-title');
      const header = add('div', '', preview);
      header.className = 'preview-header';
      add('h3', 'Birthday card', header).id = 'preview-title';
      const close = add('button', '×', header);
      close.setAttribute('aria-label', 'Close preview');
      close.onclick = () => preview.close();
      const nameLabel = add('label', 'Name on card (optional)', preview);
      const nameInput = add('input', '', nameLabel);
      nameInput.autocomplete = 'off';
      nameInput.maxLength = 40;
      const content = add('div', '', preview);
      preview.onclose = () => open.focus();
      open.onclick = () => {
        preview.showModal();
        if (!content.querySelector('canvas')) updatePreview();
      };
      nameInput.oninput = updatePreview;
      function updatePreview() {
        // Give each PNG encoder its own target so stale actions cannot reappear.
        const current = document.createElement('div');
        content.replaceChildren(current);
        try {
          renderBirthdayCard(current, {
            name: nameInput.value.trim(),
            mata,
            marama,
            day,
            observedOnWhiro,
            estimate,
            location: place.selectedOptions[0].text,
            time: format(startsAt, clock),
            sky: data.birthdaySky,
            marker: data.birthMarker,
          });
        } catch {
          add(
            'p',
            'Could not create your card. You can still share the text.',
            current,
          );
        }
      }
    }
    const calendar = add('button', 'Download calendar event (.ics)');
    calendar.className = 'share-text';
    calendar.onclick = () => {
      const description = [
        'Moonrise to next moonrise in ' + timezone + '.',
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
          place.selectedOptions[0].text,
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

form.onsubmit = async (event) => {
  event.preventDefault();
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
    showBirthday(await response.json());
    statusLine.textContent = '';
  } catch (error) {
    statusLine.textContent = error.message;
  } finally {
    for (const field of form.elements) field.disabled = false;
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

// The preview is also the export surface. Only the celebration date is drawn.
function renderBirthdayCard(parent, details) {
  const { mata, marama, day, time, location, sky, marker, observedOnWhiro } =
    details;
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  canvas.setAttribute('role', 'img');
  const owner = details.name ? details.name + '’s' : 'My';
  canvas.setAttribute(
    'aria-label',
    [
      owner + ' Maramataka Birthday',
      mata,
      marama,
      day,
      location,
      time,
      details.estimate && 'Estimated from local midnight',
      sky.phase,
      marker?.name,
      observedOnWhiro && 'Observed on Whiro',
    ]
      .filter(Boolean)
      .join(', '),
  );
  const ctx = canvas.getContext('2d');
  const cream = '#f1efe6';
  const mint = '#7ce0c9';
  const gold = '#f0c66b';
  ctx.fillStyle = '#041915';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  function line(text, y, size, weight, color, x = 540, width = 960) {
    ctx.fillStyle = color;
    ctx.font = weight + ' ' + size + 'px system-ui, sans-serif';
    const measured = ctx.measureText(text).width;
    if (measured > width) {
      ctx.font =
        weight +
        ' ' +
        Math.floor((size * width) / measured) +
        'px system-ui, sans-serif';
    }
    ctx.fillText(text, x, y);
    return ctx.measureText(text).width;
  }

  ctx.save();
  if (details.name) {
    line(owner, 69, 51, 700, cream);
    ctx.letterSpacing = '8px';
    line('MARAMATAKA BIRTHDAY', 137, 30, 600, mint);
  } else {
    ctx.letterSpacing = '10px';
    line('MY MARAMATAKA BIRTHDAY', 100, 30, 600, mint);
  }
  ctx.restore();

  drawMoon(ctx, sky, 540, 404, 190);

  line(mata, 757, 158, 750, cream);
  line(marama, 870, 46, 500, mint);
  if (observedOnWhiro) line('Observed on Whiro', 939, 34, 600, gold);
  line(day, 1013, 54, 700, cream);
  line(location + '  ·  ' + time, 1090, 40, 500, '#a9c5b3');
  if (marker) {
    const star = [marker.name, marker.englishName]
      .filter(Boolean)
      .join('  ·  ');
    const width = line(star, 1190, 38, 500, gold, 568, 900);
    ctx.translate(516 - width / 2, 1190);
    ctx.fill(new Path2D('M0 -18 L4 -4 L18 0 L4 4 L0 18 L-4 4 L-18 0 L-4 -4 Z'));
  }
  if (details.estimate) {
    ctx.resetTransform();
    line('Estimated from local midnight', 1280, 30, 500, '#a9c5b3');
  }
  parent.append(canvas);

  function action(label, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = handler;
    parent.append(button);
  }

  // Encode before the click so native sharing retains the user's activation.
  canvas.toBlob((blob) => {
    if (!blob) {
      parent.append('Could not save this card. You can still share the text.');
      return;
    }
    const name = 'maramataka-birthday.png';
    const payload = shareableImage(blob, name);
    if (payload) {
      action('Share', async () => {
        try {
          await navigator.share(payload);
        } catch (error) {
          if (error.name !== 'AbortError') {
            notice.textContent =
              'Sharing unavailable. Download the card instead.';
          }
        }
      });
    } else if (
      navigator.clipboard?.write &&
      typeof ClipboardItem !== 'undefined'
    ) {
      action('Copy image', async () => {
        try {
          await navigator.clipboard.write([
            new ClipboardItem({ 'image/png': blob }),
          ]);
          notice.textContent = 'Card copied. Paste it into your message.';
        } catch {
          notice.textContent = 'Could not copy. Download the card instead.';
        }
      });
    }
    action('Download birthday card', () => downloadFile(blob, name));
    const notice = document.createElement('div');
    notice.setAttribute('role', 'status');
    parent.append(notice);
  }, 'image/png');
}

function shareableImage(blob, name) {
  try {
    if (!navigator.share || !navigator.canShare) return null;
    const payload = { files: [new File([blob], name, { type: 'image/png' })] };
    return navigator.canShare(payload) ? payload : null;
  } catch {
    // Some browsers expose Web Share but reject file capability checks.
    return null;
  }
}

function downloadFile(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
