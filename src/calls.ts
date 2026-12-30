import twilio from 'twilio';
import { Session, type Plan } from './session.ts';
import type { Config } from './config.ts';
import type { Coach } from './coach.ts';

export type Dialer = {
  call: (to: string, key: string) => Promise<string>;
  stop: (sid: string) => Promise<void>;
};

export function dialer(
  c: Config,
  client = twilio(c.TWILIO_ACCOUNT_SID, c.TWILIO_AUTH_TOKEN, {
    timeout: 10000,
    autoRetry: false,
  }),
): Dialer {
  return {
    async call(to, key) {
      const result = await client.calls.create({
        to,
        from: c.TWILIO_PHONE_NUMBER!,
        url: c.PUBLIC_URL + '/twilio/answer/' + key,
        method: 'POST',
        timeout: 25,
        timeLimit: 780,
        statusCallback: c.PUBLIC_URL + '/twilio/status/' + key,
        statusCallbackMethod: 'POST',
        statusCallbackEvent: ['completed'],
      });
      return result.sid;
    },
    async stop(sid) {
      await client.calls(sid).update({ status: 'completed' });
    },
  };
}

export class Sessions {
  private all = new Map<string, Session>();
  byId(id: string) {
    return this.all.get(id);
  }
  byKey(key: string) {
    return this.find((s) => s.key === key);
  }
  find(test: (s: Session) => boolean) {
    for (const s of this.all.values()) if (test(s)) return s;
  }
  create(plan: Plan, coach: Coach) {
    if (this.all.size >= 250) throw Error('Capacity reached');
    const s = new Session(plan, coach);
    while (this.find((other) => other.pin === s.pin))
      s.pin = String(100000 + ((Number(s.pin) - 99999) % 900000));
    this.all.set(s.id, s);
    return s;
  }
  sweep(now = Date.now()) {
    for (const [id, s] of this.all) {
      if (s.ended && now - s.ended >= 15 * 60_000) this.all.delete(id);
      else if (!s.ended && !s.started && now - s.created >= 5 * 60_000)
        s.fail('The call request expired. Start a new round.');
    }
  }
}

export function validSignature(
  c: Config,
  path: string,
  signature: string | undefined,
  fields?: Record<string, string>,
) {
  if (!signature || !c.live) return false;
  const url = c.PUBLIC_URL + path;
  // HTTPS is the upgrade request, WSS is the URL in TwiML. Never trust a forwarded host.
  const urls = fields ? [url] : [url, url.replace(/^https:/, 'wss:')];
  return urls.some((u) => twilio.validateRequest(c.TWILIO_AUTH_TOKEN!, signature, u, fields ?? {}));
}

export async function voice(
  c: Config,
  sessions: Sessions,
  coach: Coach,
  path: string,
  fields: Record<string, string>,
) {
  const twiml = new twilio.twiml.VoiceResponse();
  const { CallSid: sid, Digits: digits, CallStatus: status } = fields;
  const [, , action, key] = path.split('/');
  let s = key ? sessions.byKey(key) : undefined;
  function goodbye(text: string) {
    twiml.say(text);
    twiml.hangup();
    return twiml.toString();
  }
  if (fields.AccountSid !== c.TWILIO_ACCOUNT_SID || !/^CA[a-f\d]{32}$/i.test(sid))
    return goodbye('This call is unavailable.');
  if (key && (!s || (s.sid && s.sid !== sid))) return goodbye('This session has expired.');
  if (action === 'status' && s) {
    if (['busy', 'no-answer', 'failed', 'canceled', 'completed'].includes(status) && !s.ended) {
      if (!s.started)
        s.fail('Call ended before practice began. Please check the number and try again.');
      else void s.finish();
    }
    return twiml.toString();
  }
  if (action === 'finish' && s && s.sid === sid) {
    await s.finish();
    const advice = s.notes
      ? [
          'One thing you did well.',
          s.notes.strength,
          'For next time.',
          s.notes.improve,
          'Try this.',
          s.notes.practice,
        ]
          .join(' ')
          .slice(0, 900)
      : '';
    return goodbye('Thanks for practicing with DialPrep. ' + advice);
  }
  if (action === 'incoming' || action === 'answer') {
    if (action === 'answer' && (s?.phase !== 'ringing' || s.inbound))
      return goodbye('Call canceled.');
    if (action === 'incoming' && fields.To !== c.TWILIO_PHONE_NUMBER)
      return goodbye('Number unavailable.');
    const gather = twiml.gather({
      action: c.PUBLIC_URL + '/twilio/join' + (s ? '/' + s.key : ''),
      method: 'POST',
      numDigits: s ? 1 : 6,
      timeout: 12,
      finishOnKey: '#',
    });
    gather.say(
      'Welcome to DialPrep. This is an AI practice call. Your speech will be transcribed for feedback. The person who set up this call can read the transcript. Avoid private details. ' +
        (s
          ? 'Press one to agree and begin.'
          : 'To agree and start, enter your six digit code or press zero followed by pound for a sample interview.'),
    );
    twiml.hangup();
    return twiml.toString();
  }
  if (action !== 'join') return goodbye('Session unavailable.');
  if (s) {
    if (s.inbound || s.phase !== 'ringing' || digits !== '1') return goodbye('Goodbye.');
  } else {
    if (fields.To !== c.TWILIO_PHONE_NUMBER) return goodbye('Number unavailable.');
    if (sessions.find((other) => other.sid === sid)) return goodbye('Call already connected.');
    if (digits === '0')
      s = sessions.create({ role: 'Backend engineer', count: 3, projects: [] }, coach);
    else if (/^\d{6}$/.test(digits))
      s = sessions.find(
        (other) =>
          other.pin === digits && other.phase === 'waiting' && Date.now() - other.created < 300000,
      );
    if (!s) return goodbye('That code is invalid or has expired. Please start a new call.');
  }
  s.pin = '';
  s.sid = sid;
  s.phase = 'ringing';
  twiml
    .connect({ action: c.PUBLIC_URL + '/twilio/finish/' + s.key, method: 'POST' })
    .conversationRelay({
      url: c.PUBLIC_URL!.replace(/^https:/, 'wss:') + '/twilio/relay/' + s.key,
      language: 'en-US',
      interruptible: 'any',
      reportInputDuringAgentSpeech: true,
      dtmfDetection: true,
      hints: 'GitHub,TypeScript,Kubernetes,PostgreSQL,Redis,API,SQL,JavaScript,Python,Golang',
    });
  twiml.hangup();
  return twiml.toString();
}
