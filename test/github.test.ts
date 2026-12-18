import { describe, expect, test } from 'bun:test';
import { GitHub } from '../src/github';

const A = 'a'.repeat(40), B = 'b'.repeat(40);
const pull = { number: 4, html_url: 'https://github.com/acme/repo/pull/4', state: 'open', merged: false, merge_commit_sha: null, draft: false, user: { login: 'owner' }, head: { ref: 'feature', sha: A, repo: { full_name: 'acme/repo' } }, base: { ref: 'main', sha: B, repo: { full_name: 'acme/repo' } }, title: 'Title', body: '' };
function fake(handler: (url: URL, init: RequestInit) => unknown): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const result = handler(new URL(String(url)), init!);
    return result instanceof Response ? result : Response.json(result);
  }) as typeof fetch;
}
const client = (handler: (url: URL, init: RequestInit) => unknown) => new GitHub('acme/repo', { apiUrl: 'http://127.0.0.1:3000/', token: 'secret', fetcher: fake(handler) });

describe('GitHub adapter', () => {
  test('finds an exact open pull and requests detail', async () => {
    const paths: string[] = [];
    const gh = client((url, init) => { paths.push(url.pathname + url.search); expect(init.redirect).toBe('error'); return url.pathname.endsWith('/pulls') ? [{ number: 4 }] : pull; });
    expect((await gh.findPull('feature'))?.head).toBe(A);
    expect(paths[0]).toContain('head=acme%3Afeature'); expect(paths[1]).toEndWith('/pulls/4');
  });
  test('refuses ambiguity and invalid API origins', async () => {
    await expect(client(() => [{ number: 4 }, { number: 5 }]).findPull('feature')).rejects.toThrow();
    expect(() => new GitHub('acme/repo', { apiUrl: 'https://evil.example/' })).toThrow();
    expect(() => new GitHub('acme/repo', { apiUrl: 'http://localhost.evil.example/' })).toThrow();
  });
  test('creates a draft and confirms identity', async () => {
    let body: unknown;
    const gh = client((url, init) => {
      if (init.method === 'POST') { body = JSON.parse(String(init.body)); return { number: 4 }; }
      if (url.pathname.endsWith('/pulls')) return [];
      return { ...pull, draft: true };
    });
    expect((await gh.publish({ branch: 'feature', base: 'main', head: A, title: 'Title' })).draft).toBe(true);
    expect(body).toEqual({ head: 'feature', base: 'main', title: 'Title', draft: true });
  });
  test('preserves an existing title and body unless supplied, while allowing retarget', async () => {
    const patches: unknown[] = [];
    let current = { ...pull, title: 'Manual title', body: 'Manual body' };
    const gh = client((url, init) => {
      if (init.method === 'PATCH') {
        const patch: { base?: string } = JSON.parse(String(init.body));
        patches.push(patch);
        if (patch.base) current = { ...current, base: { ...current.base, ref: patch.base } };
        return current;
      }
      return url.pathname.endsWith('/pulls') ? [{ number: 4 }] : current;
    });
    await gh.publish({ branch: 'feature', base: 'main', head: A });
    expect(patches).toEqual([]);
    await gh.publish({ branch: 'feature', base: 'develop', head: A });
    expect(patches).toEqual([{ base: 'develop' }]);
  });
  test('defaults a new pull title to its branch', async () => {
    let created: unknown;
    const gh = client((url, init) => {
      if (init.method === 'POST') { created = JSON.parse(String(init.body)); return { number: 4 }; }
      return url.pathname.endsWith('/pulls') ? [] : { ...pull, draft: true };
    });
    await gh.publish({ branch: 'feature', base: 'main', head: A });
    expect(created).toEqual({ head: 'feature', base: 'main', title: 'feature', draft: true });
  });
  test('maps non-success checks conservatively using exact SHA', async () => {
    const paths: string[] = [];
    const gh = client(url => { paths.push(url.pathname + url.search); return url.pathname.endsWith('/check-runs') ? { check_runs: [{ name: 'ok', head_sha: A, status: 'completed', conclusion: 'success' }, { name: 'bad', head_sha: A, status: 'completed', conclusion: 'neutral' }, { name: 'wait', head_sha: A, status: 'queued', conclusion: null }] } : { sha: A, statuses: [{ context: 'legacy', state: 'error' }] }; });
    expect(await gh.checks(A)).toEqual([{ name: 'ok', source: 'check-run', state: 'pass' }, { name: 'bad', source: 'check-run', state: 'fail' }, { name: 'wait', source: 'check-run', state: 'pending' }, { name: 'legacy', source: 'status', state: 'fail' }]);
    expect(paths.every(p => p.includes(A))).toBe(true); expect(paths[0]).toContain('filter=latest');
  });
  test('merge requires strict protection and sends expected SHA', async () => {
    let sent: unknown;
    const gh = client((url, init) => { if (url.pathname.endsWith('/protection')) return { required_status_checks: { strict: true, contexts: ['ci'] }, enforce_admins: { enabled: true } }; if (url.pathname.endsWith('/branches/main')) return { commit: { sha: B } }; if (url.pathname.endsWith('/merge')) { sent = JSON.parse(String(init.body)); return { merged: true, sha: B }; } return pull; });
    expect(await gh.merge(4, A, 'squash', { base: 'main', baseHead: B })).toEqual({ sha: B }); expect(sent).toEqual({ sha: A, merge_method: 'squash' });
    const unsafe = client(url => url.pathname.endsWith('/protection') ? { required_status_checks: { strict: false }, enforce_admins: { enabled: true } } : pull);
    await expect(unsafe.merge(4, A, 'merge', { base: 'main', baseHead: B })).rejects.toThrow();
    const draft = client(() => ({ ...pull, draft: true })); await expect(draft.merge(4, A, 'merge', { base: 'main', baseHead: B })).rejects.toThrow();
  });
  test('rejects changed base, unprotected base and mismatched check revisions', async () => {
    let puts = 0;
    const changed = client((url, init) => {
      if (init.method === 'PUT') puts++;
      if (url.pathname.endsWith('/protection')) return { required_status_checks: { strict: true, contexts: ['ci'] }, enforce_admins: { enabled: true } };
      if (url.pathname.endsWith('/branches/main')) return { commit: { sha: A } };
      return pull;
    });
    await expect(changed.merge(4, A, 'merge', { base: 'main', baseHead: B })).rejects.toThrow(); expect(puts).toBe(0);
    const noChecks = client(() => ({ required_status_checks: { strict: true, contexts: [] }, enforce_admins: { enabled: true } }));
    await expect(noChecks.requireStrictBase('main')).rejects.toThrow();
    const wrong = client(url => url.pathname.endsWith('/check-runs') ? { check_runs: [{ name: 'ci', head_sha: B, status: 'completed', conclusion: 'success' }] } : { sha: A, statuses: [] });
    await expect(wrong.checks(A)).rejects.toThrow();
  });
  test('loopback does not use real GitHub tokens', async () => {
    const ghToken = process.env.GH_TOKEN, githubToken = process.env.GITHUB_TOKEN, testToken = process.env.LANES_GITHUB_TEST_TOKEN;
    try {
      process.env.GH_TOKEN = 'real-secret'; delete process.env.GITHUB_TOKEN; delete process.env.LANES_GITHUB_TEST_TOKEN;
      const gh = new GitHub('acme/repo', { apiUrl: 'http://127.0.0.1:1234/', fetcher: fake(() => { throw new Error('should not send'); }) });
      await expect(gh.authenticatedActor()).rejects.toThrow('token required');
    } finally {
      if (ghToken === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = ghToken;
      if (githubToken === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = githubToken;
      if (testToken === undefined) delete process.env.LANES_GITHUB_TEST_TOKEN; else process.env.LANES_GITHUB_TEST_TOKEN = testToken;
    }
  });
  test('paginates reviews in order and preserves revision evidence', async () => {
    const review = { user: { login: 'reviewer' }, author_association: 'MEMBER', commit_id: A, state: 'APPROVED', body: 'ok' };
    const pages: string[] = [];
    const gh = client(url => { pages.push(url.searchParams.get('page')!); return url.searchParams.get('page') === '1' ? Array.from({ length: 100 }, () => review) : [{ ...review, state: 'CHANGES_REQUESTED' }]; });
    const reviews = await gh.reviews(4);
    expect(pages).toEqual(['1', '2']); expect(reviews).toHaveLength(101); expect(reviews[100]?.state).toBe('CHANGES_REQUESTED'); expect(reviews[0]?.head).toBe(A);
  });
  test('never includes server body or credentials in errors and rejects redirects', async () => {
    const gh = client(() => new Response('secret server details', { status: 403 }));
    try { await gh.authenticatedActor(); throw new Error('expected rejection'); } catch (e) { expect(String(e)).not.toContain('secret'); }
    const redirect = new GitHub('acme/repo', { apiUrl: 'http://localhost:1234/', token: 'secret', fetcher: fake((_u, init) => { expect(init.redirect).toBe('error'); throw new Error('secret'); }) });
    try { await redirect.authenticatedActor(); throw new Error('expected rejection'); } catch (e) { expect(String(e)).not.toContain('secret'); }
  });
});

test('review thread queries refuse incomplete results', async () => {
  const page = { nodes: [{ isResolved: false }], pageInfo: { hasNextPage: true, endCursor: 'repeat' } };
  const data = { repository: { pullRequest: { reviewThreads: page } } };
  await expect(client(() => ({ data, errors: [{ message: 'partial' }] })).unresolvedThreads(1))
    .rejects.toThrow('Cannot verify review threads');
  await expect(client(() => ({ data })).unresolvedThreads(1)).rejects.toThrow('pagination');
  await expect(client(() => ({ data: null })).unresolvedThreads(1)).rejects.toThrow('Malformed');
});

describe('GitHub markReady', () => {
  const draftPull = { ...pull, node_id: 'PR_node4', draft: true };
  const success = { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } };
  test('converts a draft with its node id through GraphQL only', async () => {
    let draft = true, sent: { query: string; variables: unknown } | undefined;
    const requests: string[] = [];
    const gh = client((url, init) => {
      requests.push(`${init.method ?? 'GET'} ${url.pathname}`);
      if (url.pathname === '/graphql') { sent = JSON.parse(String(init.body)); draft = false; return success; }
      return { ...draftPull, draft };
    });
    const result = await gh.markReady(4, A);
    expect(result.changed).toBe(true); expect(result.pull.draft).toBe(false);
    expect(sent?.query).toMatch(/markPullRequestReadyForReview\s*\(\s*input/); expect(sent?.variables).toEqual({ pullRequestId: 'PR_node4' });
    expect(sent?.query).toMatch(/\$pullRequestId:\s*ID!/); expect(sent?.query).toMatch(/pullRequestId:\s*\$pullRequestId/); expect(sent?.query).toMatch(/pullRequest\s*\{\s*isDraft\s*\}/);
    expect(requests.filter(r => r.startsWith('PATCH'))).toEqual([]);
  });
  test('is a no-op without a mutation when the pull is not a draft', async () => {
    let posts = 0;
    const gh = client((url, init) => { if (init.method === 'POST') posts++; return pull; });
    expect((await gh.markReady(4, A)).changed).toBe(false); expect(posts).toBe(0);
  });
  test('refuses state or head mismatch and a missing node id before mutating', async () => {
    let posts = 0;
    const count = (init: RequestInit) => { if (init.method === 'POST') posts++; };
    await expect(client((_u, i) => { count(i); return { ...draftPull, state: 'closed' }; }).markReady(4, A)).rejects.toThrow('not eligible');
    await expect(client((_u, i) => { count(i); return { ...draftPull, merged: true, state: 'closed' }; }).markReady(4, A)).rejects.toThrow('not eligible');
    await expect(client((_u, i) => { count(i); return { ...draftPull, merged: true }; }).markReady(4, A)).rejects.toThrow('not eligible');
    await expect(client((_u, i) => { count(i); return draftPull; }).markReady(4, B)).rejects.toThrow('not eligible');
    await expect(client((_u, i) => { count(i); return { ...pull, draft: true }; }).markReady(4, A)).rejects.toThrow('Malformed');
    await expect(client((_u, i) => { count(i); return { ...draftPull, node_id: '' }; }).markReady(4, A)).rejects.toThrow('Malformed');
    await expect(client((_u, i) => { count(i); return { ...draftPull, node_id: 123 }; }).markReady(4, A)).rejects.toThrow('Malformed');
    expect(posts).toBe(0);
  });
  test('refuses error responses and conversions that are not confirmed', async () => {
    const errored = client(url => url.pathname === '/graphql' ? { ...success, errors: [{ message: 'denied' }] } : draftPull);
    await expect(errored.markReady(4, A)).rejects.toThrow('Cannot mark pull request ready');
    // The first pull is a draft; the REST re-pull afterwards reports ready, so only the mutation response says it is still a draft.
    let converted = false;
    const stillDraft = client(url => {
      if (url.pathname === '/graphql') { converted = true; return { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: true } } } }; }
      return converted ? pull : draftPull;
    });
    await expect(stillDraft.markReady(4, A)).rejects.toThrow('still a draft');
    const unconfirmed = client(url => url.pathname === '/graphql' ? success : draftPull);
    await expect(unconfirmed.markReady(4, A)).rejects.toThrow('not marked ready');
    const malformed = client(url => url.pathname === '/graphql' ? { data: null } : draftPull);
    await expect(malformed.markReady(4, A)).rejects.toThrow('Malformed');
  });
});
