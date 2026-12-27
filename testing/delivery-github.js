#!/usr/bin/env node
// Synthetic gh for the supervisor acceptance test. Never contacts a service.
import { readFileSync, writeFileSync } from 'node:fs';
const path = process.env.SCH_SHIP_FIXTURE;
const db = JSON.parse(readFileSync(path, 'utf8'));
const api = process.argv
  .find((a) => a.startsWith('repos/example/store/'))
  ?.slice('repos/example/store/'.length);
const input = process.argv.includes('--input') ? JSON.parse(readFileSync(0, 'utf8')) : null;
function save() {
  writeFileSync(path, JSON.stringify(db));
}
function reply() {
  if (process.argv[2] === 'run') return 'failed: checkout.ts:32\npassword=hidden-value';
  const tag = api.split('/').at(-1);
  const sha = api.split('head_sha=')[1]?.split('&')[0];
  if (api.startsWith('actions/runs?'))
    return {
      total_count: 1,
      workflow_runs: [
        {
          id: 1,
          name: 'Validation',
          head_sha: sha,
          run_attempt: 1,
          status: 'completed',
          conclusion: db.failed ? 'failure' : 'success',
        },
      ],
    };
  if (api === 'actions/runs/1')
    return {
      id: 1,
      name: 'Validation',
      head_sha: db.sha,
      conclusion: 'failure',
      event: 'push',
      run_attempt: 1,
    };
  if (api.startsWith('actions/runs/1/jobs'))
    return {
      jobs: [
        {
          id: 2,
          name: 'Integration',
          steps: [{ name: 'checkout', conclusion: 'failure' }],
          conclusion: 'failure',
        },
      ],
    };
  if (api === 'actions/jobs/2') return { head_sha: db.sha, conclusion: 'failure' };
  if (api === 'actions/runs/1/rerun-failed-jobs') {
    db.failed = false;
    save();
    return {};
  }
  if (api.startsWith('commits/')) return { sha: tag };
  if (api.startsWith('git/matching-refs/'))
    return db.tags[tag] && api.includes('tags/') ? [{ ref: 'refs/tags/' + tag }] : [];
  if (api === 'releases') {
    db.tags[input.tag_name] = input.target_commitish;
    save();
    return input;
  }
  if (api.startsWith('releases/tags/'))
    return { tag_name: tag, draft: false, assets: [{ name: 'store.zip', size: 34 }] };
  if (api.startsWith('git/ref/tags/')) return { object: { type: 'commit', sha: db.tags[tag] } };
  if (api === 'environments/staging') return { name: 'staging' };
  if (api === 'actions/workflows/site.yml')
    return { state: 'active', path: '.github/workflows/site.yml' };
  if (api.startsWith('contents/'))
    return {
      content: Buffer.from(
        'run-name: ${{ inputs.request_id }}\non:\n  workflow_dispatch:\n    inputs:\n      request_id:\n      revision:\n      environment:\n      mode:',
      ).toString('base64'),
    };
  if (api.endsWith('/dispatches')) {
    db.runs.push(input.inputs);
    save();
    if (db.runs.length === 1) process.exit(1);
    return {};
  }
  if (api.startsWith('actions/workflows/site.yml/runs'))
    return {
      workflow_runs: db.runs.map((r, i) => ({
        display_title: r.request_id,
        head_sha: r.revision,
        id: i + 1,
        status: 'completed',
        conclusion: 'success',
        event: 'workflow_dispatch',
      })),
    };
  if (api.startsWith('deployments?'))
    return db.runs
      .map((r, i) => ({
        id: i + 1,
        sha: r.revision,
        environment: r.environment,
        payload: { request_id: r.request_id, run_id: i + 1 },
      }))
      .slice(0, db.hideLast ? -1 : undefined);
  if (api.includes('/statuses?')) return [{ state: 'success' }];
  throw Error(api);
}
const result = reply();
console.log(typeof result === 'string' ? result : JSON.stringify(result));
