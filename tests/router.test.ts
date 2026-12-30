import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.ts';
import { routerCoach, type Context } from '../src/coach.ts';
import { eligible, verifyRouter } from '../src/router-check.ts';
import { Session } from '../src/session.ts';

const key = 'local-fixture-only';
const settings = config({ OPENROUTER_API_KEY: key });
const context: Context = { role: 'Backend Engineer', projects: [], messages: [] };
const signal = new AbortController().signal;

test('Both interview stages use price-limited OpenRouter routes, with no automatic retry', async () => {
  const feedback = {
    strength: 'Clear.',
    improve: 'Include scale.',
    practice: 'What if two jobs collide?',
  };
  const requests: boolean[] = [];
  const coach = routerCoach(settings, async (url, init) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + key);
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.signal, signal);
    const data = JSON.parse(String(init?.body));
    assert.deepEqual(data.models, [
      'deepseek/deepseek-v4.1-flash',
      'deepseek/deepseek-v4-flash-0731',
    ]);
    assert.deepEqual(data.provider.max_price, { prompt: 0.06, completion: 0.24, request: 0 });
    assert.equal(data.provider.require_parameters, true);
    assert.equal(data.reasoning.effort, 'none');
    requests.push(data.stream);
    if (data.stream) {
      assert.equal(data.max_tokens, 100);
      const stream = new ReadableStream({
        start(controller) {
          const raw =
            ': OPENROUTER PROCESSING\r\n\r\n' +
            [{ reasoning: 'not speech' }, { content: 'Which ' }, { content: 'café?' }]
              .map((delta) => 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\r\n\r\n')
              .join('') +
            'data: [DONE]\r\n\r\n';
          for (const byte of new TextEncoder().encode(raw)) controller.enqueue(Uint8Array.of(byte));
          controller.close();
        },
      });
      return new Response(stream);
    }
    assert.equal(data.max_tokens, 260);
    assert.equal(data.response_format.json_schema.strict, true);
    assert.deepEqual(data.response_format.json_schema.schema.required, [
      'strength',
      'improve',
      'practice',
    ]);
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(feedback) } }],
    });
  });
  const chunks = [];
  for await (const text of coach.question(context, signal)) chunks.push(text);
  assert.deepEqual(chunks, ['Which ', 'café?']);
  assert.deepEqual(await coach.review(context, signal), feedback);
  assert.deepEqual(requests, [true, false]);
});

test('Disconnected or failed streams never expose provider messages', async () => {
  for (const body of [
    'data: {"error":{"message":"private"}}\n\n',
    'data: {"choices":[{"delta":{"content":"part"}}]}\n\n',
  ]) {
    const session = new Session(
      { ...context, count: 3 },
      routerCoach(settings, async () => new Response(body)),
    );
    await session.connect(() => {});
    assert.match(session.notice, /backup/);
    assert.doesNotMatch(JSON.stringify(session.snapshot()), /private/);
    await session.finish();
  }
});
test('Invalid feedback and credit errors are handled without retry or another model request from the app', async () => {
  let calls = 0;
  const coach = routerCoach(settings, async () => {
    calls++;
    if (calls === 1) return new Response('private', { status: 402 });
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
  });
  await assert.rejects(coach.question(context, signal)[Symbol.asyncIterator]().next(), /402/);
  assert.equal(calls, 1);
  await assert.rejects(coach.review(context, signal));
  assert.equal(calls, 2);
});
test('Long turns stay intact in the transcript while model input is clipped', async () => {
  const long = {
    ...context,
    messages: Array.from({ length: 16 }, () => ({
      role: 'user' as const,
      content: 'X'.repeat(5000),
    })),
  };
  const coach = routerCoach(settings, async (_url, init) => {
    const input = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    assert.equal(input.messages.length, 8);
    assert.ok(input.messages.at(-1).content.length < 1810);
    return new Response(
      'data: {"choices":[{"delta":{"content":"Ready?"},"finish_reason":"stop"}]}\n\n',
    );
  });
  for await (const token of coach.question(long, signal)) assert.equal(token, 'Ready?');
  assert.equal(long.messages[0].content.length, 5000);
});
test('The key check uses only metadata and rejects expensive or incomplete providers', async () => {
  const p = {
    status: 0,
    pricing: { prompt: '0.00000005', completion: '0.00000024' },
    supported_parameters: ['max_tokens', 'reasoning', 'structured_outputs'],
  };
  assert.ok(eligible(p));
  assert.ok(!eligible({ ...p, supported_parameters: [] }));
  assert.ok(!eligible({ ...p, pricing: { ...p.pricing, request: '0.01' } }));
  assert.ok(!eligible({ ...p, pricing: { ...p.pricing, prompt: '0.000002' } }));
  let calls = 0;
  const outcome = await verifyRouter(key, async (url, init) => {
    calls++;
    assert.ok(!init?.method || init.method === 'GET');
    if (String(url).endsWith('/key')) {
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + key);
      return Response.json({ data: { limit_remaining: 0.5 } });
    }
    assert.equal(init?.headers, undefined);
    assert.match(String(url), /\/models\/deepseek\/.+\/endpoints$/);
    return Response.json({ data: { endpoints: [p] } });
  });
  assert.equal(outcome, undefined);
  assert.equal(calls, 2);
  assert.match(
    (await verifyRouter(key, async () => Response.json({ data: { limit_remaining: 0 } })))!,
    /limit/,
  );
});

test('Optional sample runs only one question and one review on fictional input', async () => {
  const { sample } = await import('../src/router-sample.ts');
  const stages: string[] = [];
  await sample({
    async *question(c) {
      stages.push('question');
      assert.deepEqual(c.messages, []);
      yield 'Which key?';
    },
    async review(c) {
      stages.push('review');
      assert.equal(c.messages.length, 2);
      return { strength: 'test', improve: 'test', practice: 'test' };
    },
  });
  assert.deepEqual(stages, ['question', 'review']);
});
