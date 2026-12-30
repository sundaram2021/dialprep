import { test } from 'node:test';
import assert from 'node:assert/strict';
import OpenAI from 'openai';
import twilio from 'twilio';
import { openCoach } from '../src/coach.ts';
import { config } from '../src/config.ts';
import { dialer } from '../src/calls.ts';

const settings = config({
  TWILIO_ACCOUNT_SID: 'AC' + '0'.repeat(32),
  TWILIO_AUTH_TOKEN: 'test-only-'.repeat(3),
  PUBLIC_URL: 'https://example.org',
  TWILIO_PHONE_NUMBER: '+12025550101',
  OPENAI_API_KEY: 'fixture-only',
});

test('OpenAI SDK streams Responses deltas and parses the structured feedback', async () => {
  const feedback = { strength: 'specifics', improve: 'scale', practice: 'replay' };
  const api = new OpenAI({
    apiKey: settings.OPENAI_API_KEY,
    maxRetries: 0,
    fetch: async (_url, init) => {
      const data = JSON.parse(String(init?.body));
      assert.equal(data.store, false);
      assert.equal(data.model, settings.OPENAI_MODEL);
      if (data.stream) {
        const events = ['Which ', 'tradeoff?'].map(
          (delta) =>
            'data: ' + JSON.stringify({ type: 'response.output_text.delta', delta }) + '\n\n',
        );
        return new Response(events.join('') + 'data: [DONE]\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      assert.equal(data.text.format.strict, true);
      return Response.json({
        status: 'completed',
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: JSON.stringify(feedback), annotations: [] }],
          },
        ],
      });
    },
  });
  const context = { role: 'Developer', messages: [], projects: [] };
  const coach = openCoach(settings, api);
  const signal = AbortSignal.timeout(1000);
  const chunks: string[] = [];
  for await (const chunk of coach.question(context, signal)) chunks.push(chunk);
  assert.deepEqual(chunks, ['Which ', 'tradeoff?']);
  assert.deepEqual(await coach.review(context, signal), feedback);
});
test('Twilio SDK sends one bounded call request with signed callback endpoints', async () => {
  const account = settings.TWILIO_ACCOUNT_SID;
  const httpClient = new twilio.RequestClient();
  const requests: Record<string, string>[] = [];
  const sid = 'CA' + 'a'.repeat(32);
  httpClient.axios.defaults.adapter = async (options) => {
    requests.push(Object.fromEntries(new URLSearchParams(options.data)));
    return { status: 201, statusText: 'Created', data: { sid }, headers: {}, config: options };
  };
  const client = twilio(account, settings.TWILIO_AUTH_TOKEN, { httpClient });
  const calls = dialer(settings, client);
  assert.equal(await calls.call('+12025550102', 'test'), sid);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].Url, 'https://example.org/twilio/answer/test');
  assert.equal(requests[0].StatusCallback, 'https://example.org/twilio/status/test');
  assert.equal(requests[0].TimeLimit, '780');
  assert.equal(requests[0].From, settings.TWILIO_PHONE_NUMBER);
  assert.equal(requests[0].To, '+12025550102');
  await calls.stop(sid);
  assert.equal(requests[1].Status, 'completed');
});

test('Setup check detects a TwiML application override or wrong webhook method', async () => {
  const { verifyNumber } = await import('../src/doctor.ts');
  const number = {
    phoneNumber: settings.TWILIO_PHONE_NUMBER!,
    capabilities: { voice: true },
    voiceUrl: settings.PUBLIC_URL + '/twilio/incoming',
    voiceMethod: 'POST',
  };
  assert.equal(verifyNumber(settings, number), undefined);
  assert.match(verifyNumber(settings, { ...number, voiceMethod: 'GET' })!, /POST/);
  assert.match(verifyNumber(settings, { ...number, voiceApplicationSid: 'AP' })!, /overrides/);
  assert.match(verifyNumber(settings, undefined)!, /Voice number/);
});
