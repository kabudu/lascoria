import { useEffect, useState } from 'react';
import { request } from './api';
import type { Json, SessionRow } from './types';
import { profileLabels } from './permissionPresentation';
import './agentEcosystem.css';

export type Entry = { id: string; name: string; project: string };
export type Profile = Entry & {
  instructions: string;
  permission: string;
  model: string;
  effort: string;
  skills: string[];
  servers: string[];
};
export type Team = Entry & {
  goal: string;
  criteria: string;
  steps: { profile: string; task: string }[];
};
export type Library = {
  profiles: Profile[];
  teams: Team[];
  skills: (Entry & { text: string })[];
  servers: (Entry & { url: string })[];
};
export type Book = {
  value: Library;
  revision: number;
  history: { value: Library; revision: number; at: number }[];
};
export type Launch = { project: string; key: string; revision: number };
export type Choice = {
  id: string;
  confirmed: true;
  revision: number;
  team?: string;
  step?: number;
};
export function Preview({ p, lib }: { p: Profile; lib: Library }) {
  return (
    <div className="equip-preview">
      <strong>{p.name || 'Specialist'}</strong>
      <small>
        {profileLabels[p.permission]} · {p.model || 'Default model'} · {p.effort || 'Default'}{' '}
        effort
      </small>
      <small>
        {p.project ? 'Project only' : 'All projects'} ·{' '}
        {new TextEncoder()
          .encode(
            [
              p.instructions.trim(),
              ...p.skills
                .map((id) => lib.skills.find((s) => s.id === id))
                .filter(Boolean)
                .map((s) => s!.name + '\n' + s!.text.trim()),
            ].join('\n\n'),
          )
          .length.toLocaleString()}{' '}
        bytes of instructions
      </small>
      <p>{p.instructions}</p>
      {p.skills.map((id) => {
        const s = lib.skills.find((x) => x.id === id);
        return (
          s && (
            <details key={id}>
              <summary>{s.name}</summary>
              <p>{s.text}</p>
            </details>
          )
        );
      })}
      {!!p.servers.length && (
        <>
          <small>
            Enable these connections separately after a task. Trust also allows workspace hooks and
            tools to run code.
          </small>
          {lib.servers
            .filter((x) => p.servers.includes(x.id))
            .map((x) => (
              <span key={x.id}>
                {x.name} · {x.url}
              </span>
            ))}
        </>
      )}
    </div>
  );
}
export function AgentPicker({
  launch,
  sessions,
  project = '',
  disabled,
  task,
  select,
  draft,
}: {
  launch?: Launch;
  sessions: SessionRow[];
  project?: string;
  disabled: boolean;
  task: string;
  select: (c?: Choice, p?: Profile) => void;
  draft: (text: string) => void;
}) {
  const [book, set] = useState<Book>(),
    [error, fail] = useState(''),
    [choice, pick] = useState(''),
    [excerpt, edit] = useState('');
  useEffect(() => {
    let alive = true;
    void request<Book>('agent/library', { action: 'launch' })
      .then((b) => {
        if (!alive) return;
        set(b);
        if (launch && launch.project === project) {
          const [key, i] = launch.key.split('/');
          const team = b.value.teams.find(
            (t) => t.id === key && (!t.project || t.project === project),
          );
          const p = b.value.profiles.find(
            (x) =>
              x.id === (team?.steps[Number(i)]?.profile ?? key) &&
              (!x.project || x.project === project),
          );
          if (p && b.revision === launch.revision) {
            pick(launch.key);
            select(
              {
                id: p.id,
                revision: b.revision,
                confirmed: true,
                ...(team ? { team: team.id, step: Number(i) } : {}),
              },
              p,
            );
          } else fail('Settings changed. Reopen this specialist to review the latest version.');
        }
      })
      .catch((e) => {
        if (alive) fail(String(e));
      });
    return () => {
      alive = false;
    };
  }, []);
  if (error) return <small role="alert">{error}</small>;
  if (!book) return null;
  const lib = book.value;
  const scoped = (x: Entry) => !x.project || x.project === project;
  const profiles = lib.profiles.filter(scoped);
  if (!profiles.length) return null;
  const [id, index] = choice.split('/');
  const team = lib.teams.find((x) => x.id === id && scoped(x)),
    step = team?.steps[Number(index)];
  const selected = profiles.find((x) => x.id === (step?.profile ?? id));
  const previous = team
    ? sessions
        .filter(
          (s) =>
            s.lifecycle !== 'archived' &&
            s.specialist?.assignment?.team === team.id &&
            s.specialist.assignment.step < Number(index) &&
            (s.projectContext?.id ?? '') === project,
        )
        .slice(0, 20)
        .flatMap((s) =>
          s.state.items
            .filter((i) => i.kind === 'agentMessage' && i.status === 'completed')
            .slice(-2)
            .map((i: Json) => ({
              key: s.id + '/' + i.itemId,
              text: i.text || '',
              label: 'Step ' + (s.specialist.assignment.step + 1) + ' · ' + s.specialist.name,
            })),
        )
    : [];
  const words = task.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  const suggested = profiles
    .map((p) => {
      const tags = (
        p.name +
        ' ' +
        lib.skills
          .filter((s) => p.skills.includes(s.id))
          .map((x) => x.name)
          .join(' ')
      ).toLowerCase();
      return { p, match: words.slice(0, 40).find((w) => tags.includes(w)) };
    })
    .filter((x) => x.match || x.p.project)
    .sort((a, b) => Number(!!b.match) - Number(!!a.match))[0];
  return (
    <div className="equip">
      <label>
        Specialist
        <select
          disabled={disabled}
          value={choice}
          onChange={(e) => {
            const v = e.target.value;
            pick(v);
            edit('');
            const [key, i] = v.split('/');
            const t = lib.teams.find((x) => x.id === key && scoped(x));
            const p = profiles.find((x) => x.id === (t?.steps[Number(i)]?.profile ?? key));
            select(
              p
                ? {
                    id: p.id,
                    revision: book.revision,
                    confirmed: true,
                    ...(t ? { team: t.id, step: Number(i) } : {}),
                  }
                : undefined,
              p,
            );
          }}
        >
          <option value="">Standard session</option>
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.project ? ' · project' : ''}
            </option>
          ))}
          {lib.teams.filter(scoped).map((t) => (
            <optgroup key={t.id} label={t.name}>
              {t.steps.map((s, i) => (
                <option key={i} value={t.id + '/' + i}>
                  {i + 1}. {profiles.find((p) => p.id === s.profile)?.name} · {s.task.slice(0, 48)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      {!choice && suggested && (
        <small>
          Consider {suggested.p.name}{' '}
          {suggested.match ? 'for “' + suggested.match + '”.' : 'for this project.'}
        </small>
      )}
      {selected && (
        <>
          <Preview p={selected} lib={lib} />
          <small>Sent once with the first plain task. Muse’s existing settings still apply.</small>
        </>
      )}
      {team && step && (
        <div className="equip-preview">
          <strong>
            {team.name} · Step {Number(index) + 1} of {team.steps.length}
          </strong>
          <p>{[team.goal, step.task, team.criteria].filter(Boolean).join('\n')}</p>
          {!!previous.length && (
            <label>
              Earlier results
              <select
                value=""
                disabled={disabled}
                onChange={(e) => {
                  const r = previous.find((x) => x.key === e.target.value);
                  if (r) edit((r.label + '\n' + r.text).slice(0, 4000));
                }}
              >
                <option value="">Choose a result to excerpt</option>
                {previous.map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.label} · {r.text.slice(0, 65)}
                  </option>
                ))}
              </select>
              <small>Review up to 4,000 characters below before adding to your task.</small>
            </label>
          )}
          <label>
            Handoff excerpt (optional)
            <textarea
              value={excerpt}
              maxLength={4000}
              disabled={disabled}
              onChange={(e) => edit(e.target.value)}
              placeholder="Paste just the result this step needs"
            />
          </label>
          <button
            type="button"
            disabled={disabled}
            onClick={() =>
              draft(
                [
                  team.goal,
                  step.task,
                  team.criteria && 'Acceptance criteria: ' + team.criteria,
                  excerpt.trim() && 'Handoff from ' + team.name + ':\n' + excerpt.trim(),
                ]
                  .filter(Boolean)
                  .join('\n\n'),
              )
            }
          >
            Add to task for review
          </button>
        </div>
      )}
    </div>
  );
}
export function Access({
  busy,
  session,
  archive,
  trust,
}: {
  session: SessionRow;
  busy: boolean;
  archive: () => void;
  trust: () => void;
}) {
  const p = session.specialist;
  if (!p) return null;
  return (
    <details className="equip-access">
      <summary>{p.name} · Launch details</summary>
      <div className="equip">
        <small>
          {session.projectContext?.name || 'Standalone'} · Revision {p.revision} · Started with{' '}
          {profileLabels[p.permission]}
        </small>
        {p.assignment && (
          <p>
            {p.assignment.name} · Step {p.assignment.step + 1} · {p.assignment.task}
          </p>
        )}
        {p.effort && (
          <p>
            {session.effortPreset?.reasoningEffort
              ? 'Initial effort: ' + session.effortPreset.reasoningEffort
              : session.effortPreset
                ? 'Requested effort unavailable. Check model settings.'
                : 'Requested effort: ' + p.effort}
          </p>
        )}
        {p.skillNames?.length > 0 && <p>Included skills · {p.skillNames.join(', ')}</p>}
        {p.connections?.map((x: Json) => (
          <span key={x.id}>
            {x.name} · {x.url} ·{' '}
            {session.lifecycle === 'connected' &&
            session.state.agentServers?.includes('agent_' + x.id.replaceAll('-', ''))
              ? 'Configured'
              : 'Inactive'}
          </span>
        ))}
        {session.lifecycle !== 'archived' && (
          <>
            {p.connections?.length > 0 && (
              <details>
                <summary>Review workspace trust</summary>
                <div className="equip">
                  <p>{session.workspace}</p>
                  <small>
                    Trust loads workspace hooks, skills and tool servers that can run code and
                    exchange data. Finish a task first. Only this idle session restarts.
                  </small>
                  <button
                    disabled={
                      busy ||
                      session.lifecycle !== 'connected' ||
                      !!session.state.activeTurnId ||
                      (!session.state.relayWorkspaceTrusted &&
                        !session.state.turns.some((t) => t.terminal))
                    }
                    onClick={trust}
                  >
                    {session.state.relayWorkspaceTrusted
                      ? 'Revoke trust and restart Muse'
                      : 'Trust workspace and restart Muse'}
                  </button>
                </div>
              </details>
            )}
            <small>
              Editing a specialist changes future sessions. Archive this one to stop it and end its
              access.
            </small>
            <button disabled={busy} onClick={archive}>
              End access and archive…
            </button>
          </>
        )}
      </div>
    </details>
  );
}
