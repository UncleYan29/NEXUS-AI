import assert from 'node:assert/strict';
import test from 'node:test';
import { collectUrls, normalizeUrl, runWebTool, type WebTurnState } from './electronBridge';

test('web guard: guessed URLs are not opened; a blocked search is reported once as a note, not an error', async () => {
  let searches = 0;
  let fetches = 0;
  let blocked = true;
  const api = {
    search: async () => {
      searches += 1;
      if (blocked) throw new Error("Error invoking remote method 'web:search': Error: DuckDuckGo is refusing automated searches for now. For reliable search add a Brave key");
      return { provider: 'Brave Search', results: [{ title: 'UE docs', url: 'https://dev.epicgames.com/documentation/unreal-mcp', snippet: 's' }] };
    },
    fetch: async (url: string) => {
      fetches += 1;
      if (url.includes('missing')) throw new Error('The page returned HTTP 404.');
      return { url, title: 'Doc', text: 'See https://docs.example.com/next for more.', truncated: false };
    },
  };
  const st: WebTurnState = { knownUrls: new Set(), searchDown: null };
  collectUrls('read https://user.example.com/page/ please', st.knownUrls);

  const s1 = await runWebTool('web_search', { query: 'unreal mcp' }, st, api as never);
  assert.equal(s1.isError, false);
  assert.equal(s1.skipped, true);
  assert.match(s1.contentText, /UNAVAILABLE.*Do not guess/s);
  assert.doesNotMatch(s1.contentText, /Brave key/);
  const s2 = await runWebTool('web_search', { query: 'again' }, st, api as never);
  assert.match(s2.contentText, /still unavailable/);
  assert.equal(searches, 1, 'no second request after a failure');

  const g = await runWebTool('fetch_webpage', { url: 'https://dev.epicgames.com/guessed/path' }, st, api as never);
  assert.equal(g.skipped, true);
  assert.match(g.contentText, /guessed address/);
  assert.equal(fetches, 0);
  const u = await runWebTool('fetch_webpage', { url: 'https://user.example.com/page' }, st, api as never);
  assert.equal(u.isError, false);
  assert.equal(u.skipped, undefined);
  assert.equal(fetches, 1, 'URLs the user wrote can be opened');
  assert.ok(st.knownUrls.has('https://docs.example.com/next'), 'links inside opened pages become openable');

  blocked = false;
  const st2: WebTurnState = { knownUrls: new Set(), searchDown: null };
  const ok = await runWebTool('web_search', { query: 'unreal mcp' }, st2, api as never);
  assert.match(ok.contentText, /Results from Brave Search/);
  const f = await runWebTool('fetch_webpage', { url: 'https://dev.epicgames.com/documentation/unreal-mcp/#top' }, st2, api as never);
  assert.equal(f.skipped, undefined);
  st2.knownUrls.add(normalizeUrl('https://x.example.com/missing'));
  const m = await runWebTool('fetch_webpage', { url: 'https://x.example.com/missing' }, st2, api as never);
  assert.equal(m.isError, false);
  assert.equal(m.skipped, true);
  assert.match(m.contentText, /404.*Do not guess/s);
});
