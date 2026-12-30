export const endpoint = 'https://openrouter.ai/api/v1';
export const models = ['deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4-flash-0731'] as const;
// OpenRouter's price filters are in USD per million tokens. Never allow a fixed fee.
export const routing = {
  require_parameters: true,
  sort: 'latency',
  max_price: { prompt: 0.06, completion: 0.24, request: 0 },
} as const;
