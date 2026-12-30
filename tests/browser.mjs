import { routerCoach } from '../src/coach.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import twilio from 'twilio';
import WebSocket from 'ws';
import { createApp } from '../src/server.ts';
import { config } from '../src/config.ts';

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const errors = [];
const servers = [];
let socket;
async function studio(c, providers) {
  const server = createApp(c, providers);
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
try {
  const page = await browser.newPage({ viewport: { width: 1160, height: 760 } });
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.message));
  const preview = await studio(config({}));
  await page.goto(preview);
  await page.locator('#play').waitFor();
  await page.locator('#help').click();
  await page.locator('#close').click();
  for (const width of [320, 390, 768, 1160]) {
    await page.setViewportSize({ width, height: 760 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  await page.locator('#scenario').selectOption({ index: 2 });
  await page.locator('#play').click();
  assert.match(await page.locator('#captions').textContent(), /deploy a service/);
  await page.locator('#finish').click();
  console.log('Preview, help and four viewport widths passed');

  const c = config({
    PUBLIC_URL: 'https://studio.example',
    TWILIO_ACCOUNT_SID: 'AC' + 'a'.repeat(32),
    TWILIO_AUTH_TOKEN: 'browser-test-'.repeat(2),
    TWILIO_PHONE_NUMBER: '+12025550100',
    OPENROUTER_API_KEY: 'sample-key-only',
    ALLOWED_NUMBERS: '+12025550110',
    CALL_ACCESS_CODE: 'test-access-only',
  });
  const questions = [
    'In Checkout, how did you prevent duplicate payments?',
    'What happens if two copies of the same request arrive together?',
    'How would you test that race condition?',
  ];
  const answers = [
    'I gave each payment request a unique idempotency key.',
    'A database constraint lets only one insert succeed.',
    'I’d replay the request in parallel and verify a single charge.',
  ];
  const sid = 'CA' + 'b'.repeat(32);
  let callback = '';
  const inference = [];
  const origin = await studio(c, {
    async lookup() {
      return [{ name: 'Checkout', description: 'Order processing', language: 'Go', topics: [] }];
    },
    coach: routerCoach(c, async (url, init) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
      const request = JSON.parse(init.body);
      const context = JSON.parse(request.messages[1].content);
      const received = context.messages.filter((m) => m.role === 'user').map((m) => m.content);
      inference.push(received.length);
      if (request.stream) {
        assert.equal(context.projects[0].name, 'Checkout');
        const question = questions[received.length];
        const frame = (content) =>
          'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n';
        return new Response(
          frame(question.slice(0, 8)) + frame(question.slice(8)) + 'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      assert.deepEqual(received, answers);
      const content = JSON.stringify({
        strength: 'You backed the key with a database constraint.',
        improve: 'Explain what the second caller sees while the first request is pending.',
        practice: 'How would you recover after a payment provider timeout?',
      });
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
    }),
    dialer: {
      async call(number, key) {
        callback = key;
        return sid;
      },
      async stop(id) {
        assert.equal(id, sid);
      },
    },
  });
  // Simulate the HTTPS origin a reverse proxy would expose.
  await page.route('**/api/**', async (route) => {
    const response = await route.fetch({
      headers: { ...route.request().headers(), origin: c.PUBLIC_URL },
    });
    await route.fulfill({ response });
  });
  const screenshot = async (name) => {
    if (process.env.CAPTURE_DIR)
      await page.screenshot({
        path: process.env.CAPTURE_DIR + '/' + name + '.png',
        animations: 'disabled',
      });
  };
  await page.goto(origin);
  await page.locator('#form').waitFor();
  await page.locator('#profile').fill('octo-demo');
  await page.locator('#profile').blur();
  await page.evaluate(() => document.fonts.ready);
  await screenshot('01');
  await page.locator('#submit').click();
  await page.locator('#pin').waitFor();
  const pin = (await page.locator('#pin').innerText()).replace(' ', '');
  assert.match(pin, /^\d{6}$/);
  await screenshot('02');
  const action = '/twilio/join';
  const params = {
    AccountSid: c.TWILIO_ACCOUNT_SID,
    CallSid: sid,
    To: c.TWILIO_PHONE_NUMBER,
    Digits: pin,
  };
  const twiml = await (
    await fetch(origin + action, {
      method: 'POST',
      body: new URLSearchParams(params),
      headers: {
        'x-twilio-signature': twilio.getExpectedTwilioSignature(
          c.TWILIO_AUTH_TOKEN,
          c.PUBLIC_URL + action,
          params,
        ),
      },
    })
  ).text();
  const path = twiml.match(/\/twilio\/relay\/[a-f0-9]+/)[0];
  socket = new WebSocket(origin.replace('http:', 'ws:') + path, {
    headers: {
      'x-twilio-signature': twilio.getExpectedTwilioSignature(
        c.TWILIO_AUTH_TOKEN,
        c.PUBLIC_URL + path,
        {},
      ),
    },
  });
  await once(socket, 'open');
  socket.send(JSON.stringify({ type: 'setup', accountSid: c.TWILIO_ACCOUNT_SID, callSid: sid }));
  for (let i = 0; i < 3; i++) {
    await page.getByText(questions[i], { exact: true }).waitFor();
    await screenshot('0' + (3 + i));
    socket.send(JSON.stringify({ type: 'prompt', voicePrompt: answers[i], last: true }));
  }
  await page.locator('#feedback').waitFor();
  await screenshot('06');
  assert.deepEqual(inference, [0, 1, 2, 3]);
  assert.ok(!(await page.content()).includes(c.OPENROUTER_API_KEY));
  assert.match(await page.locator('#feedback').textContent(), /constraint/);
  const download = page.waitForEvent('download');
  await page.locator('#download').click();
  assert.equal((await download).suggestedFilename(), 'dialprep.txt');
  console.log('Signed call, browser transcript, recap and download passed');
  socket.close();
  await page.locator('#again').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByText('Call me', { exact: true }).click();
  await page.locator('#number').fill('+1 202 555 0110');
  await page.locator('#access').fill(c.CALL_ACCESS_CODE);
  await page.locator('#consent').check();
  await page.locator('#submit').click();
  await page.getByText('Pick up your phone').waitFor();
  assert.match(callback, /^[a-f0-9]{48}$/);
  await page.reload();
  await page.getByText('Pick up your phone').waitFor();
  await page.locator('#finish').click();
  await page.getByText('Practice ended').waitFor();
  assert.deepEqual(errors, []);
  console.log('Mobile callback, reload recovery and cancellation passed');
} finally {
  socket?.terminate();
  await browser.close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
}
