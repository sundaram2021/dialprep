import { endpoint, models, routing } from './router.ts';
type Provider = {
  status: number;
  service_tier?: string | null;
  pricing: { prompt: string; completion: string; request?: string };
  supported_parameters: string[];
};

export function eligible(p: Provider) {
  const price = routing.max_price;
  return (
    p.status === 0 &&
    !p.service_tier &&
    Number(p.pricing.prompt) <= price.prompt / 1e6 &&
    Number(p.pricing.completion) <= price.completion / 1e6 &&
    Number(p.pricing.request ?? 0) === 0 &&
    ['max_tokens', 'reasoning', 'structured_outputs'].every((v) =>
      p.supported_parameters.includes(v),
    )
  );
}

export async function verifyRouter(key?: string, request: typeof fetch = fetch) {
  if (!key) return 'Set OPENROUTER_API_KEY.';
  const options = { signal: AbortSignal.timeout(10000), redirect: 'error' as const };
  const auth = await request(endpoint + '/key', {
    ...options,
    headers: { Authorization: 'Bearer ' + key },
  });
  if (!auth.ok) return 'OpenRouter could not validate the API key.';
  const { data } = await auth.json();
  if (!data || data.limit_remaining === 0)
    return 'Check the OpenRouter key and its spending limit.';
  for (const id of models) {
    const r = await request(endpoint + '/models/' + id + '/endpoints', options);
    if (!r.ok) continue;
    const providers: Provider[] = (await r.json()).data?.endpoints ?? [];
    if (providers.some(eligible)) return;
  }
  return 'No compatible OpenRouter provider within the price limits.';
}
if (import.meta.main) {
  const issue = await verifyRouter(process.env.OPENROUTER_API_KEY).catch(
    () => 'OpenRouter check unavailable.',
  );
  if (issue) {
    console.error(issue);
    process.exitCode = 1;
  } else
    console.log('OpenRouter key validated. An eligible route is listed. No inference requested.');
}
