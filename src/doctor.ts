import OpenAI from 'openai';
import twilio from 'twilio';
import { config, type Config } from './config.ts';

type NumberInfo = {
  phoneNumber: string;
  capabilities: { voice: boolean };
  voiceUrl: string;
  voiceMethod: string;
  voiceApplicationSid?: string | null;
  trunkSid?: string | null;
};

export function verifyNumber(c: Config, n?: NumberInfo) {
  if (!n || n.phoneNumber !== c.TWILIO_PHONE_NUMBER || !n.capabilities.voice)
    return 'Choose a Voice number on this Twilio account.';
  if (n.voiceApplicationSid || n.trunkSid)
    return 'A TwiML App or SIP trunk overrides the number webhook.';
  if (n.voiceMethod !== 'POST' || n.voiceUrl !== c.PUBLIC_URL + '/twilio/incoming')
    return 'Set the incoming voice webhook to POST ' + c.PUBLIC_URL + '/twilio/incoming';
}

export async function doctor(c: Config) {
  if (!c.live) {
    console.error(
      'Preview mode. Set PUBLIC_URL, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER and OPENAI_API_KEY on your server.',
    );
    return false;
  }
  const checks = [
    [
      'Public app',
      async () => {
        const r = await fetch(c.PUBLIC_URL + '/api/config', {
          signal: AbortSignal.timeout(8000),
          redirect: 'error',
        });
        const data = await r.json();
        if (!r.ok || !data.live || data.number !== c.TWILIO_PHONE_NUMBER)
          return 'Check the public URL and deployed configuration.';
      },
    ],
    [
      'Twilio Voice',
      async () => {
        const client = twilio(c.TWILIO_ACCOUNT_SID, c.TWILIO_AUTH_TOKEN, { timeout: 8000 });
        const [number] = await client.incomingPhoneNumbers.list({
          phoneNumber: c.TWILIO_PHONE_NUMBER,
          limit: 1,
        });
        return verifyNumber(c, number);
      },
    ],
    [
      'OpenAI model',
      async () => {
        const client = new OpenAI({ apiKey: c.OPENAI_API_KEY, maxRetries: 0, timeout: 8000 });
        await client.models.retrieve(c.OPENAI_MODEL);
      },
    ],
  ] as const;
  const results = await Promise.all(
    checks.map(async ([name, check]) => {
      try {
        const issue = await check();
        if (issue) {
          console.error(name + ' — ' + issue);
          return false;
        }
        console.log(name + ' — OK');
        return true;
      } catch {
        console.error(name + ' — unable to verify. Check network access and credentials.');
        return false;
      }
    }),
  );
  if (results.every(Boolean))
    console.log('Configuration verified. Dial in to test speech, interruptions and feedback.');
  return results.every(Boolean);
}

if (import.meta.main) process.exitCode = (await doctor(config(process.env))) ? 0 : 1;
