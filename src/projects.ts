import { z } from 'zod';
const GITHUB_USERNAME = /^[a-z\d](?:[a-z\d-]{0,38})$/i;

export function parseGithubUsername(url: string) {
  const trimmed = url.trim();
  if (!trimmed) return '';
  const bare = trimmed.replace(/^@/, '');
  if (GITHUB_USERNAME.test(bare)) return bare;
  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProtocol);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'github.com') return '';
    const [username] = parsed.pathname.split('/').filter(Boolean);
    return username && GITHUB_USERNAME.test(username) ? username : '';
  } catch {
    return '';
  }
}

const repository = z.object({
  name: z.string(),
  description: z.string().nullable(),
  language: z.string().nullable(),
  topics: z.array(z.string()).default([]),
  fork: z.boolean(),
  archived: z.boolean(),
  private: z.boolean(),
});

export async function projects(input: string, token?: string, request = fetch) {
  if (!input) return [];
  const login = parseGithubUsername(input);
  if (!login) throw Error('Invalid profile');
  const response = await request(
    'https://api.github.com/users/' +
      encodeURIComponent(login) +
      '/repos?type=owner&sort=pushed&per_page=30',
    {
      headers: {
        'User-Agent': 'DialPrep',
        Accept: 'application/vnd.github+json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      signal: AbortSignal.timeout(5500),
      redirect: 'error',
    },
  );
  if (!response.ok) throw Error('Profile unavailable');
  return z
    .array(repository)
    .parse(await response.json())
    .filter((r) => !r.fork && !r.archived && !r.private)
    .slice(0, 6)
    .map(({ name, language, description, topics }) => ({
      name,
      language,
      description: description?.slice(0, 240),
      topics: topics.slice(0, 6),
    }));
}
export type Projects = Awaited<ReturnType<typeof projects>>;
