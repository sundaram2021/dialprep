import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { once } from 'node:events';
import twilio from 'twilio';
import { WebSocket } from 'ws';
import { config } from '../src/config.ts';
import { createApp } from '../src/server.ts';
import type { Coach } from '../src/coach.ts';
import { Sessions } from '../src/calls.ts';

const c = config({
  TWILIO_ACCOUNT_SID: 'AC' + '1'.repeat(32),
  TWILIO_AUTH_TOKEN: 'test-only-'.repeat(3),
  PUBLIC_URL: 'https://dialprep.example',
  TWILIO_PHONE_NUMBER: '+12025550101',
  OPENROUTER_API_KEY: 'local-only-fixture',
  ALLOWED_NUMBERS: '+12025550102',
  CALL_ACCESS_CODE: 'for-tests-only',
});
const sid = 'CA' + '2'.repeat(32);
const coach: Coach = {
  async *question(ctx) {
    yield ctx.messages.length ? 'Why?' : 'How would you design a queue?';
  },
  async review() {
    return {
      strength: 'You named a constraint.',
      improve: 'Mention throughput.',
      practice: 'What about retries?',
    };
  },
};

async function harness(t: TestContext) {
  const events: string[] = [];
  const server = createApp(c, {
    coach,
    dialer: {
      async call(to, key) {
        events.push(to, key);
        return sid;
      },
      async stop(id) {
        events.push(id);
      },
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing port');
  const origin = 'http://127.0.0.1:' + address.port;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  function post(path: string, data: object, id = '') {
    return fetch(origin + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + id },
      body: JSON.stringify(data),
    });
  }
  async function callback(path: string, digits = '', extra = {}, valid = true) {
    const params = {
      AccountSid: c.TWILIO_ACCOUNT_SID!,
      CallSid: sid,
      To: c.TWILIO_PHONE_NUMBER!,
      Digits: digits,
      ...extra,
    };
    const signature = twilio.getExpectedTwilioSignature(
      c.TWILIO_AUTH_TOKEN!,
      c.PUBLIC_URL + path,
      params,
    );
    return fetch(origin + path, {
      method: 'POST',
      headers: { 'X-Twilio-Signature': valid ? signature : 'bad' },
      body: new URLSearchParams(params),
    });
  }
  function socket(path: string, valid = true) {
    const signature = twilio.getExpectedTwilioSignature(
      c.TWILIO_AUTH_TOKEN!,
      c.PUBLIC_URL + path,
      {},
    );
    const ws = new WebSocket(origin.replace('http', 'ws') + path, {
      headers: { 'x-twilio-signature': valid ? signature : 'bad' },
    });
    t.after(() => ws.terminate());
    return ws;
  }
  const read = async (id: string) =>
    (await fetch(origin + '/api/session', { headers: { Authorization: 'Bearer ' + id } })).json();
  return { origin, events, post, callback, socket, read };
}

const setup = { role: 'Backend Engineer', count: 3, mode: 'inbound' };
test(
  'Signed inbound call → consent → streamed questions → phone and browser recap',
  { timeout: 8000 },
  async (t) => {
    const { post, callback, socket, read } = await harness(t);
    const { id, pin } = await (await post('/api/sessions', setup)).json();
    assert.match(pin, /^\d{6}$/);
    assert.equal((await callback('/twilio/incoming', '', {}, false)).status, 403);
    assert.match(await (await callback('/twilio/incoming')).text(), /<Gather.*six digit/);
    assert.match(await (await callback('/twilio/join', '123')).text(), /invalid/);
    const xml = await (await callback('/twilio/join', pin)).text();
    assert.match(xml, /ConversationRelay/);
    assert.match(
      await (await callback('/twilio/join', pin, { CallSid: 'CA' + '3'.repeat(32) })).text(),
      /invalid/,
    );
    const key = xml.match(/relay\/([a-f0-9]+)/)![1];
    const path = '/twilio/relay/' + key;
    const bad = socket(path, false);
    assert.match((await once(bad, 'error'))[0].message, /403/);
    const ws = socket(path);
    await once(ws, 'open');
    function send(event: object) {
      ws.send(JSON.stringify(event));
    }
    async function receive(event: object) {
      const result = once(ws, 'message');
      send(event);
      return JSON.parse((await result)[0].toString());
    }
    assert.equal(
      (await receive({ type: 'setup', callSid: sid, accountSid: c.TWILIO_ACCOUNT_SID })).type,
      'text',
    );
    send({ type: 'prompt', voicePrompt: 'partial', last: false });
    send({ type: 'interrupt', utteranceUntilInterrupt: 'How would' });
    for (let i = 1; i <= 3; i++) {
      const frame = await receive({ type: 'prompt', voicePrompt: 'Answer ' + i, last: true });
      assert.equal(frame.type, i < 3 ? 'text' : 'end');
    }
    const state = await read(id);
    assert.equal(state.phase, 'complete');
    assert.equal(state.messages[0].content, 'How would');
    assert.equal(state.answers, 3);
    assert.ok(!JSON.stringify(state).includes('partial'));
    assert.ok(!JSON.stringify(state).includes(key));
    assert.equal(state.notes.improve, 'Mention throughput.');
    assert.match(await (await callback('/twilio/finish/' + key)).text(), /Mention throughput/);
    ws.close();
  },
);
test('Callback requires approval, consent and an allowed destination, avoids repeat calls', async (t) => {
  const { post, events, callback, read } = await harness(t);
  const request = {
    ...setup,
    mode: 'outbound',
    number: '+12025550102',
    access: c.CALL_ACCESS_CODE,
    consent: true,
  };
  for (const change of [{ number: '+12025550103' }, { consent: false }, { access: 'wrong' }])
    assert.equal((await post('/api/sessions', { ...request, ...change })).status, 403);
  assert.deepEqual(events, []);
  const { id } = await (await post('/api/sessions', request)).json();
  assert.equal((await post('/api/sessions', request)).status, 429);
  assert.equal(events[0], request.number);
  const key = events[1];
  assert.match(await (await callback('/twilio/answer/' + key)).text(), /Press one/);
  assert.doesNotMatch(
    await (await callback('/twilio/join/' + key, '2')).text(),
    /ConversationRelay/,
  );
  assert.match(await (await callback('/twilio/join/' + key, '1')).text(), /ConversationRelay/);
  assert.equal((await post('/api/session', {}, key)).status, 404);
  await post('/api/session', {}, id);
  assert.equal(events[2], sid);
  assert.equal((await read(id)).phase, 'complete');
});
test('Judge shortcut works without a browser, mismatched CallSid is rejected', async (t) => {
  const { callback, socket } = await harness(t);
  const xml = await (await callback('/twilio/join', '0')).text();
  const ws = socket(xml.match(/(\/twilio\/relay\/[a-f0-9]+)/)![1]);
  await once(ws, 'open');
  ws.send(JSON.stringify({ type: 'setup', callSid: 'wrong', accountSid: c.TWILIO_ACCOUNT_SID }));
  assert.equal((await once(ws, 'close'))[0], 1008);
});
test('Waiting codes expire and old transcripts get purged', () => {
  const sessions = new Sessions();
  const session = sessions.create({ ...setup, projects: [] }, coach);
  sessions.sweep(session.created + 301000);
  assert.equal(session.phase, 'failed');
  sessions.sweep(session.ended + 901000);
  assert.equal(sessions.byId(session.id), undefined);
});
