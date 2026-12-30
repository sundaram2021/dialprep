import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session, type Output } from '../src/session.ts';
import type { Coach } from '../src/coach.ts';
const base = { role: 'Backend engineer', count: 2, projects: [] };
const coach: Coach = {
  async *question(c) {
    yield 'What ';
    yield c.messages.length ? 'broke?' : 'changed?';
  },
  async review() {
    return { strength: 'specifics', improve: 'evidence', practice: 'retry' };
  },
};
test('Streams without losing whitespace, supports interruptions and delivers a single recap', async () => {
  const s = new Session(base, coach);
  const frames: Output[] = [];
  await s.connect((frame) => frames.push(frame));
  assert.deepEqual(frames, [
    { type: 'text', token: 'What ', last: false },
    { type: 'text', token: 'changed?', last: true },
  ]);
  s.interrupt('What');
  await s.answer('Could you repeat that?');
  assert.equal(s.answers, 0);
  assert.equal(s.context.messages[0].content, 'What changed?');
  await s.answer('Retries');
  await s.answer('A duplicate order');
  await s.finish();
  assert.equal(s.phase, 'complete');
  assert.equal(s.notes?.strength, 'specifics');
  assert.equal(frames.filter((f) => f.type === 'end').length, 1);
  assert.ok(!JSON.stringify(s.snapshot()).includes(s.key));
});
test('Late output from an interrupted stream never reaches the caller', async () => {
  const ready = Promise.withResolvers<void>();
  const s = new Session(base, {
    ...coach,
    async *question(c) {
      if (!c.messages.length) {
        yield 'Old';
        await ready.promise;
        yield ' message';
      } else yield 'New';
    },
  });
  const frames: Output[] = [];
  const pending = s.connect((f) => frames.push(f));
  s.interrupt('');
  await s.answer('We built a queue.');
  ready.resolve();
  await pending;
  assert.deepEqual(frames, [{ type: 'text', token: 'New', last: true }]);
  await s.answer('end the interview');
  assert.equal(s.phase, 'complete');
});
test('Provider failures preserve the interview and transcript', async () => {
  const s = new Session(base, {
    async *question() {
      throw Error('private');
    },
    async review() {
      throw Error('private');
    },
  });
  await s.connect(() => {});
  await s.answer('An index.');
  await s.finish();
  assert.equal(s.context.messages.length, 3);
  assert.equal(s.phase, 'complete');
  assert.ok(!JSON.stringify(s.snapshot()).includes('private'));
});

test('Repeated interruptions have a fixed request budget and still leave room for the recap', async () => {
  let requests = 0,
    reviews = 0;
  const s = new Session(
    { ...base, count: 3 },
    {
      async *question(_context, signal) {
        requests++;
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        yield 'stale';
      },
      async review() {
        reviews++;
        return { strength: 'A', improve: 'B', practice: 'C' };
      },
    },
  );
  const pending = [s.connect(() => {})];
  for (let i = 0; i < 40; i++) {
    s.interrupt('');
    pending.push(s.answer('repeat'));
  }
  await Promise.all(pending);
  assert.equal(requests, 5);
  assert.equal(s.answers, 0);
  assert.match(s.notice, /budget/);
  await s.answer('I chose a lock.');
  await s.answer('Use a queue.');
  await s.answer('Test concurrent writes.');
  assert.equal(requests, 5);
  assert.equal(reviews, 1);
  assert.equal(s.phase, 'complete');
});
