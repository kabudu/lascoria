import { AgentError, HandoffError, livingAgents } from './living-agents.js';
// Private SDK bridge. Only the Rust supervisor owns the public control API.
import { Session } from '@muse-code/sdk';
import { permissionProbe, observedProbe } from './permission-probe.js';
import { isDeepStrictEqual } from 'node:util';
import { open, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { toNamespacedPath } from 'node:path';
import { bounded, spawnRuntime } from './runtime.js';
import {
  compareItems,
  previewWindow,
  ProjectionWindow,
  transcriptPage,
} from './projection-window.js';
import {
  permissionTracker,
  initialProfile,
  checkPermissionChange,
  profileChoices,
  APPROVAL_MODES,
  PermissionValidationError,
} from './permissions.js';

const MAX_PROVENANCE_ITEMS = 10000;
const MAX_PROVENANCE_BYTES = 2 * 1024 * 1024;

import { activityObservation } from './activity.js';

export function modelObservation(params, observed) {
  const id = (s) => (typeof s === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(s) ? s : undefined);
  const turn = id(params.turnId);
  const cursor = params.viewCursor;
  if (!turn || typeof cursor !== 'string' || !cursor || cursor.length > 1024) return;
  const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : undefined);
  const prompt = count(params.promptTokens);
  const output = count(params.usage?.outputTokens);
  if (prompt == null || output == null || prompt + output !== params.totalTokens) return;
  return {
    kind: 'insight',
    observed,
    turn,
    cursor,
    model: id(params.modelId),
    serving: id(params.reportedModelId),
    prompt,
    output,
    total: params.totalTokens,
    read: count(params.usage.cacheReadTokens),
    write: count(params.usage.cacheWriteTokens),
    reasoning: count(params.usage.reasoningTokens),
    duration: count(params.durationMs),
  };
}

export function observeBrowserControl(previous, change) {
  if (
    !Number.isSafeInteger(change?.epoch) ||
    change.epoch < 0 ||
    !['acquired', 'lost'].includes(change.kind) ||
    (previous &&
      (change.epoch < previous.epoch ||
        (change.epoch === previous.epoch && previous.kind === 'lost')))
  )
    return previous;
  return {
    kind: change.kind,
    epoch: change.epoch,
    ...(change.kind === 'lost' &&
    change.reason === 'takenOver' &&
    typeof change.bySessionId === 'string' &&
    change.bySessionId.length <= 100
      ? { bySessionId: change.bySessionId }
      : {}),
  };
}

export async function createSession(send, onDeath, trustWorkspace = false, computerUse = false) {
  let ended = false;
  let closePromise;
  function close() {
    if (closePromise) return closePromise;
    closing = true;
    agents.dispose();
    closePromise = (async () => {
      const turnId = runtime?.session?.fold.activeTurnId;
      if (!ended && turnId) {
        shutdown = { kind: 'gracefulStop', turnId, cancellation: 'unconfirmed' };
        try {
          if (stale || !runtime.session.fold.current) throw new Error('Projection unavailable');
          await bounded(runtime.command('turn/cancel', { sessionId, turnId }), 3000);
          const deadline = Date.now() + 1500;
          while (runtime.session.fold.activeTurnId === turnId && Date.now() < deadline)
            await new Promise((resolve) => setTimeout(resolve, 25));
          if (!runtime.session.fold.activeTurnId)
            shutdown.cancellation =
              runtime.session.fold.turns().find((turn) => turn.turnId === turnId)?.terminal ===
              'cancelled'
                ? 'confirmed'
                : 'alreadySettled';
        } catch {
          // An unavailable host cannot establish a new checkpoint. Preserve the
          // last durable projection; never replay an uncertain model/tool call.
        }
      }
      if (!ended && runtime?.session && sessionId) publishState([], true);
      ended = true;
      clearTimeout(stateTimer);
      await runtime?.close();
    })();
    return closePromise;
  }
  async function fail(exit) {
    if (ended) return;
    ended = true;
    clearTimeout(stateTimer);
    onDeath(exit);
    await close();
  }
  class ValidationError extends Error {}
  const agents = livingAgents(
    () => publishState(),
    () => window.items(runtime.session.fold.items),
  );
  let sessionId;
  let eventCount = 0;
  let eventBytes = 0;
  let stale = false;
  let closing = false;
  let opening = false;
  let acceptedReceipt;
  let staleReason;
  let runtime;
  let permissions;
  let permissionRefreshPending = false;
  let lastPermissionProbe;
  let shutdown;
  let agentServers = [];
  let modelRoute;
  let skillsRevision = 0;
  let browserControl;
  const diagnostics = { snapshots: 0, snapshotTotalMs: 0, snapshotMaxMs: 0 };
  const gaps = [];
  const itemProvenance = new Map();
  let provenanceBytes = 0;
  // T1: per-task and per-model token use from Muse's session/tokenUsage events, seen live or
  // in recovered history. Each completion is counted once (by view cursor). Muse's own
  // cumulative session total stays authoritative; these breakdowns cover what this host saw.
  const tokenCursors = new Set();
  const tokensByTurn = new Map();
  const tokensByModel = new Map();
  function addTokens(map, key, usage, limit) {
    const entry = map.get(key) ?? {
      calls: 0,
      promptTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      reasoningTokens: 0,
      cacheReadTokens: 0,
    };
    entry.calls++;
    entry.promptTokens += usage.promptTokens;
    entry.outputTokens += usage.usage?.outputTokens ?? 0;
    entry.totalTokens += usage.totalTokens;
    entry.reasoningTokens += usage.usage?.reasoningTokens ?? 0;
    entry.cacheReadTokens += usage.usage?.cacheReadTokens ?? 0;
    map.delete(key);
    map.set(key, entry);
    if (map.size > limit) map.delete(map.keys().next().value);
  }
  function countTokens(params, live) {
    if (
      !params?.viewCursor ||
      tokenCursors.has(params.viewCursor) ||
      !Number.isFinite(params.promptTokens) ||
      !Number.isFinite(params.totalTokens)
    )
      return;
    // Timestamp once on live receipt, before UI coalescing. History reads and gap fills
    // carry no completion time. Never attribute those calls to the day of the replay.
    if (live && process.env.SCH_INSIGHTS_V1 === '1') {
      const frame = modelObservation(params, Date.now());
      if (frame) {
        frame.effort = runtime?.session?.fold.sessionState.get(
          'session/reasoningEffortChanged',
        )?.reasoningEffort;
        send(frame);
      }
    }
    tokenCursors.add(params.viewCursor);
    if (tokenCursors.size > 20000) tokenCursors.delete(tokenCursors.values().next().value);
    if (typeof params.turnId === 'string') addTokens(tokensByTurn, params.turnId, params, 100);
    addTokens(tokensByModel, String(params.modelId ?? 'unknown'), params, 20);
  }
  function rememberSource(event, live = false) {
    if (event.params?.sessionId !== sessionId) return;
    if (event.method === 'session/tokenUsage') countTokens(event.params, live);
    const item = event.params?.item;
    if (item && event.params.viewCursor && event.params.sourceRange) {
      const previous = itemProvenance.get(item.itemId);
      if (previous?.source.revision > item.revision) return;
      const source = {
        revision: item.revision,
        viewCursor: event.params.viewCursor,
        sourceRange: event.params.sourceRange,
        method: event.method,
      };
      const bytes = Buffer.byteLength(JSON.stringify([item.itemId, source]));
      if (bytes > MAX_PROVENANCE_BYTES) return;
      if (previous) {
        provenanceBytes -= previous.bytes;
        itemProvenance.delete(item.itemId);
      }
      itemProvenance.set(item.itemId, { source, bytes });
      provenanceBytes += bytes;
      // This cache annotates the transcript. Muse's fold still owns the items.
      while (itemProvenance.size > MAX_PROVENANCE_ITEMS || provenanceBytes > MAX_PROVENANCE_BYTES) {
        const oldest = itemProvenance.keys().next().value;
        provenanceBytes -= itemProvenance.get(oldest).bytes;
        itemProvenance.delete(oldest);
      }
    }
  }

  let gapRecovery;
  let stateTimer;
  const stateFacts = new Map();
  function publishState(facts = [], immediate = false) {
    for (const fact of facts) {
      if (!fact.commandId) continue;
      stateFacts.set(fact.commandId + fact.method, fact);
      if (stateFacts.size > 2000) {
        void fail({ kind: 'stateBudgetExceeded' });
        return;
      }
    }
    if (ended) return;
    if (immediate) {
      clearTimeout(stateTimer);
      stateTimer = undefined;
      send({ kind: 'state', state: snapshot(), facts: [...stateFacts.values()] });
      stateFacts.clear();
    } else if (!stateTimer) stateTimer = setTimeout(() => publishState([], true), 100);
  }
  const commandFact = (event) => ({
    method: event.method,
    commandId: event.params.commandId ?? event.params.decidedByCommandId,
  });
  function snapshot() {
    const start = performance.now();
    const value = buildSnapshot();
    const elapsed = performance.now() - start;
    diagnostics.snapshots++;
    diagnostics.snapshotTotalMs += elapsed;
    diagnostics.snapshotMaxMs = Math.max(diagnostics.snapshotMaxMs, elapsed);
    return {
      ...value,
      modelRoute: (() => {
        const route = runtime?.session?.fold.sessionState.get('session/modelChanged');
        return route ? { providerId: route.providerId, modelId: route.modelId } : modelRoute;
      })(),
      reasoningEffort: runtime?.session?.fold.sessionState.get('session/reasoningEffortChanged')
        ?.reasoningEffort,
      skillsRevision,
      browserSetupSupported:
        runtime?.handshake.grantedCapabilities?.includes('computerUseSetup') === true,
      ...(browserControl && { browserControl }),
      permissions: permissions?.state ?? { current: false },
      permissionProbe: lastPermissionProbe
        ? {
            ...lastPermissionProbe,
            currentBoundary:
              permissions?.state.current &&
              permissions.state.key === lastPermissionProbe.expectedKey,
            observed: observedProbe(runtime.session?.fold.items.list() ?? [], lastPermissionProbe),
          }
        : undefined,
      tokens: {
        byTurn: Object.fromEntries(tokensByTurn),
        byModel: Object.fromEntries(tokensByModel),
      },
      diagnostics: {
        ...diagnostics,
        rssBytes: process.memoryUsage.rss(),
        rssScope: 'sdkProcess',
        processId: process.pid,
      },
    };
  }
  const window = new ProjectionWindow();
  let turns;
  function buildSnapshot() {
    const fold = runtime?.session?.fold;
    const tail = fold ? window.items(fold.items) : [];
    const { items, provisionalText, previewLimited } = previewWindow(tail, (id) =>
      fold.items.accumulated(id, 'text'),
    );
    return {
      sessionId,
      living: agents.state(),
      ...(shutdown ? { shutdown } : {}),
      itemProvenance: Object.fromEntries(
        items
          .map((item) => [item.itemId, itemProvenance.get(item.itemId)?.source])
          .filter(([id, value]) => value?.revision === fold.items.get(id)?.revision),
      ),
      current: !stale && !opening && !!fold?.current,
      relayWorkspaceTrusted: trustWorkspace,
      agentServers,
      sessionState: Object.fromEntries(
        (fold?.sessionState.families() ?? []).map((family) => [
          family,
          fold.sessionState.get(family),
        ]),
      ),
      turns: (turns ??= fold?.turns().slice(-100)) ?? [],
      gap: fold?.pendingGap,
      gaps,
      failure: staleReason,
      activeTurnId: fold?.activeTurnId,
      items,
      provisionalText,
      previewLimited,
      totalItems: fold?.items.size ?? 0,
      itemsTruncated: (fold?.items.size ?? 0) > items.length,
      approvals: fold?.pendingApprovals() ?? [],
      userInputs: fold?.pendingUserInputs() ?? [],
      eventCount,
      eventBytes,
    };
  }
  try {
    const mac = process.platform === 'darwin';
    runtime = await spawnRuntime(
      {
        binary: process.env.MUSE_BIN,
        args: trustWorkspace ? ['--trust-workspace'] : [],
        provider: process.env.SCH_PROVIDER ?? 'echo',
        // The pinned Muse host gates capability negotiation behind this opt-in.
        // Setup itself still requires an explicit user action and Muse's approvals.
        env: mac
          ? {
              ...process.env,
              MUSE_EXPERIMENTAL_CUA: computerUse ? (process.env.MUSE_EXPERIMENTAL_CUA ?? '1') : '0',
            }
          : undefined,
        onHistory: rememberSource,
        capabilities: [
          ...(process.env.SCH_RELAY_HELPER ? ['sessionMcp'] : []),
          ...(mac && computerUse ? ['computerUseSetup'] : []),
        ],
        // Observed skill use and native permission profiles require the experimental surface.
        experimentalApi: true,
        onUsage: (usage) => {
          if (!ended && usage && typeof usage === 'object') send({ kind: 'usage', usage });
        },
      },
      (event) => {
        if (ended) return;
        if (event.method === 'session/leaveCompleted' || event.params?.sessionId === sessionId)
          agents.observe(event);
        if (event.params?.sessionId !== sessionId) return;
        if (event.method === 'cua/lockChanged') {
          if (runtime.handshake.grantedCapabilities?.includes('computerUseSetup')) {
            const updated = observeBrowserControl(browserControl, event.params.change);
            if (updated !== browserControl) {
              browserControl = updated;
              publishState();
            }
          }
          return;
        }
        const live = !opening && !stale && !gapRecovery;
        rememberSource(event, live);
        if (live && process.env.SCH_INSIGHTS_V1 === '1' && event.method !== 'item/delta') {
          const observation = activityObservation(event, Date.now());
          if (observation) send(observation);
        }
        // Advisory byte count. Estimate the envelope on high-frequency deltas
        // so streaming need not re-encode text already decoded by the SDK.
        // A long-running turn can cross these historical thresholds with a current fold.
        eventCount = Math.min(eventCount + 1, Number.MAX_SAFE_INTEGER);
        eventBytes = Math.min(
          eventBytes +
            (event.method === 'item/delta' && typeof event.params.delta === 'string'
              ? Buffer.byteLength(event.params.delta) + 64
              : Buffer.byteLength(JSON.stringify(event))),
          Number.MAX_SAFE_INTEGER,
        );
        // Advisory: the session's invocable skills changed, so cached catalogs are stale.
        if (event.method === 'skill/changed') skillsRevision++;
        if (
          ['session/permissionProfileChanged', 'session/approvalModeChanged'].includes(event.method)
        ) {
          permissions?.invalidate();
          if (!opening && permissions && !permissionRefreshPending) {
            permissionRefreshPending = true;
            void permissions
              .refresh(sessionId)
              .then(() => publishState())
              .finally(() => {
                permissionRefreshPending = false;
              });
          }
        }
        if (event.method === 'view/gap' && !gapRecovery) runtime.beginGap();
        const applied = !stale ? runtime.session.apply(event) : undefined;
        if (event.method.startsWith('turn/')) turns = undefined;
        if (event.params.item?.itemId && runtime.session.fold.current)
          window.update(runtime.session.fold.items, event.params.item.itemId);
        if (event.method === 'view/gap' && !stale) {
          gaps.push({
            ...event.params,
            observedAtMillis: Date.now(),
            recovered: false,
            unavailableDuringFill: !runtime.session.fold.current,
          });
          if (gaps.length > 20) gaps.shift();
          if (!gapRecovery) {
            gapRecovery = bounded(applied.io, 60000)
              .then(() => {
                if (!runtime.session.fold.current) {
                  stale = true;
                  staleReason = runtime.gapFailure ?? 'Muse stream gap could not be filled';
                  publishState([], true);
                  return fail({ kind: 'projectionUnavailable', message: staleReason });
                }
                window.reset();
                turns = undefined;
                for (const gap of gaps)
                  if (!gap.recovered) {
                    gap.recovered = true;
                    gap.recoveredAtMillis = Date.now();
                  }
                publishState([], true);
              })
              .catch((error) => {
                stale = true;
                staleReason = error.message;
                publishState([], true);
                return fail({ kind: 'projectionUnavailable', message: staleReason });
              })
              .finally(() => {
                gapRecovery = undefined;
              });
          }
        }
        publishState([commandFact(event)], event.method === 'view/gap' || stale);
        if (stale) void fail({ kind: 'projectionUnavailable', message: staleReason });
      },
      (exit) => {
        if (!closing) void fail(exit);
      },
    );
    if (ended) throw new Error('Muse died during initialization');
    permissions = permissionTracker(runtime.request, runtime.handshake);
  } catch (error) {
    await close();
    throw error;
  }

  async function execute(message) {
    const { operation, params, commandId } = message;
    if (operation === 'workspaceTrustScope') {
      if (ended || stale || !runtime.session?.fold.current || params.sessionId !== sessionId)
        throw new ValidationError('Session state unavailable');
      const { session } = await runtime.request('session/read', { sessionId, excludeItems: true });
      return { workspaceRoot: session.workspaceRoot, turnCount: session.turnCount };
    }
    if (operation === 'browserSetupRead' || operation === 'browserSetupStart') {
      if (ended || stale || !runtime.session?.fold.current || params.sessionId !== sessionId)
        throw new ValidationError('Session state unavailable');
      if (!runtime.handshake.grantedCapabilities?.includes('computerUseSetup')) {
        if (operation === 'browserSetupRead') return { setup: 'unavailable' };
        throw new ValidationError('This Muse host does not offer Computer Use');
      }
      if (operation === 'browserSetupRead') {
        try {
          return await runtime.request('computerUseSetup/read', { sessionId });
        } catch (error) {
          if (error.kind === 'computerUseUnavailable' || error.code === -32033)
            return { setup: 'unavailable' };
          throw error;
        }
      }
      if (
        runtime.session.fold.activeTurnId ||
        runtime.session.fold.pendingApprovals().length ||
        runtime.session.fold.pendingUserInputs().length
      )
        throw new ValidationError('Finish the current task before setting up Computer Use');
      return runtime.request('computerUseSetup/start', { sessionId, commandId });
    }
    if (operation === 'permissions') {
      if (stale || !runtime.session?.fold.current || params.sessionId !== sessionId)
        throw new ValidationError('Session state unavailable');
      const effective = await permissions.refresh(sessionId);
      const catalog = profileChoices(
        await runtime.request('permissionProfile/list', { sessionId }),
      );
      publishState([], true);
      return { effective, profiles: catalog };
    }
    if (['models', 'usage', 'skills'].includes(operation)) {
      if (ended || !runtime.session?.fold.current || params.sessionId !== sessionId)
        throw new ValidationError('Session state unavailable');
      return operation === 'usage'
        ? runtime.request('usage/read', {})
        : runtime.request(operation === 'skills' ? 'skill/list' : 'model/list', { sessionId });
    }
    if (operation === 'readOutput') {
      if (stale || !runtime.session?.fold.current || params.sessionId !== sessionId)
        throw new ValidationError('Session state unavailable');
      const item = runtime.session.fold.items.get(params.itemId);
      if (
        !item ||
        item.revision !== params.revision ||
        ![item.outputRef?.id, item.patchRef?.id].includes(params.outputRef) ||
        !params.outputRef
      )
        throw new ValidationError('Stale or unknown output reference');
      if (
        !Number.isInteger(params.offsetBytes ?? 0) ||
        (params.offsetBytes ?? 0) < 0 ||
        (params.offsetBytes ?? 0) > 256 * 1024 * 1024
      )
        throw new ValidationError('Output offset exceeds bounds');
      return runtime.request('item/readOutput', {
        sessionId,
        itemId: item.itemId,
        outputRef: params.outputRef,
        offsetBytes: params.offsetBytes ?? 0,
        lengthBytes: 65536,
      });
    }
    if (operation === 'inspect') {
      if (stale || !runtime.session?.fold.current || params.sessionId !== sessionId)
        throw new ValidationError('Session state unavailable');
      let fold = runtime.session.fold;
      if (params.childSessionId) {
        if (!fold.items.list().some((item) => item.childSessionId === params.childSessionId))
          throw new ValidationError('Unknown native child session');
        const child = new Session({
          sessionId: params.childSessionId,
          durability: runtime.profile,
        });
        let cursor;
        let bytes = 0;
        let count = 0;
        for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
          const page = await runtime.request('view/page', {
            sessionId: params.childSessionId,
            limit: 100,
            ...(cursor ? { cursor } : {}),
          });
          for (const event of page.events) {
            count++;
            bytes += Buffer.byteLength(JSON.stringify(event));
            if (count > 10000 || bytes > 32 * 1024 * 1024)
              throw new ValidationError('Child history exceeds bounds');
            child.apply(event);
          }
          if (page.nextCursor === null) break;
          cursor = page.events.at(-1)?.params.viewCursor;
          if (!cursor || pageNumber === 99)
            throw new ValidationError('Child paging did not converge');
        }
        fold = child.fold;
      }
      const offset = params.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw new ValidationError('Invalid transcript offset');
      const items = fold.items.list().sort(compareItems);
      return {
        ...transcriptPage(items, offset),
        totalItems: items.length,
        current: fold.current,
      };
    }
    if (operation === 'stop') {
      await close();
      return {};
    }
    if (operation === 'start' || operation === 'resume') {
      if (operation === 'resume' && runtime.profile.kind !== 'durable')
        throw new ValidationError('Recovery unsupported for this durability');
      opening = true;
      sessionId = params.sessionId;
      runtime.attach(sessionId, []);
      // Share one cold-start budget across discovery and creation. Never
      // replay a session/start whose acknowledgement might have been lost.
      const windowsStart = process.platform === 'win32' && operation === 'start';
      const limit = performance.now() + 32000;
      const remaining = () => {
        if (!windowsStart) return undefined;
        const ms = Math.floor(limit - performance.now());
        if (ms <= 0) throw new ValidationError('Session preparation timed out before launch');
        return ms;
      };
      let initialRoute = {};
      if (
        operation === 'start' &&
        params.modelId &&
        (process.env.SCH_PROVIDER ?? 'echo') === 'echo'
      )
        throw new ValidationError('Explicit model selection is unavailable for the echo provider');
      if (operation === 'start' && (process.env.SCH_PROVIDER ?? 'echo') !== 'echo') {
        const catalog = await runtime.request('model/list', {}, remaining());
        const defaults = catalog.models.filter((model) => model.isDefault);
        if ((!params.modelId && defaults.length !== 1) || !catalog.providerId)
          throw new ValidationError(
            'Muse must advertise one default model before starting a live session',
          );
        initialRoute = {
          providerId: catalog.providerId,
          modelId: params.modelId ?? defaults[0].modelId,
        };
      }
      const relayConfig =
        process.env.SCH_RELAY_HELPER &&
        runtime.handshake.grantedCapabilities?.includes('sessionMcp')
          ? {
              config: {
                mcpServers: {
                  lascoria_local: {
                    transport: 'stdio',
                    command: process.env.SCH_RELAY_HELPER,
                    args: ['--relay-mcp', sessionId],
                    env: {
                      SCH_STATE_DIR: process.env.SCH_RELAY_STATE_DIR,
                      // F1: binds this helper to this session's host; never logged or shown.
                      ...(/^[0-9a-f]{64}$/.test(params.relayCapability ?? '')
                        ? { SCH_RELAY_CAPABILITY: params.relayCapability }
                        : {}),
                    },
                    framing: 'lineDelimitedJson',
                    mode: 'required',
                  },
                },
              },
            }
          : {};
      if (trustWorkspace && Object.keys(params.agentConfig?.servers ?? {}).length) {
        if (!relayConfig.config)
          throw new ValidationError('Muse does not support session connections');
        Object.assign(relayConfig.config.mcpServers, params.agentConfig.servers);
        agentServers = Object.keys(params.agentConfig.servers);
      }
      const result = await runtime.command(
        operation === 'start' ? 'session/start' : 'session/resume',
        operation === 'start'
          ? {
              sessionId,
              workspaceRoot: params.workspace,
              permissionProfile: initialProfile(params.permissionProfile),
              // Muse requires native canonical roots, including the Windows namespace prefix.
              ...(params.workspaceRoots
                ? { workspaceRoots: params.workspaceRoots.map(toNamespacedPath) }
                : {}),
              ...initialRoute,
              ...relayConfig,
            }
          : { sessionId, excludeItems: true, ...relayConfig },
        commandId,
        remaining(),
      );
      modelRoute = { providerId: result.session.providerId, modelId: result.session.modelId };
      acceptedReceipt = result;
      if (operation === 'resume') {
        await runtime.request('view/unsubscribe', { sessionId });
        const events = [];
        let cursor;
        let bytes = 0;
        for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
          const page = await runtime.request('view/page', {
            sessionId,
            limit: 100,
            ...(cursor ? { cursor } : {}),
          });
          for (const event of page.events) {
            events.push(event);
            bytes += Buffer.byteLength(JSON.stringify(event));
            if (events.length > 10000 || bytes > 32 * 1024 * 1024)
              throw new ValidationError('Recovery history exceeds replay limits');
          }
          const last = page.events.at(-1)?.params.viewCursor;
          if (last) cursor = last;
          if (page.nextCursor === null) break;
          if (!last || pageNumber === 99)
            throw new ValidationError('Recovery paging did not converge');
        }
        itemProvenance.clear();
        provenanceBytes = 0;
        for (const event of events) rememberSource(event);
        runtime.attach(sessionId, events);
        turns = undefined;
        stale = false;
        await runtime.request('view/subscribe', {
          sessionId,
          ...(cursor ? { after: cursor } : {}),
        });
        if (!runtime.session.fold.current)
          throw new ValidationError('Recovery did not produce current state');
        opening = false;
        publishState(events.map(commandFact), true);
      }
      opening = false;
      await permissions.refresh(sessionId);
      publishState([], true);
      return result;
    }
    if (stale || !runtime.session?.fold.current || sessionId !== params.sessionId)
      throw new ValidationError('Session state is not current');
    if (operation === 'agentInventory') return agents.inventory(runtime, sessionId);
    if (operation === 'agentControl') return agents.run(runtime, sessionId, params, commandId);
    if (operation === 'mediaUpload') return uploadChunk(params);
    if (operation === 'permissionPreflight') {
      const effective = await permissions.refresh(sessionId);
      checkPermissionChange(params, effective);
      if (
        runtime.session.fold.activeTurnId ||
        runtime.session.fold.pendingApprovals().length ||
        runtime.session.fold.pendingUserInputs().length
      )
        throw new ValidationError(
          'Finish the current task and pending decisions before checking capabilities',
        );
      if (effective.permissionState?.profileId === ':read-only')
        throw new ValidationError(
          'Choose Ask me or Auto-review before running command capability checks',
        );
      if (
        effective.permissionState?.axes?.filesystem !== 'sandboxed' ||
        effective.sandboxAvailability !== 'available'
      )
        throw new ValidationError('This check requires a confirmed sandbox boundary');
      const probe = permissionProbe(runtime.handshake.platformFamily, commandId);
      const result = await runtime.command(
        'turn/start',
        {
          sessionId,
          input: [{ type: 'text', text: probe.text }],
          displayText: 'Check sandbox capabilities',
        },
        commandId,
      );
      lastPermissionProbe = {
        command: probe.command,
        marker: probe.marker,
        turnId: result.turnId,
        expectedKey: effective.key,
        startedAtMs: Date.now(),
      };
      publishState([], true);
      return { ...result, permissionProbe: lastPermissionProbe };
    }
    let method;
    let wire;
    if (operation === 'turn' || operation === 'steer') {
      if (typeof params.text !== 'string' || !params.text.length || params.text.length > 16000)
        throw new ValidationError('Text must be 1..16000 characters');
      method = operation === 'turn' ? 'turn/start' : 'turn/steer';
      let input = [{ type: 'text', text: params.text }];
      const shortcut = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(params.text);
      if (shortcut?.[1] === 'usage')
        throw new ValidationError('/usage is a local read-only command');
      if (shortcut) {
        const catalog = await runtime.request('skill/list', { sessionId });
        if (!catalog.skills.some((skill) => skill.selector === shortcut[1]))
          throw new ValidationError(
            'Muse skill is no longer available; reopen the shortcuts picker',
          );
        input = [{ type: 'skill', selector: shortcut[1], arguments: shortcut[2] ?? '' }];
      }
      wire = { sessionId, input };
      if (params.browserCheck === true) {
        if (
          operation !== 'turn' ||
          runtime.session.fold.activeTurnId ||
          !runtime.handshake.grantedCapabilities?.includes('computerUseSetup')
        )
          throw new ValidationError('An idle session with Muse Computer Use is required');
        const setup = await runtime.request('computerUseSetup/read', { sessionId });
        if (setup.setup !== 'readyForTarget')
          throw new ValidationError(
            'Finish Muse Computer Use setup before starting a browser check',
          );
      }
      if (params.images !== undefined) {
        // Verified private files staged by the supervisor; bytes are read only now, on send.
        if (operation !== 'turn' || !Array.isArray(params.images) || params.images.length > 4)
          throw new ValidationError('Images can be added to a new task only');
        if (input[0].type !== 'text')
          throw new ValidationError('Add images to a plain task, not a shortcut');
        for (const image of params.images) {
          const bytes = await readFile(image.path);
          if (createHash('sha256').update(bytes).digest('hex') !== image.sha256)
            throw new ValidationError('An attached image changed after it was checked');
          input.push({
            type: 'image',
            mediaType: image.mediaType,
            base64Data: bytes.toString('base64'),
            width: image.width,
            height: image.height,
          });
        }
      }
      if (params.videos !== undefined) {
        // Already in Muse's session store through media/upload; the part names the receipt.
        if (operation !== 'turn' || !Array.isArray(params.videos) || params.videos.length > 1)
          throw new ValidationError('A video can be added to a new task only');
        if (input[0].type !== 'text')
          throw new ValidationError('Add a video to a plain task, not a shortcut');
        for (const video of params.videos) input.push({ type: 'video', uploadId: video.uploadId });
      }
      if (params.files !== undefined) {
        // Text files become clearly delimited text after the task; the transcript keeps the
        // user's own words and names the files.
        if (operation !== 'turn' || !Array.isArray(params.files) || params.files.length > 4)
          throw new ValidationError('Files can be added to a new task only');
        if (input[0].type !== 'text')
          throw new ValidationError('Add files to a plain task, not a shortcut');
        for (const file of params.files) {
          const bytes = await readFile(file.path);
          if (createHash('sha256').update(bytes).digest('hex') !== file.sha256)
            throw new ValidationError('An attached file changed after it was checked');
          const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
          const name = String(file.name).replace(/[\r\n"]/g, ' ');
          input.push({
            type: 'text',
            text: `\n\n<attached_file name="${name}" bytes="${bytes.length}">\n${text}\n</attached_file>`,
          });
        }
        wire.displayText = `${params.text}\n\nAttached: ${params.files.map((f) => f.name).join(', ')}`;
      }
      if (params.workspaceRoots !== undefined) {
        // Sticky native replacement, bound at this turn's launch (turn/start.workspaceRoots).
        // The supervisor validated the saved Project; refuse anything that is not an idle new task.
        if (
          operation !== 'turn' ||
          !Array.isArray(params.workspaceRoots) ||
          params.workspaceRoots.length < 1 ||
          params.workspaceRoots.length > 8 ||
          !params.workspaceRoots.every((root) => typeof root === 'string' && root.length <= 4096)
        )
          throw new ValidationError('Invalid workspace roots');
        if (runtime.session.fold.activeTurnId)
          throw new ValidationError(
            'Finish or stop the current task before applying Project folder changes',
          );
        wire.workspaceRoots = params.workspaceRoots.map(toNamespacedPath);
      }
      // Model-visible Project context the supervisor attached: a folder change (Muse 1.4.10
      // applies the replacement but keeps describing the session-start folders) or the Project
      // goal and notes with the first task. The transcript keeps the user's own words.
      if (typeof params.projectNote === 'string' && params.projectNote.length <= 8192) {
        if (operation !== 'turn') throw new ValidationError('Project notes travel with a new task');
        if (input[0].type !== 'text')
          throw new ValidationError(
            'Apply Project folder changes with a plain task, then use the shortcut',
          );
        wire.input = [{ type: 'text', text: params.projectNote }, ...input];
        wire.displayText ??= params.text;
      }
      if (operation === 'turn' && params.agentInstructions) {
        wire.input = [{ type: 'text', text: params.agentInstructions + '\n\n' }, ...wire.input];
        wire.displayText ??= params.text;
      }
      if (operation === 'steer') {
        if (!params.turnId || runtime.session.fold.activeTurnId !== params.turnId)
          throw new ValidationError('Stale steering target');
        wire.expectedTurnId = params.turnId;
      }
    } else if (operation === 'setModel') {
      const catalog = await runtime.request('model/list', { sessionId });
      const model = catalog.models.find((m) => m.modelId === params.modelId);
      if (!model) throw new ValidationError('Model is not in this session catalog');
      method = 'session/setModel';
      wire = {
        sessionId,
        model: {
          modelId: model.modelId,
          providerId: catalog.providerId,
          ...(catalog.profileId ? { profileId: catalog.profileId } : {}),
        },
      };
    } else if (operation === 'setEffort') {
      const catalog = await runtime.request('model/list', { sessionId });
      const route = runtime.session.fold.sessionState.get('session/modelChanged') ?? modelRoute;
      const model = catalog.models.find((m) => m.modelId === route?.modelId);
      if (!model?.variants?.includes(params.reasoningEffort))
        throw new ValidationError('Effort is not advertised for the selected model');
      method = 'session/setReasoningEffort';
      wire = { sessionId, reasoningEffort: params.reasoningEffort };
    } else if (['setPermissionProfile', 'setApprovalMode'].includes(operation)) {
      const effective = await permissions.refresh(sessionId);
      checkPermissionChange(params, effective);
      if (operation === 'setPermissionProfile') {
        const { profileId } = params;
        const catalog = profileChoices(
          await runtime.request('permissionProfile/list', { sessionId }),
        );
        if (!catalog.some((row) => row.profileId === profileId && row.selectable))
          throw new ValidationError('This profile is not available in Muse for this session');
        method = 'session/setPermissionProfile';
        wire = { sessionId, profileId };
      } else {
        if (!APPROVAL_MODES.includes(params.mode))
          throw new ValidationError('Unknown approval mode');
        if (
          effective.permissionState?.profileId === ':read-only' &&
          ![effective.approvalMode?.mode, 'denyUnmatched'].includes(params.mode)
        )
          throw new ValidationError(
            'Choose Ask me before relaxing approval rules in a Read-only session',
          );
        if (
          params.mode === 'allowAll' &&
          (effective.permissionState?.axes?.filesystem !== 'sandboxed' ||
            effective.sandboxAvailability !== 'available')
        )
          throw new ValidationError(
            'Skipping approval is available only with a confirmed sandbox boundary',
          );
        method = 'session/setApprovalMode';
        wire = { sessionId, mode: params.mode };
      }
      checkPermissionChange(params, permissions.state);
      // Invalidate before mutation, including a lost/rejected reply. Never fabricate rollback.
      permissions.invalidate();
      publishState([], true);
      try {
        const result = await runtime.command(method, wire, commandId);
        acceptedReceipt = result;
        await permissions.refresh(sessionId);
        publishState([], true);
        return result;
      } catch (error) {
        await permissions.refresh(sessionId);
        publishState([], true);
        throw error;
      }
    } else if (operation === 'compact') {
      // T4: user-requested native compaction. Muse summarises older history itself; Lascoria
      // never rewrites the transcript. Only between tasks, so a running task is not disturbed.
      if (runtime.session.fold.activeTurnId)
        throw new ValidationError('Wait for the current task to finish before compacting');
      method = 'session/compact';
      wire = { sessionId };
    } else if (operation === 'cancel') {
      if (!params.turnId || runtime.session.fold.activeTurnId !== params.turnId)
        throw new ValidationError('Stale cancellation target');
      method = 'turn/cancel';
      wire = { sessionId, turnId: params.turnId };
    } else if (operation === 'decide') {
      const pending = await runtime.request('approval/listPending', { sessionId });
      const approval = pending.approvals.find((a) => a.approvalId === params.approvalId);
      if (!approval || !isDeepStrictEqual(approval.currentRequirementId, params.requirementId))
        throw new ValidationError('Stale approval; refresh status');
      const choice = approval.availableChoices.find(
        (choice) => choice.choiceId === params.choiceId,
      );
      if (!choice) throw new ValidationError('Choice not offered by Muse');
      if (
        !['once', 'session', 'localPersistent'].includes(choice.scope) ||
        ![
          'approved',
          'approvedForSession',
          'approvedPolicyAmendment',
          'denied',
          'deniedPolicyAmendment',
          'timedOut',
          'abort',
        ].includes(choice.decision)
      )
        throw new ValidationError(
          'This approval scope or decision is not supported. Review it directly in Muse',
        );
      const toolName = approval.subject?.toolName ?? approval.toolName;
      const windowObservation = toolName === 'mcp__lascoria_local__observe_shared_window';
      if (
        (approval.cuaCardFacts ||
          approval.subject?.kind === 'computerUseTakeover' ||
          windowObservation ||
          toolName === 'mcp__lascoria_local__press_shared_window_button') &&
        (choice.scope !== 'once' ||
          ['approvedForSession', 'approvedPolicyAmendment', 'deniedPolicyAmendment'].includes(
            choice.decision,
          ))
      )
        throw new ValidationError('Review durable Computer Use permissions in Muse');
      if (['approved', 'approvedForSession', 'approvedPolicyAmendment'].includes(choice.decision)) {
        const effective = await permissions.refresh(sessionId);
        if (
          !effective.current ||
          !permissions.state.current ||
          effective.key !== permissions.state.key
        )
          throw new ValidationError('Refresh session permissions before approving this action');
        if (effective.permissionState?.profileId === ':read-only' && !windowObservation)
          throw new ValidationError(
            'Read-only sessions cannot approve command or write requests. Change the profile to Ask me first',
          );
      }
      if (choice.scope !== 'once' && params.confirmed !== true)
        throw new ValidationError('Review and confirm the scope of this saved allowance first');
      method = 'approval/decide';
      wire = {
        sessionId,
        approvalId: params.approvalId,
        requirementId: params.requirementId,
        choiceId: params.choiceId,
      };
    } else if (operation === 'answer') {
      const pending = await runtime.request('approval/listPending', { sessionId });
      if (!pending.userInputs.some((input) => input.userInputId === params.userInputId))
        throw new ValidationError('Stale user input');
      method = 'userInput/answer';
      wire = { sessionId, userInputId: params.userInputId, answers: params.answers };
    } else throw new ValidationError('Unsupported operation');
    return runtime.command(method, wire, commandId);
  }

  /**
   * One `media/upload` chunk of a staged video, read from the verified private file. The
   * command identity is derived from the upload receipt and chunk position, so a resent task
   * replays chunks Muse already recorded instead of storing them twice.
   */
  async function uploadChunk(params) {
    const { path, uploadId, chunkIndex, chunkCount, chunkBytes, bytes, mediaType } = params;
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(uploadId) ||
      !['video/mp4', 'video/quicktime'].includes(mediaType) ||
      !Number.isInteger(chunkIndex) ||
      !Number.isInteger(chunkCount) ||
      chunkIndex < 0 ||
      chunkIndex >= chunkCount ||
      chunkCount > 64 ||
      !Number.isInteger(chunkBytes) ||
      chunkBytes > 4 * 1024 * 1024 ||
      !Number.isInteger(bytes) ||
      Math.ceil(bytes / chunkBytes) !== chunkCount
    )
      throw new ValidationError('Invalid video upload');
    const file = await open(path, 'r');
    let chunk;
    try {
      if (chunkIndex === 0) {
        // Check the whole file once, streaming, before Muse stores any of it.
        const hash = createHash('sha256');
        let total = 0;
        for await (const piece of file.createReadStream({ autoClose: false, start: 0 })) {
          hash.update(piece);
          total += piece.length;
        }
        if (total !== bytes || hash.digest('hex') !== params.sha256)
          throw new ValidationError('The attached video changed after it was checked');
      }
      const length = Math.min(chunkBytes, bytes - chunkIndex * chunkBytes);
      chunk = Buffer.alloc(length);
      const { bytesRead } = await file.read(chunk, 0, length, chunkIndex * chunkBytes);
      if (bytesRead !== length) throw new ValidationError('The attached video is incomplete');
    } finally {
      await file.close();
    }
    const digest = createHash('sha256').update(`${uploadId}:${chunkIndex}`).digest('hex');
    const commandId = `${uploadId.slice(0, 19)}${((parseInt(digest[0], 16) & 3) | 8).toString(16)}${digest.slice(1, 4)}-${digest.slice(4, 16)}`;
    return runtime.command(
      'media/upload',
      {
        sessionId,
        uploadId,
        chunkIndex,
        chunkCount,
        totalBytes: bytes,
        mediaType,
        chunkBase64: chunk.toString('base64'),
      },
      commandId,
    );
  }

  let busy = false;
  return {
    ready: { kind: 'ready', handshake: runtime.handshake, durability: runtime.profile.kind },
    close,
    async handle(message) {
      if (ended || busy) throw new Error('Session worker unavailable or busy');
      busy = true;
      try {
        acceptedReceipt = undefined;
        const result = await execute(message);
        publishState([], true);
        return { kind: 'response', id: message.id, result };
      } catch (error) {
        return {
          kind: 'response',
          id: message.id,
          error: {
            message: error.message,
            rejected:
              !acceptedReceipt &&
              (runtime.isRejection(error) ||
                error instanceof AgentError ||
                error instanceof ValidationError ||
                error instanceof PermissionValidationError),
            receipt: error instanceof HandoffError ? { branchId: error.branchId } : acceptedReceipt,
            kind: error.kind,
            code: error.code,
          },
        };
      } finally {
        busy = false;
      }
    },
  };
}
