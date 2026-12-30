import { z } from 'zod';

export const phone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const origin = z
  .url({ protocol: /^https$/ })
  .refine(
    (value) => new URL(value).origin === value,
    'Use an HTTPS origin without paths or a trailing slash',
  );
const settings = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  PUBLIC_URL: origin.optional(),
  TWILIO_ACCOUNT_SID: z
    .string()
    .regex(/^AC[\da-f]{32}$/i)
    .optional(),
  TWILIO_AUTH_TOKEN: z.string().min(20).optional(),
  TWILIO_PHONE_NUMBER: phone.optional(),
  OPENAI_API_KEY: z.string().min(10).optional(),
  OPENAI_MODEL: z.string().trim().min(1).default('gpt-4.1-mini'),
  GITHUB_TOKEN: z.string().min(1).optional(),
  ALLOWED_NUMBERS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean),
    )
    .pipe(z.array(phone)),
  CALL_ACCESS_CODE: z.string().min(12).optional(),
});

export function config(env: NodeJS.ProcessEnv) {
  const result = settings.safeParse(env);
  if (!result.success)
    throw new Error('Invalid settings for ' + result.error.issues.map((e) => e.path[0]).join(', '));
  const c = result.data;
  const live = !!(
    c.PUBLIC_URL &&
    c.TWILIO_ACCOUNT_SID &&
    c.TWILIO_AUTH_TOKEN &&
    c.TWILIO_PHONE_NUMBER &&
    c.OPENAI_API_KEY
  );
  return { ...c, live, outbound: live && c.ALLOWED_NUMBERS.length > 0 && !!c.CALL_ACCESS_CODE };
}
export type Config = ReturnType<typeof config>;
