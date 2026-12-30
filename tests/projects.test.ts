import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGithubUsername, projects } from '../src/projects.ts';
import { config } from '../src/config.ts';

test('Accepts profile links and handles, never requests arbitrary domains', async () => {
  for (const input of ['@demo', 'demo', 'github.com/demo', 'https://www.github.com/demo/'])
    assert.equal(parseGithubUsername(input), 'demo');
  for (const input of [
    'https://github.com.example.org/demo',
    'https://github.com@evil.org/abc',
    '../admin',
    'a_b',
  ])
    assert.equal(parseGithubUsername(input), '');
  await assert.rejects(projects('https://example.org/admin'));
});
test('Project context excludes forks, archived and private work', async () => {
  const repo = {
    name: 'demo',
    description: null,
    language: 'Go',
    private: false,
    fork: false,
    archived: false,
  };
  const data = await projects('demo', undefined, async (url) => {
    assert.equal(new URL(String(url)).host, 'api.github.com');
    return Response.json([
      repo,
      { ...repo, private: true },
      { ...repo, fork: true },
      { ...repo, archived: true },
    ]);
  });
  assert.deepEqual(data, [{ name: 'demo', language: 'Go', description: undefined, topics: [] }]);
});
test('A missing key disables live calling and invalid settings never echo a secret', () => {
  assert.equal(config({}).live, false);
  assert.throws(
    () => config({ TWILIO_AUTH_TOKEN: 'short-secret' }),
    /^Error: Invalid settings for TWILIO_AUTH_TOKEN$/,
  );
});
