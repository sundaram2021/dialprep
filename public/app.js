'use strict';
const $ = (id) => document.getElementById(id);
const label = (id, value) => {
  $(id).textContent = value;
};
const show = (id, visible) => {
  $(id).hidden = !visible;
};
const samples = [
  [
    'When a client retries a payment, how do you prevent a second charge?',
    'I attach an idempotency key to each payment request.',
    'What if both requests arrive at exactly the same time?',
    'A unique constraint on the key lets only one transaction create the payment.',
    'How would you verify that under load?',
    'I would replay the same request concurrently and check for one charge.',
    'You tied duplicate prevention to a database constraint.',
    'Explain what the second request receives while the first is pending.',
    'How would you recover if the payment provider timed out?',
  ],
  [
    'How would you keep a search field responsive on a slow network?',
    'I would debounce input and cancel previous requests.',
    'How would you avoid displaying an old result?',
    'I would check a request counter before updating the list.',
    'How would you test that?',
    'I would delay the first response until after the second one arrives.',
    'You covered both cancellation and stale responses.',
    'Describe the loading state for keyboard and screen reader users.',
    'How would you handle a failed search without losing the query?',
  ],
  [
    'How would you deploy a service without interrupting traffic?',
    'I would use a rolling update with readiness checks.',
    'What should the readiness check verify?',
    'That the pod has loaded its configuration and can serve traffic.',
    'How would you detect a bad rollout?',
    'I would compare the error rate and tail latency with the previous version.',
    'You connected readiness to real traffic.',
    'Give a concrete threshold for automatically rolling back.',
    'How would you handle a database schema change during rollout?',
  ],
];
let config = {},
  current,
  session = '',
  timer,
  poll,
  run = 0,
  lastMessages = '';
for (let i = 0; i < 57; i++) $('wave').append(document.createElement('i'));
$('help').onclick = () => $('guide').showModal();
$('close').onclick = () => $('guide').close();
function status(state, activity, playing = false) {
  if ($('state').textContent !== state) label('state', state);
  label('activity', activity);
  document.querySelector('aside').classList.toggle('playing', playing);
}
function clock() {
  const sec = current?.started
    ? Math.max(0, Math.floor(((current.ended || Date.now()) - current.started) / 1000))
    : 0;
  label(
    'elapsed',
    [Math.floor(sec / 60), sec % 60].map((n) => String(n).padStart(2, '0')).join(':'),
  );
}
setInterval(clock, 500);
function reset() {
  clearTimeout(timer);
  clearTimeout(poll);
  run++;
  session = '';
  current = null;
  lastMessages = '';
  sessionStorage.removeItem('dialprep');
  $('access').value = '';
  $('consent').checked = false;
  show('setup', true);
  show('round', false);
  show('form', config.live);
  show('sample', !config.live);
  show('modes', config.outbound);
  label('error', '');
  $('feedback').replaceChildren();
  label('pin', '');
  $('captions').replaceChildren();
  status(
    config.live ? 'Ready to call' : 'Preview mode',
    config.live ? 'Waiting for your call' : 'Explore a sample call',
  );
  clock();
  mode();
  window.scrollTo(0, 0);
}
function mode() {
  const outbound = config.outbound && $('form').elements.namedItem('mode').value === 'outbound';
  show('out', outbound);
  for (const id of ['number', 'access', 'consent']) $(id).required = !!outbound;
  labelSubmit(outbound ? 'Call my phone' : 'Get dial-in code');
}
function labelSubmit(text) {
  $('submit').querySelector('span').textContent = text;
}
$('modes').onchange = mode;
function block(heading, text, cls = '') {
  const div = document.createElement('div'),
    b = document.createElement('b'),
    p = document.createElement('p');
  div.className = cls;
  b.textContent = heading;
  p.textContent = text;
  div.append(b, p);
  return div;
}
function display(state) {
  current = state;
  clock();
  const { phase, role, answers, count, notes, notice, messages, draft } = state;
  const complete = phase === 'complete' || phase === 'failed';
  const demo = !config.live;
  const waiting = phase === 'waiting',
    live = phase === 'live';
  const ringing = phase === 'ringing';
  show('setup', false);
  show('round', true);
  show('actions', complete);
  show('download', messages.length > 0);
  show('finish', !complete && phase !== 'reviewing');
  label(
    'finish',
    demo ? 'Exit preview' : waiting ? 'Cancel' : ringing ? 'Cancel call' : 'End call',
  );
  show('dial', waiting);
  show('captions', live || (!notes && messages.length > 0));
  show('feedback', !!notes);
  label('notice', notice || '');
  label('badge', (demo ? 'Sample call · ' : '') + (complete ? 'Session recap' : role));
  if (waiting) {
    label('title', 'Dial in to start');
    label(
      'detail',
      'Use your phone to call this number within five minutes. Keep this tab open for your feedback.',
    );
    label('line', config.number);
    $('line').href = 'tel:' + config.number;
    label('pin', state.pin.slice(0, 3) + ' ' + state.pin.slice(3));
    status('Waiting', 'Enter your call code');
    if (state.projects?.length) label('notice', 'Practicing with ' + state.projects.join(', '));
  } else if (ringing) {
    label('title', state.inbound ? 'Connecting…' : 'Pick up your phone');
    label(
      'detail',
      state.inbound
        ? 'Your practice call is connecting.'
        : 'Press 1 when prompted to begin your practice call.',
    );
    status('Connecting', 'Waiting for confirmation', true);
  } else if (live) {
    const number = Math.min(count, answers + 1);
    label('title', 'Question ' + number + ' of ' + count);
    label(
      'detail',
      demo ? 'Follow the sample conversation below.' : 'Say “repeat” to hear the question again.',
    );
    const latest = messages.at(-1);
    status(
      demo ? 'Sample call' : 'On the call',
      state.busy
        ? 'Preparing a question'
        : demo
          ? latest?.role === 'user'
            ? 'Sample answer'
            : 'DialPrep is asking'
          : 'Call in progress',
      true,
    );
  } else if (phase === 'reviewing') {
    label('title', 'Reviewing your answers…');
    label('detail', 'Your feedback will appear here.');
    status('Reviewing', 'Preparing feedback', true);
  } else {
    label(
      'title',
      notes ? 'Your feedback' : phase === 'failed' ? 'Call unavailable' : 'Practice ended',
    );
    label('detail', role + ' · ' + answers + (answers === 1 ? ' answer' : ' answers'));
    status('Finished', notes ? 'Practice complete' : 'Call ended');
    if (notes)
      $('feedback').replaceChildren(
        block('What worked', notes.strength),
        block('What to improve', notes.improve),
        block('Try this next', notes.practice),
      );
  }
  const all = draft ? [...messages, { role: 'assistant', content: draft }] : messages;
  const key = JSON.stringify(all);
  if (key !== lastMessages) {
    lastMessages = key;
    const box = $('captions');
    const follow = box.scrollHeight - box.scrollTop - box.clientHeight < 28;
    box.replaceChildren(
      ...all.map((m) =>
        m.role === 'assistant'
          ? block('DialPrep', m.content)
          : block(demo ? 'Sample answer' : 'You', m.content, 'answer'),
      ),
    );
    if (follow || demo) box.scrollTop = box.scrollHeight;
  }
}
async function api(path, body) {
  const res = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    signal: AbortSignal.timeout(20000),
    headers: {
      ...(session ? { Authorization: 'Bearer ' + session } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok)
    throw Object.assign(new Error(data.error || 'Request failed.'), { status: res.status });
  return data;
}
async function refresh(version, stop = false) {
  if (version !== run) return;
  clearTimeout(poll);
  try {
    const data = await api('session', stop ? {} : undefined);
    if (version !== run) return;
    label('error', '');
    display(data);
    if (['failed', 'complete'].includes(data.phase)) {
      sessionStorage.removeItem('dialprep');
      return;
    }
    poll = setTimeout(() => refresh(version), 750);
  } catch (err) {
    if (version !== run) return;
    if (err.status === 404 || err.status === 503) {
      reset();
      label('error', err.message);
      return;
    }
    label(
      'error',
      stop
        ? 'Could not end the call here. Please hang up on your phone.'
        : 'Connection lost. Reconnecting…',
    );
    poll = setTimeout(() => refresh(version), 2200);
  }
}
$('form').onsubmit = async (e) => {
  e.preventDefault();
  if ($('submit').disabled) return;
  label('error', '');
  const fields = new FormData($('form'));
  const request = {
    role: $('role').value,
    profile: $('profile').value,
    count: Number(fields.get('length')),
    mode: fields.get('mode'),
  };
  if (request.mode === 'outbound')
    Object.assign(request, {
      number: $('number').value.replace(/[ ()-]/g, ''),
      access: $('access').value,
      consent: $('consent').checked,
    });
  $('submit').disabled = true;
  labelSubmit('Preparing your interview…');
  try {
    const data = await api('sessions', request);
    $('access').value = '';
    $('number').value = '';
    $('consent').checked = false;
    session = data.id;
    sessionStorage.setItem('dialprep', session);
    display(data);
    window.scrollTo(0, 0);
    void refresh(++run);
  } catch (error) {
    label(
      'error',
      error.status ? error.message : 'Could not reach DialPrep. Check your connection.',
    );
  } finally {
    $('submit').disabled = false;
    mode();
  }
};
$('play').onclick = () => {
  const lines = samples[$('scenario').selectedIndex];
  const state = {
    phase: 'live',
    started: Date.now(),
    role: $('scenario').value,
    answers: 0,
    count: 3,
    messages: [],
  };
  let i = 0;
  function next() {
    if (i < 6) {
      state.answers = Math.floor(i / 2);
      state.messages.push({ role: i % 2 ? 'user' : 'assistant', content: lines[i++] });
      display(state);
      timer = setTimeout(next, 3100);
    } else {
      state.ended = Date.now();
      state.answers = 3;
      state.phase = 'complete';
      state.notes = { strength: lines[6], improve: lines[7], practice: lines[8] };
      display(state);
    }
  }
  window.scrollTo(0, 0);
  next();
};
$('finish').onclick = () => (config.live ? refresh(++run, true) : reset());
$('again').onclick = reset;
$('download').onclick = () => {
  const text = [
    current.role,
    ...current.messages.map((m) => (m.role === 'user' ? 'Answer' : 'DialPrep') + ' — ' + m.content),
    ...Object.values(current.notes || {}),
  ].join('\n\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  link.download = config.live ? 'dialprep.txt' : 'dialprep-sample.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
async function load() {
  try {
    config = await api('config');
    const saved = sessionStorage.getItem('dialprep');
    reset();
    if (saved && config.live) {
      session = saved;
      sessionStorage.setItem('dialprep', saved);
      void refresh(run);
    }
  } catch {
    label('error', 'Unable to connect. Reload to try again.');
  }
}
void load();
