import { useEffect, useState } from 'react';
import { request } from './api';
import { tokenFacts } from './model';
import type { Json, SessionRow } from './types';
import type { Library } from './AgentPicker';
const groups = {
  skills: 'Skills',
  plugins: 'Installed',
  available: 'Discover',
  marketplaces: 'Sources',
};
const actions: Record<string, string> = {
  install: 'Install from folder',
  installAvailable: 'Install',
  marketAdd: 'Add source',
  marketRemove: 'Remove source',
  marketUpdate: 'Refresh source',
  update: 'Update',
  enable: 'Enable',
  disable: 'Disable',
  remove: 'Remove',
  approve: 'Trust capabilities',
  reject: 'Reject capabilities',
  skillOn: 'Enable',
  skillOff: 'Disable',
  skillManual: 'Manual only',
};
export function AgentCatalog({ sessions, lib }: { sessions: SessionRow[]; lib: Library }) {
  const [group, go] = useState<keyof typeof groups>('skills'),
    [items, set] = useState<Json[]>([]),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [name, title] = useState(''),
    [path, source] = useState(''),
    [filter, search] = useState(''),
    [pending, check] = useState<Json>(),
    [session, target] = useState(''),
    [total, count] = useState(0);
  async function load(action = group, sessionId = session) {
    wait(true);
    fail('');
    set([]);
    count(0);
    try {
      if (sessionId && action === 'skills') {
        const r = await request('skills', { sessionId });
        set(
          r.skills.map((s: Json) => ({
            name: s.selector,
            description: s.description,
            scope: s.source,
            activation: 'Available in session',
          })),
        );
        count(r.skills.length);
      } else {
        const r = await request('agent/catalog', { action });
        set(r.items);
        count(r.total);
      }
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function act(params: Json) {
    wait(true);
    fail('');
    try {
      const r = await request('agent/catalog', params);
      if (r.applied) {
        check(undefined);
        title('');
        source('');
        await load();
      } else check({ params, ...r });
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  const own =
    group === 'skills'
      ? lib.skills
          .filter(
            (s) =>
              !s.project ||
              !session ||
              sessions.find((x) => x.id === session)?.projectContext?.id === s.project,
          )
          .filter((s) => (s.name + ' ' + s.text).toLowerCase().includes(filter.toLowerCase()))
      : [];
  const matches = items.filter((x) =>
    [x.name, x.description, x.scope].join(' ').toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <>
      {pending ? (
        <div className="equip-preview">
          <strong>
            {actions[pending.params.action]} · {pending.name || pending.params.name}
          </strong>
          <p>{pending.params.path || pending.params.market || pending.params.scope}</p>
          <small>
            Changes Muse settings for this user, across projects. Plugins may run code when loaded.
            Only proceed if you trust this source.
          </small>
          {pending.capabilities.map((c: string, i: number) => (
            <span key={i}>{c}</span>
          ))}
          {!pending.known && (
            <small>Manifest unavailable. Inspect the source before activation.</small>
          )}
          <div className="equip-actions">
            <button
              disabled={busy}
              onClick={() => {
                fail('');
                check(undefined);
              }}
            >
              Cancel
            </button>
            <button
              disabled={busy}
              className="primary"
              onClick={() => void act({ ...pending.params, confirm: pending.review })}
            >
              Confirm {actions[pending.params.action].toLowerCase()}
            </button>
          </div>
        </div>
      ) : (
        <>
          <label>
            Browse
            <select
              value={group}
              disabled={busy}
              onChange={(e) => {
                const v = e.target.value as keyof typeof groups;
                target('');
                go(v);
                search('');
                source('');
                void load(v, '');
              }}
            >
              {Object.entries(groups).map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {group === 'skills' && (
            <label>
              Skill source
              <select
                value={session}
                disabled={busy}
                onChange={(e) => {
                  target(e.target.value);
                  void load(group, e.target.value);
                }}
              >
                <option value="">Muse user catalog</option>
                {sessions
                  .filter((x) => x.lifecycle === 'connected')
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.displayName || x.projectContext?.name || x.id.slice(0, 8)}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {(group === 'marketplaces' || group === 'plugins') && (
            <details>
              <summary>
                {group === 'plugins' ? 'Install a local plugin' : 'Add a marketplace'}
              </summary>
              <div className="equip">
                {group === 'marketplaces' && (
                  <label>
                    Source name
                    <input value={name} onChange={(e) => title(e.target.value)} />
                  </label>
                )}
                <label>
                  {group === 'plugins' ? 'Plugin folder path' : 'Local path or HTTPS repository'}
                  <input value={path} onChange={(e) => source(e.target.value)} />
                </label>
                <button
                  disabled={busy || !path}
                  onClick={() =>
                    void act({
                      action: group === 'plugins' ? 'install' : 'marketAdd',
                      path,
                      name: group === 'plugins' ? 'local' : name,
                    })
                  }
                >
                  Review source
                </button>
              </div>
            </details>
          )}
          <label>
            Search catalog
            <input type="search" value={filter} onChange={(e) => search(e.target.value)} />
          </label>
          {!busy && !error && (
            <small>
              {matches.length + own.length} matches · {total + own.length} entries
              {total > items.length ? ' · searching the first ' + items.length : ''}
            </small>
          )}
          {group === 'skills' && (
            <small>
              Specialist instructions are included by assignment. They never replace a Muse
              shortcut. Select a connected session to see exactly which shortcuts Muse resolved.
            </small>
          )}
          {own.map((s) => (
            <details key={s.id}>
              <summary>
                {s.name} · Specialist skill · {s.project ? 'Project' : 'All projects'}
              </summary>
              <p>{s.text}</p>
            </details>
          ))}
          {matches.map((x, i) => (
            <details key={group + i + x.name + x.scope}>
              <summary>
                {x.name} · {x.activation || x.version || x.scope || groups[group]}
              </summary>
              <div className="equip">
                <small>
                  {x.scope} {x.enabled === false ? 'Disabled' : ''}
                </small>
                <p>{x.description}</p>
                {x.capabilities?.map((c: string, j: number) => (
                  <span key={j}>{c}</span>
                ))}
                <div className="equip-actions">
                  {(group === 'skills'
                    ? session
                      ? []
                      : ['skillOn', 'skillOff', 'skillManual']
                    : group === 'marketplaces'
                      ? ['marketUpdate', 'marketRemove']
                      : group === 'available'
                        ? ['installAvailable']
                        : [
                            x.enabled ? 'disable' : 'enable',
                            'update',
                            'approve',
                            'reject',
                            'remove',
                          ]
                  ).map((a) => (
                    <button
                      key={a}
                      disabled={busy}
                      onClick={() =>
                        void act({
                          action: a,
                          name: group === 'skills' ? x.name : x.id,
                          scope: x.scope,
                          market: x.scope,
                        })
                      }
                    >
                      {actions[a]}…
                    </button>
                  ))}
                </div>
              </div>
            </details>
          ))}
          <button disabled={busy} onClick={() => void load()}>
            Reload catalog
          </button>
        </>
      )}
      {busy && <small role="status">Checking Muse…</small>}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
export function AgentResults({ sessions, lib }: { sessions: SessionRow[]; lib: Library }) {
  const [rows, set] = useState<Json[]>(),
    [error, fail] = useState('');
  useEffect(() => {
    let alive = true;
    void (async () => {
      const all: Json[] = [];
      let before: number | undefined;
      let epoch: number | undefined;
      for (let page = 0; alive && page < 8; page++) {
        const result = await request('usage/history', {
          action: 'read',
          byTime: true,
          epoch,
          before,
        });
        if (epoch !== undefined && epoch !== result.epoch)
          throw Error('Usage history changed. Reopen Results.');
        epoch = result.epoch;
        all.push(...JSON.parse(result.records));
        if (result.before == null || result.before === before) break;
        before = result.before;
      }
      if (alive) set(all);
    })().catch((e) => {
      if (alive) fail(String(e));
    });
    return () => {
      alive = false;
    };
  }, []);
  const groups = new Map<string, SessionRow[]>();
  for (const s of sessions)
    if (s.specialist) {
      const id = s.specialist.id;
      const group = groups.get(id) ?? [];
      group.push(s);
      groups.set(id, group);
    }
  return (
    <>
      <small>
        Recent activity covers up to 4,096 retained events. Tokens and costs are session totals
        where reported. Tools and skills come from the visible transcript.
      </small>
      {error && <p role="alert">{error}</p>}
      {!groups.size && <p>Start a specialist session to compare results.</p>}
      {[...groups].map(([id, list]) => {
        const ids = new Set(list.map((s) => s.id)),
          events = rows?.filter((x) => ids.has(x.session)),
          tasks = events?.filter((x) => x.kind === 'task'),
          durations = tasks?.filter((x) => Number.isFinite(x.duration)),
          retries = events?.filter((x) => x.kind === 'retry').length;
        const totals = list.flatMap((s) => tokenFacts(s.state).session ?? []),
          tokens = totals.map((t) => t.totalTokens).filter(Number.isFinite),
          costs = totals.flatMap((t) => t.costUsd ?? []).filter(Number.isFinite);
        const tools = new Set<string>();
        for (const s of list)
          for (const item of s.state.items ?? []) {
            if (item.kind === 'skillRead' && item.status === 'completed')
              tools.add('/' + item.selector);
            if (item.kind === 'toolCall') {
              const name = String(item.tool);
              const conn = s.specialist.connections?.find((x: Json) =>
                name.includes('agent_' + x.id.replaceAll('-', '')),
              );
              tools.add(conn ? conn.name + ' · ' + name.split('__').pop() : name);
            }
          }
        const p = lib.profiles.find((x) => x.id === id);
        const repeat =
          p &&
          lib.profiles.some((x) => x.id !== id && x.instructions.trim() === p.instructions.trim());
        return (
          <div key={id} className="equip-preview">
            <strong>
              {p?.name || list[0].specialist.name} · {list.length}{' '}
              {list.length === 1 ? 'session' : 'sessions'}
            </strong>
            {!!tasks?.length && (
              <progress
                aria-label="Completed tasks"
                value={tasks.filter((x) => x.status === 'completed').length}
                max={tasks.length}
              />
            )}
            <p>
              {tasks?.length
                ? tasks.filter((t) => t.status === 'completed').length +
                  ' of ' +
                  tasks.length +
                  ' completed'
                : 'No recent task results'}{' '}
              ·{' '}
              {durations?.length
                ? Math.round(durations.reduce((n, x) => n + x.duration, 0) / 1000) + 's total'
                : 'Time unavailable'}{' '}
              · {events?.length ? retries + ' observed retries' : 'Retries unavailable'}
            </p>
            <p>
              {tokens.length
                ? tokens.reduce((n, x) => n + x, 0).toLocaleString() +
                  (tokens.length < list.length ? ' tokens (partial)' : ' tokens')
                : 'Tokens unavailable'}{' '}
              ·{' '}
              {costs.length
                ? '$' +
                  costs.reduce((n, x) => n + x, 0).toFixed(4) +
                  (costs.length < list.length || totals.some((t) => t.costPartial)
                    ? ' partial'
                    : '')
                : 'Cost unavailable'}
            </p>
            <small>
              {list
                .filter((s) => s.specialistBriefed)
                .reduce((n, s) => n + s.specialist.bytes, 0)
                .toLocaleString()}{' '}
              bytes of specialist instructions sent
            </small>
            {!!tools.size && <p>{[...tools].join(' · ')}</p>}
            {repeat && <p>Another role repeats these instructions. Consider a shared skill.</p>}
            {retries !== undefined && retries > 1 && (
              <p>Repeated retries. Check the failed calls before changing models.</p>
            )}
            {tasks && tasks.filter((x) => x.status === 'failed').length >= 2 && (
              <p>Several tasks failed. Review their requirements before delegating again.</p>
            )}
          </div>
        );
      })}
    </>
  );
}
