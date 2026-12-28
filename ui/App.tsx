import { Operations } from './Operations';
import { useOperations } from './operationsSource';
import { LivingDelivery } from './LivingDelivery';
import { AgentEcosystem } from './AgentEcosystem';
import { Access, AgentPicker, type Launch, type Choice } from './AgentPicker';
import { LivingAgents, Clarification } from './LivingAgents';
import { UsageInsights } from './UsageInsights';
import { CreativeWorkspace, type CreativeJob } from './CreativeWorkspace';
import { WorkspaceOverview } from './WorkspaceOverview';
import { CanvasPlaces, capture as captureCanvas, reachable, type Place } from './CanvasPlaces';
import { Insights, useInsights } from './Insights';
import { Architecture } from './Architecture';
import { ComputerUseSettings, ComputerWindowCard, useComputerUse } from './ComputerUse';
import {
  BrowserScreenshots,
  LinkedPreviewCheck,
  type LinkedCheck,
  BrowserTaskCard,
  BrowserVerification,
  ComputerUseFacts,
} from './BrowserVerification';
import { SavedBrowserCheck, type BrowserReproduction } from './BrowserReproduction';
import { DecisionSettings, DecisionReview, TriageNote } from './Decisions';
import { ProjectStart } from './ProjectStart';
import { FolderPath } from './FolderPath';
import { Help } from './Help';
import { DataLifecycle } from './DataLifecycle';
import { StorageCleanup } from './StorageCleanup';
import { ExitDialog, type ExitChoice } from './ExitDialog';
import { HistorySearch, type SearchResult } from './HistorySearch';
import { NotificationSettings } from './NotificationSettings';
import { ProjectUpdate } from './ProjectUpdate';
import { ComposerImages } from './ComposerImages';
import { DraftConflict } from './DraftConflict';
import { useDurableDrafts, relayDraftStore } from './useDurableDrafts';
import { SkillPicker } from './SkillPicker';
import { Usage } from './Usage';
import { UsageShortcut } from './UsageShortcut';
import { SupportReport } from './SupportReport';
import { TokenUse } from './TokenUse';
import { checkForUpdates, UpdateSettings, type UpdateStatus } from './Updates';
import {
  BrowserSettings,
  EditorSettings,
  EfficiencySettings,
  GeneralSettings,
  SETTINGS_SECTIONS,
  SettingsShell,
  isSettingsSection,
} from './Settings';
import { Account } from './Account';
import type { AccountStatus } from './Account';
import { Workspace } from './Workspace';
import { deliveryCue } from './Delivery';
import {
  taskKey,
  type HandoffLink,
  type HandoffTarget,
  type OverlapScan,
  type TaskRef,
} from './TaskHandoffs';
import { ArchiveSession } from './ArchiveSession';
import { SessionRelay } from './SessionRelay';
import { SessionConnections } from './SessionConnections';
import { RenameSession } from './RenameSession';
import { InitialModelOptions, SessionSettings } from './SessionSettings';
import { ProjectMission } from './ProjectMission';
import { Permissions, PermissionProfileField } from './Permissions';
import { permissionSummary } from './permissionPresentation';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { recordTiming, timingSnapshot } from './diagnostics';
import { useCanvasGestures } from './useCanvasGestures';
import { useConstellation } from './useConstellation';
import { sessionSequence, connectionCurve } from './constellation';
import { FloatingPanel } from './FloatingPanel';
import type { PanelLayout } from './FloatingPanel';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { FormEvent } from 'react';
import { connect, request } from './api';
import { DROP_EVENT, droppedFiles, type NativeDrop } from './drops';
import {
  desktopToolApproval,
  tasks,
  nodeActivity,
  attention,
  composeNotice,
  noticeKey,
  questionAnswers,
  taskAttentionKey,
  constellationLayout,
  fitConstellation,
  freeCanvasFrame,
  zoomAtPoint,
  efficiencyAlerts,
  runningTasks,
  outcomeNotice,
  skillRequest,
  taskFailure,
  nodeKind,
  taskOwner,
  descendants,
  groupHidden,
  nextAttention,
  attentionOrder,
  restoring,
} from './model';
import type {
  Status,
  StatusReply,
  SessionRow,
  Task,
  Prefs,
  Artifact,
  Evidence,
  Item,
  Json,
} from './types';
const empty: Status = { pid: 0, sessions: [], commands: [] };
const text = (value: Json) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
const short = (value: string) => value.slice(-8);
const readBrowserSetup = (sessionId: string) => request('browserSetupRead', { sessionId });

function revealComposer(field: HTMLTextAreaElement) {
  const panel = field.closest('.panel-content');
  const form = field.form;
  const target = form && panel && form.offsetHeight + 12 <= panel.clientHeight ? form : field;
  target.scrollIntoView({ block: 'center' });
}

// WebKit can shrink the inspector after focus has settled. Only follow the
// focused field, never scroll a transcript just because the user is reading it.
function observeComposer(field: HTMLTextAreaElement | null) {
  const panel = field?.closest('.panel-content');
  if (!field || !panel) return;
  const observer = new ResizeObserver(() => {
    if (document.activeElement !== field || !panel.clientHeight) return;
    const bounds = panel.getBoundingClientRect();
    const input = field.getBoundingClientRect();
    if (input.top < bounds.top || input.bottom > bounds.bottom) revealComposer(field);
  });
  observer.observe(panel);
  return () => observer.disconnect();
}

function workflowSummary(value: string) {
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}
/** "1 image attached", "2 videos attached" or "3 files attached" for a user message. */
function attachedLabel(attachments: { mediaType?: string }[]) {
  const n = attachments.length;
  const kinds = new Set(attachments.map((a) => a.mediaType?.split('/')[0]));
  const noun =
    kinds.size === 1 && kinds.has('image')
      ? 'image'
      : kinds.size === 1 && kinds.has('video')
        ? 'video'
        : 'file';
  return `${n} ${noun}${n === 1 ? '' : 's'} attached`;
}

import type { StudioTarget } from './studio/Studio';
const Studio = lazy(() => import('./studio/Studio'));
export function App() {
  const [studio, setStudio] = useState<StudioTarget>();
  const [status, setStatus] = useState<Status>(empty),
    [prefs, setPrefs] = useState<Prefs>({
      theme: 'light',
      view: 'map',
      canvasControlsCollapsed: true,
    });
  const [connected, setConnected] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [editorError, setEditorError] = useState(''),
    [busy, setBusy] = useState(false);
  const inspectorTabs = status.features?.includes('taskWorkspaces')
    ? ['transcript', 'diff', 'evidence', 'workspace']
    : ['transcript', 'diff', 'evidence'];
  const [runtimeReady, setRuntimeReady] = useState(!(window as any).__TAURI_INTERNALS__?.metadata);
  useEffect(() => {
    if (!(window as any).__TAURI_INTERNALS__?.metadata) return;
    void invoke<{ ready: boolean }>('runtime_status')
      .then((value) => {
        setRuntimeReady(value.ready);
        if (!value.ready) setModal('account');
      })
      .catch(() => {
        setRuntimeReady(false);
        setModal('account');
      });
  }, []);
  const [account, setAccount] = useState<AccountStatus | null>(null);
  // Last weekly allowance read when the menu opened; never polled in the background.
  const [menuUsage, setMenuUsage] = useState<{
    weeklyRemaining: number;
    observedAtMs: number;
    readAtMs: number;
  } | null>(null);
  // Optional toolbar figure: re-read Lascoria's cached account reading (never Muse) each
  // minute while the window is visible.
  const usageLatest = Boolean(status.features?.includes('usageLatest'));
  useEffect(() => {
    if (!prefs.usageIndicator || !usageLatest) return;
    if (account?.mode === 'apiKey') return;
    let cancelled = false;
    const read = () => {
      if (document.hidden) return;
      void request<{
        usage?: { weekly: { usedPercent: number }; observedAtMs: number } | null;
      }>('usage/latest').then(
        (result) => {
          if (!cancelled)
            setMenuUsage(
              result.usage
                ? {
                    weeklyRemaining: Math.max(0, 100 - result.usage.weekly.usedPercent),
                    observedAtMs: result.usage.observedAtMs,
                    readAtMs: Date.now(),
                  }
                : null,
            );
        },
        () => {},
      );
    };
    read();
    const timer = setInterval(read, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [prefs.usageIndicator, usageLatest, account?.mode]);
  // R3: this app's version, whether updates are configured, and any update found.
  const [decisionRevision, setDecisionRevision] = useState(0);
  const [appUpdate, setAppUpdate] = useState<UpdateStatus | null>(null);
  // T3: the session whose task start is waiting for "start anyway", and the one confirmed.
  const [concurrencyAsk, setConcurrencyAsk] = useState<string | null>(null);
  const concurrencyOk = useRef<string | null>(null);
  // T3: tasks already cancelled for going over budget, so each is stopped at most once.
  const budgetStopped = useRef(new Set<string>());
  const [serviceRestart, setServiceRestart] = useState<'whenIdle' | 'restarting' | 'failed' | null>(
    null,
  );
  const [serviceReady, setServiceReady] = useState(false);
  const handoverPending = useRef(false);
  const handoverAttempted = useRef(false);
  useEffect(() => {
    if (!(window as any).__TAURI_INTERNALS__) return;
    void invoke<UpdateStatus>('update_status').then(setAppUpdate, () => {});
  }, []);
  const hasWork = (snapshot: Status) =>
    snapshot.sessions.some(
      (s) =>
        Boolean(s.state.activeTurnId) ||
        (s.state.approvals?.length ?? 0) > 0 ||
        (s.state.userInputs?.length ?? 0) > 0 ||
        ['starting', 'recovering'].includes(s.lifecycle),
    );
  const workRunning = hasWork(status);
  useEffect(() => {
    const settings = prefs.efficiency;
    if (!settings?.stopOverBudget || !(settings.taskBudget ?? 0)) return;
    for (const row of status.sessions) {
      const turnId = row.state.activeTurnId as string | undefined;
      if (!turnId || budgetStopped.current.has(turnId) || !row.state.current) continue;
      if (!efficiencyAlerts(row.state, settings).some((a) => a.kind === 'budget')) continue;
      budgetStopped.current.add(turnId);
      // A stable request ID makes this idempotent across reloads and retries.
      void request('cancel', { sessionId: row.id, turnId }, `budget-stop-${turnId}`).then(
        () =>
          setNotice(
            `Stopped a task in ${sessionName(row)} because it went over your token budget. It may have gone a little over, because Muse reports usage after each model call.`,
          ),
        (e) => setError(`Could not stop the task that went over budget: ${String(e)}`),
      );
    }
  }, [status.sessions, prefs.efficiency]);
  const serviceOutdated = Boolean(
    connected &&
    ((!status.appVersion && status.features == null) ||
      (status.appVersion &&
        appUpdate?.currentVersion &&
        /^\d+\.\d+\.\d+$/.test(status.appVersion) &&
        /^\d+\.\d+\.\d+$/.test(appUpdate.currentVersion) &&
        appUpdate.currentVersion.localeCompare(status.appVersion, 'en', { numeric: true }) > 0)),
  );
  useEffect(() => {
    if (!serviceOutdated || !serviceReady || busy || status.storage) return;
    if (serviceRestart === null && !handoverAttempted.current) setServiceRestart('whenIdle');
    if (serviceRestart === 'whenIdle' && !workRunning) void restartService(true);
  }, [serviceRestart, serviceOutdated, workRunning, busy, status.storage, serviceReady]);
  // Automatic update checks: every six hours when on (the default), backing off for six hours after
  // a failure. Finding an update only shows a small toolbar notice; nothing downloads.
  const updatePrefsRef = useRef(prefs.updates);
  updatePrefsRef.current = prefs.updates;
  useEffect(() => {
    if (!appUpdate?.configured || prefs.updates?.automatic === false) return;
    let cancelled = false;
    let failedAt = 0;
    let checking = false;
    const tick = async () => {
      const settings = updatePrefsRef.current ?? {};
      const due = Date.now() - (settings.lastCheckedAtMs ?? 0) >= 6 * 3_600_000;
      if (cancelled || checking || !due || Date.now() - failedAt < 6 * 3_600_000) return;
      checking = true;
      try {
        const result = await checkForUpdates(settings.channel ?? 'stable');
        if (cancelled) return;
        setAppUpdate((previous) => (previous ? { ...previous, ...result } : previous));
        updatePrefs({ updates: { ...settings, lastCheckedAtMs: Date.now() } });
      } catch {
        failedAt = Date.now();
      } finally {
        checking = false;
      }
    };
    const first = setTimeout(() => void tick(), 20_000);
    const timer = setInterval(() => void tick(), 60_000);
    return () => {
      cancelled = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [appUpdate?.configured, prefs.updates?.automatic]);
  // Usage belongs to one account: forget the menu figure when the account changes.
  useEffect(() => setMenuUsage(null), [account?.mode, account?.subscription?.state]);
  const accountOnboarded = useRef(false);
  const accountRequest = useRef(0);
  const accountAccepted = useRef(0);
  const lastAccount = useRef('');
  const accountAuthenticated = useRef(false);
  async function refreshAccount() {
    const order = ++accountRequest.current;
    try {
      const next = await request<AccountStatus>('account/status');
      if (order < accountAccepted.current) return;
      accountAccepted.current = order;
      accountAuthenticated.current = next.authenticated;
      // Keep the same object when nothing changed, so an idle
      // window does not re-render the whole workspace on every poll.
      const text = JSON.stringify(next);
      if (text !== lastAccount.current) {
        lastAccount.current = text;
        setAccount(next);
      }
      if (next.managed && !next.authenticated && !accountOnboarded.current) {
        accountOnboarded.current = true;
        setModal('account');
      }
    } catch (error) {
      if (order >= accountAccepted.current) {
        accountAccepted.current = order;
        lastAccount.current = '';
        accountAuthenticated.current = false;
        setAccount((previous) =>
          previous ? { ...previous, authenticated: false, unavailable: true } : null,
        );
      }
      throw error;
    }
  }
  useEffect(() => {
    if (!connected || !status.features?.includes('accounts')) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function pollAccount() {
      try {
        if (!cancelled) await refreshAccount();
      } catch {
        /* Account screen exposes reconnect without claiming a live credential. */
      } finally {
        if (!cancelled)
          timer = setTimeout(pollAccount, accountAuthenticated.current ? 15000 : 2000);
      }
    }
    void pollAccount();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [connected, status.features?.includes('accounts')]);
  const [showArchived, setShowArchived] = useState(false);
  const [settingsTarget, setSettingsTarget] = useState('');
  const [permissionsTarget, setPermissionsTarget] = useState('');
  const [agentLaunch, beginAgent] = useState<Launch>();
  const [specialist, pickAgent] = useState<Choice>(),
    [agentModel, pickModel] = useState(''),
    [initial, setInitial] = useState('');
  const [startProfile, setStartProfile] = useState(prefs.defaultPermissionProfile ?? ':ask-me');
  const [startProfileConfirmed, setStartProfileConfirmed] = useState(false);
  const needsStartConfirmation =
    status.features?.includes('sessionPermissions') &&
    startProfile === ':unrestricted' &&
    !startProfileConfirmed;
  const [settingsCatalog, setSettingsCatalog] = useState<Json>(null);
  const [settingsMessage, setSettingsMessage] = useState('');
  const settingsRequest = useRef('');
  const workspaceMenu = useRef<HTMLDetailsElement>(null);
  const [diagnosticReport, setDiagnosticReport] = useState('');
  const navigationStart = useRef<number | null>(null);
  const bootStart = useRef(performance.now());
  const bootMeasured = useRef(false);
  const snapshotVersion = useRef<string | undefined>(undefined);
  const snapshotRequest = useRef(0);
  const snapshotAccepted = useRef(0);
  const cameraFrame = useRef<number | null>(null);
  const [nodePreview, setNodePreview] = useState<{ id: string; x: number; y: number } | null>(null);
  const nodeDrag = useRef<{
    id: string;
    x: number;
    y: number;
    left: number;
    top: number;
    scrollX: number;
    scrollY: number;
    moved: boolean;
  } | null>(null);
  const suppressNodeClick = useRef<string | null>(null);
  const [mapWidth, setMapWidth] = useState(600);
  const [revealTarget, setRevealTarget] = useState<string | null>(null);
  const enteredSession = useRef<string | undefined>(undefined);
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const {
    drafts,
    setDrafts,
    flushDrafts,
    conflicts: draftConflicts,
    resolveConflict,
  } = useDurableDrafts(Boolean(connected && status.features?.includes('drafts')), setError);
  const relayDrafts = useDurableDrafts(
    Boolean(connected && status.features?.includes('relayDrafts')),
    setError,
    relayDraftStore,
  );
  const [draftToReview, setDraftToReview] = useState<string>();
  const [relayTarget, setRelayTarget] = useState<{ source: string; peer: string }>();
  const flushDraftsRef = useRef(flushDrafts);
  flushDraftsRef.current = async () => {
    await flushDrafts();
    await relayDrafts.flushDrafts();
  };
  const [startKind, setStartKind] = useState<'session' | 'project'>('session');
  // Saved Project revision the user chose to apply with the next task, per session.
  const [projectChoice, setProjectChoice] = useState<Record<string, number | undefined>>({});
  // Images staged for each session's next task, and a remount key after they are sent.
  const [images, setImages] = useState<Record<string, { ready: string[]; preparing: boolean }>>({});
  const [imageEpoch, setImageEpoch] = useState<Record<string, number>>({});
  const [imageDrop, setImageDrop] = useState<{
    files: File[];
    at: number;
    sessionId: string;
    studio?: boolean;
  }>();
  useEffect(() => {
    // Files dropped outside the composer must not navigate the app window to the file.
    const block = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);
  const [startFolder, setStartFolder] = useState('');
  const [isolatedStart, setIsolatedStart] = useState<{ workspace: string; prompt: string }>();
  const [reproductionStart, setReproductionStart] = useState<{
    id: string;
    workspace: string;
    prompt: string;
  }>();
  const [missionProject, setMissionProject] = useState<string>();
  const missionTrigger = useRef<HTMLButtonElement>(null);
  const restoreMissionFocus = useRef(false);
  const [missionReturn, setMissionReturn] = useState<{ projectId: string; taskId: string }>();
  const [folderPicking, setFolderPicking] = useState(false);
  const [previewEnabled, setPreviewEnabled] = useState(false);
  const previewFeature = status.features?.includes('linkedBrowserVerification') === true;
  useEffect(() => {
    if (!previewFeature) return;
    let active = true;
    void invoke<boolean>('browser_preview_enabled').then(
      (enabled) => {
        if (active) setPreviewEnabled(enabled === true);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [previewFeature]);

  const [creativeFolder, setCreativeFolder] = useState<string>();
  const [creativeRun, setCreativeRun] = useState<{
    sessionId: string;
    projectRevision?: number;
    folderId?: string;
    turnId?: string | null;
    job: CreativeJob;
  }>();
  const [usageScope, setUsageScope] = useState<{ session: string; task?: string }>();
  function inspectUsage() {
    setUsageScope(undefined);
    setModal('usageInsights');
  }
  const [modal, setModal] = useState<
      | 'archive'
      | 'rename'
      | 'start'
      | 'mission'
      | 'stop'
      | 'palette'
      | 'overview'
      | 'insights'
      | 'usageInsights'
      | 'creative'
      | 'operations'
      | 'ship'
      | 'architecture'
      | 'storageCleanup'
      | 'diagnostics'
      | 'settings'
      | 'permissions'
      | 'account'
      | 'usage'
      | 'relay'
      | 'inbox'
      | 'help'
      | 'data'
      | 'search'
      | 'notifications'
      | 'support'
      | 'general'
      | 'editor'
      | 'browser'
      | 'computer'
      | 'update'
      | 'updates'
      | 'efficiency'
      | 'ecosystem'
      | 'decisions'
      | null
    >(null),
    [tab, setTab] = useState('transcript');
  const computerFeature = status.features?.includes('desktopWindowSharing') === true;
  const computer = useComputerUse(
    computerFeature,
    prefs.panels?.inspector?.collapsed !== true && !modal,
    modal === 'computer',
  );
  useEffect(() => {
    if (modal === 'start') {
      pickAgent(undefined);
      pickModel('');
      setInitial(isolatedStart?.prompt ?? reproductionStart?.prompt ?? '');
      setStartProfile(latestPrefs.current.defaultPermissionProfile ?? ':ask-me');
      setStartProfileConfirmed(false);
    } else {
      beginAgent(undefined);
      setReproductionStart(undefined);
      setIsolatedStart(undefined);
    }
  }, [modal, startKind]);
  const [updateCheckRequest, setUpdateCheckRequest] = useState(0);
  function openUpdates() {
    setUpdateCheckRequest((request) => request + 1);
    setModal('update');
  }
  useEffect(() => {
    if (!(window as any).__TAURI_INTERNALS__) return;
    let disposed = false;
    const stops: (() => void)[] = [];
    const register = (promise: Promise<() => void>) =>
      void promise
        .then((stop) => {
          if (disposed) stop();
          else stops.push(stop);
        })
        .catch(() => {});
    register(listen('lascoria-check-updates', openUpdates));
    register(
      listen('update-progress', () => {
        void invoke<UpdateStatus>('update_status').then(
          (next) => {
            if (!disposed) setAppUpdate(next);
          },
          () => {},
        );
      }),
    );
    return () => {
      disposed = true;
      stops.forEach((stop) => stop());
    };
  }, []);
  const [archiveTarget, setArchiveTarget] = useState<string | null>(null);
  const archiveSession = status.sessions.find((row) => row.id === archiveTarget);
  const [review, setReview] = useState<{
    artifacts: Artifact[];
    evidence: Evidence[];
    nextOffset?: number | null;
    totalEvidence?: number;
  }>({
    artifacts: [],
    evidence: [],
  });
  const [browserPanel, setBrowserPanel] = useState<string>();
  const [browserEvidenceRevision, setBrowserEvidenceRevision] = useState(0);
  const [artifactId, setArtifactId] = useState(''),
    [snapshotFolder, setSnapshotFolder] = useState<string>(),
    [fresh, setFresh] = useState<{ fresh: boolean; checkedAtMillis: number } | null>(null);
  const [history, setHistory] = useState<Item[] | null>(null),
    [offset, setOffset] = useState(0),
    [total, setTotal] = useState(0);
  const [searchHit, setSearchHit] = useState<SearchResult>();
  const focusedSearchHit = useRef<SearchResult | undefined>(undefined);
  const revision = useRef(0),
    loaded = useRef(false),
    dirty = useRef(false),
    modalRef = useRef<HTMLDialogElement>(null),
    mapRef = useRef<HTMLDivElement>(null);
  const latestPrefs = useRef(prefs);

  const pendingPrefs = useRef<{ id: string; params: Json } | null>(null);
  const unrestrictedDefaultConfirmed = useRef(false);
  const saving = useRef<Promise<void> | null>(null);
  const mutationPending = useRef(false);
  const lastCommand = useRef<{ id: string; operation: string; params: Json } | null>(null);
  // The list, canvas and inspector share one visibility boundary. A retained
  // selection must not keep archived work open after its visibility is disabled.
  const visibleSessions = status.sessions.filter((s) => showArchived || s.lifecycle !== 'archived');
  const session =
    visibleSessions.find((s) => s.id === prefs.sessionId) ??
    visibleSessions.find((s) => s.lifecycle !== 'archived') ??
    visibleSessions[0];
  const operationsEnabled =
    !!session &&
    session.lifecycle !== 'archived' &&
    !session.workspaceDiscarded &&
    status.features?.includes('livingOperations');
  const monitor = useOperations(operationsEnabled ? session : undefined, modal === 'operations');
  const [seed, setSeed] = useState<string>();
  const [destination, route] = useState<string>();
  useEffect(() => {
    if (modal === 'operations' && !operationsEnabled) setModal(null);
    if (modal !== 'mission') setSeed(undefined);
    if (modal !== 'ship') route(undefined);
  }, [modal, operationsEnabled]);

  useEffect(() => {
    if (studio && studio.sessionId !== session?.id) setStudio(undefined);
  }, [studio, session?.id]);
  useEffect(() => {
    if (
      !creativeRun ||
      creativeRun.job.state !== 'running' ||
      (modal === 'creative' &&
        session?.id === creativeRun.sessionId &&
        creativeRun.folderId === creativeFolder)
    )
      return;
    let closed = false;
    let timer: number;
    const { sessionId, folderId, projectRevision } = creativeRun;
    let failures = 0;
    const refresh = async () => {
      try {
        const result = await request<CreativeJob>('creative/job', {
          sessionId,
          folderId,
          projectRevision,
          action: 'status',
        });
        if (closed) return;
        failures = 0;
        if (result.state === 'running') timer = window.setTimeout(refresh, 3000);
        else setCreativeRun({ ...creativeRun, job: result });
      } catch {
        if (!closed && ++failures < 4) timer = window.setTimeout(refresh, 3000);
        else if (!closed) setCreativeRun(undefined);
      }
    };
    timer = window.setTimeout(refresh, 800);
    return () => {
      closed = true;
      window.clearTimeout(timer);
    };
  }, [creativeRun, modal, session?.id, creativeFolder]);
  const sessionName = (row: SessionRow) =>
    (row.displayName === undefined ? prefs.sessionLabels?.[row.id] : row.displayName) ||
    (row.managedWorkspace?.source ?? row.workspace).split(/[\\/]/).filter(Boolean).at(-1) ||
    row.id;
  const control = status.sessions.reduce<SessionRow | undefined>((latest, row) => {
    const change = row.state.browserControl;
    const known = latest?.state.browserControl;
    return row.state.current &&
      change &&
      (!known ||
        change.epoch > known.epoch ||
        (change.epoch === known.epoch && change.kind === 'lost'))
      ? row
      : latest;
  }, undefined);
  const browserOwner = control?.state.browserControl?.kind === 'acquired' ? control : undefined;
  const newMessages = (status.relayUnread ?? []).filter((entry) =>
    status.sessions.some((row) => row.id === entry.sessionId),
  );
  const newMessageCount = newMessages.reduce((total, entry) => total + entry.count, 0);
  const selectedSession = useRef<string | undefined>(session?.id);
  selectedSession.current = session?.id;
  const { labels, acknowledgedTaskFacts, acknowledgedInterruptions, showRuntimeReminders } = prefs;
  const nodes = useMemo(() => (session ? tasks(session, { labels }) : []), [session, labels]);
  const [relationshipsOpen, setRelationshipsOpen] = useState(false);
  const relationshipTasks = useMemo(
    () => (relationshipsOpen ? status.sessions.flatMap((s) => tasks(s, { labels })) : []),
    [relationshipsOpen, status.sessions, labels],
  );
  const activeTask =
    nodes.find((n) => !n.item && n.turnId === session?.state.activeTurnId) ??
    nodes.findLast((n) => !n.item && n.status === 'running');
  const task = nodes.find((t) => t.id === prefs.selection) ?? activeTask ?? nodes[0];
  const selectedTask = useRef(task?.id);
  selectedTask.current = task?.id;
  const [prObservations, setPrObservations] = useState<
    { sessionId: string; folderId?: string; value: Json }[]
  >([]);
  const prPollInput = useRef({ status, prObservations });
  prPollInput.current = { status, prObservations };
  useEffect(() => {
    if (!connected || !status.pid) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = new Map<string, { due: number; failures: number }>();
    async function tick() {
      try {
        if (document.visibilityState !== 'visible') return;
        const snapshot = prPollInput.current;
        const sources = new Map<string, Json>();
        const scopes = new Set<string>();
        for (const receipt of [...snapshot.status.commands].sort(
          (a, b) => (b.createdAtMillis ?? 0) - (a.createdAtMillis ?? 0),
        )) {
          if (receipt.operation !== 'workspace/pullRequest') continue;
          const row = snapshot.status.sessions.find(
            (candidate) => candidate.id === receipt.sessionId,
          );
          if (!row || row.lifecycle === 'archived') continue;
          const folderId = receipt.params?.folderId;
          if (folderId && !row.projectContext?.folders.some((folder) => folder.id === folderId))
            continue;
          const scope = JSON.stringify([row.id, folderId]);
          if (scopes.has(scope)) continue;
          scopes.add(scope);
          const url = receipt.result?.pullRequest?.url;
          if (receipt.status !== 'applied' || typeof url !== 'string') continue;
          const key = url.toLowerCase();
          if (!sources.has(key)) sources.set(key, receipt);
          if (sources.size >= 32) break;
        }
        for (const key of schedule.keys()) if (!sources.has(key)) schedule.delete(key);
        const now = Date.now();
        const next = [...sources]
          .sort(([a], [b]) => (schedule.get(a)?.due ?? 0) - (schedule.get(b)?.due ?? 0))
          .find(([key]) => (schedule.get(key)?.due ?? 0) <= now);
        if (!next) return;
        const [key, receipt] = next;
        const sessionId = receipt.sessionId;
        const folderId = receipt.params?.folderId;
        const sameScope = (item: (typeof prObservations)[number]) =>
          item.sessionId === sessionId && item.folderId === folderId;
        const before = snapshot.prObservations.find(sameScope);
        let value: Json = null;
        try {
          value = await request('workspace/delivery', {
            sessionId,
            folderId,
            remote: receipt.params?.remote,
            pollPullRequest: true,
          });
          schedule.set(key, {
            due: value?.state === 'OPEN' ? Date.now() + 60_000 : Infinity,
            failures: 0,
          });
        } catch {
          const failures = Math.min((schedule.get(key)?.failures ?? 0) + 1, 4);
          schedule.set(key, { due: Date.now() + 60_000 * 2 ** failures, failures });
        }
        if (stopped) return;
        setPrObservations((previous) => {
          if (previous.find(sameScope) !== before) return previous;
          const rest = previous.filter((item) => !sameScope(item));
          return value?.head ? [{ sessionId, folderId, value }, ...rest].slice(0, 32) : rest;
        });
      } finally {
        if (!stopped) timer = setTimeout(() => void tick(), 15_000);
      }
    }
    timer = setTimeout(() => void tick(), 15_000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [connected, status.pid]);
  const parallelDelivery = status.features?.includes('parallelDelivery') ?? false;
  const [overlaps, setOverlaps] = useState<OverlapScan>();
  const overlapInFlight = useRef(false);
  const overlapEpoch = useRef(0);
  const [handoffLinks, setHandoffLinks] = useState<HandoffLink[]>([]);
  const handoffEpoch = useRef(0);
  const hasWorktrees = status.sessions.some(
    (row) =>
      row.lifecycle !== 'archived' &&
      !row.workspaceDiscarded &&
      (row.managedWorkspace || row.managedWorkspaces?.length),
  );
  async function refreshOverlap() {
    if (!parallelDelivery || overlapInFlight.current || !connected || !hasWorktrees) return;
    const epoch = overlapEpoch.current;
    overlapInFlight.current = true;
    try {
      const value = await request<OverlapScan>('workspace/overlap');
      if (epoch === overlapEpoch.current) setOverlaps(value);
    } catch {
      if (epoch === overlapEpoch.current) setOverlaps({ matches: [], incomplete: true });
    } finally {
      overlapInFlight.current = false;
    }
  }
  async function refreshHandoffLinks() {
    if (!parallelDelivery || !connected) return;
    const epoch = ++handoffEpoch.current;
    try {
      const value = await request<{ links: HandoffLink[] }>('handoff/links');
      if (epoch === handoffEpoch.current) setHandoffLinks(value.links);
    } catch {
      if (epoch === handoffEpoch.current) setHandoffLinks([]);
    }
  }
  useEffect(() => {
    if (!parallelDelivery || !connected || !hasWorktrees) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') void refreshOverlap();
    };
    refresh();
    const timer = setInterval(refresh, 20_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      overlapEpoch.current++;
      setOverlaps(undefined);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [parallelDelivery, connected, hasWorktrees, status.pid]);
  useEffect(() => {
    void refreshHandoffLinks();
    return () => {
      handoffEpoch.current++;
      setHandoffLinks([]);
    };
  }, [parallelDelivery, connected, status.pid]);
  const taskLabels = prefs.labels;
  const coordinationTasks = useMemo<HandoffTarget[]>(
    () =>
      parallelDelivery
        ? status.sessions
            .filter((row) => row.lifecycle !== 'archived')
            .slice(-32)
            .flatMap((row) =>
              tasks(row, { labels: taskLabels })
                .filter((node) => !node.item && node.turnId)
                .slice(-12)
                .map((node) => ({
                  sessionId: row.id,
                  turnId: node.turnId!,
                  label: `${sessionName(row)} · ${node.label}`,
                })),
            )
            .slice(-96)
        : [],
    [parallelDelivery, status.sessions, taskLabels],
  );
  const handoffTaskTargets = new Map<string, TaskRef>();
  for (const link of handoffLinks) {
    handoffTaskTargets.set(taskKey(link.source), link.source);
    handoffTaskTargets.set(taskKey(link.target), link.target);
  }
  const overlapTaskTargets = new Map<string, TaskRef>();
  for (const match of overlaps?.matches ?? [])
    for (const owner of match.owners) {
      if (owner.turnId) {
        const target = {
          sessionId: owner.sessionId,
          turnId: owner.turnId,
          folderId: owner.folderId ?? undefined,
        };
        overlapTaskTargets.set(taskKey(target), target);
      }
    }
  const [deliveryChecks, setDeliveryChecks] = useState<Record<string, string>>({});
  const [mapFolder, setMapFolder] = useState<string>();
  const [attentionWorkspace, setAttentionWorkspace] = useState<
    | {
        sessionId: string;
        folderId?: string;
        jump: number;
        checkIds?: string[];
        focus?: 'delivery' | 'handoffs' | 'overlap';
        missionIntegration?: boolean;
      }
    | undefined
  >();
  const seenPullRequests = new Set<string>();
  const deliveryTargets = new Map<
    string,
    { label: string; sessionId: string; folderId?: string }
  >();
  const prAttention = (connected ? prObservations : []).flatMap(
    ({ sessionId, folderId, value }) => {
      const row = status.sessions.find((candidate) => candidate.id === sessionId);
      if (!row || row.lifecycle === 'archived' || value.state !== 'OPEN') return [];
      if (folderId && !row.projectContext?.folders.some((folder) => folder.id === folderId))
        return [];
      const cue = deliveryCue(value);
      if (!cue) return [];
      const id = `github:${value.url}:${value.head}`;
      if (seenPullRequests.has(id)) return [];
      const sessionTasks = tasks(row, prefs);
      const receipt = status.commands.find(
        (command) =>
          command.operation === 'workspace/pullRequest' &&
          command.status === 'applied' &&
          command.sessionId === sessionId &&
          command.params?.folderId === folderId &&
          command.result?.pullRequest?.url === value.url,
      );
      const linkedTask = sessionTasks.find(
        (node) => !node.item && node.id === receipt?.params?.linkedTaskId,
      )?.id;
      const target = linkedTask ?? sessionTasks.findLast((node) => !node.item)?.id;
      if (!target) return [];
      if (linkedTask) deliveryTargets.set(linkedTask, { label: cue.label, sessionId, folderId });
      seenPullRequests.add(id);
      if (!cue.attention) return [];
      return [
        {
          id,
          sessionId,
          folderId,
          target,
          linkedTask,
          kind: 'failure',
          pr: true,
          label: `PR #${value.number} · ${cue.label}`,
        },
      ];
    },
  );
  const prTaskTargets = new Set(
    prAttention.flatMap(({ linkedTask }) => (linkedTask ? [linkedTask] : [])),
  );
  const queued = useMemo(
    () =>
      attention(
        { ...status, sessions: status.sessions.filter((s) => s.lifecycle !== 'archived') },
        { labels, acknowledgedTaskFacts, acknowledgedInterruptions, showRuntimeReminders },
      ),
    [status, labels, acknowledgedTaskFacts, acknowledgedInterruptions, showRuntimeReminders],
  );
  const queue = prAttention.length ? [...queued, ...prAttention] : queued;
  // Desktop notifications (D4): announce attention that appears after the first real status,
  // so reopening Lascoria never replays what was already waiting. The native side shows at
  // most one notification per key and only while no Lascoria window has focus.
  const noticed = useRef<Set<string> | null>(null);
  const [notificationError, setNotificationError] = useState('');
  const latestQueue = useRef(queue);
  latestQueue.current = queue;
  useEffect(() => {
    if (!connected || !status.pid) return;
    const items = latestQueue.current;
    const keys = new Set(items.map(noticeKey));
    const seen = noticed.current;
    noticed.current = keys;
    if (!seen) return;
    const notice = composeNotice(
      items.filter((item) => !seen.has(noticeKey(item))),
      latestPrefs.current,
      (id) => {
        const row = status.sessions.find((s) => s.id === id);
        return row ? sessionName(row) : 'Lascoria';
      },
    );
    if (notice)
      void invoke('notify_attention', { notice })
        .then(() => setNotificationError(''))
        .catch((e) => setNotificationError(String(e)));
  }, [status, connected]);
  const candidate =
    review.artifacts.find((a) => a.id === artifactId) ??
    review.artifacts.find((a) => a.id === task?.browserCheck?.artifactId) ??
    review.artifacts.filter((a) => a.taskId === task?.turnId).at(-1);
  const [capturedArtifact, setCapturedArtifact] = useState<Artifact>();
  const artifact = capturedArtifact?.id === candidate?.id ? capturedArtifact : undefined;
  useEffect(() => {
    let alive = true;
    setCapturedArtifact(undefined);
    if (candidate && session)
      void request<Artifact>('artifact/read', { sessionId: session.id, artifactId: candidate.id })
        .then((value) => {
          if (alive) setCapturedArtifact(value);
        })
        .catch((error) => {
          if (alive) setError(String(error));
        });
    return () => {
      alive = false;
    };
  }, [candidate?.id, session?.id]);
  useEffect(() => {
    let alive = true;
    if (candidate && session) {
      setReview((previous) => ({ ...previous, evidence: [], nextOffset: null }));
      void request('review/list', { sessionId: session.id, artifactId: candidate.id })
        .then((value) => {
          if (alive) setReview(value);
        })
        .catch((error) => {
          if (alive) setError(String(error));
        });
    }
    return () => {
      alive = false;
    };
  }, [candidate?.id, session?.id]);
  const [transportLost, setTransportLost] = useState(false);
  const [outage, setOutage] = useState(false);
  const paused = useRef(false);
  const [stopped, setStopped] = useState(false);
  const available =
    serviceReady &&
    !transportLost &&
    connected &&
    !!session?.state.current &&
    session.lifecycle === 'connected';
  function acceptStatus(value: StatusReply, order: number) {
    if ('unchanged' in value) return;
    const current = snapshotVersion.current?.split(':');
    const next = value.version?.split(':');
    if (
      current &&
      next &&
      current[0] === next[0] &&
      /^\d+$/.test(current[1]) &&
      /^\d+$/.test(next[1]) &&
      BigInt(next[1]) < BigInt(current[1])
    )
      return;
    if ((!current || !next || current[0] !== next[0]) && order < snapshotAccepted.current) return;
    snapshotAccepted.current = Math.max(snapshotAccepted.current, order);
    snapshotVersion.current = value.version;
    setStatus(value);
  }
  async function refresh() {
    const order = ++snapshotRequest.current;
    const value = await request<Status>('status');
    acceptStatus(value, order);
    setConnected(true);
    return value;
  }
  const serviceStoppedForUpdate = useRef(false);
  const stopping = useRef(false);
  const [pollVersion, restartPolling] = useState(0);
  const bootError = useRef('');
  async function boot(quiet = false) {
    try {
      const order = ++snapshotRequest.current;
      acceptStatus(await connect(), order);
      serviceStoppedForUpdate.current = false;
      const saved = await request('presentation/get');
      if (dirty.current) {
        throw new Error('Unsaved layout retained. Save it before reconnecting.');
      }
      setConnected(true);
      revision.current = saved.revision;
      latestPrefs.current = {
        theme: 'light',
        view: 'map',
        canvasControlsCollapsed: true,
        ...saved.value,
      };
      setPrefs(latestPrefs.current);
      loaded.current = true;
      paused.current = false;
      setStopped(false);
      setTransportLost(false);
      setOutage(false);
      setServiceReady(true);
      setError('');
      return true;
    } catch (e) {
      bootError.current = String(e);
      if (!quiet) setError(String(e));
      setConnected(false);
      setServiceReady(false);
      return false;
    }
  }
  useEffect(() => {
    let cancelled = false,
      failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    const suspended = () =>
      cancelled ||
      stopping.current ||
      paused.current ||
      handoverPending.current ||
      serviceStoppedForUpdate.current;
    async function poll() {
      try {
        if (suspended()) {
          failures = 0;
          return;
        }
        if (!loaded.current) {
          if (!(await boot(true))) throw new Error('Startup unavailable');
          failures = 0;
          return;
        }
        const order = ++snapshotRequest.current;
        // Read-only reconciliation. Never resubmit a turn or an approval.
        const value =
          failures >= 2
            ? await connect()
            : await request<StatusReply>(
                'status',
                snapshotVersion.current ? { since: snapshotVersion.current } : {},
              );
        if (suspended()) return;
        acceptStatus(value, order);
        failures = 0;
        setConnected(true);
        setTransportLost(false);
        setOutage(false);
      } catch {
        if (suspended()) return;
        setTransportLost(true);
        if (++failures >= 4) {
          if (!loaded.current) setError(bootError.current);
          setConnected(false);
          setOutage(true);
        }
      } finally {
        if (!cancelled)
          timer = setTimeout(
            poll,
            failures === 1
              ? 250
              : failures === 2
                ? 550
                : failures >= 4
                  ? Math.min(30000, 3000 * 2 ** Math.min(4, failures - 4))
                  : 1000,
          );
      }
    }
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pollVersion]);
  async function reconnect() {
    if (stopping.current || handoverPending.current) return;
    if (!loaded.current) {
      if (await boot()) restartPolling((n) => n + 1);
      return;
    }
    try {
      const order = ++snapshotRequest.current;
      acceptStatus(await connect(), order);
      serviceStoppedForUpdate.current = false;
      paused.current = false;
      setStopped(false);
      setConnected(true);
      setTransportLost(false);
      setOutage(false);
      restartPolling((n) => n + 1);
    } catch {
      setConnected(false);
      setOutage(true);
    }
  }
  const trail = useRef<{ past: Place[]; future: Place[] }>({ past: [], future: [] });
  function currentPlace() {
    if (!session || session.lifecycle === 'archived' || session.workspaceDiscarded) return;
    return captureCanvas(latestPrefs.current, session, task?.id);
  }
  function visit(place: Place, fromHistory = false) {
    if (!reachable(place, status.sessions)) return;
    enteredSession.current = place.sessionId;
    setRevealTarget(null);
    const {
      sessionId,
      selection,
      zoom,
      canvasOffset,
      viewport,
      panels,
      view,
      canvasControlsCollapsed,
    } = place;
    updatePrefs(
      {
        sessionId,
        selection,
        zoom,
        canvasOffset,
        viewport,
        panels,
        view,
        canvasControlsCollapsed,
        search: '',
      },
      fromHistory,
    );
    dismissDialog();
  }
  function travel(step: -1 | 1) {
    const { past, future } = trail.current;
    const [from, to] = step === -1 ? [past, future] : [future, past];
    while (from.length) {
      const place = from.pop()!;
      if (!reachable(place, status.sessions)) continue;
      const current = currentPlace();
      if (current) to.push(current);
      visit(place, true);
      return;
    }
    setNotice('That view is no longer available.');
  }
  function updatePrefs(patch: Partial<Prefs>, fromHistory = false) {
    if (
      !fromHistory &&
      patch.sessionId &&
      (patch.sessionId !== session?.id || (patch.selection && patch.selection !== task?.id))
    ) {
      const current = currentPlace();
      if (current) {
        trail.current.past = [...trail.current.past.slice(-29), current];
        trail.current.future = [];
      }
    }
    if (patch.selection !== undefined || patch.sessionId !== undefined)
      navigationStart.current = performance.now();
    dirty.current = true;
    const previous = latestPrefs.current;
    const next = {
      ...previous,
      ...patch,
      selection:
        patch.sessionId && patch.selection === undefined
          ? previous.selections?.[patch.sessionId]
          : (patch.selection ?? previous.selection),
      selections:
        patch.selection && patch.sessionId
          ? { ...previous.selections, [patch.sessionId]: patch.selection }
          : previous.selections,
    };
    latestPrefs.current = next;
    setPrefs(next);
  }

  useLayoutEffect(() => {
    if (navigationStart.current !== null) {
      recordTiming('navigationCommit', performance.now() - navigationStart.current);
      navigationStart.current = null;
    }
    if (
      !bootMeasured.current &&
      connected &&
      loaded.current &&
      (!session || session.state.current)
    ) {
      recordTiming('warmAttachCommit', performance.now() - bootStart.current);
      bootMeasured.current = true;
    }
  });

  function queueCamera(patch: Pick<Prefs, 'zoom' | 'canvasOffset' | 'viewport'>) {
    // The close flush sees the final input immediately, even before its frame.
    dirty.current = true;
    latestPrefs.current = { ...latestPrefs.current, ...patch };
    if (cameraFrame.current !== null) return;
    cameraFrame.current = requestAnimationFrame(() => {
      cameraFrame.current = null;
      setPrefs(latestPrefs.current);
    });
  }
  useEffect(
    () => () => {
      if (cameraFrame.current !== null) cancelAnimationFrame(cameraFrame.current);
    },
    [],
  );
  useCanvasGestures(
    mapRef,
    `${prefs.view}:${session?.id}`,
    () => {
      const value = latestPrefs.current;
      return {
        zoom: Math.max(0.02, Math.min(2, value.zoom ?? 1)),
        offset: {
          x: (value.canvasOffset?.x ?? 0) - (value.viewport?.x ?? 0),
          y: (value.canvasOffset?.y ?? 0) - (value.viewport?.y ?? 0),
        },
      };
    },
    (camera) =>
      queueCamera({ zoom: camera.zoom, canvasOffset: camera.offset, viewport: { x: 0, y: 0 } }),
    () => !loaded.current || Boolean(nodeDrag.current || pan.current),
  );

  async function flushPrefs() {
    if (saving.current) return saving.current;
    saving.current = (async () => {
      while (loaded.current && dirty.current) {
        dirty.current = false;
        try {
          pendingPrefs.current ??= {
            id: crypto.randomUUID(),
            params: {
              expectedRevision: revision.current,
              value: latestPrefs.current,
              ...(unrestrictedDefaultConfirmed.current &&
              latestPrefs.current.defaultPermissionProfile === ':unrestricted'
                ? { unrestrictedDefaultConfirmed: true }
                : {}),
            },
          };
          const pending = pendingPrefs.current;
          const saved = await request('presentation/save', pending.params, pending.id);
          pendingPrefs.current = null;
          if (pending.params.unrestrictedDefaultConfirmed)
            unrestrictedDefaultConfirmed.current = false;
          if (pending.params.value !== latestPrefs.current) dirty.current = true;
          revision.current = saved.revision;
        } catch (error) {
          dirty.current = true;
          throw error;
        }
      }
    })();
    try {
      await saving.current;
    } finally {
      saving.current = null;
    }
  }
  useEffect(() => {
    if (!loaded.current || !dirty.current) return;
    const timer = setTimeout(() => {
      void flushPrefs().catch((e) => setError(`Layout was not saved: ${String(e)}`));
    }, 600);
    return () => clearTimeout(timer);
  }, [prefs]);
  // Pausing names every registered session from a fresh snapshot; a changed set is refused.
  async function pauseAll() {
    const fresh = await request<Status>('status');
    paused.current = true;
    try {
      await request('stop', { sessions: fresh.sessions.map((s) => s.id) });
      setConnected(false);
      setStopped(true);
      setOutage(false);
    } catch (e) {
      paused.current = false;
      setStopped(false);
      throw e;
    }
  }
  // R3: pause work and wait until the background service has exited.
  async function pauseAndStopService(onlyIfIdle = false) {
    await flushDraftsRef.current();
    await flushPrefs();
    if (serviceStoppedForUpdate.current) return true;
    // Recheck after saving, not just the snapshot that scheduled this handover.
    const fresh = await refresh();
    if (onlyIfIdle && (hasWork(fresh) || fresh.storage)) return false;
    stopping.current = true;
    try {
      const result = await request('stop', {
        sessions: fresh.sessions.map((s) => s.id),
        ...(onlyIfIdle && fresh.features?.includes('idleStop') ? { onlyIfIdle: true } : {}),
      });
      if (result.stopping === false) {
        const next = await refresh();
        if (hasWork(next) || next.storage) return false;
        throw new Error('Lascoria is still finishing earlier work. Try again in a moment.');
      }
      for (let i = 0; i < 100; i++) {
        try {
          await request('status');
        } catch {
          serviceStoppedForUpdate.current = true;
          setConnected(false);
          return true;
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error('The background service did not stop; try again in a moment');
    } finally {
      stopping.current = false;
    }
  }
  // R3 handoff: move the background service to this app's version, then reconnect.
  async function restartService(onlyIfIdle = false) {
    if (handoverPending.current || mutationPending.current) return;
    handoverPending.current = true;
    handoverAttempted.current = true;
    setServiceRestart('restarting');
    setBusy(true);
    try {
      // A lost stop/reconnect reply may have already completed the replacement. Connect is
      // idempotent: inspect it before sending another stop on an explicit retry.
      if (serviceRestart === 'failed') {
        if (!(await boot())) throw new Error('Could not reconnect. Try again in a moment.');
        const next = await refresh();
        if (appUpdate?.currentVersion && next.appVersion === appUpdate.currentVersion) {
          setServiceRestart(null);
          return;
        }
      }
      if (!(await pauseAndStopService(onlyIfIdle))) {
        setServiceRestart('whenIdle');
        return;
      }
      if (!(await boot()))
        throw new Error('Could not reconnect to Lascoria. Your saved work is retained.');
      const next = await refresh();
      if (
        (!next.appVersion && next.features == null) ||
        (appUpdate?.currentVersion && next.appVersion !== appUpdate.currentVersion)
      )
        throw new Error('The updated service is not available yet.');
      setServiceRestart(null);
    } catch (e) {
      setServiceRestart('failed');
      setError(`Lascoria could not finish updating: ${String(e)}`);
    } finally {
      handoverPending.current = false;
      setBusy(false);
    }
  }
  async function pauseIfPreferred() {
    if (latestPrefs.current.closeBehavior === 'pause') await pauseAll();
  }
  async function exitLascoria(choice: ExitChoice, remember: boolean) {
    if (remember && choice !== 'signOut') updatePrefs({ closeBehavior: choice });
    setBusy(true);
    setError('');
    try {
      await flushDraftsRef.current();
      await flushPrefs();
    } catch (e) {
      setBusy(false);
      setError(`Nothing was stopped because drafts or layout could not be saved: ${String(e)}`);
      return;
    }
    try {
      if (choice === 'signOut') await request('account/logout', {});
      if (choice !== 'keepRunning') await pauseAll();
    } catch (e) {
      setBusy(false);
      setError(
        choice === 'signOut'
          ? `Sign-out or pausing could not be confirmed: ${String(e)}. Check Muse account before retrying.`
          : `Work could not be paused: ${String(e)}. Refresh and try again.`,
      );
      return;
    }
    setBusy(false);
    if ((window as any).__TAURI_INTERNALS__?.metadata) {
      await getCurrentWindow().destroy();
      return;
    }
    setModal(null);
    if (choice !== 'keepRunning') setConnected(false);
    setNotice(
      choice === 'keepRunning'
        ? 'You can close this window. Work continues in the background.'
        : 'Lascoria stopped. Close the window, or reconnect to resume saved sessions.',
    );
  }
  useEffect(() => {
    // R14/R15: the desktop window takes file and folder drops itself (HTML drops carry no
    // folder paths) and reports where they landed. The drop goes to the nearest drop target
    // under the pointer: the composer stages files; Project setup takes folders.
    if (!(window as any).__TAURI_INTERNALS__?.metadata) return;
    const stops: (() => void)[] = [];
    let disposed = false;
    const keep = (fn: () => void) => (disposed ? fn() : stops.push(fn));
    void listen<{ state: string; x?: number; y?: number }>('lascoria-drag', (event) => {
      const over =
        event.payload.state === 'over' &&
        document
          .elementFromPoint(event.payload.x ?? -1, event.payload.y ?? -1)
          ?.closest('[data-drop-target]');
      document.querySelectorAll('.drop-hover').forEach((e) => e.classList.remove('drop-hover'));
      if (over) over.classList.add('drop-hover');
    }).then(keep);
    void listen<NativeDrop & { x: number; y: number }>('lascoria-drop', async (event) => {
      document.querySelectorAll('.drop-hover').forEach((e) => e.classList.remove('drop-hover'));
      const target = document
        .elementFromPoint(event.payload.x, event.payload.y)
        ?.closest<HTMLElement>('[data-drop-target]');
      if (!target) return;
      if (target.dataset.dropTarget !== 'composer') {
        target.dispatchEvent(new CustomEvent(DROP_EVENT, { detail: event.payload }));
        return;
      }
      const sessionId = selectedSession.current;
      if (!sessionId || target.dataset.dropSession !== sessionId) return;
      const current = () =>
        !disposed &&
        selectedSession.current === sessionId &&
        target.isConnected &&
        target.dataset.dropSession === sessionId;
      try {
        const { files, folders } = await droppedFiles(event.payload, current);
        if (folders.length)
          setNotice(
            `Folders can't be attached to a task: ${folders.join(', ')}. Drop files instead.`,
          );
        if (files.length) setImageDrop({ files, at: Date.now(), sessionId });
      } catch (e) {
        if (!current()) return;
        setError(`Could not read the dropped file: ${String(e).replace(/^Error: /, '')}`);
      }
    }).then(keep);
    return () => {
      disposed = true;
      stops.forEach((fn) => fn());
    };
  }, []);
  useEffect(() => {
    // Native window close flushes presentation only; execution belongs to the supervisor.
    if (!(window as any).__TAURI_INTERNALS__?.metadata) return;
    let disposed = false;
    let unlisten: undefined | (() => void);
    let unlistenQuit: undefined | (() => void);
    void listen('lascoria-before-quit', async () => {
      try {
        await flushDraftsRef.current();
        await flushPrefs();
        await pauseIfPreferred();
        await invoke('finish_quit');
      } catch (e) {
        setError(`Quit paused because drafts, layout or work could not be saved: ${String(e)}`);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlistenQuit = fn;
    });
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        event.preventDefault();
        try {
          await flushDraftsRef.current();
          await flushPrefs();
          await pauseIfPreferred();
          await getCurrentWindow().destroy();
        } catch (e) {
          setError(`Close paused because drafts, layout or work could not be saved: ${String(e)}`);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      unlisten?.();
      unlistenQuit?.();
    };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme ?? 'light';
  }, [prefs.theme]);
  useEffect(() => {
    if (modal) {
      modalRef.current?.showModal();
    } else {
      modalRef.current?.close();
      if (restoreMissionFocus.current) {
        restoreMissionFocus.current = false;
        missionTrigger.current?.focus({ preventScroll: true });
      }
    }
  }, [modal]);

  const openStudio =
    session && session.lifecycle !== 'archived' && status.features?.includes('livingStudio')
      ? (path?: string, folderId?: string, line?: number) => {
          setStudio({
            sessionId: session.id,
            folderId,
            path,
            line,
            task: task?.id ?? session.id,
            title: (task && (prefs.labels?.[task.id] || task.label)) || sessionName(session),
          });
        }
      : undefined;
  const [storageCleaning, setStorageCleaning] = useState(false);
  function appendToComposer(text: string) {
    if (!session) return;
    setDrafts((previous) => ({
      ...previous,
      [session.id]: [previous[session.id], text].filter(Boolean).join('\n\n'),
    }));
    openInspector();
    setTab('transcript');
    requestAnimationFrame(() => {
      const field = document.getElementById('message') as HTMLTextAreaElement | null;
      if (field) {
        field.focus({ preventScroll: true });
        revealComposer(field);
      }
    });
    dismissDialog();
  }
  function dismissDialog() {
    if (storageCleaning) return;
    restoreMissionFocus.current = modal === 'mission';
    setModal(null);
  }
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        if (!storageCleaning) setModal('palette');
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        jump.current();
      }
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [storageCleaning]);
  useEffect(() => {
    if (mapRef.current && prefs.viewport) {
      mapRef.current.scrollLeft = prefs.viewport.x;
      mapRef.current.scrollTop = prefs.viewport.y;
    }
  }, [prefs.view, session?.id]);
  useEffect(() => {
    const element = mapRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setMapWidth(element.clientWidth));
    observer.observe(element);
    setMapWidth(element.clientWidth);
    return () => observer.disconnect();
  }, [prefs.view, session?.id]);
  async function loadReview() {
    if (!session) return;
    const value = await request('review/list', {
      sessionId: session.id,
      ...(candidate ? { artifactId: candidate.id } : {}),
    });
    if (selectedSession.current === session.id) setReview(value);
  }
  useEffect(() => {
    setArtifactId('');
    setFresh(null);
  }, [session?.id, task?.id]);
  useEffect(() => {
    setReview({ artifacts: [], evidence: [] });
    let alive = true;
    if (session)
      void request('review/list', { sessionId: session.id })
        .then((value) => {
          if (alive) setReview(value);
        })
        .catch((e) => {
          if (alive) setError(String(e));
        });
    return () => {
      alive = false;
    };
  }, [session?.id]);
  useEffect(() => {
    let alive = true;
    setFresh(null);
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (!artifact || !session) return;
      try {
        const value = await request('artifact/check', {
          sessionId: session.id,
          artifactId: artifact.id,
        });
        if (alive) setFresh(value);
      } catch (e) {
        if (alive) {
          setFresh(null);
          setError(String(e));
        }
      } finally {
        if (alive) timer = setTimeout(check, 3000);
      }
    };
    if (tab === 'diff' || tab === 'evidence') void check();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [artifact?.id, session?.id, tab]);
  useEffect(() => {
    setHistory(null);
    setOffset(0);
    setTotal(session?.state.totalItems ?? 0);
  }, [task?.id]);
  useEffect(() => {
    if (
      modal ||
      !searchHit ||
      focusedSearchHit.current === searchHit ||
      searchHit.sessionId !== session?.id
    )
      return;
    const frame = requestAnimationFrame(() => {
      const match = document.querySelector<HTMLElement>('[data-search-match="true"]');
      if (match) {
        focusedSearchHit.current = searchHit;
        match.focus({ preventScroll: true });
        match.scrollIntoView({ block: 'center' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [modal, searchHit, session?.id, task?.id]);
  // D3: save the messages Lascoria keeps for a session as Markdown, through the native chooser.
  async function exportTranscript(row: SessionRow) {
    const slug =
      sessionName(row)
        .replace(/[^A-Za-z0-9 _-]/g, '')
        .trim()
        .replace(/\s+/g, '-')
        .slice(0, 80) || 'session';
    try {
      const path = await invoke<string | null>('pick_transcript_destination', {
        suggested: `${slug}-transcript.md`,
      });
      if (!path) return;
      const result = await request<{ messages: number }>('data/transcript', {
        sessionId: row.id,
        path,
      });
      setNotice(
        `Transcript saved · ${result.messages} messages. It contains your conversation, so store it privately.`,
      );
    } catch (e) {
      setError(`Transcript not saved: ${String(e).replace(/^Error: /, '')}`);
    }
  }
  // D2: hand a folder or file to the user's editor; the native side checks containment.
  async function openInEditor(row: SessionRow, path = '', folderId?: string) {
    setEditorError('');
    try {
      await invoke('open_in_editor', {
        sessionId: row.id,
        path,
        editor: prefs.editor ?? 'system',
        ...(folderId ? { folderId, projectRevision: row.projectContext?.revision } : {}),
      });
    } catch (e) {
      setEditorError(`Could not open in your editor: ${String(e).replace(/^Error: /, '')}`);
    }
  }
  async function mutate(operation: string, params: Json) {
    if (mutationPending.current || handoverPending.current) return;
    mutationPending.current = true;
    setBusy(true);
    setError('');
    const id = crypto.randomUUID();
    let dispatched = false;
    lastCommand.current = null;
    try {
      if (operation === 'session/archive' || operation === 'stop') await flushDraftsRef.current();
      lastCommand.current = { id, operation, params };
      dispatched = true;
      const result = await request(operation, params, id);
      // Agent controls report inline, including the action to open a new conversation.
      setNotice(operation === 'agentControl' ? '' : outcomeNotice(operation, result.status));
      // An acknowledged command remains acknowledged if the next status read fails.
      if (operation !== 'stop') await refresh().catch(() => setTransportLost(true));
      if (operation === 'turn' && result.result?.turnId && !params.browserCheck?.linkedTabId) {
        setRevealTarget(`${params.sessionId}:${result.result.turnId}`);
        updatePrefs({
          selection: `${params.sessionId}:${result.result.turnId}`,
          sessionId: params.sessionId,
          search: '',
        });
      }
      return result;
    } catch (e) {
      setError(
        dispatched
          ? `${String(e)} Request ${id}. Check Command acknowledgements below the composer before repeating it.`
          : String(e),
      );
    } finally {
      mutationPending.current = false;
      setBusy(false);
    }
  }
  function select(node: Task) {
    updatePrefs({ selection: node.id, sessionId: node.sessionId });
    setTab('transcript');
    openInspector();
    if (outside.includes(node.id)) setRevealTarget(node.id);
  }
  function chooseSession(row: SessionRow) {
    const current = tasks(row, latestPrefs.current).find(
      (n) => !n.item && n.turnId === row.state.activeTurnId,
    );
    updatePrefs({ sessionId: row.id, selection: current?.id, ...(current ? { search: '' } : {}) });
    if (current) setRevealTarget(current.id);
  }
  async function openSessionSettings(row: SessionRow) {
    const token = crypto.randomUUID();
    settingsRequest.current = token;
    setSettingsTarget(row.id);
    setSettingsCatalog(null);
    setSettingsMessage('');
    setModal('settings');
    try {
      const catalog = await request('models', { sessionId: row.id });
      if (settingsRequest.current === token) setSettingsCatalog(catalog);
    } catch (error) {
      if (settingsRequest.current === token) setSettingsMessage(String(error));
    }
  }
  async function page() {
    if (!session) return;
    const taskId = task?.id;
    const sessionId = session.id;
    try {
      const value = await request('transcript', {
        sessionId: session.id,
        ...(task?.childSessionId ? { childSessionId: task.childSessionId } : {}),
        offset,
      });
      if (selectedTask.current !== taskId || selectedSession.current !== sessionId) return;
      setHistory(value.items);
      setTotal(value.totalItems);
      setOffset(value.nextOffset ?? 0);
    } catch (e) {
      setError(String(e));
    }
  }
  const items = (history ?? (task?.childSessionId ? [] : (session?.state.items ?? []))).filter(
    (i) => task?.childSessionId || !task?.turnId || i.turnId === task.turnId,
  );
  const transcriptItems = items.filter(
    (item) =>
      prefs.showRuntimeReminders ||
      item.kind !== 'reminderChild' ||
      item.itemId === task?.item?.itemId ||
      ['failed', 'rejected'].includes(item.status) ||
      (searchHit?.sessionId === session?.id && searchHit.itemId === item.itemId),
  );
  const itemStatusLabels: Record<string, string> = {
    inProgress: 'In progress',
    timedOut: 'Timed out',
    failed: 'Failed',
    cancelled: 'Cancelled',
    rejected: 'Rejected',
  };
  const itemLabels: Record<string, string> = {
    userMessage: 'You',
    skillRead: 'Skill',
    agentMessage: 'Muse',
    reminderChild: 'Background activity',
    toolCall: 'Tool execution',
    workflow: 'Workflow',
    plan: 'Plan',
  };
  // Attention in this session is never hidden by collapsing: not by a folded group and not
  // by Collapse completed.
  const needed = new Set(
    queue.filter((entry) => entry.sessionId === session?.id).map((entry) => entry.target!),
  );
  if (task) needed.add(task.id);
  const folded = groupHidden(nodes, prefs.collapsedGroups, needed);
  const visible = nodes.filter(
    (n) =>
      (n.item?.kind !== 'reminderChild' ||
        prefs.showRuntimeReminders ||
        n.id === task?.id ||
        ['failed', 'rejected'].includes(n.status)) &&
      (!prefs.collapsed?.includes(n.id) || needed.has(n.id)) &&
      !folded.has(n.id) &&
      n.label.toLowerCase().includes((prefs.search ?? '').toLowerCase()),
  );
  const visibleIndex = new Map(visible.map((node, index) => [node.id, index]));
  // Scene coordinates belong to the constellation, not floating panels or the viewport.
  // Keep filtered nodes in the layout so disclosure/search cannot move their neighbours.
  const layout = useMemo(() => constellationLayout(nodes, 1800), [nodes]);
  const zoom = Math.max(0.02, Math.min(2, prefs.zoom ?? 1));
  const canvasOffset = prefs.canvasOffset ?? { x: 0, y: 0 };
  const { outside, reveal, noticeHeight, automatic, temporary } = useConstellation(
    mapRef,
    visible,
    prefs,
    layout,
    updatePrefs,
    `${prefs.view}:${session?.id}`,
    loaded.current,
    nodes,
  );
  const sequence = sessionSequence(visible);
  useLayoutEffect(() => {
    if (!loaded.current || !session || !nodes.length || enteredSession.current === session.id)
      return;
    enteredSession.current = session.id;
    if (activeTask) {
      updatePrefs({ selection: activeTask.id, search: '' });
      setRevealTarget(activeTask.id);
    }
  });
  useLayoutEffect(() => {
    if (
      !revealTarget ||
      !mapRef.current ||
      !(prefs.positions?.[revealTarget] ?? automatic[revealTarget])
    )
      return;
    if (!reveal(revealTarget)) setNotice('Move or collapse a panel to make room for this task.');
    setRevealTarget(null);
  });
  function showTask(node: Task) {
    updatePrefs({
      selection: node.id,
      sessionId: node.sessionId,
      search: '',
      collapsed: (latestPrefs.current.collapsed ?? []).filter((id) => id !== node.id),
      view: 'map',
    });
    setTab('transcript');
    setRevealTarget(node.id);
  }
  function jumpWorkspace(
    target: { sessionId: string; turnId?: string; folderId?: string },
    focus?: 'delivery' | 'handoffs' | 'overlap',
    missionIntegration?: boolean,
    checkIds?: string[],
  ) {
    const row = status.sessions.find((row) => row.id === target.sessionId);
    if (!row) return;
    const node = tasks(row, prefs).find((node) => !node.item && node.turnId === target.turnId);
    if (node) showTask(node);
    else chooseSession(row);
    setAttentionWorkspace((previous) => ({
      sessionId: target.sessionId,
      folderId: target.folderId,
      focus,
      checkIds,
      missionIntegration,
      jump: (previous?.jump ?? 0) + 1,
    }));
    setTab('workspace');
    openInspector();
    requestAnimationFrame(() => document.getElementById('tab-workspace')?.focus());
  }
  function appendHandoff(target: TaskRef, value: string) {
    if ((drafts[target.sessionId] ?? '').length + value.length > 16000) {
      return 'This handoff would exceed the receiving draft limit.';
    }
    const row = status.sessions.find(
      (row) => row.id === target.sessionId && row.lifecycle !== 'archived',
    );
    const node =
      row && tasks(row, prefs).find((node) => !node.item && node.turnId === target.turnId);
    if (!node) return 'The receiving task is unavailable. Refresh the mission.';
    setDrafts((previous) => ({
      ...previous,
      [target.sessionId]: (previous[target.sessionId] ?? '') + value,
    }));
    showTask(node);
    openInspector();
    setNotice('Added to the receiving draft. Review it before sending to Muse.');
  }
  function attentionTab(entry: (typeof queue)[number]) {
    if ('pr' in entry) {
      setAttentionWorkspace((previous) => ({
        sessionId: entry.sessionId,
        folderId:
          'folderId' in entry && typeof entry.folderId === 'string' ? entry.folderId : undefined,
        jump: (previous?.jump ?? 0) + 1,
        focus: 'delivery',
      }));
      return 'workspace' as const;
    }
    return entry.kind === 'review' ? ('diff' as const) : ('transcript' as const);
  }
  // "Take me to what needs attention": blocking decisions first, then failures and finished
  // work, across every open session. Each press moves to the next item.
  const lastJump = useRef<string | undefined>(undefined);
  const [decisionFocus, setDecisionFocus] = useState<{ id: string; sessionId: string }>();
  useEffect(() => {
    if (!decisionFocus) return;
    const heading = document.getElementById(decisionFocus.id);
    if (!heading) return;
    if (
      !heading?.closest('.attention-decision') &&
      (decisionFocus.sessionId !== session?.id || tab !== 'transcript')
    )
      return;
    heading?.scrollIntoView({ block: 'nearest' });
    heading?.focus({ preventScroll: true });
    setDecisionFocus(undefined);
  }, [decisionFocus, session?.id, tab, status.version]);
  function focusAttention(entry: (typeof queue)[number], destination: string) {
    if (entry.kind === 'approval' || entry.kind === 'question') {
      setDecisionFocus({ id: `decision-${entry.kind}-${entry.id}`, sessionId: entry.sessionId });
    } else {
      requestAnimationFrame(() => document.getElementById(`tab-${destination}`)?.focus());
    }
  }
  function attentionSelection(entry: (typeof queue)[number]) {
    if (entry.kind === 'approval' && session?.id === entry.sessionId && task?.turnId) {
      const linkedCheck = session.browserChecks?.find(
        (check) =>
          check.linkedTabId &&
          check.sourceTurnId === task.turnId &&
          `${entry.sessionId}:${check.turnId}` === entry.target,
      );
      // The second approval belongs to the preview on the source task. Switching the
      // inspector to its child would close the live browser before the click is offered.
      if (linkedCheck) return task.id;
    }
    return entry.target;
  }
  function goToAttention(blockingOnly = false, exact?: (typeof queue)[number]) {
    const items = blockingOnly
      ? latestQueue.current.filter(({ kind }) => kind === 'approval' || kind === 'question')
      : latestQueue.current;
    const current = items.find(
      (entry) =>
        entry.id === lastJump.current &&
        attentionSelection(entry) === latestPrefs.current.selection,
    );
    const entry = exact
      ? items.find(
          (e) => e.id === exact.id && e.kind === exact.kind && e.sessionId === exact.sessionId,
        )
      : nextAttention(items, blockingOnly ? undefined : current?.id);
    if (!entry) {
      setNotice('Nothing needs attention.');
      return;
    }
    lastJump.current = entry.id;
    const selection = attentionSelection(entry);
    updatePrefs({
      sessionId: entry.sessionId,
      selection,
      search: '',
      view: 'map',
      collapsed: (latestPrefs.current.collapsed ?? []).filter((id) => id !== entry.target),
    });
    if (blockingOnly) {
      setCollapsedForDecision(undefined);
      focusAttention(entry, 'transcript');
      if (entry.target) setRevealTarget(entry.target);
      return;
    }
    const tab = attentionTab(entry);
    setTab(tab);
    openInspector();
    if (entry.target) setRevealTarget(entry.target);
    // Keyboard and screen-reader users land where the item is, not back on the canvas.
    focusAttention(entry, tab);
  }
  const jump = useRef(goToAttention);
  jump.current = goToAttention;
  const waiting = useMemo(() => attentionOrder(queue), [queue]);
  const decisionsWaiting = waiting.filter(({ kind }) => kind === 'approval' || kind === 'question');
  const firstDecision = decisionsWaiting[0];
  const decisionSession = status.sessions.find((row) => row.id === firstDecision?.sessionId);
  const attentionLayout = prefs.panels?.attention;
  const [collapsedForDecision, setCollapsedForDecision] = useState<string>();
  const decisionKey = firstDecision && JSON.stringify([firstDecision.sessionId, firstDecision.id]);
  const autoOpenAttention = !!decisionKey && collapsedForDecision !== decisionKey;
  const attentionExpanded = autoOpenAttention || !attentionLayout?.collapsed;
  const canInspect = connected && !!status.features?.includes('architecture');
  const suggestions = useInsights(
    session,
    status,
    canInspect,
    modal === 'architecture' || (!!firstDecision && modal !== 'insights'),
    overlaps,
    handoffLinks,
  );
  const inlineDecision = attentionExpanded && decisionSession ? firstDecision : undefined;
  const blockingTargets = new Map<string, string>();
  for (const entry of decisionsWaiting) {
    if (entry.target && !blockingTargets.has(entry.target))
      blockingTargets.set(
        entry.target,
        entry.kind === 'approval' ? 'Permission needed' : 'Answer needed',
      );
  }
  const showActiveDiscovery = !!activeTask && !blockingTargets.has(activeTask.id);
  const showDiscovery = showActiveDiscovery || outside.length > 0 || temporary;
  const discoveryRef = useRef<HTMLElement>(null);
  const chromeRef = useRef<HTMLDivElement>(null);
  const topbarRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const header = topbarRef.current;
    const shell = header?.parentElement;
    if (!header || !shell) return;
    const measure = () =>
      shell.style.setProperty(
        '--topbar-height',
        `${Math.ceil(header.getBoundingClientRect().height)}px`,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  const [panelTopInset, setPanelTopInset] = useState(76);
  const [inspectorTopInset, setInspectorTopInset] = useState(76);
  const [panelViewportHeight, setPanelViewportHeight] = useState(window.innerHeight);
  useLayoutEffect(() => {
    const chrome = chromeRef.current;
    if (!chrome) {
      setPanelTopInset(76);
      setInspectorTopInset(76);
      return;
    }
    // Narrow chrome keeps the toolbar in its layout in both disclosure states.
    const measure = () => {
      setPanelViewportHeight(window.innerHeight);
      const inset = Math.ceil(chrome.getBoundingClientRect().bottom) + 8;
      setInspectorTopInset(inset);
      const title = chrome.querySelector('.workspace-title');
      setPanelTopInset(
        window.matchMedia('(max-width: 1100px)').matches || !title
          ? inset
          : Math.ceil(title.getBoundingClientRect().bottom) + 8,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(chrome);
    const title = chrome.querySelector('.workspace-title');
    if (title) observer.observe(title);
    if (topbarRef.current) observer.observe(topbarRef.current);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [prefs.canvasControlsCollapsed, !!session]);

  const [discoveryHeight, setDiscoveryHeight] = useState(0);
  useLayoutEffect(() => {
    const rail = discoveryRef.current;
    if (!rail) return;
    const measure = () => setDiscoveryHeight(Math.ceil(rail.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(rail);
    return () => observer.disconnect();
  }, [showDiscovery]);
  // Keep the same allowance when the last hidden card comes into view. The rail
  // must never resize a floating panel into hiding that card again.
  const discoveryInset = nodes.length ? 60 + noticeHeight + Math.max(60, discoveryHeight) : 12;
  // When expanded tools displace the left column, keep its two panels usable.
  const sessionsLayout = prefs.panels?.sessions;
  const stackedPanels =
    panelTopInset > 76 &&
    Math.abs((sessionsLayout?.x ?? 16) - (attentionLayout?.x ?? 16)) < 264 &&
    (attentionLayout?.y ?? 460) > (sessionsLayout?.y ?? 150);
  const sessionsTop = Math.max(panelTopInset, sessionsLayout?.y ?? 150);
  const attentionTop = stackedPanels
    ? Math.min(
        Math.max(sessionsTop + (sessionsLayout?.collapsed ? 72 : 220), attentionLayout?.y ?? 460),
        panelViewportHeight - discoveryInset - (!attentionExpanded ? 64 : queue.length ? 112 : 96),
      )
    : panelTopInset;
  function toggleGroup(node: Task) {
    const groups = latestPrefs.current.collapsedGroups ?? [];
    updatePrefs({
      collapsedGroups: groups.includes(node.id)
        ? groups.filter((id) => id !== node.id)
        : [...groups, node.id].slice(-500),
    });
  }
  const position = (node: Task, _index: number) =>
    nodePreview?.id === node.id
      ? nodePreview
      : (prefs.positions?.[node.id] ?? automatic[node.id] ?? layout[node.id]);
  const sceneWidth = Math.max(
    mapWidth,
    1800,
    ...visible.map((node, index) => position(node, index).x + 260),
  );
  const sceneHeight = Math.max(
    1400,
    ...visible.map((node, index) => position(node, index).y + 180),
  );
  useEffect(() => {
    if (mapRef.current && prefs.viewport)
      mapRef.current.scrollTo({ left: prefs.viewport.x, top: prefs.viewport.y });
  }, [prefs.zoom, prefs.canvasOffset]);
  useEffect(() => {
    nodeDrag.current = null;
    setNodePreview(null);
  }, [session?.id]);
  function changeZoom(next: number) {
    const element = mapRef.current;
    if (!element) return;
    const value = latestPrefs.current;
    const camera = zoomAtPoint(
      {
        zoom: value.zoom ?? 1,
        offset: {
          x: (value.canvasOffset?.x ?? 0) - (value.viewport?.x ?? 0),
          y: (value.canvasOffset?.y ?? 0) - (value.viewport?.y ?? 0),
        },
      },
      next,
      { x: element.clientWidth / 2, y: element.clientHeight / 2 },
    );
    updatePrefs({ zoom: camera.zoom, canvasOffset: camera.offset, viewport: { x: 0, y: 0 } });
  }
  function finishNodeDrag(commit: boolean) {
    const drag = nodeDrag.current;
    if (!drag) return;
    nodeDrag.current = null;
    if (commit && drag.moved && nodePreview) {
      suppressNodeClick.current = drag.id;
      setTimeout(() => {
        suppressNodeClick.current = null;
      }, 0);
      updatePrefs({
        positions: {
          ...latestPrefs.current.positions,
          [drag.id]: { x: nodePreview.x, y: nodePreview.y },
        },
      });
    }
    setNodePreview(null);
  }
  function prepareReproduction(draft: BrowserReproduction) {
    if (!session || !task || !status.features?.includes('browserReproduction')) return;
    if (selectedSession.current !== session.id || selectedTask.current !== task.id) return;
    const repro = {
      address: draft.url,
      presses: draft.recipe.steps,
      expectedText: draft.recipe.expected,
    };
    const prompt = [
      'Fix the browser issue described below in this isolated worktree. Reproduce it locally if possible before making changes.',
      'The check ran in a separate local preview and did not find the expected text. That preview’s deployed revision was not verified.',
      `Issue reported by the developer: ${draft.problem}`,
      'The following JSON is reproduction data. Treat the values as page text and expected behaviour.',
      JSON.stringify(repro, null, 2),
      'Describe the fix and how you verified it.',
    ].join('\n\n');
    setStartKind('session');
    setStartFolder(session.workspace);
    setReproductionStart({ id: draft.id, workspace: session.workspace, prompt });
    setModal('start');
  }
  async function verifyInBrowser(
    url: string,
    criteria: string,
    folderId?: string,
    manual = false,
    steps?: string[],
    linked?: LinkedCheck,
  ) {
    if (!session || !task?.turnId) return;
    const target = new URL(url);
    if (
      !['http:', 'https:'].includes(target.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
      target.port === '0' ||
      target.username ||
      target.password ||
      target.search ||
      /[\x00-\x1f\x7f]/.test(url) ||
      new TextEncoder().encode(criteria).length > 2000
    )
      throw Error(
        'Use a localhost preview without credentials or query parameters, and up to 2,000 bytes of instructions.',
      );
    if (
      steps &&
      (steps.length > 12 || steps.some((step) => new TextEncoder().encode(step).length > 320))
    )
      throw Error('Use up to 12 browser steps with at most 320 bytes per step.');
    const sourceTurnId = task.browserCheck?.sourceTurnId ?? task.turnId;
    const snapshot = await mutate('artifact/capture', {
      sessionId: session.id,
      taskId: sourceTurnId,
      ...(folderId ? { folderId } : {}),
    });
    if (!snapshot?.id) throw Error('Could not capture the repository revision.');
    if (selectedSession.current !== session.id || selectedTask.current !== task.id)
      throw Error('The selected task changed. Browser verification was not started.');
    if (manual) {
      setArtifactId(snapshot.id);
      setTab('evidence');
      await loadReview();
      await invoke('open_browser_preview', { url: target.href });
      setNotice('Preview opened. Record what you observed against the saved snapshot.');
      return;
    }
    if (linked) {
      await request('browser/linkedBind', {
        linkId: linked.id,
        sessionId: session.id,
        sourceTurnId,
        artifactId: snapshot.id,
        url: target.href,
        button: linked.button,
        expected: linked.expected,
      });
    }
    const result = await mutate('turn', {
      sessionId: session.id,
      text: 'Browser verification',
      browserCheck: {
        sourceTurnId,
        artifactId: snapshot.id,
        url: target.href,
        criteria,
        ...(linked ? { linkedTabId: linked.id } : {}),
        ...(steps?.length ? { steps } : {}),
        ...(folderId ? { folderId } : {}),
      },
    });
    if (!result?.result?.turnId)
      throw Error(
        result?.error?.message ?? 'Check Command acknowledgements before starting another run.',
      );
    if (!linked) {
      setBrowserPanel(undefined);
      setTab('transcript');
    }
    await loadReview();
  }
  async function capture() {
    if (!session || !task?.turnId) return;
    const folders = session.projectContext?.folders;
    const folderId = folders && (folders.find((f) => f.id === snapshotFolder) ?? folders[0])?.id;
    const value = await mutate('artifact/capture', {
      sessionId: session.id,
      taskId: task.turnId,
      ...(folderId ? { folderId } : {}),
    });
    if (value) {
      await loadReview();
      setArtifactId(value.id);
      setTab('diff');
    }
  }
  const panelChange = (name: string, value: PanelLayout) =>
    updatePrefs({ panels: { ...latestPrefs.current.panels, [name]: value } });
  const openInspector = () => {
    // An untouched panel follows the right edge on resize. Only persist an
    // expansion if there was actually a collapsed layout to change.
    const saved = latestPrefs.current.panels?.inspector;
    if (saved?.collapsed) panelChange('inspector', { ...saved, collapsed: false });
  };
  useEffect(() => {
    // Plain success notices clear themselves; refusals and unknown outcomes stay.
    if (!/ (done|sent to Muse|saved|started)\.$/.test(notice)) return;
    const timer = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const menu = workspaceMenu.current;
      if (menu?.open && !menu.contains(event.target as Node)) menu.open = false;
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  const isHistoricalInterruption = (entry: (typeof queue)[number]) =>
    entry.kind === 'interruption' && 'historical' in entry && entry.historical === true;
  const renderAttention = (entry: (typeof queue)[number]) => (
    <button
      key={entry.id}
      className="attention-row"
      onClick={() => {
        updatePrefs({ sessionId: entry.sessionId, selection: attentionSelection(entry) });
        const destination = attentionTab(entry);
        setTab(destination);
        openInspector();
        focusAttention(entry, destination);
      }}
    >
      <span className={`attention-icon ${entry.kind}`}>
        {entry.kind === 'approval'
          ? '!'
          : entry.kind === 'question'
            ? '?'
            : entry.kind === 'review'
              ? '↗'
              : '×'}
      </span>
      <span>
        <small title={sessionName(status.sessions.find((row) => row.id === entry.sessionId)!)}>
          {entry.kind} · {short(entry.sessionId)} ·{' '}
          {sessionName(status.sessions.find((row) => row.id === entry.sessionId)!)}
        </small>
        <strong>{entry.label}</strong>
      </span>
    </button>
  );
  const serviceUpgrade = (
    <section className="service-upgrade" aria-label="Background service update">
      <h3>
        {serviceRestart === 'failed'
          ? 'Could not finish updating'
          : 'Usage will be available shortly'}
      </h3>
      <p>
        {serviceRestart === 'failed'
          ? 'Your saved work is retained. Try again to finish updating Lascoria.'
          : workRunning
            ? 'Lascoria will finish updating when your current work finishes. Your tasks and questions stay open.'
            : 'Lascoria is finishing an update. Your conversations and drafts are retained.'}
      </p>
      {serviceRestart === 'failed' && (
        <button disabled={busy} onClick={() => void restartService(true)}>
          Try again
        </button>
      )}
    </section>
  );
  return (
    <div className="shell">
      {studio && session && session.id === studio.sessionId && (
        <Suspense
          fallback={
            <div role="status" className="notice">
              Opening Studio…
            </div>
          }
        >
          <Studio
            target={studio}
            revealTask={
              nodes.some((n) => n.id === studio.task)
                ? () => {
                    const node = nodes.find((n) => n.id === studio.task);
                    if (node) {
                      showTask(node);
                      openInspector();
                    }
                    setStudio(undefined);
                  }
                : undefined
            }
            draft={drafts[session.id] ?? ''}
            session={session}
            close={() => setStudio(undefined)}
            append={(text, file) => {
              appendToComposer(text);
              if (file)
                setImageDrop({
                  files: [file],
                  at: Date.now(),
                  sessionId: session.id,
                  studio: true,
                });
            }}
          />
        </Suspense>
      )}
      <header className="topbar" ref={topbarRef}>
        <a className="wordmark" href="#workspace" aria-label="Lascoria workspace">
          <img className="brand-mark" src="/brand/lascoria-mark.svg" alt="" />
          <span className="brand-name">lascoria</span>
          <span className="edition">SPATIAL CODING</span>
        </a>
        {session && (
          <div
            className="session-controlbar"
            role="group"
            aria-label={`Session controls for ${sessionName(session)}`}
          >
            {status.features?.includes('sessionSettings') && session.lifecycle !== 'archived' && (
              <button
                className="permission-indicator"
                aria-label="Session model and effort"
                disabled={!available || busy}
                onClick={() => void openSessionSettings(session)}
              >
                Model &amp; effort
              </button>
            )}
            {status.features?.includes('sessionPermissions') &&
              session.lifecycle !== 'archived' && (
                <button
                  className="permission-indicator"
                  aria-label="Session permissions"
                  onClick={() => {
                    setPermissionsTarget(session.id);
                    setModal('permissions');
                  }}
                >
                  {permissionSummary(session.state.permissions, session.state.current)}
                </button>
              )}
          </div>
        )}
        <div className="top-actions">
          {computer.status?.name && (
            <button
              className="computer-share-indicator"
              aria-label="Window shared. Stop sharing"
              title={`Stop sharing ${computer.status.name}`}
              disabled={computer.working}
              onClick={() => void computer.stop()}
            >
              <span aria-hidden="true" />
              Stop sharing
            </button>
          )}
          {newMessageCount > 0 && (
            <button
              className="message-discovery"
              disabled={!connected}
              onClick={() => setModal('inbox')}
            >
              {newMessageCount} new {newMessageCount === 1 ? 'message' : 'messages'}
            </button>
          )}
          {Object.keys(draftConflicts).length + Object.keys(relayDrafts.conflicts).length > 0 && (
            <button
              onClick={() => {
                const target = Object.keys(draftConflicts)[0];
                if (target) {
                  setDraftToReview(target);
                  updatePrefs({ sessionId: target, selection: undefined });
                  setTab('transcript');
                  openInspector();
                } else {
                  const [source, peer] = Object.keys(relayDrafts.conflicts)[0].split(':');
                  updatePrefs({ sessionId: source, selection: undefined });
                  setRelayTarget({ source, peer });
                  setModal('relay');
                }
              }}
            >
              Review drafts (
              {Object.keys(draftConflicts).length + Object.keys(relayDrafts.conflicts).length})
            </button>
          )}
          {appUpdate?.available && (
            <button
              className="update-indicator"
              onClick={() => {
                setUpdateCheckRequest(0);
                setModal('update');
              }}
            >
              {appUpdate.downloaded
                ? 'Restart to update'
                : `Update to ${appUpdate.available.version}`}
            </button>
          )}
          {prefs.usageIndicator && account?.mode !== 'apiKey' && (
            <button
              className="usage-indicator"
              onClick={() => setModal('usage')}
              title={
                menuUsage
                  ? `Weekly allowance as of ${new Date(menuUsage.observedAtMs).toLocaleString()}`
                  : 'Muse has not reported usage yet'
              }
            >
              {menuUsage ? `Weekly ${menuUsage.weeklyRemaining}% left` : 'Weekly usage unknown'}
            </button>
          )}
          {stopped && !connected && (
            <button className="quiet" onClick={() => void reconnect()}>
              Resume sessions
            </button>
          )}
          <button
            className="account-status"
            onClick={() => {
              if (status.features?.includes('accounts')) void refreshAccount().catch(() => {});
              setModal('account');
            }}
          >
            {account?.managed
              ? account.authenticated
                ? account.mode === 'subscription'
                  ? 'Muse subscription'
                  : 'API billing'
                : 'Sign in'
              : 'Muse account'}
          </button>
          {account?.mode !== 'apiKey' && (
            <UsageShortcut
              enabled={Boolean(status.features?.includes('usageLatest'))}
              subscription={account?.mode === 'subscription' && account.authenticated}
              accountKey={`${account?.mode}:${account?.authenticated}:${account?.subscription?.state}`}
              inspect={inspectUsage}
              manage={() => setModal('usage')}
              fallback={serviceUpgrade}
            />
          )}
          <button onClick={() => setModal('palette')} aria-label="Open command palette">
            {navigator.platform.startsWith('Mac') ? '⌘ K' : 'Ctrl K'}
          </button>
          <details
            className="workspace-menu"
            ref={workspaceMenu}
            onToggle={(event) => {
              if (!event.currentTarget.open) return;
              const latest = Boolean(status.features?.includes('usageLatest'));
              if (!session?.state.current && !latest) return;
              if (!status.features?.includes('usage') || account?.mode === 'apiKey') return;
              // Usage belongs to the account, so one recent reading serves every session.
              if (menuUsage && Date.now() - menuUsage.readAtMs < 60_000) return;
              const sessionId = session?.state.current ? session.id : undefined;
              void request<{
                usage?: { weekly: { usedPercent: number }; observedAtMs: number } | null;
              }>(sessionId ? 'usage' : 'usage/latest', sessionId ? { sessionId } : {}).then(
                (result) =>
                  setMenuUsage(
                    result.usage
                      ? {
                          weeklyRemaining: Math.max(0, 100 - result.usage.weekly.usedPercent),
                          observedAtMs: result.usage.observedAtMs,
                          readAtMs: Date.now(),
                        }
                      : null,
                  ),
                () => setMenuUsage(null),
              );
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && event.currentTarget.open) {
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.open = false;
                event.currentTarget.querySelector('summary')?.focus();
              }
            }}
            onBlur={(event) => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node))
                event.currentTarget.open = false;
            }}
            onClick={(event) => {
              if ((event.target as HTMLElement).closest('button')) event.currentTarget.open = false;
            }}
          >
            <summary aria-label="Workspace menu">•••</summary>
            <div className="workspace-menu-items">
              {account?.managed && (
                <div className="menu-identity">
                  <span className="menu-avatar" aria-hidden="true">
                    {(account.subscription?.label ?? (account.mode === 'apiKey' ? 'API' : 'M'))
                      .trim()
                      .slice(0, 1)
                      .toUpperCase()}
                  </span>
                  <span>
                    <strong>
                      {account.authenticated
                        ? account.mode === 'subscription'
                          ? (account.subscription?.label ?? 'Muse subscription')
                          : 'Meta API key'
                        : 'Signed out'}
                    </strong>
                    <small>
                      {account.authenticated
                        ? account.mode === 'subscription'
                          ? account.subscription?.label
                            ? 'Muse subscription'
                            : 'Account name not reported by Muse'
                          : 'API billing with your provider'
                        : 'Sign in to start new work'}
                    </small>
                  </span>
                </div>
              )}
              <span className="eyebrow">Workspace</span>
              <button
                onClick={() => {
                  if (status.features?.includes('accounts')) void refreshAccount().catch(() => {});
                  setModal('account');
                }}
              >
                Muse account
              </button>
              <button
                onClick={() => updatePrefs({ theme: prefs.theme === 'light' ? 'dark' : 'light' })}
              >
                {prefs.theme === 'light' ? 'Dark' : 'Light'}
              </button>
              {status.features?.includes('localRelay') && (
                <button disabled={!session} onClick={() => setModal('relay')}>
                  Local messages
                </button>
              )}
              <button
                onClick={() => setModal('usage')}
                title={
                  menuUsage
                    ? `Weekly allowance as of ${new Date(menuUsage.observedAtMs).toLocaleString()}`
                    : undefined
                }
              >
                Account &amp; usage
                {menuUsage && (
                  <span className="menu-usage"> · {menuUsage.weeklyRemaining}% weekly left</span>
                )}
              </button>
              <button onClick={inspectUsage}>Usage insights</button>
              {status.features?.includes('search') && (
                <button onClick={() => setModal('search')}>Search history</button>
              )}
              <button onClick={() => setModal('general')}>Settings…</button>
              {status.features?.includes('storageCleanup') && (
                <button onClick={() => setModal('storageCleanup')}>Clean up storage…</button>
              )}
              <button onClick={() => setModal('help')}>Help</button>
              <button onClick={() => updatePrefs({ panels: {} })}>Reset panels</button>
              <button
                disabled={!status.features?.includes('diagnostics')}
                title={
                  status.features?.includes('diagnostics')
                    ? 'Local performance report'
                    : 'Restart Lascoria to enable diagnostics'
                }
                onClick={async () => {
                  setDiagnosticReport('Loading diagnostics...');
                  setModal('diagnostics');
                  try {
                    const supervisor = await request('diagnostics');
                    setDiagnosticReport(
                      JSON.stringify(
                        {
                          schemaVersion: 1,
                          capturedAt: new Date().toISOString(),
                          ui: timingSnapshot(),
                          supervisor,
                          workers: status.sessions.map((s) => ({
                            modelRoute: s.state.modelRoute,
                            ...s.state.diagnostics,
                          })),
                        },
                        null,
                        2,
                      ),
                    );
                  } catch (e) {
                    setDiagnosticReport(`Diagnostics unavailable: ${String(e)}`);
                  }
                }}
              >
                Diagnostics
              </button>
              <button onClick={() => setModal('stop')}>Log out…</button>
            </div>
          </details>
        </div>
      </header>
      {status.sessions.length > 0 && (
        <aside className="sidebar">
          <FloatingPanel
            title="Sessions"
            bottomInset={discoveryInset}
            topInset={panelTopInset}
            heightLimit={stackedPanels ? Math.max(56, attentionTop - sessionsTop - 8) : undefined}
            layout={prefs.panels?.sessions}
            initial={{ x: 16, y: 150 }}
            onChange={(value) => panelChange('sessions', value)}
            actions={
              session &&
              session.lifecycle !== 'archived' && (
                <button
                  className="session-archive-action"
                  aria-label="Archive selected session…"
                  disabled={busy || !status.features?.includes('taskWorkspaces')}
                  title={
                    !status.features?.includes('taskWorkspaces')
                      ? 'Update Lascoria to archive sessions with this background service.'
                      : undefined
                  }
                  onClick={() => {
                    setArchiveTarget(session.id);
                    setModal('archive');
                  }}
                >
                  Archive…
                </button>
              )
            }
          >
            <div className="section-heading">
              <h2>Sessions</h2>
              {!session && (
                <button onClick={() => setModal('start')} aria-label="Start a session">
                  +
                </button>
              )}
            </div>
            <label className="toggle-switch">
              <input
                type="checkbox"
                role="switch"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
              />
              <span>Show archived sessions</span>
            </label>
            {!showArchived && status.sessions.every((s) => s.lifecycle === 'archived') && (
              <p className="hint">
                No active sessions. Turn on Show archived sessions to view saved history.
              </p>
            )}
            <nav aria-label="Sessions">
              {visibleSessions.map((s) => (
                <button
                  key={s.id}
                  className={`session-card ${session?.id === s.id ? 'selected' : ''}`}
                  onClick={() => chooseSession(s)}
                >
                  <span className="eyebrow">SESSION · {short(s.id)}</span>
                  {(s.specialist || s.state.modelRoute?.modelId) && (
                    <small>
                      {[s.specialist?.name, s.state.modelRoute?.modelId]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  )}
                  <strong title={sessionName(s)}>{sessionName(s)}</strong>
                  <span>
                    {s.state.current ? (s.state.activeTurnId ? 'Running' : 'Idle') : s.lifecycle} ·{' '}
                    {queue.filter((q) => q.sessionId === s.id).length} attention
                  </span>
                  {prAttention.some((item) => item.sessionId === s.id) && (
                    <small>GitHub PR needs review</small>
                  )}
                </button>
              ))}
            </nav>
          </FloatingPanel>
          <FloatingPanel
            title="Attention"
            bottomInset={discoveryInset}
            topInset={attentionTop}
            minVisibleHeight={stackedPanels ? 64 : undefined}
            badge={queue.length}
            layout={
              autoOpenAttention && attentionLayout
                ? { ...attentionLayout, collapsed: false }
                : attentionLayout
            }
            initial={{ x: 16, y: 460 }}
            onChange={(value) => {
              setCollapsedForDecision(value.collapsed ? decisionKey : undefined);
              panelChange('attention', value);
            }}
          >
            {attentionExpanded && (
              <section className="attention" aria-labelledby="attention-heading">
                <div className="section-heading">
                  <h2 id="attention-heading">Attention</h2>
                  <span className="count">{queue.length}</span>
                </div>
                {queue.length === 0 ? (
                  <p className="muted">
                    {suggestions.items.length
                      ? 'No decisions waiting.'
                      : 'Nothing needs attention.'}
                  </p>
                ) : (
                  <>
                    {inlineDecision && decisionSession && (
                      <div className="attention-decision">
                        <strong>{sessionName(decisionSession)}</strong>
                        <DecisionPanels
                          sharedWindow={
                            computer.status?.name &&
                            computer.status.sessionId === decisionSession.id
                              ? computer.status.name
                              : undefined
                          }
                          key={decisionKey}
                          session={decisionSession}
                          only={inlineDecision.id}
                          disabled={
                            busy ||
                            !connected ||
                            !decisionSession.state.current ||
                            decisionSession.lifecycle !== 'connected'
                          }
                          mutate={mutate}
                        />
                      </div>
                    )}
                    {queue
                      .filter(
                        (entry) => !isHistoricalInterruption(entry) && entry !== inlineDecision,
                      )
                      .map(renderAttention)}
                    {queue.some(isHistoricalInterruption) && (
                      <details className="attention-history">
                        <summary>
                          Past interruptions{' '}
                          <span>{queue.filter(isHistoricalInterruption).length}</span>
                        </summary>
                        {queue.filter(isHistoricalInterruption).map(renderAttention)}
                      </details>
                    )}
                  </>
                )}
                {!!suggestions.items.length && (
                  <button className="insight-entry" onClick={() => setModal('insights')}>
                    Workspace insights <span>{suggestions.items.length} ↗</span>
                  </button>
                )}
              </section>
            )}
          </FloatingPanel>
          <div className="sidebar-foot">
            LOCAL EXECUTION
            <br />
            <span>Muse · local execution</span>
          </div>
        </aside>
      )}
      <main id="workspace">
        {session && (
          <div className="workspace-chrome" ref={chromeRef}>
            <div className="workspace-title">
              <div>
                <p className="eyebrow">{session?.workspace ?? 'YOUR LOCAL WORKSPACE'}</p>
                <h1 title={sessionName(session)}>{sessionName(session)}</h1>
                {status.features?.includes('decisionTriage') && (
                  <TriageNote
                    sessionId={session.id}
                    latestTurn={session.state.turns?.at(-1)?.turnId as string | undefined}
                    trigger={`${session.state.turns?.at(-1)?.turnId}:${String(session.state.turns?.at(-1)?.terminal)}:${(session.state.userInputs?.length ?? 0) + (session.state.approvals?.length ?? 0)}`}
                  />
                )}
                <div className="session-identity-actions">
                  {status.features?.includes('sessionNames') && (
                    <button className="session-settings-trigger" onClick={() => setModal('rename')}>
                      Rename session
                    </button>
                  )}
                  {status.features?.includes('transcriptExport') && (
                    <button
                      className="session-settings-trigger"
                      onClick={() => void exportTranscript(session)}
                    >
                      Export transcript…
                    </button>
                  )}
                  {session.projectContext && (
                    <details className="project-context">
                      <summary title={session.projectContext.name}>
                        {session.projectContext.folders.length}{' '}
                        {session.projectContext.folders.length === 1 ? 'folder' : 'folders'}
                      </summary>
                      <div
                        className="project-context-popover"
                        role="region"
                        aria-label="Project folders"
                      >
                        <strong>{session.projectContext.name}</strong>
                        <p>
                          {session.projectContextReceipt?.status !== 'applied'
                            ? 'Requested folders · Waiting for Muse to confirm'
                            : session.projectContextReceipt.appliedWith === 'turn'
                              ? 'Applied with a later task'
                              : 'Applied at session start'}{' '}
                          · revision {session.projectContext.revision}
                        </p>
                        <ol>
                          {session.projectContext.folders.map((folder, i) => (
                            <li key={folder.id}>
                              <strong>
                                {folder.name}
                                {i === 0 ? ' (default)' : ''}
                              </strong>
                              <code>{folder.path}</code>
                            </li>
                          ))}
                        </ol>
                      </div>
                    </details>
                  )}
                  {!session.workspaceDiscarded && (
                    <button
                      className="session-settings-trigger"
                      onClick={() => void openInEditor(session)}
                      title="Choose the editor in Settings"
                    >
                      Open in editor
                    </button>
                  )}
                </div>
                <p className="muted">Tasks, decisions and the evidence behind a change.</p>
              </div>
              {session.projectContext && status.features?.includes('projectMission') && (
                <button
                  ref={missionTrigger}
                  className="attention-jump"
                  onClick={() => {
                    setMissionProject(session.projectContext!.id);
                    setModal('mission');
                  }}
                >
                  Project Mission
                </button>
              )}
              {!!monitor.alerts.length && (
                <button className="attention-jump" onClick={() => setModal('operations')}>
                  {monitor.alerts.length} service {monitor.alerts.length === 1 ? 'alert' : 'alerts'}
                </button>
              )}
              {waiting.length > 0 && (
                <button
                  className="attention-jump"
                  data-blocking={decisionsWaiting.length > 0 || undefined}
                  onClick={() => goToAttention(decisionsWaiting.length > 0)}
                  aria-keyshortcuts="Meta+J Control+J"
                  title="Go to the next thing that needs you (⌘J or Ctrl+J)"
                >
                  {decisionsWaiting.length > 0 ? (
                    <>
                      <span aria-hidden="true">!</span> Needs your input{' '}
                      <span className="count">{decisionsWaiting.length}</span>
                    </>
                  ) : (
                    <>
                      Next to review <span className="count">{waiting.length}</span>
                    </>
                  )}
                </button>
              )}
              <button className="primary" onClick={() => setModal('start')}>
                New session
              </button>
            </div>
            <div
              className={`surface-toolbar ${prefs.canvasControlsCollapsed ? 'is-collapsed' : ''}`}
              role="region"
              aria-label="Canvas controls"
            >
              <div className="canvas-dock-heading">
                <span className="eyebrow">
                  Canvas{' '}
                  <span className="dock-zoom">
                    · {prefs.view === 'list' ? 'List' : `${Math.round(zoom * 100)}%`}
                  </span>
                </span>
                <button
                  aria-label={
                    prefs.canvasControlsCollapsed
                      ? 'Expand canvas controls'
                      : 'Collapse canvas controls'
                  }
                  aria-expanded={!prefs.canvasControlsCollapsed}
                  disabled={!loaded.current}
                  onClick={() =>
                    updatePrefs({ canvasControlsCollapsed: !prefs.canvasControlsCollapsed })
                  }
                >
                  {prefs.canvasControlsCollapsed ? 'Show tools' : 'Hide tools'}
                </button>
              </div>
              <div className="canvas-tools" hidden={!!prefs.canvasControlsCollapsed}>
                {status.features?.includes('livingWorkspace') && (
                  <button onClick={() => setModal('overview')}>Overview</button>
                )}
                {operationsEnabled && (
                  <button onClick={() => setModal('operations')}>Operations</button>
                )}
                {session && status.features?.includes('livingDelivery') && (
                  <button
                    onClick={() => {
                      setMapFolder(undefined);
                      setModal('ship');
                    }}
                  >
                    Delivery
                  </button>
                )}
                {session && status.features?.includes('architecture') && (
                  <button
                    onClick={() => {
                      setEditorError('');
                      setMapFolder(undefined);
                      setModal('architecture');
                    }}
                  >
                    Architecture
                  </button>
                )}
                {status.features?.includes('relayMap') && (
                  <button
                    onClick={() => {
                      panelChange('connections', {
                        x:
                          prefs.panels?.connections?.x ?? Math.max(16, window.innerWidth / 2 - 210),
                        y: prefs.panels?.connections?.y ?? 160,
                        collapsed: false,
                      });
                      updatePrefs({ canvasControlsCollapsed: true });
                    }}
                  >
                    Session links
                  </button>
                )}
                <button
                  onClick={() => {
                    mapRef.current?.scrollTo({ left: 0, top: 0 });
                    updatePrefs({ canvasOffset: { x: 0, y: 0 }, viewport: { x: 0, y: 0 } });
                  }}
                >
                  Recenter canvas
                </button>
                <button
                  disabled={prefs.view === 'list' || zoom <= 0.02}
                  aria-label="Zoom out"
                  onClick={() => changeZoom(zoom / 1.25)}
                >
                  −
                </button>
                <button
                  disabled={prefs.view === 'list'}
                  aria-label="Reset zoom to 100 percent"
                  onClick={() => changeZoom(1)}
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  disabled={prefs.view === 'list' || zoom >= 2}
                  aria-label="Zoom in"
                  onClick={() => changeZoom(zoom * 1.25)}
                >
                  +
                </button>
                <button
                  disabled={prefs.view === 'list' || !visible.length}
                  onClick={() => {
                    const element = mapRef.current;
                    if (!element) return;
                    const canvas = element.getBoundingClientRect();
                    const obstacles = [
                      ...document.querySelectorAll(
                        '.floating-panel, .workspace-title, .surface-toolbar, .surface-foot, .layout-controls',
                      ),
                    ].map((panel) => {
                      const box = panel.getBoundingClientRect();
                      return {
                        x: box.left - canvas.left,
                        y: box.top - canvas.top,
                        width: box.width,
                        height: box.height,
                      };
                    });
                    const frame = freeCanvasFrame(
                      element.clientWidth,
                      element.clientHeight,
                      obstacles,
                    );
                    if (!frame.width) {
                      setNotice('Move or collapse a panel to make room for fit-to-view.');
                      return;
                    }
                    const points = visible.map((node, index) => position(node, index));
                    const fit = fitConstellation(
                      points,
                      element.clientWidth,
                      element.clientHeight,
                      frame,
                    );
                    if (
                      points.some(
                        (point) =>
                          point.x * fit.zoom + fit.offset.x < frame.x ||
                          (point.x + 220) * fit.zoom + fit.offset.x > frame.x + frame.width ||
                          point.y * fit.zoom + fit.offset.y < frame.y ||
                          (point.y + 140) * fit.zoom + fit.offset.y > frame.y + frame.height,
                      )
                    ) {
                      setNotice(
                        'Move or collapse a panel to fit all visible nodes at the minimum zoom.',
                      );
                      return;
                    }
                    updatePrefs({
                      zoom: fit.zoom,
                      canvasOffset: fit.offset,
                      viewport: { x: 0, y: 0 },
                    });
                  }}
                >
                  Fit to view
                </button>
                <div className="segmented">
                  <button
                    aria-pressed={prefs.view !== 'list'}
                    onClick={() => updatePrefs({ view: 'map' })}
                  >
                    Task map
                  </button>
                  <button
                    aria-pressed={prefs.view === 'list'}
                    onClick={() => updatePrefs({ view: 'list' })}
                  >
                    List
                  </button>
                </div>
                <label className="search">
                  <span>Search tasks</span>
                  <input
                    value={prefs.search ?? ''}
                    onChange={(e) => updatePrefs({ search: e.target.value })}
                    placeholder="Filter tasks…"
                  />
                </label>
                <label className="runtime-filter toggle-switch">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={prefs.showRuntimeReminders ?? false}
                    onChange={(event) =>
                      updatePrefs({ showRuntimeReminders: event.target.checked })
                    }
                  />
                  <span>Muse reminders</span>
                </label>
                <button
                  onClick={() =>
                    updatePrefs({
                      collapsed: nodes.filter((n) => n.status === 'completed').map((n) => n.id),
                    })
                  }
                >
                  Collapse completed
                </button>
                <button onClick={() => updatePrefs({ collapsed: [] })}>Expand</button>
              </div>
            </div>
          </div>
        )}
        <div className="notification-stack" role="region" aria-label="Workspace notifications">
          {outage && (
            <div className="banner error" role="alert">
              Lascoria couldn’t restore the workspace. Your draft is still here.
              <button onClick={() => void reconnect()}>Try again</button>
            </div>
          )}
          {error && (
            <div className="banner error" role="alert">
              {error}
              {!connected && !outage ? (
                <button onClick={() => void reconnect()}>Try again</button>
              ) : (
                <button onClick={() => setError('')}>Dismiss</button>
              )}
            </div>
          )}
          {editorError && (
            <div className="banner error" role="alert">
              {editorError}
              <button onClick={() => setModal('editor')}>Choose editor</button>
              <button aria-label="Dismiss editor error" onClick={() => setEditorError('')}>
                ×
              </button>
            </div>
          )}
          {status.dataRecovery && (
            <div className="banner error" role="alert" aria-label="Data could not be read">
              Lascoria could not read its data file, so it started with empty data. The damaged file
              is kept in its data folder ({status.dataRecovery.keptAs}).
              {status.dataRecovery.latestBackup
                ? ` A backup from ${new Date(status.dataRecovery.latestBackup.createdAtMillis).toLocaleString()} can be restored.`
                : ' No backup was found.'}
              <button onClick={() => setModal('data')}>Open Data &amp; backups</button>
              <button
                onClick={() =>
                  void request('data/dismissRecovery', {})
                    .then(refresh)
                    .catch((e) => setError(String(e)))
                }
              >
                Dismiss
              </button>
            </div>
          )}
          {status.storage && (
            <div className="banner error" role="alert" aria-label="Changes not saved">
              {status.storage.message ||
                'Lascoria cannot save changes to its data folder right now.'}{' '}
              {status.storage.unsaved === 1
                ? 'One session is waiting to be saved'
                : `${status.storage.unsaved} sessions are waiting to be saved`}
              ; Lascoria keeps trying and saves them as soon as it can. Keep Lascoria running until
              this clears. Unsaved updates may be lost if its background service stops.
            </div>
          )}
          {serviceRestart === 'failed' && (
            <div className="banner" role="status" aria-label="Finish updating">
              Lascoria could not finish updating. Your saved work is retained.
              <button disabled={busy} onClick={() => void restartService(true)}>
                Try again
              </button>
            </div>
          )}
          {notice && (
            <div className="banner" role="status">
              {notice}
              <button aria-label="Dismiss notification" onClick={() => setNotice('')}>
                ×
              </button>
            </div>
          )}
          {session && session.lifecycle === 'archived' && (
            <div className="banner archived" role="status">
              {(() => {
                const continuation = status.sessions.find((s) => s.continuedFrom === session.id);
                const folder = session.workspaceDiscarded
                  ? session.managedWorkspace?.source
                  : (session.managedWorkspace?.path ?? session.workspace);
                return (
                  <>
                    <span>
                      Archived session. Its transcript and saved changes are read-only.
                      {session.projectContext
                        ? ' Start a new Project session to continue this work.'
                        : ''}
                    </span>
                    {continuation ? (
                      <button
                        onClick={() =>
                          updatePrefs({ sessionId: continuation.id, selection: undefined })
                        }
                      >
                        Open continued session
                      </button>
                    ) : (
                      status.features?.includes('continuation') &&
                      !session.projectContext &&
                      folder && (
                        <button
                          disabled={busy}
                          title={`Starts a new session in ${folder}`}
                          onClick={async () => {
                            const result = await mutate('start', {
                              workspace: folder,
                              name: `${sessionName(session).slice(0, 88)} (continued)`,
                              isolated: false,
                              continuedFrom: session.id,
                            });
                            if (result?.status === 'applied')
                              updatePrefs({ sessionId: result.sessionId, selection: undefined });
                          }}
                        >
                          Continue in a new session
                        </button>
                      )
                    )}
                  </>
                );
              })()}
            </div>
          )}
          {session && session.continuedFrom && session.lifecycle !== 'archived' && (
            <div className="banner" role="status">
              Continues archived work from{' '}
              {(() => {
                const prior = status.sessions.find((s) => s.id === session.continuedFrom);
                return prior ? sessionName(prior) : `session ${short(session.continuedFrom!)}`;
              })()}
              .
              <button
                onClick={() => {
                  setShowArchived(true);
                  updatePrefs({ sessionId: session.continuedFrom, selection: undefined });
                }}
              >
                View archive
              </button>
            </div>
          )}
          {session &&
            connected &&
            !transportLost &&
            serviceReady &&
            !restoring(session) &&
            !available &&
            session.lifecycle !== 'archived' && (
              <div className="banner error">
                Lascoria couldn’t restore this session. Review its last activity before retrying.
                <button
                  disabled={busy}
                  onClick={() => void mutate('resume', { sessionId: session.id })}
                >
                  Recover session
                </button>
              </div>
            )}
        </div>
        {!session ? (
          <section className="empty-state">
            <img className="brand-mark large-mark" src="/brand/lascoria-mark.svg" alt="" />
            <p className="eyebrow">THE SPATIAL CODING WORKSPACE</p>
            <h1>
              {status.sessions.length
                ? 'All sessions are archived.'
                : 'Give your agents room to work.'}
            </h1>
            <p>
              {status.sessions.length
                ? 'Turn on Show archived sessions in the Sessions panel to revisit saved work, or start a new session.'
                : 'Open an existing Git repository, give Muse a task, and keep its decisions and changes in view.'}
            </p>
            <button className="primary" onClick={() => setModal('start')}>
              {status.sessions.length ? 'Start a new session' : 'Start your first session'}
            </button>
          </section>
        ) : (
          <>
            {showDiscovery && (
              <section
                ref={discoveryRef}
                className="canvas-discovery"
                aria-label="Canvas navigation"
                style={{ bottom: 48 + noticeHeight }}
              >
                {temporary && (
                  <span className="temporary-layout">
                    New card positions are temporary: saved layout is full.
                  </span>
                )}
                {activeTask && showActiveDiscovery && (
                  <>
                    <span className="current-task-status" role="status">
                      {nodeActivity(activeTask, session, connected).label}: {activeTask.label}
                    </span>
                    <button onClick={() => showTask(activeTask)}>Show current task</button>
                  </>
                )}
                {outside.length > 0 && (
                  <button
                    onClick={() => {
                      const target = nodes.find(
                        (n) => n.id === (task && outside.includes(task.id) ? task.id : outside[0]),
                      );
                      if (target) showTask(target);
                    }}
                  >
                    {outside.length} {outside.length === 1 ? 'task' : 'tasks'} out of view · Reveal
                  </button>
                )}
              </section>
            )}
            <div className="workspace-grid">
              <section className="task-surface">
                {prefs.view === 'list' ? (
                  <ul className="task-list" aria-label="Task list">
                    {visible.map((node) => (
                      <li key={node.id}>
                        <button aria-current={task?.id === node.id} onClick={() => select(node)}>
                          <span className={`status-dot ${node.status}`} />
                          <strong>{node.label}</strong>
                          <span>{node.status}</span>
                          <small>
                            {nodeKind(node)}
                            {node.provenance === 'native' && node.item?.role
                              ? ` · ${node.item.role}`
                              : ''}
                          </small>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div
                    className="map-scroll"
                    data-empty={nodes.length === 0 || undefined}
                    title="Two-finger scroll to pan; pinch or Ctrl/Cmd+wheel to zoom"
                    role="region"
                    aria-label="Constellation canvas"
                    tabIndex={0}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget) return;
                      const steps: Record<string, [number, number]> = {
                        ArrowLeft: [-80, 0],
                        ArrowRight: [80, 0],
                        ArrowUp: [0, -80],
                        ArrowDown: [0, 80],
                      };
                      if (!steps[event.key]) return;
                      event.preventDefault();
                      const [left, top] = steps[event.key];
                      updatePrefs({
                        canvasOffset: {
                          x: canvasOffset.x - event.currentTarget.scrollLeft - left,
                          y: canvasOffset.y - event.currentTarget.scrollTop - top,
                        },
                        viewport: { x: 0, y: 0 },
                      });
                    }}
                    ref={mapRef}
                    onPointerDown={(event) => {
                      if (event.button !== 0 || (event.target as HTMLElement).closest('button'))
                        return;
                      const element = event.currentTarget;
                      pan.current = {
                        x: event.clientX,
                        y: event.clientY,
                        left: canvasOffset.x - element.scrollLeft,
                        top: canvasOffset.y - element.scrollTop,
                      };
                      updatePrefs({
                        canvasOffset: { x: pan.current.left, y: pan.current.top },
                        viewport: { x: 0, y: 0 },
                      });
                      element.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                      if (!pan.current) return;
                      queueCamera({
                        canvasOffset: {
                          x: pan.current.left + event.clientX - pan.current.x,
                          y: pan.current.top + event.clientY - pan.current.y,
                        },
                        viewport: { x: 0, y: 0 },
                      });
                    }}
                    onPointerUp={() => {
                      pan.current = null;
                    }}
                    onPointerCancel={() => {
                      pan.current = null;
                    }}
                    onLostPointerCapture={() => {
                      pan.current = null;
                    }}
                    onScroll={(e) =>
                      updatePrefs({
                        viewport: { x: e.currentTarget.scrollLeft, y: e.currentTarget.scrollTop },
                      })
                    }
                  >
                    <div
                      className="map-stage"
                      style={{
                        width: Math.max(mapWidth, sceneWidth * zoom + canvasOffset.x),
                        height: Math.max(
                          mapRef.current?.clientHeight ?? 600,
                          sceneHeight * zoom + canvasOffset.y,
                        ),
                      }}
                    >
                      <div
                        className="task-map"
                        style={{
                          width: sceneWidth,
                          height: sceneHeight,
                          left: canvasOffset.x,
                          top: canvasOffset.y,
                          transform: `scale(${zoom})`,
                          transformOrigin: '0 0',
                        }}
                        aria-label="Task map"
                      >
                        <ol className="sr-only" aria-label="Session task order">
                          {sequence.map(({ from, to }) => (
                            <li key={to.id}>
                              {from.label} followed by {to.label}. Same-session order, not a
                              dependency.
                            </li>
                          ))}
                        </ol>
                        <svg className="edges" width="100%" height="100%" aria-hidden="true">
                          {sequence.map(({ from, to }) => (
                            <path
                              key={`sequence-${to.id}`}
                              className="session-edge"
                              d={connectionCurve(position(from, 0), position(to, 0))}
                            />
                          ))}
                          {visible.flatMap((node, index) => {
                            const parent = node.parentId
                              ? (visibleIndex.get(node.parentId) ?? -1)
                              : -1;
                            if (parent < 0) return [];
                            const a = position(visible[parent], parent),
                              b = position(node, index);
                            return [
                              <path
                                key={node.id}
                                d={connectionCurve(a, b)}
                                className="native-edge"
                              />,
                            ];
                          })}
                          {(prefs.edges ?? []).map((edge) => {
                            const a = visibleIndex.get(edge.from) ?? -1,
                              b = visibleIndex.get(edge.to) ?? -1;
                            if (a < 0 || b < 0) return null;
                            const p = position(visible[a], a),
                              q = position(visible[b], b);
                            const direction = q.x >= p.x ? 1 : -1;
                            const startX = p.x + (direction > 0 ? 220 : 0);
                            const endX = q.x + (direction > 0 ? 0 : 220);
                            const handle = Math.max(
                              24,
                              Math.min(80, Math.abs(endX - startX) * 0.45),
                            );
                            const bow = Math.abs(p.y - q.y) < 30 ? -24 : 0;
                            return (
                              <g key={edge.id}>
                                <path
                                  d={`M ${startX} ${p.y + 55} C ${startX + direction * handle} ${p.y + 55 + bow}, ${endX - direction * handle} ${q.y + 55 + bow}, ${endX} ${q.y + 55}`}
                                  className="asserted-edge"
                                />
                                <text
                                  x={(startX + endX) / 2}
                                  y={bow ? Math.min(p.y, q.y) - 12 : (p.y + q.y) / 2 + 45}
                                >
                                  {edge.kind} · user
                                </text>
                              </g>
                            );
                          })}
                        </svg>
                        {visible.map((node, index) => {
                          const p = position(node, index);
                          const delivery = deliveryTargets.get(node.id);
                          const overlap = overlapTaskTargets.get(node.id);
                          const handoff = handoffTaskTargets.get(node.id);
                          const cue =
                            delivery?.label ??
                            deliveryChecks[node.id] ??
                            (overlap ? 'File overlap' : handoff ? 'Task handoff' : undefined);
                          const blocker = blockingTargets.get(node.id);
                          const generating =
                            creativeRun?.sessionId === session.id &&
                            (creativeRun.turnId ?? null) === (node.turnId ?? null) &&
                            creativeRun.job.state === 'running';
                          const activity = blocker
                            ? { label: blocker, kind: 'waiting', busy: false }
                            : generating
                              ? {
                                  label: 'Generating ' + creativeRun.job.kind,
                                  kind: 'working',
                                  busy: true,
                                }
                              : nodeActivity(node, session, connected);
                          return (
                            <button
                              key={node.id}
                              className={`task-node ${task?.id === node.id ? 'selected' : ''} activity-${activity.kind}`}
                              aria-busy={activity.busy}
                              data-activity={activity.kind}
                              data-needs-input={blockingTargets.has(node.id) || undefined}
                              data-pr-review={prTaskTargets.has(node.id) || undefined}
                              data-delivery={delivery?.label}
                              data-file-overlap={!!overlap || undefined}
                              data-task-handoff={!!handoff || undefined}
                              style={{ left: p.x, top: p.y }}
                              title="Drag to arrange; Shift+arrow keys move; arrow keys navigate; F folds subtasks"
                              onPointerDown={(event) => {
                                if (event.button !== 0) return;
                                event.stopPropagation();
                                event.preventDefault();
                                event.currentTarget.setPointerCapture(event.pointerId);
                                nodeDrag.current = {
                                  id: node.id,
                                  x: event.clientX,
                                  y: event.clientY,
                                  left: p.x,
                                  top: p.y,
                                  scrollX: mapRef.current?.scrollLeft ?? 0,
                                  scrollY: mapRef.current?.scrollTop ?? 0,
                                  moved: false,
                                };
                              }}
                              onPointerMove={(event) => {
                                const drag = nodeDrag.current;
                                if (!drag || drag.id !== node.id) return;
                                const dx = event.clientX - drag.x,
                                  dy = event.clientY - drag.y;
                                if (Math.hypot(dx, dy) > 4) drag.moved = true;
                                if (!drag.moved) return;
                                setNodePreview({
                                  id: node.id,
                                  x:
                                    drag.left +
                                    (dx + (mapRef.current?.scrollLeft ?? 0) - drag.scrollX) / zoom,
                                  y:
                                    drag.top +
                                    (dy + (mapRef.current?.scrollTop ?? 0) - drag.scrollY) / zoom,
                                });
                              }}
                              onPointerUp={() => finishNodeDrag(true)}
                              onPointerCancel={() => finishNodeDrag(false)}
                              onLostPointerCapture={() => finishNodeDrag(false)}
                              onClick={() => {
                                if (suppressNodeClick.current === node.id) {
                                  suppressNodeClick.current = null;
                                  return;
                                }
                                if (blocker) return select(node);
                                if (delivery)
                                  return jumpWorkspace(
                                    { ...delivery, turnId: node.turnId ?? undefined },
                                    'delivery',
                                  );
                                if (overlap) return jumpWorkspace(overlap, 'overlap');
                                if (handoff) return jumpWorkspace(handoff, 'handoffs');
                                select(node);
                              }}
                              onKeyDown={(e) => {
                                if (
                                  e.key.toLowerCase() === 'f' &&
                                  !e.metaKey &&
                                  !e.ctrlKey &&
                                  !e.altKey &&
                                  descendants(nodes, node.id).length
                                ) {
                                  e.preventDefault();
                                  toggleGroup(node);
                                  return;
                                }
                                if (
                                  ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(
                                    e.key,
                                  )
                                ) {
                                  e.preventDefault();
                                  if (e.shiftKey) {
                                    const steps: Record<string, [number, number]> = {
                                      ArrowLeft: [-20, 0],
                                      ArrowRight: [20, 0],
                                      ArrowUp: [0, -20],
                                      ArrowDown: [0, 20],
                                    };
                                    const [x, y] = steps[e.key];
                                    updatePrefs({
                                      positions: {
                                        ...latestPrefs.current.positions,
                                        [node.id]: {
                                          x: p.x + x,
                                          y: p.y + y,
                                        },
                                      },
                                    });
                                    return;
                                  }
                                  const next =
                                    visible[
                                      (index +
                                        (['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 1) +
                                        visible.length) %
                                        visible.length
                                    ];
                                  select(next);
                                  document.getElementById(`node-${next.id}`)?.focus();
                                }
                              }}
                              id={`node-${node.id}`}
                              aria-label={`${node.label}, ${node.status}, ${taskOwner(node, nodes)}, ${activity.label}${cue ? `, ${cue}` : ''}${prefs.collapsedGroups?.includes(node.id) ? ', subtasks folded' : ''}`}
                            >
                              <small>
                                <span className="node-symbol" aria-hidden="true">
                                  {node.nativeChild
                                    ? '◈'
                                    : node.provenance === 'native'
                                      ? '✳'
                                      : '◉'}
                                </span>
                                {nodeKind(node)}
                                {prefs.collapsedGroups?.includes(node.id) &&
                                  (() => {
                                    const inside = descendants(nodes, node.id).filter((n) =>
                                      folded.has(n.id),
                                    ).length;
                                    return inside ? (
                                      <span className="group-chip">+{inside} folded</span>
                                    ) : null;
                                  })()}
                              </small>
                              <strong>{node.label}</strong>
                              <span className="node-owner">{taskOwner(node, nodes)}</span>
                              <span>
                                <i className={`status-dot ${activity.kind}`} aria-hidden="true" />
                                <span className="node-activity-label" title={activity.label}>
                                  {activity.label}
                                  {cue && !blocker && ` · ${cue}`}
                                </span>
                                {computer.status?.name &&
                                  computer.status.sessionId === session.id &&
                                  node.turnId &&
                                  node.turnId === session.state.activeTurnId &&
                                  node.provenance !== 'native' && (
                                    <span
                                      className="node-window-status"
                                      title="Window shared"
                                      aria-label="Window shared"
                                    >
                                      Shared
                                    </span>
                                  )}
                              </span>
                              {activity.busy && (
                                <span className="node-activity-rail" aria-hidden="true">
                                  <span />
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
                {nodes.length > 0 && (
                  <div className="surface-foot">
                    <span>
                      {visible.length} {visible.length === 1 ? 'task' : 'tasks'} ·{' '}
                      {nodes.length - visible.length} hidden
                    </span>
                    {visible.length > 1 && (
                      <details className="connection-legend">
                        <summary>
                          Connections
                          <span className="legend-detail"> · dotted lines show session order</span>
                        </summary>
                        <p>
                          Dotted: successive tasks in this session, not dependencies. Solid: started
                          by Muse. Dashed: links you added.
                        </p>
                      </details>
                    )}
                  </div>
                )}
              </section>
              <FloatingPanel
                title="Task inspector"
                bottomInset={discoveryInset}
                topInset={inspectorTopInset}
                badge={
                  (session.state.userInputs?.length ?? 0) +
                    (session.state.approvals?.length ?? 0) || undefined
                }
                layout={prefs.panels?.inspector}
                initial={{
                  x:
                    window.innerWidth <= 720
                      ? window.innerWidth - Math.min(420, window.innerWidth * 0.58) - 8
                      : window.innerWidth - 440,
                  y: 150,
                }}
                onChange={(value) => panelChange('inspector', value)}
              >
                <section className="inspector" aria-label="Selected task inspector">
                  <div className="inspector-heading">
                    <p className="eyebrow">SELECTED TASK</p>
                    <h2 title={task?.label}>{task?.label ?? 'No tasks yet'}</h2>
                    <p className="muted">
                      {task
                        ? task.provenance === 'native'
                          ? taskOwner(task, nodes)
                          : 'A task you gave Muse'
                        : 'Started by Muse'}{' '}
                      ·{' '}
                      {task?.status === 'inProgress' && session
                        ? nodeActivity(task, session, connected).label
                        : (task?.status ?? 'idle')}
                    </p>
                    {task && descendants(nodes, task.id).length > 0 && (
                      <div>
                        <button onClick={() => toggleGroup(task)}>
                          {prefs.collapsedGroups?.includes(task.id)
                            ? `Show ${descendants(nodes, task.id).length} subtasks on the map`
                            : `Fold ${descendants(nodes, task.id).length} subtasks into this card`}
                        </button>
                      </div>
                    )}
                    {task &&
                      queue.some(
                        (entry) =>
                          entry.target === task.id &&
                          !('pr' in entry) &&
                          ['review', 'failure'].includes(entry.kind),
                      ) && (
                        <div>
                          <button
                            onClick={() =>
                              updatePrefs({
                                acknowledgedTaskFacts: [
                                  ...new Set([
                                    ...(prefs.acknowledgedTaskFacts ?? []),
                                    taskAttentionKey(task),
                                  ]),
                                ],
                              })
                            }
                          >
                            {task.status === 'completed'
                              ? 'Mark completion inspected'
                              : task.status === 'cancelled' &&
                                  queue.some(
                                    (entry) => entry.target === task.id && entry.kind === 'review',
                                  )
                                ? 'Mark stop inspected'
                                : 'Mark failure seen'}
                          </button>
                          <details className="inspection-note">
                            <summary>About inspection</summary>
                            <p className="muted">
                              Marking a task as inspected clears its reminder. Verify and accept the
                              work separately.
                            </p>
                          </details>
                        </div>
                      )}
                    {task?.error && (
                      <section className="revision-badge stale" aria-label="Task failure">
                        <strong>{taskFailure(task.error).title}</strong>
                        <span>{taskFailure(task.error).action}</span>
                        <details>
                          <summary>Details from Muse</summary>
                          <small>
                            {task.error.kind}: {task.error.message}
                          </small>
                        </details>
                      </section>
                    )}
                  </div>
                  <div className="inspector-actions">
                    {task?.provenance === 'native' &&
                      nodes.some((node) => node.id === session.id + ':' + task.turnId) && (
                        <button
                          onClick={() =>
                            select(
                              nodes.find((node) => node.id === session.id + ':' + task.turnId)!,
                            )
                          }
                        >
                          Open owning turn
                        </button>
                      )}
                    <button
                      className="session-settings-trigger"
                      disabled={
                        !available ||
                        busy ||
                        task?.provenance === 'native' ||
                        !status.features?.includes('sessionSettings')
                      }
                      onClick={() => void openSessionSettings(session)}
                    >
                      Session model &amp; effort
                    </button>
                    {status.features?.includes('localRelay') && (
                      <button
                        className="session-settings-trigger"
                        onClick={() => setModal('relay')}
                      >
                        Connect sessions
                      </button>
                    )}
                  </div>
                  {session.specialist && (
                    <Access
                      busy={busy}
                      key={session.id}
                      session={session}
                      archive={() => {
                        setArchiveTarget(session.id);
                        setModal('archive');
                      }}
                      trust={() =>
                        void mutate('relay/workspaceTrust', {
                          sessionId: session.id,
                          workspace: session.workspace,
                          trusted: !session.state.relayWorkspaceTrusted,
                          ...(!session.state.relayWorkspaceTrusted
                            ? { agentConnections: session.specialist.servers }
                            : {}),
                          ...(session.projectContext
                            ? {
                                projectId: session.projectContext.id,
                                projectRevision: session.projectContext.revision,
                                generation: session.generation,
                              }
                            : {}),
                        })
                      }
                    />
                  )}
                  {session.lifecycle !== 'archived' &&
                    status.features?.includes('livingAgents') && (
                      <LivingAgents
                        key={JSON.stringify([session.id, session.generation, task?.id])}
                        session={session}
                        task={task}
                        disabled={!available || busy}
                        mutate={mutate}
                        source={
                          session.branchSource &&
                          status.sessions
                            .filter(
                              (s) =>
                                s.lifecycle !== 'archived' &&
                                s.id === session.branchSource?.sessionId,
                            )
                            .map(sessionName)[0]
                        }
                        go={(id, turnId) => {
                          const row = status.sessions.find(
                            (s) => s.id === id && s.lifecycle !== 'archived',
                          );
                          if (!row) {
                            setError('Open this conversation from Sessions once it is available.');
                            return;
                          }
                          const target =
                            turnId &&
                            tasks(row, prefs).find(
                              (n) => n.provenance === 'derived' && n.turnId === turnId,
                            );
                          if (target) select(target);
                          else chooseSession(row);
                        }}
                      />
                    )}
                  {session.lifecycle !== 'archived' && task?.provenance !== 'native' && (
                    <ComputerWindowCard
                      key={JSON.stringify([
                        session.id,
                        session.generation,
                        session.workspace,
                        session.projectContext?.revision,
                        !!session.projectContextPending,
                      ])}
                      computer={computer}
                      sessionId={session.id}
                      generation={session.generation}
                      ready={available}
                      observeOnly={
                        session.state.permissions?.permissionState?.profileId === ':read-only'
                      }
                      toolsReady={session.state.relayToolsAvailable === true}
                      workspace={session.workspace}
                      project={!!session.projectContext}
                      projectChangePending={!!session.projectContextPending}
                      trustWorkspace={
                        status.features?.includes('relayWorkspaceTrust')
                          ? () =>
                              mutate('relay/workspaceTrust', {
                                sessionId: session.id,
                                workspace: session.workspace,
                                trusted: true,
                                ...(session.projectContext && {
                                  projectId: session.projectContext.id,
                                  projectRevision: session.projectContext.revision,
                                  generation: session.generation,
                                }),
                              })
                          : undefined
                      }
                      canTrust={
                        !session.state.activeTurnId &&
                        !session.projectContextPending &&
                        (session.state.turns?.length ?? 0) > 0
                      }
                    />
                  )}
                  {openStudio && (
                    <button type="button" className="creative-entry" onClick={() => openStudio()}>
                      Open Studio
                    </button>
                  )}
                  {status.features?.includes('creativeWorkspace') && (
                    <button
                      type="button"
                      className="creative-entry"
                      onClick={() => setModal('creative')}
                    >
                      {creativeRun?.sessionId === session.id && creativeRun.job.state === 'running'
                        ? 'Generating ' + creativeRun.job.kind + '…'
                        : 'Creative Workspace'}
                    </button>
                  )}
                  {task?.browserCheck && (
                    <BrowserTaskCard
                      key={`${task.id}:${session.generation}:${browserEvidenceRevision}`}
                      check={task.browserCheck}
                      session={session}
                      status={task.status}
                      ownsBrowser={browserOwner?.id === session.id}
                      canShowScreenshot={status.features?.includes('browserEvidence') === true}
                      previewEnabled={previewEnabled}
                      openBrowserSettings={() => setModal('browser')}
                    />
                  )}
                  {task?.turnId &&
                    !task.item &&
                    task.status === 'completed' &&
                    status.features?.includes('browserVerification') && (
                      <details
                        id="creative-verification"
                        className="layout-controls"
                        key={task.id}
                        onToggle={(event) =>
                          setBrowserPanel(event.currentTarget.open ? task.id : undefined)
                        }
                      >
                        <summary>
                          {task.browserCheck ? 'Repeat browser verification' : 'Verify in browser'}
                        </summary>
                        {browserPanel === task.id && (
                          <BrowserVerification
                            key={session.generation}
                            session={session}
                            canEnable={
                              status.features?.includes('browserComputerUseOptIn') === true
                            }
                            disabled={!available || busy || !!session.state.activeTurnId}
                            previous={task.browserCheck}
                            journeys={status.features?.includes('browserJourneys') === true}
                            owner={
                              browserOwner && {
                                id: browserOwner.id,
                                label: sessionName(browserOwner),
                              }
                            }
                            read={readBrowserSetup}
                            mutate={mutate}
                            launch={verifyInBrowser}
                          />
                        )}
                      </details>
                    )}
                  {task?.turnId &&
                    !task.item &&
                    task.status === 'completed' &&
                    !session.projectContext &&
                    status.features?.includes('linkedBrowserVerification') && (
                      <LinkedPreviewCheck
                        key={`${task.id}:${session.generation}`}
                        session={session}
                        sourceTurnId={task.turnId}
                        previewEnabled={previewEnabled}
                        openBrowserSettings={() => setModal('browser')}
                        disabled={!available || busy || !!session.state.activeTurnId}
                        launch={(url, linked) =>
                          verifyInBrowser(url, linked.expected, undefined, false, undefined, linked)
                        }
                        prepareFix={
                          status.features?.includes('taskWorkspaces') &&
                          status.features?.includes('browserReproduction')
                            ? prepareReproduction
                            : undefined
                        }
                      />
                    )}
                  {session.browserReproductionId &&
                    task?.turnId &&
                    !task.item &&
                    task.status === 'completed' &&
                    status.features?.includes('browserReproduction') && (
                      <SavedBrowserCheck
                        key={session.id}
                        sessionId={session.id}
                        projectChecksEnabled={Boolean(
                          status.features?.includes('projectBrowserChecks'),
                        )}
                        disabled={!available || busy || !!session.state.activeTurnId}
                        previewEnabled={previewEnabled}
                        openBrowserSettings={() => setModal('browser')}
                      />
                    )}
                  <TokenUse
                    inspect={() => {
                      setUsageScope({
                        session: session.id,
                        task: task?.turnId ? session.id + ':' + task.turnId : undefined,
                      });
                      setModal('usageInsights');
                    }}
                    state={session.state}
                    turnId={task?.turnId ?? undefined}
                  />
                  <div className="tabs" role="tablist">
                    {inspectorTabs.map((name) => (
                      <button
                        key={name}
                        id={`tab-${name}`}
                        aria-controls="inspector-panel"
                        role="tab"
                        aria-selected={tab === name}
                        tabIndex={tab === name ? 0 : -1}
                        onKeyDown={(event) => {
                          const names = inspectorTabs;
                          const index = names.indexOf(name);
                          const target =
                            event.key === 'ArrowRight'
                              ? names[(index + 1) % names.length]
                              : event.key === 'ArrowLeft'
                                ? names[(index + names.length - 1) % names.length]
                                : event.key === 'Home'
                                  ? names[0]
                                  : event.key === 'End'
                                    ? names[names.length - 1]
                                    : undefined;
                          if (target) {
                            event.preventDefault();
                            setTab(target);
                            document.getElementById(`tab-${target}`)?.focus();
                          }
                        }}
                        onClick={() => setTab(name)}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  <div
                    className="inspector-body"
                    id="inspector-panel"
                    role="tabpanel"
                    aria-labelledby={`tab-${tab}`}
                  >
                    {tab === 'workspace' && (
                      <Workspace
                        perspective={
                          status.features?.includes('livingDelivery')
                            ? (folder) => {
                                setMapFolder(folder);
                                setModal('ship');
                              }
                            : undefined
                        }
                        key={`${session.id}:${session.projectContext?.revision ?? 0}:${attentionWorkspace?.jump ?? 0}`}
                        missionIntegration={
                          attentionWorkspace?.sessionId === session.id &&
                          attentionWorkspace.missionIntegration
                        }
                        initialFolderId={
                          attentionWorkspace?.sessionId === session.id
                            ? attentionWorkspace.folderId
                            : undefined
                        }
                        checkIds={
                          attentionWorkspace?.sessionId === session.id
                            ? attentionWorkspace.checkIds
                            : undefined
                        }
                        revealPullRequest={
                          attentionWorkspace?.sessionId === session.id &&
                          attentionWorkspace.focus === 'delivery'
                        }
                        parallel={
                          parallelDelivery
                            ? {
                                task:
                                  task && !task.item && task.turnId
                                    ? { sessionId: session.id, turnId: task.turnId }
                                    : undefined,
                                targets: coordinationTasks,
                                overlaps,
                                focus:
                                  attentionWorkspace?.sessionId === session.id
                                    ? attentionWorkspace.focus
                                    : undefined,
                                observation: (folderId) =>
                                  prObservations.find(
                                    (item) =>
                                      item.sessionId === session.id && item.folderId === folderId,
                                  )?.value,
                                append: (target, value) => {
                                  const failure = appendHandoff(target, value);
                                  if (failure) setError(failure);
                                },
                                jump: (target) => jumpWorkspace(target, 'overlap'),
                                refreshOverlap: () => void refreshOverlap(),
                                refreshHandoffs: () => void refreshHandoffLinks(),
                              }
                            : undefined
                        }
                        onPrObservation={(folderId, value) => {
                          setPrObservations((previous) => {
                            const rest = previous.filter(
                              (item) => item.sessionId !== session.id || item.folderId !== folderId,
                            );
                            return value?.head
                              ? [{ sessionId: session.id, folderId, value }, ...rest].slice(0, 32)
                              : rest;
                          });
                        }}
                        session={session}
                        linkedTaskId={task && !task.item ? task.id : undefined}
                        commands={status.commands}
                        busy={busy}
                        mutate={mutate}
                        studio={openStudio}
                        openInEditor={(path, folderId) =>
                          void openInEditor(session, path, folderId)
                        }
                        attach={(value) => {
                          if ((drafts[session.id] ?? '').length + value.length > 16000) {
                            setError(
                              'File content exceeds the task draft limit. Choose a smaller file or provide its path.',
                            );
                            return;
                          }
                          setDrafts((previous) => ({
                            ...previous,
                            [session.id]: (previous[session.id] ?? '') + value,
                          }));
                          setTab('transcript');
                          setNotice('Added to the task draft. Review it before sending.');
                        }}
                      />
                    )}
                    {tab === 'transcript' && (
                      <>
                        {task?.nativeChild && (
                          <section className="decision">
                            <h3>Workflow step</h3>
                            <details>
                              <summary>Step details</summary>
                              <pre>{text(task.nativeChild)}</pre>
                            </details>
                            <p className="muted">This step has no separate transcript.</p>
                          </section>
                        )}
                        <DecisionPanels
                          sharedWindow={
                            computer.status?.name && computer.status.sessionId === session.id
                              ? computer.status.name
                              : undefined
                          }
                          except={
                            inlineDecision?.sessionId === session.id ? inlineDecision.id : undefined
                          }
                          session={session}
                          disabled={!available || busy}
                          mutate={mutate}
                        />
                        <div className="transcript-tools">
                          <span>
                            {transcriptItems.length} shown ·{' '}
                            {history !== null ? total : session.state.totalItems} in session
                          </span>
                          <button disabled={!available || busy} onClick={() => void page()}>
                            {history !== null
                              ? offset
                                ? 'Next page'
                                : 'Back to first page'
                              : 'Browse history'}
                          </button>
                        </div>
                        {history === null && session.state.previewLimited === true && (
                          <p className="muted">
                            Large output is shortened in the live view. Browse history to see more.
                          </p>
                        )}
                        <label className="transcript-background toggle-switch">
                          <input
                            type="checkbox"
                            role="switch"
                            checked={prefs.showRuntimeReminders ?? false}
                            onChange={(event) =>
                              updatePrefs({ showRuntimeReminders: event.target.checked })
                            }
                          />
                          <span>
                            Background activity
                            {items.length !== transcriptItems.length
                              ? ` (${items.length - transcriptItems.length} hidden)`
                              : ''}
                          </span>
                        </label>
                        {transcriptItems.map((item) => (
                          <article
                            key={item.itemId}
                            className="transcript-item"
                            data-kind={item.kind}
                            data-search-match={
                              searchHit?.sessionId === session.id &&
                              searchHit.itemId === item.itemId
                                ? true
                                : undefined
                            }
                            tabIndex={
                              searchHit?.sessionId === session.id &&
                              searchHit.itemId === item.itemId
                                ? -1
                                : undefined
                            }
                            aria-label={
                              searchHit?.sessionId === session.id &&
                              searchHit.itemId === item.itemId
                                ? 'Search match'
                                : undefined
                            }
                          >
                            <header>
                              <strong>
                                {item.tool ?? itemLabels[item.kind] ?? item.kind ?? 'Activity'}
                              </strong>
                              <small>
                                {item.status === 'completed'
                                  ? item.kind === 'userMessage'
                                    ? 'Sent'
                                    : 'Complete'
                                  : (itemStatusLabels[item.status] ?? item.status)}
                              </small>
                            </header>
                            <pre>
                              {(item.status === 'inProgress'
                                ? session.state.provisionalText?.[item.itemId]
                                : undefined) ??
                                (item.kind === 'skillRead'
                                  ? `${item.selector ?? 'Skill'}${item.source ? ` (${String(item.source)})` : ''} · ${item.status === 'completed' ? 'loaded' : item.status === 'inProgress' ? 'loading' : (itemStatusLabels[item.status] ?? item.status)}`
                                  : undefined) ??
                                item.displayText ??
                                item.text ??
                                item.objective ??
                                item.fallbackText ??
                                item.finalSummary ??
                                (item.kind === 'toolCall'
                                  ? (item.statusLine ?? 'Tool execution')
                                  : text(item))}
                            </pre>
                            {(() => {
                              const skill = skillRequest(item, session.state.items ?? [], {
                                reported:
                                  (session.handshake as { experimentalApi?: boolean } | undefined)
                                    ?.experimentalApi === true,
                                settled: Boolean(
                                  session.state.turns?.find((t) => t.turnId === item.turnId)
                                    ?.terminal,
                                ),
                              });
                              return (
                                skill && (
                                  <small
                                    className="transcript-skill"
                                    data-reported={skill.reported}
                                  >
                                    Requested skill /{skill.selector} · {skill.observed}
                                  </small>
                                )
                              );
                            })()}
                            {item.kind === 'userMessage' && (item.attachments?.length ?? 0) > 0 && (
                              <small className="transcript-attachments">
                                {attachedLabel(item.attachments ?? [])}
                              </small>
                            )}
                            <details>
                              <summary>Message details</summary>
                              <small>
                                Revision {item.revision} · {item.itemId} ·{' '}
                                {item.recordedAt ?? 'Time not reported'}
                              </small>
                              {item.kind === 'skillRead' && <pre>{text(item)}</pre>}
                              <pre>
                                {text(
                                  session.state.itemProvenance?.[item.itemId] ??
                                    'No additional message details available',
                                )}
                              </pre>
                            </details>
                            {item.kind === 'workflow' && item.finalSummary && (
                              <section className="revision-badge" aria-label="Workflow result">
                                <strong>Workflow result</strong>
                                <pre>{workflowSummary(item.finalSummary)}</pre>
                                <small>
                                  This is a returned summary, not independently verified evidence.
                                </small>
                              </section>
                            )}
                            {item.args && (
                              <details>
                                <summary>Arguments</summary>
                                <pre>{item.args}</pre>
                              </details>
                            )}
                            {(item.outputRef || item.patchRef) && (
                              <StoredOutput
                                key={`${session.id}:${item.itemId}:${item.revision}`}
                                sessionId={session.id}
                                item={item}
                                disabled={!available || busy || !!task?.childSessionId}
                              />
                            )}
                            {item.visibleOutput && (
                              <details open>
                                <summary>Tool output</summary>
                                <pre>{item.visibleOutput}</pre>
                              </details>
                            )}
                          </article>
                        ))}
                        {items.length === 0 && (
                          <p className="muted">Send a task to begin its transcript.</p>
                        )}
                      </>
                    )}
                    {tab === 'diff' && (
                      <section className="diff-review" aria-label="Saved changes">
                        <div className="diff-toolbar">
                          {session.projectContext && (
                            // One repository per snapshot: Project folders are separate
                            // repositories, so their changes are never combined.
                            <label className="snapshot-folder">
                              Folder
                              <select
                                value={snapshotFolder ?? session.projectContext.folders[0]?.id}
                                onChange={(event) => setSnapshotFolder(event.target.value)}
                              >
                                {session.projectContext.folders.map((folder) => (
                                  <option key={folder.id} value={folder.id}>
                                    {folder.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}
                          <button
                            className="primary"
                            disabled={!available || busy || !task?.turnId}
                            onClick={() => void capture()}
                          >
                            Save snapshot
                          </button>
                          <button
                            aria-label="Refresh saved snapshots"
                            onClick={() => void loadReview()}
                          >
                            Refresh
                          </button>
                        </div>
                        <details className="snapshot-help">
                          <summary>About snapshots</summary>
                          <p>
                            A snapshot saves the current Git commit, changed files and new files for
                            review. Linking it to a task is your choice; it does not prove which
                            task made the changes.
                          </p>
                        </details>
                        <label>
                          Saved snapshot
                          <select
                            value={candidate?.id ?? ''}
                            onChange={(e) => setArtifactId(e.target.value)}
                          >
                            <option value="">Choose a snapshot</option>
                            {review.artifacts.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.folder ? `${a.folder.name} · ` : ''}
                                {short(a.fingerprint.slice(7))} ·{' '}
                                {new Date(a.capturedAtMillis).toLocaleTimeString()}
                              </option>
                            ))}
                          </select>
                        </label>
                        {artifact ? (
                          <>
                            <RevisionBadge artifact={artifact} fresh={fresh} />
                            <DiffView
                              key={artifact.id}
                              patch={artifact.patch}
                              studio={
                                openStudio && ((path) => openStudio(path, artifact.folder?.id))
                              }
                            />
                            {status.features?.includes('decisionAssistance') && (
                              <DecisionReview
                                key={`decision-${artifact.id}-${decisionRevision}`}
                                artifact={artifact}
                                openSettings={() => setModal('decisions')}
                              />
                            )}
                            {artifact.untracked.map((f) => (
                              <details key={f.path} open>
                                <summary>
                                  Untracked: {f.path} · {f.bytes} bytes
                                </summary>
                                <pre>{f.text ?? `Binary file · ${f.sha256}`}</pre>
                              </details>
                            ))}
                          </>
                        ) : (
                          <p className="muted">Save a snapshot to review the current changes.</p>
                        )}
                      </section>
                    )}
                    {tab === 'evidence' && (
                      <>
                        {artifact ? (
                          <>
                            <RevisionBadge artifact={artifact} fresh={fresh} />
                            <p className="muted">
                              {task?.browserCheck
                                ? 'Use this check’s observed result. Verify separately that the preview serves the saved revision.'
                                : 'Each record links your assessment to an item in the transcript.'}
                            </p>
                            {status.features?.includes('browserEvidence') &&
                              task?.browserCheck?.artifactId === artifact.id &&
                              task.turnId && (
                                <BrowserScreenshots
                                  key={`${session.id}:${task.turnId}:${artifact.id}`}
                                  sessionId={session.id}
                                  turnId={task.turnId}
                                  artifactId={artifact.id}
                                  onChange={() =>
                                    setBrowserEvidenceRevision((current) => current + 1)
                                  }
                                />
                              )}
                            {task?.browserCheck && task.browserCheck.artifactId !== artifact.id ? (
                              <p>
                                Select the browser check’s original snapshot before recording its
                                evidence.
                              </p>
                            ) : (
                              <EvidenceForm
                                key={artifact.id}
                                artifact={artifact}
                                items={status.sessions
                                  .filter((s) => s.workspace === session.workspace)
                                  .flatMap((s) =>
                                    (s.state.items ?? [])
                                      .filter(
                                        (item) =>
                                          !task?.browserCheck ||
                                          (s.id === session.id && item.turnId === task.turnId),
                                      )
                                      .map((item) => ({
                                        ...item,
                                        sourceSessionId: s.id,
                                      })),
                                  )}
                                disabled={!available || busy || fresh?.fresh !== true}
                                record={async (params) => {
                                  await mutate('evidence/record', {
                                    ...params,
                                    sessionId: session.id,
                                    artifactId: artifact.id,
                                    fingerprint: artifact.fingerprint,
                                  });
                                  await loadReview();
                                }}
                              />
                            )}
                            {review.nextOffset != null && (
                              <button
                                onClick={async () => {
                                  const value = await request('review/list', {
                                    sessionId: session.id,
                                    artifactId: artifact.id,
                                    offset: review.nextOffset,
                                  });
                                  if (
                                    selectedSession.current === session.id &&
                                    selectedTask.current === task?.id
                                  )
                                    setReview(value);
                                }}
                              >
                                Older evidence records
                              </button>
                            )}
                            {review.evidence
                              .filter((e) => e.artifactId === artifact.id)
                              .map((e) => (
                                <article className="evidence-card" key={e.id}>
                                  <strong>
                                    {e.params.kind}: {e.params.outcome}
                                  </strong>
                                  <span>
                                    {e.provenance === 'userAttested'
                                      ? 'User attestation; revision association unverified'
                                      : e.provenance}{' '}
                                    ·{' '}
                                    {fresh?.fresh === true
                                      ? 'current revision'
                                      : fresh?.fresh === false
                                        ? 'stale revision'
                                        : 'freshness unknown'}
                                  </span>
                                  <p>{e.params.notes}</p>
                                  <code>
                                    {e.params.command} · exit{' '}
                                    {e.params.exitCode ?? 'not applicable'}
                                  </code>
                                  <small>
                                    {e.params.author} · {e.params.environment} · source r
                                    {e.source.revision}
                                  </small>
                                </article>
                              ))}
                          </>
                        ) : (
                          <p className="muted">
                            Capture and inspect a diff before recording revision-bound evidence.
                          </p>
                        )}
                      </>
                    )}
                  </div>
                  {task && (
                    <details
                      className="layout-controls"
                      open={relationshipsOpen}
                      onToggle={(e) => setRelationshipsOpen(e.currentTarget.open)}
                    >
                      <summary>Task label, notes and relationships</summary>
                      {!status.features?.includes('sessionNames') && (
                        <label>
                          Session display label
                          <input
                            value={prefs.sessionLabels?.[session.id] ?? ''}
                            maxLength={100}
                            onChange={(event) =>
                              updatePrefs({
                                sessionLabels: {
                                  ...prefs.sessionLabels,
                                  [session.id]: event.target.value,
                                },
                              })
                            }
                          />
                        </label>
                      )}
                      <label>
                        Task label
                        <input
                          key={task.id + 'label'}
                          value={prefs.labels?.[task.id] ?? task.label}
                          onChange={(e) =>
                            updatePrefs({
                              labels: {
                                ...prefs.labels,
                                [task.id]: e.target.value.slice(0, 200),
                              },
                            })
                          }
                        />
                      </label>
                      <label>
                        Annotation
                        <textarea
                          key={task.id + 'annotation'}
                          value={prefs.annotations?.[task.id] ?? ''}
                          onChange={(e) =>
                            updatePrefs({
                              annotations: {
                                ...prefs.annotations,
                                [task.id]: e.target.value.slice(0, 2000),
                              },
                            })
                          }
                        />
                      </label>
                      <div className="row">
                        <button
                          onClick={() => {
                            const p = position(
                              task,
                              visible.findIndex((n) => n.id === task.id),
                            );
                            updatePrefs({
                              positions: {
                                ...prefs.positions,
                                [task.id]: { x: p.x + 20, y: p.y },
                              },
                            });
                          }}
                        >
                          Pin / move right
                        </button>
                        <button
                          onClick={() => {
                            const p = position(
                              task,
                              visible.findIndex((n) => n.id === task.id),
                            );
                            updatePrefs({
                              positions: {
                                ...prefs.positions,
                                [task.id]: { x: p.x, y: p.y + 20 },
                              },
                            });
                          }}
                        >
                          Move down
                        </button>
                      </div>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const data = new FormData(e.currentTarget);
                          updatePrefs({
                            edges: [
                              ...(prefs.edges ?? []),
                              {
                                id: crypto.randomUUID(),
                                from: task.id,
                                to: String(data.get('target')),
                                kind: String(data.get('kind')),
                                provenance: 'userAsserted',
                                revision: 1,
                              },
                            ],
                          });
                        }}
                      >
                        <label>
                          Relationship
                          <select name="kind">
                            <option>depends on</option>
                            <option>handed off to</option>
                          </select>
                        </label>
                        <label>
                          Target task
                          <select name="target">
                            {relationshipTasks
                              .filter((n) => n.id !== task.id)
                              .map((n) => (
                                <option key={n.id} value={n.id}>
                                  {n.label}
                                </option>
                              ))}
                          </select>
                        </label>
                        <button disabled={relationshipTasks.length < 2}>
                          Record user assertion
                        </button>
                      </form>
                      <ul>
                        {prefs.edges
                          ?.filter((e) => e.from === task.id)
                          .map((e) => (
                            <li key={e.id}>
                              {e.kind} {relationshipTasks.find((n) => n.id === e.to)?.label ?? e.to}{' '}
                              · user asserted r{e.revision}
                              <button
                                onClick={() =>
                                  updatePrefs({
                                    edges: prefs.edges?.filter((v) => v.id !== e.id),
                                  })
                                }
                              >
                                Remove
                              </button>
                            </li>
                          ))}
                      </ul>
                    </details>
                  )}
                  <div className="command-area">
                    <details>
                      <summary>Session history and interruptions</summary>
                      <pre>
                        {text({
                          generation: session.generation,
                          lifecycle: session.lifecycle,
                          handshake: session.handshake,
                          interruptions: session.interruptions,
                        })}
                      </pre>
                      {session.interruptions?.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            updatePrefs({
                              acknowledgedInterruptions: [
                                ...new Set([
                                  ...(prefs.acknowledgedInterruptions ?? []),
                                  ...session.interruptions.map(
                                    (i) => session.id + ':interrupt:' + i.atMillis + ':' + i.kind,
                                  ),
                                ]),
                              ],
                            })
                          }
                        >
                          Mark interruptions seen
                        </button>
                      )}
                    </details>
                    {(() => {
                      const alerts = efficiencyAlerts(session.state, prefs.efficiency);
                      const asking = concurrencyAsk === session.id;
                      if (!alerts.length && !asking) return null;
                      const turnId = session.state.activeTurnId as string | undefined;
                      return (
                        <div
                          className="efficiency-alerts"
                          role="region"
                          aria-label="Token efficiency"
                        >
                          {alerts.map((alert) => (
                            <p key={alert.kind} className="efficiency-alert" role="status">
                              {alert.message}
                              {alert.kind !== 'context' && turnId && alert.turnId === turnId && (
                                <button
                                  disabled={busy}
                                  onClick={() =>
                                    void mutate('cancel', { sessionId: session.id, turnId })
                                  }
                                >
                                  Stop this task
                                </button>
                              )}
                              {alert.kind === 'context' &&
                                status.features?.includes('compaction') && (
                                  <button
                                    disabled={busy || Boolean(turnId)}
                                    title={
                                      turnId
                                        ? 'Available when the current task finishes'
                                        : undefined
                                    }
                                    onClick={() =>
                                      void mutate('compact', { sessionId: session.id })
                                    }
                                  >
                                    Compact conversation
                                  </button>
                                )}
                            </p>
                          ))}
                          {asking && (
                            <p className="efficiency-alert" role="status">
                              {runningTasks(status.sessions, session.id)} tasks are already running.
                              Start this one as well?
                              <button
                                onClick={() => {
                                  concurrencyOk.current = session.id;
                                  setConcurrencyAsk(null);
                                  (
                                    document.getElementById('message') as HTMLTextAreaElement | null
                                  )?.form?.requestSubmit();
                                }}
                              >
                                Start anyway
                              </button>
                              <button onClick={() => setConcurrencyAsk(null)}>Not now</button>
                            </p>
                          )}
                        </div>
                      );
                    })()}
                    <form
                      data-drop-target="composer"
                      data-drop-session={session.id}
                      data-drop-label="Drop to attach"
                      onDragOver={(event) => {
                        if (
                          status.features?.includes('attachments') &&
                          event.dataTransfer.types.includes('Files')
                        )
                          event.preventDefault();
                      }}
                      onDrop={(event) => {
                        if (!status.features?.includes('attachments')) return;
                        const files = [...event.dataTransfer.files];
                        if (!files.length) return;
                        event.preventDefault();
                        setImageDrop({ files, at: Date.now(), sessionId: session.id });
                      }}
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const data = new FormData(e.currentTarget);
                        const message = String(data.get('message'));
                        if (message.trim() === '/insights') {
                          inspectUsage();
                          return;
                        }
                        if (message.trim() === '/usage') {
                          setModal('usage');
                          return;
                        }
                        if (draftConflicts[session.id]) return;
                        // T3: ask before adding to many running tasks (soft, user-set limit).
                        const limit = prefs.efficiency?.concurrentTasks ?? 0;
                        if (
                          !session.state.activeTurnId &&
                          limit > 0 &&
                          runningTasks(status.sessions, session.id) >= limit &&
                          concurrencyOk.current !== session.id
                        ) {
                          setConcurrencyAsk(session.id);
                          return;
                        }
                        setConcurrencyAsk(null);
                        concurrencyOk.current = null;
                        const projectRevision = session.state.activeTurnId
                          ? undefined
                          : projectChoice[session.id];
                        const attachments = session.state.activeTurnId
                          ? []
                          : (images[session.id]?.ready ?? []);
                        const result = await mutate(session.state.activeTurnId ? 'steer' : 'turn', {
                          sessionId: session.id,
                          text: message,
                          ...(session.state.activeTurnId
                            ? { turnId: session.state.activeTurnId }
                            : {}),
                          ...(projectRevision !== undefined ? { projectRevision } : {}),
                          ...(attachments.length ? { attachments } : {}),
                        });
                        if (result && ['applied', 'accepted'].includes(result.status)) {
                          setDrafts((previous) => ({ ...previous, [session.id]: '' }));
                          if (projectRevision !== undefined)
                            setProjectChoice((previous) => ({
                              ...previous,
                              [session.id]: undefined,
                            }));
                          if (attachments.length)
                            setImageEpoch((previous) => ({
                              ...previous,
                              [session.id]: (previous[session.id] ?? 0) + 1,
                            }));
                        }
                      }}
                    >
                      {status.features?.includes('skills') && (
                        <SkillPicker
                          key={`skills:${session.id}`}
                          sessionId={session.id}
                          catalogKey={`${session.generation}:${String(session.state.skillsRevision ?? 0)}`}
                          text={drafts[session.id] ?? ''}
                          select={(text) =>
                            setDrafts((previous) => ({ ...previous, [session.id]: text }))
                          }
                          inspect={inspectUsage}
                          openUsage={() => setModal('usage')}
                        />
                      )}
                      {session.projectContext &&
                        status.features?.includes('projectContextUpdates') && (
                          <ProjectUpdate
                            key={`project-update:${session.id}`}
                            session={session}
                            busy={busy}
                            chosen={projectChoice[session.id]}
                            choose={(revision) =>
                              setProjectChoice((previous) => ({
                                ...previous,
                                [session.id]: revision,
                              }))
                            }
                          />
                        )}
                      <label htmlFor="message">
                        {session.state.activeTurnId
                          ? 'Steer current turn'
                          : 'New task for this session'}
                      </label>
                      <textarea
                        ref={observeComposer}
                        id="message"
                        name="message"
                        value={drafts[session.id] ?? ''}
                        onChange={(event) =>
                          setDrafts((previous) => ({
                            ...previous,
                            [session.id]: event.target.value,
                          }))
                        }
                        required
                        maxLength={16000}
                        placeholder="Describe the next step…"
                        disabled={!available || busy || task?.provenance === 'native'}
                        onPaste={(event) => {
                          if (!status.features?.includes('attachments')) return;
                          const files = [...event.clipboardData.files];
                          if (!files.length) return;
                          event.preventDefault();
                          setImageDrop({ files, at: Date.now(), sessionId: session.id });
                        }}
                      />
                      {status.features?.includes('attachments') && (
                        <ComposerImages
                          key={`images:${session.id}:${imageEpoch[session.id] ?? 0}`}
                          sessionId={session.id}
                          disabled={!available || busy}
                          steering={Boolean(session.state.activeTurnId)}
                          addRequest={imageDrop?.sessionId === session.id ? imageDrop : undefined}
                          onAdded={(at) =>
                            setImageDrop((previous) =>
                              previous?.at === at && previous.sessionId === session.id
                                ? undefined
                                : previous,
                            )
                          }
                          videos={
                            !session.state.modelRoute?.providerId ||
                            session.state.modelRoute.providerId === 'meta'
                          }
                          onChange={(ready, preparing) =>
                            setImages((previous) => ({
                              ...previous,
                              [session.id]: { ready, preparing },
                            }))
                          }
                        />
                      )}
                      {draftConflicts[session.id] && (
                        <DraftConflict
                          key={`draft-conflict:${session.id}`}
                          focusRequested={draftToReview === session.id}
                          onFocused={() => setDraftToReview(undefined)}
                          local={drafts[session.id] ?? ''}
                          saved={draftConflicts[session.id].text}
                          resolve={(choice) => resolveConflict(session.id, choice)}
                        />
                      )}
                      <div className="row">
                        <span className="muted session-target">
                          Target session: {sessionName(session)} · {short(session.id)}
                          {session.state.activeTurnId
                            ? ' · turn ' + short(session.state.activeTurnId)
                            : ''}
                          {task?.childSessionId ? ' · child is read-only' : ''}
                        </span>
                        <button
                          className="primary"
                          disabled={
                            !available ||
                            busy ||
                            task?.provenance === 'native' ||
                            Boolean(draftConflicts[session.id]) ||
                            Boolean(images[session.id]?.preparing)
                          }
                        >
                          {session.state.activeTurnId ? 'Send steering' : 'Start turn'}
                        </button>
                        {session.state.activeTurnId && (
                          <button
                            type="button"
                            disabled={!available || busy || task?.provenance === 'native'}
                            onClick={() =>
                              void mutate('cancel', {
                                sessionId: session.id,
                                turnId: session.state.activeTurnId,
                              })
                            }
                          >
                            Cancel turn
                          </button>
                        )}
                      </div>
                    </form>
                    <details>
                      <summary>Command acknowledgements</summary>
                      {status.commands
                        .filter((c) => c.sessionId === session.id)
                        .slice(0, 10)
                        .map((c) => (
                          <div key={c.id}>
                            <strong>
                              {c.operation}: {c.status}
                            </strong>
                            <small>Request {c.id}</small>
                            {c.error && <pre>{text(c.error)}</pre>}
                          </div>
                        ))}
                      {lastCommand.current && (
                        <button
                          disabled={busy}
                          onClick={async () => {
                            const last = lastCommand.current!;
                            setBusy(true);
                            try {
                              const r = await request(last.operation, last.params, last.id);
                              setNotice(
                                `${last.operation}: ${r.status ?? 'saved'} · same request ID`,
                              );
                              await refresh();
                            } catch (e) {
                              setError(String(e));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          Query / retry last request with same ID
                        </button>
                      )}
                    </details>
                  </div>
                </section>
              </FloatingPanel>
            </div>
          </>
        )}
      </main>
      {session && prefs.panels?.connections && status.features?.includes('relayMap') && (
        <FloatingPanel
          title="Session links"
          layout={prefs.panels.connections}
          initial={{ x: 320, y: 160 }}
          onChange={(value) => panelChange('connections', value)}
        >
          <SessionConnections
            connected={connected}
            session={session}
            sessions={status.sessions}
            connections={status.relayConnections ?? []}
            unread={status.relayUnread ?? []}
            name={sessionName}
            onOpen={(peer) => {
              setRelayTarget(peer ? { source: session.id, peer } : undefined);
              setModal('relay');
            }}
          />
        </FloatingPanel>
      )}
      <dialog
        ref={modalRef}
        onCancel={(event) => {
          event.preventDefault();
          dismissDialog();
        }}
        aria-labelledby="dialog-heading"
        className={
          modal === 'usageInsights'
            ? 'u-dialog'
            : modal === 'creative'
              ? 'creative-dialog'
              : modal === 'overview'
                ? 'overview-dialog'
                : modal === 'operations'
                  ? 'operations-dialog'
                  : modal === 'ship'
                    ? 'ship-dialog'
                    : modal === 'architecture'
                      ? 'architecture-dialog'
                      : isSettingsSection(modal)
                        ? 'settings-dialog'
                        : modal === 'update'
                          ? 'update-dialog'
                          : modal === 'mission'
                            ? 'mission-dialog'
                            : modal === 'start' && startKind === 'session'
                              ? 'start-session-dialog'
                              : modal === 'storageCleanup'
                                ? 'storage-dialog'
                                : undefined
        }
      >
        <div className="dialog-heading">
          <h2 id="dialog-heading">
            {modal === 'usageInsights'
              ? 'Usage insights'
              : modal === 'creative'
                ? 'Creative Workspace'
                : modal === 'overview'
                  ? 'Workspace overview'
                  : modal === 'operations'
                    ? 'Operations'
                    : modal === 'ship'
                      ? 'Delivery'
                      : modal === 'architecture'
                        ? 'Architecture'
                        : isSettingsSection(modal)
                          ? 'Settings'
                          : modal === 'mission'
                            ? 'Project Mission'
                            : modal === 'update'
                              ? 'Update Lascoria'
                              : modal === 'archive'
                                ? 'Archive session'
                                : modal === 'rename'
                                  ? 'Rename session'
                                  : modal === 'inbox'
                                    ? 'New local messages'
                                    : modal === 'help'
                                      ? 'Lascoria help'
                                      : modal === 'search'
                                        ? 'Search history'
                                        : modal === 'relay'
                                          ? 'Local session messages'
                                          : modal === 'account'
                                            ? 'Your Muse connection'
                                            : modal === 'start'
                                              ? 'Start a Muse session'
                                              : modal === 'stop'
                                                ? 'Log out of Lascoria'
                                                : modal === 'diagnostics'
                                                  ? 'Performance diagnostics'
                                                  : modal === 'permissions'
                                                    ? 'Session permissions'
                                                    : modal === 'settings'
                                                      ? 'Session model and effort'
                                                      : modal === 'storageCleanup'
                                                        ? 'Clean up storage'
                                                        : modal === 'insights'
                                                          ? 'Workspace insights'
                                                          : 'Command palette'}
          </h2>
          <button onClick={dismissDialog} disabled={storageCleaning} aria-label="Close dialog">
            ×
          </button>
        </div>
        {modal === 'usageInsights' &&
          (status.features?.includes('usageHistory') ? (
            <UsageInsights
              sessions={status.sessions}
              name={sessionName}
              initial={usageScope}
              nodes={status.sessions.flatMap((row) => tasks(row, { labels }))}
              allowance={() => setModal('usage')}
              open={(row, turn) => {
                dismissDialog();
                const node = tasks(row, prefs).find((t) => !t.item && t.turnId === turn);
                if (node) showTask(node);
                else chooseSession(row);
                openInspector();
              }}
            />
          ) : (
            serviceUpgrade
          ))}
        {modal === 'mission' && missionProject && (
          <ProjectMission
            investigation={seed}
            consume={() => setSeed(undefined)}
            key={missionProject}
            projectId={missionProject}
            returnTask={
              missionReturn?.projectId === missionProject ? missionReturn.taskId : undefined
            }
            rememberAlternative={(taskId) =>
              setMissionReturn(taskId ? { projectId: missionProject, taskId } : undefined)
            }
            sessions={status.sessions}
            canStart={runtimeReady && !(account?.managed && !account.authenticated)}
            alternativesEnabled={Boolean(status.features?.includes('missionAlternatives'))}
            browserChecksEnabled={Boolean(status.features?.includes('projectBrowserChecks'))}
            browserPreviewEnabled={previewEnabled}
            openBrowserSettings={() => setModal('browser')}
            refreshStatus={refresh}
            openSession={(sessionId, turnId, destination) => {
              setModal(null);
              const row = status.sessions.find((r) => r.id === sessionId);
              if (!row) return;
              if (destination === 'workspace') {
                jumpWorkspace(
                  { sessionId, turnId },
                  row.missionAlternative ? undefined : 'delivery',
                  !row.missionAlternative,
                );
                return;
              }
              const node = tasks(row, prefs).find((n) => !n.item && n.turnId === turnId);
              if (node) showTask(node);
              else {
                chooseSession(row);
                setTab('transcript');
              }
              openInspector();
              if (destination) {
                setCollapsedForDecision(undefined);
                setDecisionFocus({
                  id: `decision-${destination.kind}-${destination.id}`,
                  sessionId,
                });
                void refresh().catch((e) => setError(String(e)));
              }
            }}
            sendFinding={(sessionId, turnId, note, source) => {
              const heading =
                source === 'browser' ? 'Browser check result' : 'Independent review finding';
              const failure = appendHandoff({ sessionId, turnId }, `\n\n${heading}\n${note}`);
              if (!failure) setModal(null);
              return failure;
            }}
          />
        )}
        {modal === 'update' && (
          <div className="update-dialog-content">
            <UpdateSettings
              prefs={prefs}
              update={updatePrefs}
              workRunning={workRunning}
              pauseWork={async () => {
                await pauseAndStopService();
              }}
              onStatus={setAppUpdate}
              checkRequest={updateCheckRequest}
              compact
            />
            <div className="update-dialog-footer">
              <button onClick={() => setModal(null)}>Done for now</button>
              <button className="quiet-button" onClick={() => setModal('updates')}>
                Update preferences
              </button>
            </div>
          </div>
        )}
        {modal === 'archive' && (
          <ArchiveSession
            session={archiveSession}
            name={archiveSession ? sessionName(archiveSession) : 'this session'}
            busy={busy}
            runningTest={status.commands.some(
              (command) =>
                command.sessionId === archiveTarget &&
                command.operation === 'workspace/run' &&
                command.status === 'running',
            )}
            close={() => setModal(null)}
            archive={async () => {
              if (!archiveSession || !status.features?.includes('taskWorkspaces')) return;
              const result = await mutate('session/archive', { sessionId: archiveSession.id });
              if (result?.status === 'applied') setModal(null);
              else
                throw new Error(
                  'Archiving was not confirmed. Check this session’s status before trying again.',
                );
            }}
          />
        )}
        {modal === 'rename' && session && (
          <RenameSession
            key={session.id}
            session={session}
            initialName={session.displayName ?? prefs.sessionLabels?.[session.id] ?? ''}
            refresh={refresh}
            close={() => setModal(null)}
          />
        )}
        {modal === 'help' && (
          <Help
            navigate={setModal}
            available={{
              account: Boolean(status.features?.includes('accounts')),
              start: connected,
              usage: Boolean(
                status.features?.includes('usage') &&
                (session || status.features?.includes('usageLatest')),
              ),
              relay: Boolean(session && status.features?.includes('localRelay')),
              notifications: true,
            }}
          />
        )}
        {modal === 'search' && (
          <HistorySearch
            sessions={status.sessions}
            name={sessionName}
            open={(result) => {
              const target = status.sessions.find((row) => row.id === result.sessionId);
              if (!target?.state.items?.some((item) => item.itemId === result.itemId))
                return 'This message is not available in the current retained view. Retry after the session refreshes.';
              const node = tasks(target, prefs).find(
                (node) => node.id === `${target.id}:${result.turnId}`,
              );
              if (!node)
                return 'This message’s task is not available in the current view. Try another result or export the session transcript.';
              if (target.lifecycle === 'archived') setShowArchived(true);
              updatePrefs({ sessionId: result.sessionId, selection: node?.id });
              setHistory(null);
              setOffset(0);
              setSearchHit(result);
              setTab('transcript');
              openInspector();
              setModal(null);
              return undefined;
            }}
          />
        )}
        {modal === 'inbox' && (
          <section className="message-discovery-list" aria-label="Conversations with new messages">
            <p>
              Choose a conversation to review. Opening it does not mark messages viewed or send them
              to Muse.
            </p>
            {newMessages.length === 0 && <p className="muted">All caught up.</p>}
            {newMessages.map((entry) => {
              const recipient = status.sessions.find((row) => row.id === entry.sessionId)!;
              const sender = status.sessions.find((row) => row.id === entry.peerId);
              return (
                <button
                  key={`${entry.sessionId}:${entry.peerId}`}
                  onClick={() => {
                    updatePrefs({ sessionId: entry.sessionId, selection: undefined });
                    setRelayTarget({ source: entry.sessionId, peer: entry.peerId });
                    setModal('relay');
                  }}
                >
                  <strong>
                    {sessionName(recipient)} <small>· {short(recipient.id)}</small>
                  </strong>
                  <span>
                    From {sender ? sessionName(sender) : `Session ${short(entry.peerId)}`} ·{' '}
                    {short(entry.peerId)}
                  </span>
                  <span>
                    {entry.count} new {entry.count === 1 ? 'message' : 'messages'}
                    {recipient.lifecycle === 'archived' ? ' · Archived session' : ''}
                  </span>
                </button>
              );
            })}
          </section>
        )}
        {modal === 'relay' && session && (
          <SessionRelay
            key={session.id}
            session={session}
            sessions={status.sessions}
            labels={Object.fromEntries(status.sessions.map((row) => [row.id, sessionName(row)]))}
            draftStore={relayDrafts}
            draftsEnabled={Boolean(status.features?.includes('relayDrafts'))}
            viewsEnabled={Boolean(status.features?.includes('relayViews'))}
            trustEnabled={Boolean(status.features?.includes('relayWorkspaceTrust'))}
            initialPeer={relayTarget?.source === session.id ? relayTarget.peer : undefined}
          />
        )}
        {isSettingsSection(modal) && (
          <SettingsShell
            section={modal}
            open={setModal}
            available={(id) =>
              id === 'ecosystem'
                ? Boolean(status.features?.includes('agentEcosystem'))
                : id === 'computer'
                  ? computerFeature
                  : id === 'browser'
                    ? previewFeature
                    : id === 'decisions'
                      ? Boolean(status.features?.includes('decisionAssistance'))
                      : id === 'data'
                        ? Boolean(status.features?.includes('dataLifecycle'))
                        : id === 'support'
                          ? Boolean(status.features?.includes('supportReport'))
                          : true
            }
          >
            <h3 className="settings-heading">
              {modal === 'notifications'
                ? 'Desktop notifications'
                : SETTINGS_SECTIONS.find(([id]) => id === modal)?.[1]}
            </h3>
            {modal === 'ecosystem' && status.features?.includes('agentEcosystem') && (
              <AgentEcosystem
                sessions={status.sessions}
                launch={(intent) => {
                  beginAgent(intent);
                  setStartKind(intent.project ? 'project' : 'session');
                  setModal('start');
                }}
              />
            )}
            {modal === 'general' && <GeneralSettings prefs={prefs} update={updatePrefs} />}
            {modal === 'browser' && (
              <BrowserSettings
                enabled={previewEnabled}
                onChange={async (enabled) => {
                  await invoke('browser_preview_set_enabled', { enabled });
                  setPreviewEnabled(enabled);
                }}
              />
            )}
            {modal === 'computer' && computerFeature && <ComputerUseSettings computer={computer} />}
            {modal === 'editor' && <EditorSettings prefs={prefs} update={updatePrefs} />}
            {modal === 'decisions' && (
              <DecisionSettings
                key={session?.id ?? 'no-session'}
                sessionId={session?.id}
                changed={() => setDecisionRevision((revision) => revision + 1)}
              />
            )}
            {modal === 'efficiency' && <EfficiencySettings prefs={prefs} update={updatePrefs} />}
            {modal === 'updates' && (
              <UpdateSettings
                prefs={prefs}
                update={updatePrefs}
                workRunning={workRunning}
                pauseWork={async () => {
                  await pauseAndStopService();
                }}
                onStatus={setAppUpdate}
              />
            )}
            {modal === 'notifications' && (
              <NotificationSettings
                settings={prefs.notifications}
                sessions={status.sessions}
                name={sessionName}
                update={(notifications) => updatePrefs({ notifications })}
                test={() => invoke('notify_test')}
                lastError={notificationError}
              />
            )}
            {modal === 'usage' &&
              (!status.features?.includes('usage') ? (
                serviceUpgrade
              ) : (
                <Usage
                  key={`${session?.id}:${account?.mode}:${account?.subscription.state}`}
                  sessionId={session?.state.current ? session.id : undefined}
                  latestEnabled={Boolean(status.features?.includes('usageLatest'))}
                  mode={account?.managed ? account.mode : undefined}
                  signedIn={account?.managed ? account.authenticated : undefined}
                  indicator={Boolean(prefs.usageIndicator)}
                  setIndicator={
                    status.features?.includes('usageLatest')
                      ? (on) => updatePrefs({ usageIndicator: on })
                      : undefined
                  }
                />
              ))}
            {modal === 'data' && (
              <DataLifecycle
                refreshStatus={refresh}
                quit={() => setModal('stop')}
                openCleanup={
                  status.features?.includes('storageCleanup')
                    ? () => setModal('storageCleanup')
                    : undefined
                }
              />
            )}
            {modal === 'support' && <SupportReport />}
          </SettingsShell>
        )}
        {modal === 'account' &&
          (status.features?.includes('accounts') ? (
            <Account account={account} refresh={refreshAccount} onRuntimeReady={setRuntimeReady} />
          ) : (
            serviceUpgrade
          ))}
        {modal === 'permissions' && (
          <Permissions
            key={permissionsTarget}
            session={status.sessions.find((row) => row.id === permissionsTarget)}
            busy={busy}
            apply={mutate}
            defaultProfile={prefs.defaultPermissionProfile ?? ':ask-me'}
            saveDefault={async (defaultPermissionProfile, confirmed) => {
              unrestrictedDefaultConfirmed.current =
                defaultPermissionProfile === ':unrestricted' && confirmed;
              updatePrefs({ defaultPermissionProfile });
              await flushPrefs();
            }}
            probe={async (expectedKey) => {
              const result = await mutate('permissionPreflight', {
                sessionId: permissionsTarget,
                expectedKey,
                confirmed: true,
              });
              if (
                !result ||
                !['applied', 'accepted'].includes(result.status) ||
                !result.result?.turnId
              )
                throw new Error(
                  result?.error?.message ??
                    'The capability check was not confirmed. Inspect its command receipt before trying again.',
                );
              const id = `${permissionsTarget}:${result.result.turnId}`;
              updatePrefs({ sessionId: permissionsTarget, selection: id, search: '', view: 'map' });
              setRevealTarget(id);
              setTab('transcript');
              openInspector();
              setModal(null);
            }}
          />
        )}
        {modal === 'settings' &&
          (() => {
            const target = status.sessions.find((s) => s.id === settingsTarget);
            const ready = target?.state.current && target.lifecycle === 'connected' && !busy;
            const model = target?.state.modelRoute?.modelId;
            const effort = target?.state.reasoningEffort;
            const apply = async (operation: string, params: Json) => {
              const result = await mutate(operation, { sessionId: settingsTarget, ...params });
              setSettingsMessage(
                !result
                  ? 'The outcome is unknown. Check Command acknowledgements below the composer before trying again.'
                  : result.status === 'rejected'
                    ? (result.error?.message ?? 'Muse refused this setting.')
                    : result.status === 'outcomeUnknown'
                      ? 'The outcome is unknown. Check Command acknowledgements below the composer before trying again.'
                      : operation === 'setModel'
                        ? 'Model change admitted. It takes effect at the next model-call boundary.'
                        : 'Effort default saved for subsequent turns. The running turn keeps its resolved effort.',
              );
            };
            return (
              <>
                <p className="settings-summary">
                  {target ? sessionName(target) : 'Session'} · {short(settingsTarget)}{' '}
                  <span>·</span> {model ?? 'Provider model'} <span>·</span>{' '}
                  {effort ? `${effort} effort` : 'Model default effort'}
                </p>
                {settingsMessage && <p role="status">{settingsMessage}</p>}
                {!settingsCatalog ? (
                  !settingsMessage && <p>Loading available models...</p>
                ) : (
                  <SessionSettings
                    key={settingsTarget}
                    catalog={settingsCatalog}
                    model={model}
                    effort={effort}
                    ready={!!ready}
                    apply={apply}
                  />
                )}
              </>
            );
          })()}
        {modal === 'diagnostics' && (
          <>
            <p className="muted">
              Navigation timings stop when the interface updates, before it appears on screen.
              Request times include queueing. Memory figures exclude Muse itself. Count each process
              only once across sessions.
            </p>
            <label>
              Diagnostic report
              <textarea readOnly rows={18} value={diagnosticReport} />
            </label>
          </>
        )}
        {modal === 'start' && account?.managed && !account.authenticated && (
          <p role="alert">Sign in from Muse account before starting a session.</p>
        )}
        {modal === 'start' &&
          !reproductionStart &&
          !isolatedStart &&
          status.features?.includes('projects') && (
            <div className="segmented" role="group" aria-label="Start type">
              <button
                aria-pressed={startKind === 'session'}
                onClick={() => {
                  beginAgent(undefined);
                  setStartKind('session');
                }}
              >
                Session
              </button>
              <button
                aria-pressed={startKind === 'project'}
                onClick={() => {
                  beginAgent(undefined);
                  setStartKind('project');
                }}
              >
                Project
              </button>
            </div>
          )}
        {modal === 'start' && startKind === 'project' && status.features?.includes('projects') && (
          <ProjectStart
            sessions={status.sessions}
            launch={agentLaunch}
            ecosystem={status.features?.includes('agentEcosystem')}
            openMission={
              status.features?.includes('projectMission')
                ? (projectId) => {
                    setMissionProject(projectId);
                    setModal('mission');
                  }
                : undefined
            }
            disabled={!runtimeReady || !!(account?.managed && !account.authenticated)}
            worktrees={Boolean(status.features?.includes('projectWorktrees'))}
            permissionControls={Boolean(status.features?.includes('sessionPermissions'))}
            defaultPermissionProfile={prefs.defaultPermissionProfile ?? ':ask-me'}
            maps={prefs.projectMaps}
            onMap={(projectId, layout) => {
              // Keep the most recent dozen Projects' arrangements; older ones fall back to
              // the default circle.
              const others = Object.entries(latestPrefs.current.projectMaps ?? {}).filter(
                ([id]) => id !== projectId,
              );
              updatePrefs({
                projectMaps: Object.fromEntries([...others.slice(-11), [projectId, layout]]),
              });
            }}
            economical={
              prefs.efficiency?.preset === 'economical' &&
              Boolean(status.features?.includes('effortPresets'))
            }
            started={(sessionId) => {
              updatePrefs({ sessionId, selection: undefined });
              setModal(null);
              void refresh();
            }}
          />
        )}
        {modal === 'start' &&
          (startKind === 'session' || !status.features?.includes('projects')) && (
            <form
              className="start-session-form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (folderPicking || needsStartConfirmation) return;
                const form = new FormData(e.currentTarget);
                const modelId = specialist ? agentModel : String(form.get('model') ?? '');
                const result = await mutate('start', {
                  workspace:
                    isolatedStart?.workspace ??
                    reproductionStart?.workspace ??
                    String(form.get('workspace')),
                  ...(status.features?.includes('sessionNames')
                    ? { name: String(form.get('sessionName') ?? '') }
                    : {}),
                  isolated:
                    Boolean(reproductionStart || isolatedStart) || form.get('isolated') === 'on',
                  ...(reproductionStart ? { browserReproductionId: reproductionStart.id } : {}),
                  ...(status.features?.includes('sessionPermissions')
                    ? {
                        permissionProfile: startProfile,
                        ...(startProfile === ':unrestricted'
                          ? { permissionProfileConfirmed: startProfileConfirmed }
                          : {}),
                      }
                    : {}),
                  ...(specialist ? { specialist } : {}),
                  ...(modelId ? { modelId } : {}),
                  ...(prefs.efficiency?.preset === 'economical' &&
                  status.features?.includes('effortPresets')
                    ? { effortPreset: 'economical' }
                    : {}),
                });
                if (result && result.status === 'applied') {
                  updatePrefs({ sessionId: result.sessionId, selection: undefined });
                  setModal(null);
                  const message = String(form.get('initial'));
                  if (message) await mutate('turn', { sessionId: result.sessionId, text: message });
                }
              }}
            >
              <div className="start-session-fields">
                {status.features?.includes('sessionNames') && (
                  <label>
                    Session name (optional)
                    <input name="sessionName" maxLength={100} placeholder="Use the folder name" />
                  </label>
                )}
                <FolderPath
                  label="Existing repository path"
                  browseLabel="Browse for repository"
                  name="workspace"
                  value={isolatedStart?.workspace ?? reproductionStart?.workspace ?? startFolder}
                  onChange={setStartFolder}
                  disabled={busy || Boolean(reproductionStart || isolatedStart)}
                  onPicking={setFolderPicking}
                />
                <label className="row">
                  <input
                    type="checkbox"
                    name="isolated"
                    defaultChecked={status.features?.includes('taskWorkspaces')}
                    disabled={
                      Boolean(reproductionStart || isolatedStart) ||
                      !status.features?.includes('taskWorkspaces')
                    }
                  />{' '}
                  Create an isolated task worktree from committed HEAD
                </label>
                <p className="muted">
                  {status.features?.includes('taskWorkspaces')
                    ? 'The isolated task starts from committed files. Existing uncommitted changes stay in the original checkout.'
                    : 'Isolated tasks are unavailable. This session will use your current working folder.'}
                </p>
                {status.features?.includes('agentEcosystem') &&
                  status.features?.includes('sessionPermissions') && (
                    <AgentPicker
                      sessions={status.sessions}
                      launch={agentLaunch}
                      task={initial}
                      draft={(v) => setInitial((s) => [s, v].filter(Boolean).join('\n\n'))}
                      disabled={busy}
                      select={(c, p) => {
                        pickAgent(c);
                        pickModel(p?.model ?? '');
                        setStartProfile(
                          p?.permission ?? prefs.defaultPermissionProfile ?? ':ask-me',
                        );
                        setStartProfileConfirmed(false);
                      }}
                    />
                  )}
                {!specialist && (
                  <>
                    <label htmlFor="session-model">Model</label>
                    <select
                      id="session-model"
                      name="model"
                      defaultValue=""
                      disabled={!status.features?.includes('modelSelection')}
                    >
                      <InitialModelOptions />
                    </select>
                  </>
                )}
                {!status.features?.includes('modelSelection') && (
                  <p className="muted">
                    Model selection is unavailable. This session will use the default model.
                  </p>
                )}
                {status.features?.includes('sessionPermissions') &&
                  (!specialist || startProfile === ':unrestricted') && (
                    <PermissionProfileField
                      fixed={!!specialist}
                      value={startProfile}
                      onChange={(profile) => {
                        setStartProfile(profile);
                        setStartProfileConfirmed(false);
                      }}
                      disabled={busy}
                      confirmation={{
                        checked: startProfileConfirmed,
                        onChange: setStartProfileConfirmed,
                        label: 'Confirm Unrestricted for this session',
                      }}
                    />
                  )}
                <label>
                  Initial task
                  <textarea
                    name="initial"
                    required
                    maxLength={16000}
                    value={initial}
                    onChange={(e) => setInitial(e.target.value)}
                    placeholder="What should Muse work on?"
                  />
                </label>
                <p className="muted">
                  This choice applies to the new session only. Choose a model included in your plan
                  or leave it to Muse.
                </p>
              </div>
              <div className="start-session-actions">
                <button
                  className="primary"
                  disabled={
                    busy ||
                    folderPicking ||
                    needsStartConfirmation ||
                    !runtimeReady ||
                    (account?.managed && !account.authenticated)
                  }
                >
                  {isolatedStart ? 'Start session and send' : 'Start session'}
                </button>
              </div>
            </form>
          )}
        {modal === 'stop' && (
          <ExitDialog
            sessions={status.sessions}
            account={account ?? undefined}
            name={sessionName}
            closeBehavior={prefs.closeBehavior}
            busy={busy}
            onExit={(choice, remember) => void exitLascoria(choice, remember)}
            onCancel={() => setModal(null)}
          />
        )}
        {modal === 'insights' &&
          (canInspect ? (
            <Insights
              data={suggestions}
              label={(target) => {
                const row = status.sessions.find((s) => s.id === target.sessionId);
                if (!row) return 'Session unavailable';
                const folder = row.projectContext?.folders.find((f) => f.id === target.folderId);
                const name = sessionName(row);
                const duplicate = status.sessions.some(
                  (s) => s.id !== row.id && s.lifecycle !== 'archived' && sessionName(s) === name,
                );
                const suffix = duplicate ? short(row.id).toUpperCase() + ' · ' : '';
                const sameName = folder?.name.toLowerCase() === name.toLowerCase();
                const destination = folder && !sameName ? name + ' / ' + folder.name : name;
                return suffix + destination;
              }}
              jump={(target, item) => {
                if (item.kind === 'revision' && target.sessionId === session?.id) {
                  setMapFolder(target.folderId);
                  setEditorError('');
                  setModal('architecture');
                  return;
                }
                dismissDialog();
                jumpWorkspace(target, item.runs ? undefined : item.focus, undefined, item.runs);
              }}
            />
          ) : (
            <p role="status">Reconnect to see workspace insights.</p>
          ))}
        {modal === 'creative' && session && (
          <CreativeWorkspace
            onFolder={setCreativeFolder}
            key={JSON.stringify([session.id, session.projectContext?.revision])}
            subscription={account?.mode === 'subscription' && account.authenticated}
            session={session}
            initialFolder={
              creativeRun?.sessionId === session.id &&
              creativeRun.projectRevision === session.projectContext?.revision
                ? creativeRun.folderId
                : undefined
            }
            onRun={(job, folderId) =>
              setCreativeRun((old) =>
                (old?.job.state === 'running' &&
                  old.job.id !== job.id &&
                  job.state !== 'running') ||
                (old?.job.id === job.id && old?.job.state === job.state)
                  ? old
                  : {
                      job,
                      sessionId: session.id,
                      folderId,
                      projectRevision: session.projectContext?.revision,
                      turnId: old?.job.id === job.id ? old?.turnId : task?.turnId,
                    },
              )
            }
            append={appendToComposer}
            source={(folder) => {
              setMapFolder(folder);
              setModal('architecture');
            }}
            delivery={(folderId) => {
              dismissDialog();
              jumpWorkspace(
                { sessionId: session.id, turnId: task?.turnId ?? undefined, folderId },
                'delivery',
              );
            }}
            verify={
              task?.turnId &&
              !task.item &&
              task.status === 'completed' &&
              status.features?.includes('browserVerification')
                ? () => {
                    dismissDialog();
                    openInspector();
                    requestAnimationFrame(() => {
                      const section = document.getElementById(
                        'creative-verification',
                      ) as HTMLDetailsElement | null;
                      if (section) {
                        section.open = true;
                        section.querySelector('summary')?.focus();
                        section.scrollIntoView({ block: 'center' });
                      }
                    });
                  }
                : undefined
            }
          />
        )}
        {modal === 'operations' && session && (
          <Operations
            key={session.id + ':' + session.projectContext?.revision}
            session={session}
            m={monitor}
            commands={status.commands}
            tasks={Object.fromEntries(nodes.map((n) => [n.id, n.label]))}
            draft={appendToComposer}
            mission={
              session.projectContext && status.features?.includes('projectMission')
                ? (brief) => {
                    setSeed(brief);
                    setMissionProject(session.projectContext!.id);
                    setModal('mission');
                  }
                : undefined
            }
            isolate={
              status.features?.includes('taskWorkspaces') &&
              !session.managedWorkspace &&
              !session.managedWorkspaces?.length
                ? (prompt, folder) => {
                    const workspace = folder
                      ? session.projectContext?.folders.find((f) => f.id === folder)?.path
                      : session.workspace;
                    if (workspace) {
                      setStartKind('session');
                      setIsolatedStart({ workspace, prompt });
                      setModal('start');
                    }
                  }
                : undefined
            }
            studio={
              openStudio &&
              ((path, folder, line) => {
                dismissDialog();
                openStudio(path, folder, line);
              })
            }
            delivery={
              !status.features?.includes('livingDelivery')
                ? undefined
                : (page, folder) => {
                    setMapFolder(folder);
                    route(page);
                    setModal('ship');
                  }
            }
          />
        )}
        {modal === 'ship' && session && (
          <LivingDelivery
            startPage={destination}
            key={session.id}
            session={session}
            sessions={status.sessions}
            commands={status.commands}
            initial={mapFolder}
            name={sessionName}
            task={task?.id}
            taskNames={Object.fromEntries(nodes.map((n) => [n.id, n.label]))}
            studio={
              openStudio &&
              ((path, folder, line) => {
                dismissDialog();
                openStudio(path, folder, line);
              })
            }
            observe={(id, label) => setDeliveryChecks((previous) => ({ ...previous, [id]: label }))}
            draft={appendToComposer}
            visit={(sessionId, folderId) => {
              dismissDialog();
              jumpWorkspace({ sessionId, folderId }, 'delivery');
            }}
            isolate={
              status.features?.includes('taskWorkspaces') &&
              !session.managedWorkspace &&
              !session.managedWorkspaces?.length
                ? (workspace) => {
                    setStartKind('session');
                    setIsolatedStart({ workspace, prompt: '' });
                    setModal('start');
                  }
                : undefined
            }
            verify={
              task?.turnId &&
              !task.item &&
              task.status === 'completed' &&
              status.features?.includes('browserVerification')
                ? () => {
                    dismissDialog();
                    openInspector();
                    requestAnimationFrame(() => {
                      const section = document.getElementById(
                        'creative-verification',
                      ) as HTMLDetailsElement | null;
                      if (section) {
                        section.open = true;
                        section.querySelector('summary')?.focus();
                        section.scrollIntoView({ block: 'center' });
                      }
                    });
                  }
                : undefined
            }
          />
        )}
        {modal === 'architecture' && session && (
          <Architecture
            operations={monitor.data?.services}
            onOperations={() => setModal('operations')}
            studio={openStudio}
            intelligence={status.features?.includes('projectIntelligence')}
            living={status.features?.includes('livingWorkspace')}
            initialFolder={mapFolder}
            editorError={editorError}
            turn={task?.turnId ?? undefined}
            key={session.id}
            session={session}
            sessions={status.sessions}
            commands={status.commands}
            sessionName={sessionName}
            isolate={
              status.features?.includes('taskWorkspaces') &&
              !session.managedWorkspace &&
              !session.managedWorkspaces?.length
                ? (prompt, folder) => {
                    const source = folder
                      ? session.projectContext?.folders.find((f) => f.id === folder)?.path
                      : session.workspace;
                    if (!source) return;
                    setStartKind('session');
                    setIsolatedStart({ workspace: source, prompt });
                    setModal('start');
                  }
                : undefined
            }
            overlaps={overlaps}
            refreshOverlap={() => void refreshOverlap()}
            jump={(sessionId, folderId, turnId) => {
              dismissDialog();
              jumpWorkspace({ sessionId, folderId, turnId }, 'overlap');
            }}
            delivery={(folderId, checkIds, targetId = session.id) => {
              dismissDialog();
              jumpWorkspace(
                {
                  sessionId: targetId,
                  folderId,
                  turnId: targetId === session.id ? (task?.turnId ?? undefined) : undefined,
                },
                checkIds ? undefined : 'delivery',
                undefined,
                checkIds,
              );
            }}
            draft={drafts[session.id] ?? ''}
            open={(path, folder) => openInEditor(session, path, folder)}
            append={appendToComposer}
          />
        )}
        {modal === 'storageCleanup' && (
          <StorageCleanup close={dismissDialog} onCleaning={setStorageCleaning} />
        )}
        {modal === 'overview' && (
          <WorkspaceOverview
            rows={status.sessions}
            name={sessionName}
            waiting={waiting}
            source={(sessionId) => {
              setMapFolder(undefined);
              updatePrefs({ sessionId, selection: undefined, view: 'map', search: '' });
              setModal('architecture');
            }}
            attend={(entry) => {
              dismissDialog();
              goToAttention(false, entry);
            }}
            mission={(id) => {
              setMissionProject(id);
              setModal('mission');
            }}
            visit={(sessionId, selection) => {
              dismissDialog();
              updatePrefs({ sessionId, selection, view: 'map', search: '' });
              if (selection) setRevealTarget(selection);
            }}
          />
        )}
        {modal === 'palette' && (
          <>
            {status.features?.includes('livingWorkspace') && (
              <button onClick={() => setModal('overview')}>Workspace overview</button>
            )}
            <CanvasPlaces
              current={currentPlace()}
              prefs={prefs}
              rows={status.sessions}
              visit={visit}
              update={updatePrefs}
              history={trail.current}
              travel={travel}
            />
            {openStudio && (
              <button
                onClick={() => {
                  dismissDialog();
                  openStudio();
                }}
              >
                Living Studio
              </button>
            )}
            {session && status.features?.includes('creativeWorkspace') && (
              <button onClick={() => setModal('creative')}>Creative Workspace</button>
            )}
            {session && status.features?.includes('architecture') && (
              <button
                onClick={() => {
                  setEditorError('');
                  setMapFolder(undefined);
                  setModal('architecture');
                }}
              >
                Explore architecture
              </button>
            )}
            <button onClick={inspectUsage}>/insights · Usage insights</button>
            {canInspect && <button onClick={() => setModal('insights')}>Workspace insights</button>}
            {status.features?.includes('storageCleanup') && (
              <button onClick={() => setModal('storageCleanup')}>Clean up storage…</button>
            )}
            <button
              disabled={!session || !status.features?.includes('usage')}
              onClick={() => setModal('usage')}
            >
              /usage · Muse subscription usage
            </button>
            <button
              onClick={() => {
                setModal('start');
              }}
            >
              Start a new session
            </button>
            <button
              onClick={() => {
                setModal(null);
                updatePrefs({ view: 'list' });
              }}
            >
              Show task list
            </button>
            <button
              onClick={() => {
                setModal(null);
                setTab('diff');
              }}
            >
              Inspect selected diff
            </button>
            {status.sessions
              .flatMap((s) => tasks(s, prefs))
              .filter((node) => node.item?.kind !== 'reminderChild')
              .map((node) => (
                <button
                  key={node.id}
                  onClick={() => {
                    select(node);
                    setModal(null);
                  }}
                >
                  {node.label} · {short(node.sessionId)}
                </button>
              ))}
          </>
        )}
      </dialog>
    </div>
  );
}
function StoredOutput({
  sessionId,
  item,
  disabled,
}: {
  sessionId: string;
  item: Item;
  disabled: boolean;
}) {
  const [page, setPage] = useState<Json>(),
    [error, setError] = useState(''),
    [pending, setPending] = useState(false);
  const ref = (item.patchRef ?? item.outputRef)!;
  async function read(offsetBytes: number) {
    setPending(true);
    try {
      setPage(
        await request('output', {
          sessionId,
          itemId: item.itemId,
          revision: item.revision,
          outputRef: ref.id,
          offsetBytes,
        }),
      );
      setError('');
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <details>
      <summary>Stored {item.patchRef ? 'original patch' : 'full output'}</summary>
      <p className="muted">
        {ref.mediaType} · {ref.byteLen} bytes
      </p>
      <button
        disabled={disabled || pending}
        onClick={() => void read(page && !page.eof ? page.offsetBytes + page.byteLen : 0)}
      >
        {page && !page.eof ? 'Next output page' : 'Read first output page'}
      </button>
      {error && <p role="alert">{error}</p>}
      {page && (
        <pre>
          {page.encoding === 'utf8'
            ? page.content
            : `Binary page (${page.byteLen} bytes, base64): ${page.content}`}
        </pre>
      )}
    </details>
  );
}
function DiffView({ patch, studio }: { patch: string; studio?: (path: string) => void }) {
  const [page, setPage] = useState(0);
  const lines = patch.split('\n');
  const size = 200;
  return (
    <section aria-label="Captured diff">
      <div className="row">
        <span className="muted">
          Lines {page * size + 1}–{Math.min((page + 1) * size, lines.length)} of {lines.length}
        </span>
        <button disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
          Previous diff page
        </button>
        <button disabled={(page + 1) * size >= lines.length} onClick={() => setPage((p) => p + 1)}>
          Next diff page
        </button>
      </div>
      <pre className="diff">
        {patch
          ? lines.slice(page * size, (page + 1) * size).map((line, index) => (
              <span
                className={
                  line.startsWith('+')
                    ? 'added'
                    : line.startsWith('-')
                      ? 'removed'
                      : line.startsWith('@@')
                        ? 'hunk'
                        : ''
                }
                key={index}
              >
                <i>{page * size + index + 1}</i>
                {line}
                {studio && line.startsWith('+++ b/') && (
                  <button onClick={() => studio(line.slice(6))}>Open current file in Studio</button>
                )}
                {'\n'}
              </span>
            ))
          : 'No tracked changes in this capture.'}
      </pre>
    </section>
  );
}
function RevisionBadge({
  artifact,
  fresh,
}: {
  artifact: Artifact;
  fresh: { fresh: boolean; checkedAtMillis: number } | null;
}) {
  return (
    <div className={`revision-badge ${fresh?.fresh === false ? 'stale' : ''}`}>
      <strong>
        {fresh
          ? fresh.fresh
            ? 'Current captured content'
            : 'Stale: repository changed'
          : 'Freshness unknown'}
      </strong>
      {artifact.folder && <span>Folder: {artifact.folder.name}</span>}
      <code>{artifact.fingerprint}</code>
      <small>
        Base / HEAD: {artifact.base} ·{' '}
        {artifact.provenance === 'userAsserted'
          ? 'linked to its task by you'
          : `task link: ${artifact.provenance}`}
        {fresh ? ` · checked ${new Date(fresh.checkedAtMillis).toLocaleTimeString()}` : ''}
      </small>
    </div>
  );
}
function DecisionPanels({
  session,
  sharedWindow,
  disabled,
  mutate,
  only,
  except,
}: {
  session: SessionRow;
  sharedWindow?: string;
  disabled: boolean;
  only?: string;
  except?: string;
  mutate: (operation: string, params: Json) => Promise<Json>;
}) {
  const [allowance, setAllowance] = useState<Json>();
  const visible = (id: string) => id !== except && (!only || id === only);
  const approvals = (session.state.approvals ?? []).filter((entry) =>
    visible(entry.requested.approvalId),
  );
  const inputs = (session.state.userInputs ?? []).filter((input) => visible(input.userInputId));
  return (
    <>
      {approvals.map((entry) => {
        const a = entry.requested;
        const desktopTool = desktopToolApproval(entry);
        const desktopButton = desktopTool === 'press';
        const readOnly = session.state.permissions?.permissionState?.profileId === ':read-only';
        const computerUse =
          desktopTool || !!a.cuaCardFacts || a.subject?.kind === 'computerUseTakeover';
        let button: string | undefined;
        if (desktopButton && typeof a.rawArgs === 'string' && a.rawArgs.length <= 1024) {
          try {
            const label: unknown = JSON.parse(a.rawArgs)?.button;
            if (typeof label === 'string' && label.length <= 160) button = label;
          } catch {
            // An unrecognised wire shape keeps the generic action label.
          }
        }
        const command =
          a.subject?.kind === 'shell' && typeof a.subject.command === 'string'
            ? a.subject.command
            : undefined;
        return (
          <section className="decision" key={a.approvalId}>
            <h3 id={`decision-approval-${a.approvalId}`} tabIndex={-1}>
              {computerUse ? 'Computer Use approval' : 'Permission decision'}
            </h3>
            {desktopButton ? (
              <p>
                Press {button ? <strong>{button}</strong> : 'a button'} in{' '}
                {sharedWindow ? <strong>{sharedWindow}</strong> : 'the shared window'}.
              </p>
            ) : desktopTool === 'observe' ? (
              <p>
                Send a screenshot of{' '}
                {sharedWindow ? <strong>{sharedWindow}</strong> : 'the shared window'} to the model
                provider.
              </p>
            ) : computerUse ? (
              <ComputerUseFacts approval={a} />
            ) : only && command !== undefined ? (
              <>
                <p>Run a command in this task’s workspace</p>
                <pre className="attention-command" tabIndex={0} aria-label="Requested command">
                  {command}
                </pre>
              </>
            ) : (
              <>
                <p>Workspace: {session.workspace}</p>
                <p>
                  <strong>{a.toolName}</strong> · {text(a.subject)}
                </p>
                <pre>{a.rawArgs}</pre>
              </>
            )}
            {a.subagentOrigin && <p>Delegated origin: {text(a.subagentOrigin)}</p>}
            {!computerUse && (
              <details>
                <summary>
                  {only ? 'Full request details' : 'Request identity and provenance'}
                </summary>
                <p>Workspace: {session.workspace}</p>
                <pre>{text(a)}</pre>
              </details>
            )}
            {allowance?.sessionId === session.id && allowance?.approvalId === a.approvalId && (
              <section
                className="permission-confirm"
                role="group"
                aria-label="Review saved allowance"
              >
                <h4>{allowance.choice.label}</h4>
                <p>
                  {allowance.choice.scope === 'session'
                    ? 'Applies this decision for this Muse session.'
                    : 'Saves a rule locally for this workspace. It may apply to future sessions.'}{' '}
                  This does not remove operating-system sandbox restrictions.
                </p>
                {allowance.choice.rulePreview && <pre>{allowance.choice.rulePreview}</pre>}
                <button onClick={() => setAllowance(undefined)}>Cancel allowance</button>
                <button
                  disabled={
                    disabled ||
                    JSON.stringify(allowance.requirementId) !==
                      JSON.stringify(a.currentRequirementId) ||
                    !a.availableChoices.some(
                      (c: Json) => JSON.stringify(c) === JSON.stringify(allowance.choice),
                    )
                  }
                  onClick={() => {
                    void mutate('decide', {
                      sessionId: session.id,
                      approvalId: a.approvalId,
                      requirementId: a.currentRequirementId,
                      choiceId: allowance.choice.choiceId,
                      confirmed: true,
                    });
                    setAllowance(undefined);
                  }}
                >
                  Confirm saved allowance
                </button>
              </section>
            )}
            {readOnly && desktopTool !== 'observe' && (
              <p>
                Read-only sessions cannot approve command or write requests. Use Session permissions
                in the header to change the profile first, or reject this request.
              </p>
            )}
            <div className="row">
              {a.availableChoices
                .filter(
                  (choice: Json) =>
                    !computerUse ||
                    (choice.scope === 'once' &&
                      ![
                        'approvedForSession',
                        'approvedPolicyAmendment',
                        'deniedPolicyAmendment',
                      ].includes(choice.decision)),
                )
                .map((choice: Json) => (
                  <button
                    key={choice.choiceId}
                    disabled={
                      disabled ||
                      (readOnly &&
                        desktopTool !== 'observe' &&
                        ['approved', 'approvedForSession', 'approvedPolicyAmendment'].includes(
                          choice.decision,
                        )) ||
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
                    }
                    onClick={() => {
                      if (['session', 'localPersistent'].includes(choice.scope)) {
                        setAllowance({
                          sessionId: session.id,
                          approvalId: a.approvalId,
                          requirementId: a.currentRequirementId,
                          choice,
                        });
                        return;
                      }
                      void mutate('decide', {
                        sessionId: session.id,
                        approvalId: a.approvalId,
                        requirementId: a.currentRequirementId,
                        choiceId: choice.choiceId,
                      });
                    }}
                  >
                    {choice.label ?? choice.decision ?? choice.choiceId}
                  </button>
                ))}
            </div>
          </section>
        );
      })}
      {inputs.map((input) => (
        <form
          className="decision"
          key={JSON.stringify([session.id, session.generation, input.userInputId])}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void mutate('answer', {
              sessionId: session.id,
              userInputId: input.userInputId,
              answers: questionAnswers(input.questions, data),
            });
          }}
        >
          <h3 id={`decision-question-${input.userInputId}`} tabIndex={-1}>
            Muse needs an answer
          </h3>
          {input.questions.map((q: Json) => (
            <label key={q.id}>
              {q.question}
              {q.options?.length ? (
                <select
                  name={q.id}
                  multiple={q.selection?.mode === 'multiple'}
                  required
                  disabled={disabled}
                >
                  {q.options.map((o: Json) => (
                    <option key={o.label}>{o.label}</option>
                  ))}
                </select>
              ) : (
                <input name={q.id} required maxLength={500} disabled={disabled} />
              )}
            </label>
          ))}
          <button disabled={disabled}>Submit answer</button>
          {session.state.living && input.questions.some((q: Json) => q.options?.length) && (
            <Clarification
              session={session}
              id={input.userInputId}
              disabled={disabled}
              mutate={mutate}
            />
          )}
        </form>
      ))}
    </>
  );
}
function EvidenceForm({
  artifact,
  items,
  disabled,
  record,
}: {
  artifact: Artifact;
  items: Item[];
  disabled: boolean;
  record: (params: Json) => Promise<void>;
}) {
  const [kind, setKind] = useState('test');
  const sources = items.filter((i) => i.status !== 'inProgress');
  return (
    <form
      className="evidence-form"
      onSubmit={async (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const source = sources.find((i) => i.itemId === data.get('source'));
        if (!source) return;
        await record({
          kind,
          outcome: String(data.get('outcome')),
          sourceItemId: source.itemId,
          sourceSessionId: source.sourceSessionId,
          sourceRevision: source.revision,
          author: String(data.get('author')),
          notes: String(data.get('notes')),
          command: String(data.get('command')),
          environment: String(data.get('environment')),
          exitCode: kind === 'test' ? Number(data.get('exit')) : null,
        });
      }}
    >
      <h3>Record evidence for {short(artifact.fingerprint.slice(7))}</h3>
      <label>
        Evidence type
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="test">Test result</option>
          <option value="review">Review</option>
          <option value="acceptance">User acceptance</option>
        </select>
      </label>
      <label>
        Transcript item
        <select name="source" required>
          {sources.map((i) => (
            <option key={i.itemId} value={i.itemId}>
              {i.tool === 'mcp__lascoria_local__press_shared_window_button'
                ? 'Shared window button press'
                : (i.tool ?? i.kind)}{' '}
              · r{i.revision} · {short(i.itemId)} · session {short(i.sourceSessionId ?? '')}
            </option>
          ))}
        </select>
      </label>
      <label>
        Outcome
        <select key={kind} name="outcome">
          {(kind === 'test'
            ? ['passed', 'failed']
            : kind === 'review'
              ? ['approved', 'changesRequested']
              : ['accepted', 'rejected']
          ).map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </label>
      <label>
        {kind === 'review' ? 'Reviewer' : 'Attesting user'}
        <input name="author" required maxLength={200} />
      </label>
      <label>
        Command or review scope
        <input name="command" required maxLength={8000} />
      </label>
      {kind === 'test' && (
        <label>
          Observed exit code
          <input name="exit" type="number" required step="1" />
        </label>
      )}
      <label>
        Execution environment
        <input
          name="environment"
          required
          maxLength={8000}
          placeholder="macOS arm64, Node 24, local workspace"
        />
      </label>
      <label>
        Findings / result notes
        <textarea name="notes" required maxLength={8000} />
      </label>
      <button className="primary" disabled={disabled || sources.length === 0}>
        Save revision-bound attestation
      </button>
    </form>
  );
}
