import { useEffect, useState, useMemo } from 'react';
import { request } from './api';
import { profileLabels } from './permissionPresentation';
import { InitialModelOptions } from './SessionSettings';
import {
  Preview,
  type Launch,
  type Book,
  type Entry,
  type Library,
  type Profile,
} from './AgentPicker';
import type { Json, SessionRow } from './types';
import { AgentCatalog, AgentResults } from './AgentReports';

const roles = {
  Reviewer:
    'Review the change for regressions. Cite the file and line for each finding and explain how to reproduce it.',
  Frontend:
    'Build the smallest accessible interface that meets the brief. Check narrow windows, keyboard navigation and both themes.',
  Architect:
    'Trace dependencies and ownership before proposing changes. Explain the trade-offs and give a migration path.',
  QA: 'Exercise the acceptance criteria. Report steps, expected and actual results, with evidence for any failures.',
};
type Role = keyof typeof roles;
const fresh = (name = '', project = '') => ({ id: crypto.randomUUID(), name, project });
function starter(role: Role): Profile {
  return {
    ...fresh(role),
    instructions: roles[role],
    permission: role === 'Frontend' ? ':ask-me' : ':read-only',
    model: '',
    effort: '',
    skills: [],
    servers: [],
  };
}
const kinds = { profiles: 'Specialists', skills: 'Skills', servers: 'Connections', teams: 'Teams' };
type Kind = keyof typeof kinds;
const labels = { profiles: 'specialist', skills: 'skill', servers: 'connection', teams: 'team' };
const defaults = {
  profiles: { ...starter('Reviewer'), instructions: '' },
  skills: { text: '' },
  servers: { url: '' },
  teams: { goal: '', criteria: '', steps: [{ profile: '', task: '' }] },
};
const tabs = { ...kinds, catalog: 'Muse catalog', results: 'Results', history: 'History' };
type Tab = keyof typeof tabs;
const safeEffort = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const models = ['', 'muse-wonder-1.0', 'muse-spark-1.3', 'muse-ember-1.1'];
// Transfer only enumerated preferences and team topology. Never serialise a user field.
export function portable(lib: Library) {
  const profiles = lib.profiles.map((p) => ({
    role: Object.keys(roles).find((k) => roles[k as Role] === p.instructions) || 'Reviewer',
    model: Math.max(0, models.indexOf(p.model)),
    effort: safeEffort.indexOf(p.effort),
  }));
  return JSON.stringify(
    {
      format: 1,
      profiles,
      teams: lib.teams.map((t) =>
        t.steps.map((s) => lib.profiles.findIndex((p) => p.id === s.profile)),
      ),
    },
    null,
    2,
  );
}
export function imported(raw: string, lib: Library, project: string): Library {
  if (raw.length > 16000) throw Error('Choose a smaller template.');
  const v = JSON.parse(raw);
  if (
    v?.format !== 1 ||
    !Array.isArray(v.profiles) ||
    !v.profiles.length ||
    v.profiles.length > 48 ||
    !Array.isArray(v.teams) ||
    v.teams.length > 24
  )
    throw Error('Choose a Lascoria team template.');
  const names = new Set([...lib.profiles, ...lib.teams].map((x) => x.name.toLowerCase()));
  function unique(base: string) {
    let i = 1;
    while (names.has((base + ' ' + i).toLowerCase())) i++;
    const name = base + ' ' + i;
    names.add(name.toLowerCase());
    return name;
  }
  const profiles: Profile[] = v.profiles.map((x: Json) => {
    if (
      !x ||
      !Object.hasOwn(roles, x.role) ||
      typeof x.role !== 'string' ||
      !Number.isInteger(x.model) ||
      !Number.isInteger(x.effort) ||
      (!models[x.model] && x.model !== 0) ||
      (!safeEffort[x.effort] && x.effort !== 0)
    )
      throw Error('Unknown specialist settings.');
    return {
      ...starter(x.role),
      permission: ':read-only',
      project,
      name: unique(x.role),
      model: models[x.model],
      effort: safeEffort[x.effort],
    };
  });
  const teams = v.teams.map((a: Json) => {
    if (!Array.isArray(a) || !a.length || a.length > 8) throw Error('Invalid workflow.');
    return {
      ...fresh(unique('Imported team'), project),
      goal: '',
      criteria: '',
      steps: a.map((j) => {
        if (!Number.isInteger(j) || !profiles[j]) throw Error('Missing specialist.');
        return { profile: profiles[j].id, task: profiles[j].instructions };
      }),
    };
  });
  return { ...lib, profiles: [...lib.profiles, ...profiles], teams: [...lib.teams, ...teams] };
}
function ConnectionTest({ url }: { url: string }) {
  const [result, set] = useState<Json>(),
    [busy, wait] = useState(false);
  return (
    <div className="equip-preview">
      <small>
        Contact {url || 'this address'} to list tools. No tool will run. Use a trusted address
        without keys or passwords.
      </small>
      <button
        disabled={!url || busy}
        onClick={async () => {
          wait(true);
          try {
            set(await request('agent/probe', { url, confirmed: true }));
          } catch (e) {
            set({ error: String(e) });
          } finally {
            wait(false);
          }
        }}
      >
        {busy ? 'Checking…' : result ? 'Test again' : 'Test connection'}
      </button>
      {result &&
        (result.error ? (
          <p role="alert">{result.error}</p>
        ) : (
          <>
            <strong role="status">
              Connected · {result.tools.length}
              {result.more ? '+' : ''} tools
            </strong>
            {result.tools.map((t: Json, i: number) => (
              <details key={i}>
                <summary>{t.name}</summary>
                <p>{t.description || 'No description provided.'}</p>
              </details>
            ))}
          </>
        ))}
    </div>
  );
}
function Editor({
  kind,
  data: d,
  update,
  lib,
  projects,
}: {
  kind: Kind;
  data: Json;
  update: (x: Json) => void;
  lib: Library;
  projects: Entry[];
}) {
  const set = (k: string, v: Json) => {
    const next = { ...d, [k]: v };
    if (k === 'project') {
      const allows = (x: Entry) => !x.project || x.project === v;
      if (kind === 'profiles')
        for (const key of ['skills', 'servers'] as const)
          next[key] = d[key].filter((id: string) => lib[key].some((x) => x.id === id && allows(x)));
      if (kind === 'teams')
        next.steps = d.steps.map((s: Json) =>
          lib.profiles.some((x) => x.id === s.profile && allows(x)) ? s : { ...s, profile: '' },
        );
    }
    update(next);
  };
  const field = (k: string, title: string, n: number) => (
    <label>
      {title}
      {n > 512 ? (
        <textarea rows={4} maxLength={n} value={d[k]} onChange={(e) => set(k, e.target.value)} />
      ) : (
        <input value={d[k]} maxLength={n} onChange={(e) => set(k, e.target.value)} />
      )}
    </label>
  );
  const scoped = (x: Entry) => !x.project || x.project === d.project;
  return (
    <>
      {field('name', 'Name', 72)}
      <label>
        Available in
        <select value={d.project} onChange={(e) => set('project', e.target.value)}>
          <option value="">All projects and standalone sessions</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {kind === 'profiles' && (
        <>
          {field('instructions', 'Instructions for Muse', 4000)}
          <div className="equip-grid">
            <label>
              Model
              <select value={d.model} onChange={(e) => set('model', e.target.value)}>
                <InitialModelOptions />
              </select>
            </label>
            <label>
              Effort · {d.effort || 'Default'}
              <input
                type="range"
                min="0"
                max={safeEffort.length - 1}
                value={safeEffort.indexOf(d.effort)}
                aria-valuetext={d.effort || 'Default'}
                onChange={(e) => set('effort', safeEffort[Number(e.target.value)])}
              />
            </label>
          </div>
          <small>Muse keeps its current effort if the selected level is unavailable.</small>
          <label>
            Permission profile
            <select value={d.permission} onChange={(e) => set('permission', e.target.value)}>
              {Object.entries(profileLabels).map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {(['skills', 'servers'] as const).map((k) => (
            <details key={k}>
              <summary>
                {kinds[k]} · {d[k].length}
              </summary>
              <div className="equip">
                {lib[k].filter(scoped).map((x) => (
                  <label key={x.id} className="toggle-switch">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={d[k].includes(x.id)}
                      onChange={(e) =>
                        set(
                          k,
                          e.target.checked
                            ? [...d[k], x.id]
                            : d[k].filter((v: string) => v !== x.id),
                        )
                      }
                    />
                    <span>
                      {x.name}
                      {x.project ? ' · project' : ''}
                    </span>
                  </label>
                ))}
                {!lib[k].some(scoped) && (
                  <small>
                    Add a {labels[k]} in {kinds[k]} first.
                  </small>
                )}
              </div>
            </details>
          ))}
          <Preview p={d} lib={lib} />
        </>
      )}
      {kind === 'skills' && (
        <>
          {field('text', 'Reusable instructions', 4000)}
          <small>
            Attach this skill to a specialist to include it with the first task. Keep credentials
            out of instructions.
          </small>
        </>
      )}
      {kind === 'servers' && (
        <>
          {field('url', 'MCP address · Streamable HTTP', 512)}
          <ConnectionTest key={d.url} url={d.url} />
        </>
      )}
      {kind === 'teams' && (
        <>
          {field('goal', 'Mission objective', 1500)}
          {field('criteria', 'Acceptance criteria', 1500)}
          {d.steps.map((s: Json, i: number) => {
            const step = (change: Json) =>
              set(
                'steps',
                d.steps.map((a: Json, j: number) => (i === j ? { ...a, ...change } : a)),
              );
            return (
              <div key={i} className="equip-preview">
                <label>
                  Step {i + 1}
                  <select value={s.profile} onChange={(e) => step({ profile: e.target.value })}>
                    <option value="">Choose specialist</option>
                    {lib.profiles.filter(scoped).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Responsibility
                  <textarea
                    value={s.task}
                    maxLength={1500}
                    onChange={(e) => step({ task: e.target.value })}
                  />
                </label>
                <div className="equip-actions">
                  {i > 0 && (
                    <button
                      onClick={() => {
                        const a = [...d.steps];
                        a.splice(i, 1);
                        a.splice(i - 1, 0, s);
                        set('steps', a);
                      }}
                    >
                      Move earlier
                    </button>
                  )}
                  {d.steps.length > 1 && (
                    <button
                      onClick={() =>
                        set(
                          'steps',
                          d.steps.filter((_: Json, j: number) => i !== j),
                        )
                      }
                    >
                      Remove step
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {d.steps.length < 8 && (
            <button onClick={() => set('steps', [...d.steps, { profile: '', task: '' }])}>
              Add step
            </button>
          )}
        </>
      )}
    </>
  );
}
export function AgentEcosystem({
  sessions,
  launch,
}: {
  sessions: SessionRow[];
  launch: (intent: Launch) => void;
}) {
  const [tab, go] = useState<Tab>('profiles'),
    [book, set] = useState<Book>(),
    [projects, list] = useState<Entry[]>([]),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [draft, edit] = useState<Json>(),
    [query, search] = useState(''),
    [destination, choose] = useState(''),
    [raw, input] = useState('');
  const [review, check] = useState<{ value: Library; title: string }>();
  async function load() {
    wait(true);
    fail('');
    try {
      const [b, p] = await Promise.all([
        request<Book>('agent/library', { action: 'read' }),
        request('project/list'),
      ]);
      set(b);
      list(p.projects);
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  const lib = book?.value;
  const kind = tab as Kind;
  const scope = (p: Entry) =>
    p.project
      ? projects.find((x) => x.id === p.project)?.name || 'Unavailable project'
      : 'All projects';
  function reset() {
    edit(undefined);
    check(undefined);
    search('');
    fail('');
    input('');
  }
  const changeId = useMemo(() => crypto.randomUUID(), [review]);
  async function save() {
    if (!review || !book) return;
    wait(true);
    try {
      set(
        await request<Book>(
          'agent/library',
          {
            action: 'save',
            revision: book.revision,
            confirmed: true,
            value: review.value,
          },
          changeId,
        ),
      );
      reset();
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <section className="equip" aria-label="Agents and integrations">
      {!review && !draft && (
        <div className="equip-nav">
          <select
            aria-label="Agent library"
            disabled={busy}
            value={tab}
            onChange={(e) => {
              reset();
              go(e.target.value as Tab);
            }}
          >
            {(Object.keys(tabs) as Tab[]).map((t) => (
              <option key={t} value={t}>
                {tabs[t]}
              </option>
            ))}
          </select>
          {lib && tab in kinds && (
            <button className="primary" onClick={() => edit({ ...defaults[kind], ...fresh() })}>
              New {labels[kind]}
            </button>
          )}
        </div>
      )}
      {lib &&
        book &&
        (review ? (
          <>
            <strong>{review.title}</strong>
            <small>
              Applies to future starts. Existing sessions keep their own access until you revoke it
              or archive them.
            </small>
            {(['profiles', 'skills', 'servers', 'teams'] as Kind[]).map((k) => {
              const changed = review.value[k].filter(
                (x) => !lib[k].some((a) => JSON.stringify(a) === JSON.stringify(x)),
              );
              const removed = lib[k].filter((x) => !review.value[k].some((a) => a.id === x.id));
              if (!removed.length && !changed.length) return null;
              return (
                <div className="equip" key={k}>
                  {removed.map((x) => (
                    <p key={x.id}>
                      Remove {labels[k]} · {x.name}
                    </p>
                  ))}
                  {changed.map((x) => (
                    <div key={x.id} className="equip">
                      <small>
                        {kinds[k]} · {scope(x)}
                      </small>
                      {'instructions' in x ? (
                        <>
                          <Preview p={x} lib={review.value} />
                          {x.permission === ':unrestricted' && (
                            <strong>
                              Unrestricted removes the sandbox and approval prompts. Confirm again
                              at launch.
                            </strong>
                          )}
                        </>
                      ) : (
                        <div className="equip-preview">
                          <strong>{x.name}</strong>
                          {'url' in x ? (
                            x.url
                          ) : 'text' in x ? (
                            x.text
                          ) : (
                            <>
                              {x.goal} {x.criteria}
                              {x.steps.map((s, i) => (
                                <p key={i}>
                                  {i + 1}.{' '}
                                  {review.value.profiles.find((p) => p.id === s.profile)?.name} ·{' '}
                                  {s.task}
                                </p>
                              ))}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              );
            })}
            <div className="equip-actions">
              <button
                disabled={busy}
                onClick={() => {
                  fail('');
                  check(undefined);
                }}
              >
                Back
              </button>
              <button
                disabled={busy || JSON.stringify(review.value) === JSON.stringify(lib)}
                className="primary"
                onClick={() => void save()}
              >
                Confirm changes
              </button>
            </div>
          </>
        ) : draft ? (
          <>
            <strong>{draft.name || 'New ' + labels[kind]}</strong>
            <Editor kind={kind} data={draft} update={edit} lib={lib} projects={projects} />
            <div className="equip-actions">
              <button onClick={reset}>Cancel</button>
              {lib[kind].some((x) => x.id === draft.id) && (
                <button
                  onClick={() =>
                    check({
                      title: 'Remove ' + draft.name + '?',
                      value: { ...lib, [kind]: lib[kind].filter((x) => x.id !== draft.id) },
                    })
                  }
                >
                  Remove…
                </button>
              )}
              <button
                className="primary"
                onClick={() =>
                  check({
                    title: 'Review ' + labels[kind],
                    value: {
                      ...lib,
                      [kind]: lib[kind].some((x) => x.id === draft.id)
                        ? lib[kind].map((x) => (x.id === draft.id ? draft : x))
                        : [...lib[kind], draft],
                    },
                  })
                }
              >
                Review changes
              </button>
            </div>
          </>
        ) : tab === 'catalog' ? (
          <AgentCatalog lib={lib} sessions={sessions} />
        ) : tab === 'results' ? (
          <AgentResults sessions={sessions} lib={lib} />
        ) : tab === 'history' ? (
          <>
            <small>
              Current revision {book.revision}. Restoring creates a new revision. Session
              permissions stay unchanged.
            </small>
            {book.history.map((h) => (
              <button
                key={h.revision}
                onClick={() =>
                  check({ value: h.value, title: 'Restore revision ' + h.revision + '?' })
                }
              >
                Review revision {h.revision} · {new Date(h.at).toLocaleString()} ·{' '}
                {h.value.profiles.length} specialists, {h.value.teams.length} teams
              </button>
            ))}
            <details>
              <summary>Share a team template</summary>
              <div className="equip">
                <small>
                  Only roles, models, effort and team order are shared. Custom roles become
                  reviewers. Imports start read-only without connections, skills or private text.
                </small>
                <label>
                  Import into
                  <select value={destination} onChange={(e) => choose(e.target.value)}>
                    <option value="">All projects</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Template JSON
                  <textarea
                    rows={6}
                    value={raw}
                    onChange={(e) => input(e.target.value)}
                    maxLength={16000}
                  />
                </label>
                <div className="equip-actions">
                  <button onClick={() => input(portable(lib))}>Export template</button>
                  <button
                    disabled={!raw}
                    onClick={() => {
                      try {
                        fail('');
                        check({
                          title: 'Import template?',
                          value: imported(raw, lib, destination),
                        });
                      } catch {
                        fail('Check the template format and specialist references.');
                      }
                    }}
                  >
                    Review import
                  </button>
                </div>
              </div>
            </details>
          </>
        ) : (
          <>
            <small>
              {
                {
                  profiles: 'Start with a role below or create your own. Choose it in New session.',
                  servers:
                    'Test a connection, then assign it to a specialist. Workspace trust is separate.',
                  skills:
                    'Write reusable instructions here. Find installed skills in Muse catalog.',
                  teams:
                    'Choose each step in New session. Review the handoff before starting the next specialist.',
                }[kind]
              }
            </small>
            {kind === 'profiles' && (
              <div className="equip-actions">
                {(Object.keys(roles) as Role[]).map((r) => (
                  <button key={r} onClick={() => edit(starter(r))}>
                    {r}
                  </button>
                ))}
              </div>
            )}
            {!!lib[kind].length && (
              <label>
                Search {kinds[kind].toLowerCase()}
                <input type="search" value={query} onChange={(e) => search(e.target.value)} />
              </label>
            )}
            {lib[kind]
              .filter((x) => (x.name + ' ' + scope(x)).toLowerCase().includes(query.toLowerCase()))
              .map((x) => (
                <div key={x.id} className="equip-row">
                  <div>
                    <strong>{x.name}</strong>
                    <small>
                      {scope(x)}
                      {'permission' in x ? ' · ' + profileLabels[x.permission] : ''}
                    </small>
                  </div>
                  <div className="equip-actions">
                    {'instructions' in x && (
                      <button
                        onClick={() =>
                          launch({ key: x.id, project: x.project, revision: book.revision })
                        }
                      >
                        Start…
                      </button>
                    )}
                    {'steps' in x && (
                      <details>
                        <summary>Run team</summary>
                        <div className="equip">
                          {x.steps.map((step, i) => {
                            const rows = sessions.filter(
                              (s) =>
                                s.specialist?.assignment?.team === x.id &&
                                s.specialist.assignment.step === i &&
                                s.lifecycle !== 'archived',
                            );
                            return (
                              <div key={i} className="equip-preview">
                                <strong>
                                  {i + 1}. {lib.profiles.find((p) => p.id === step.profile)?.name}
                                </strong>
                                <p>{step.task}</p>
                                {rows.map((r) => (
                                  <small key={r.id}>
                                    {r.projectContext?.name || r.displayName || 'Standalone'} ·{' '}
                                    {r.state.activeTurnId
                                      ? 'Working'
                                      : r.state.turns.at(-1)?.terminal || r.lifecycle}
                                  </small>
                                ))}
                                <button
                                  onClick={() =>
                                    launch({
                                      key: x.id + '/' + i,
                                      project: x.project,
                                      revision: book.revision,
                                    })
                                  }
                                >
                                  Review step {i + 1}…
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </details>
                    )}
                    <button onClick={() => edit(x)}>Edit</button>
                    <button
                      onClick={() =>
                        edit({
                          ...x,
                          ...fresh(Array.from(x.name).slice(0, 16).join('') + ' copy', x.project),
                        })
                      }
                    >
                      Clone
                    </button>
                  </div>
                </div>
              ))}
          </>
        ))}
      {busy && <small role="status">Updating library…</small>}
      {error && (
        <>
          <p role="alert">{error}</p>
          <button
            disabled={busy}
            onClick={() => {
              reset();
              void load();
            }}
          >
            Discard draft and reload
          </button>
        </>
      )}
    </section>
  );
}
