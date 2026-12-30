import { routerCoach, type Coach, type Context } from './coach.ts';
import { config } from './config.ts';

// This opt-in probe uses exactly one question and one recap. Never send a real transcript.
export async function sample(coach: Coach) {
  const context: Context = { role: 'Backend engineer', projects: [], messages: [] };
  let question = '';
  for await (const token of coach.question(context, AbortSignal.timeout(14000))) question += token;
  if (!question.trim()) throw Error('Empty question');
  context.messages.push(
    { role: 'assistant', content: question },
    {
      role: 'user',
      content: 'I would use persistent idempotency keys and test two concurrent writes.',
    },
  );
  const notes = await coach.review(context, AbortSignal.timeout(8500));
  if (![notes.strength, notes.improve, notes.practice].every((s) => s.trim()))
    throw Error('Empty feedback');
}

if (import.meta.main) {
  try {
    await sample(routerCoach(config(process.env)));
    console.log('Received a streamed question and a complete, structured recap.');
  } catch {
    console.error('Sample failed. Check key limits, route availability and model permissions.');
    process.exitCode = 1;
  }
}
