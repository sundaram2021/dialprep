import { randomBytes, randomInt } from 'node:crypto';
import type { Coach, Context, Notes } from './coach.ts';
import type { Projects } from './projects.ts';

export type Phase = 'waiting' | 'ringing' | 'live' | 'reviewing' | 'complete' | 'failed';
export type Output = { type: 'text'; token: string; last: boolean } | { type: 'end' };
export type Plan = { role: string; count: number; projects: Projects };
const fallback = [
  'Tell me about one technical choice you made in a recent project.',
  'What would you measure to check that decision?',
  'What could fail first if usage doubled?',
  'How would you reproduce that issue in a test?',
  'What alternative did you rule out?',
  'Which constraint would change your mind?',
  'How would you roll the change out safely?',
  'What would you tell a teammate taking over the project?',
];
const stop =
  /^(?:(?:please|can we|let[’']s) )?(?:stop|quit|finish|end|hang up)(?: (?:the |this |my )?(?:interview|call|session|practice))?(?: now| please)?[.!?]*$/i;
const repeat =
  /^(?:(?:please|can you|could you) )?(?:repeat|say (?:it|that) again)(?: (?:the |that )?question| that| please)?[.!?]*$/i;
export const secret = () => randomBytes(24).toString('hex');

export class Session {
  readonly id = secret();
  readonly key = secret();
  pin = String(randomInt(100000, 1000000));
  sid = '';
  inbound = true;
  phase: Phase = 'waiting';
  context: Context;
  count: number;
  answers = 0;
  started = 0;
  ended = 0;
  created = Date.now();
  notes?: Notes;
  notice = '';
  draft = '';
  busy = false;
  output?: (frame: Output) => void;
  private coach: Coach;
  private active?: AbortController;
  private lastFull = '';
  private questionRequests = 0;
  private timer?: NodeJS.Timeout;
  private reviewTask?: Promise<void>;

  constructor(plan: Plan, coach: Coach) {
    this.context = { role: plan.role, projects: plan.projects, messages: [] };
    this.count = plan.count;
    this.coach = coach;
  }
  snapshot() {
    const { role, messages, projects } = this.context;
    return {
      role,
      messages,
      projects: projects.map((p) => p.name),
      phase: this.phase,
      inbound: this.inbound,
      answers: this.answers,
      count: this.count,
      started: this.started,
      ended: this.ended,
      notice: this.notice,
      notes: this.notes,
      draft: this.draft,
      busy: this.busy,
      pin: this.phase === 'waiting' ? this.pin : undefined,
    };
  }
  connect(output: (frame: Output) => void) {
    if (this.phase !== 'waiting' && this.phase !== 'ringing') return;
    this.pin = '';
    this.started = Date.now();
    this.phase = 'live';
    this.output = output;
    this.timer = setTimeout(() => void this.finish(), 12 * 60_000).unref();
    return this.ask();
  }
  private cancel() {
    this.active?.abort();
    this.active = undefined;
    this.busy = false;
    this.draft = '';
  }
  interrupt(heard: string) {
    if (this.phase !== 'live') return;
    const last = this.context.messages.at(-1);
    if (this.busy) {
      this.cancel();
      if (heard.trim())
        this.context.messages.push({ role: 'assistant', content: heard.slice(0, 600) });
    } else if (last?.role === 'assistant') {
      if (heard.trim()) last.content = heard.slice(0, 600);
      else this.context.messages.pop();
    }
  }
  private async ask() {
    this.cancel();
    this.busy = true;
    const controller = new AbortController();
    this.active = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(14000)]);
    let text = '';
    let pending = '';
    // Account for interrupted generations, even when they emit no text.
    const exhausted = this.questionRequests >= this.count + 2;
    try {
      if (exhausted) throw Error('Call budget reached');
      this.questionRequests++;
      for await (const delta of this.coach.question(structuredClone(this.context), signal)) {
        if (controller.signal.aborted) return;
        const token = delta.replace(/[<>]/g, '');
        if (!token) continue;
        // Keep a token back so Twilio receives a nonempty terminal frame.
        if (pending) this.output?.({ type: 'text', token: pending, last: false });
        pending = token;
        text += token;
        this.draft = text;
        if (text.length > 520) break;
      }
      if (!text.trim()) throw Error('Empty response');
    } catch {
      if (controller.signal.aborted) return;
      this.notice = exhausted
        ? 'Question budget reached. Continuing with practice prompts.'
        : 'The model took too long or was unavailable. Using a backup question.';
      text = text.slice(0, text.length - pending.length);
      pending = (text ? ' Let me rephrase. ' : '') + fallback[this.answers % fallback.length];
      text += pending;
    }
    if (controller.signal.aborted) return;
    this.lastFull = text.trim();
    this.context.messages.push({ role: 'assistant', content: this.lastFull });
    this.draft = '';
    this.busy = false;
    this.output?.({ type: 'text', token: pending, last: true });
  }
  async answer(raw: string) {
    if (this.phase !== 'live') return;
    const content = raw.trim().slice(0, 5000);
    if (!content) return;
    if (stop.test(content)) return this.finish();
    if (repeat.test(content) && !this.lastFull) return this.ask();
    if (repeat.test(content) && this.lastFull) {
      this.cancel();
      const last = this.context.messages.at(-1);
      if (last?.role === 'assistant') last.content = this.lastFull;
      else this.context.messages.push({ role: 'assistant', content: this.lastFull });
      this.output?.({ type: 'text', token: this.lastFull, last: true });
      return;
    }
    const last = this.context.messages.at(-1);
    // A pause can split a single answer while the next question is still loading.
    if (last?.role === 'user') {
      last.content = (last.content + ' ' + content).slice(0, 5000);
    } else {
      this.context.messages.push({ role: 'user', content });
      this.answers++;
    }
    if (this.answers >= this.count) return this.finish();
    await this.ask();
  }
  fail(message: string) {
    if (this.ended) return;
    this.ended = Date.now();
    this.cancel();
    clearTimeout(this.timer);
    this.phase = 'failed';
    this.notice = message;
    this.output?.({ type: 'end' });
    this.output = undefined;
  }
  finish() {
    if (this.ended) return this.reviewTask ?? Promise.resolve();
    this.ended = Date.now();
    this.cancel();
    clearTimeout(this.timer);
    this.phase = 'reviewing';
    this.reviewTask = this.review();
    this.output?.({ type: 'end' });
    this.output = undefined;
    return this.reviewTask;
  }
  private async review() {
    try {
      if (this.answers > 0)
        this.notes = await this.coach.review(this.context, AbortSignal.timeout(8500));
      else this.notice = 'No answers were received. Start a new round when you’re ready.';
    } catch {
      this.notice = 'Feedback is unavailable. You can still review the transcript.';
    }
    this.phase = 'complete';
  }
}
