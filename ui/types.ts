import type { ViewEvent } from '@muse-code/sdk';

export type Json = any;
export type Item = Extract<ViewEvent, { method: 'item/completed' }>['params']['item'] & {
  sourceSessionId?: string;
  [key: string]: Json;
};
export interface SessionRow {
  specialist?: Json;
  specialistBriefed?: boolean;
  effortPreset?: Json;
  branchSource?: { sessionId: string; turnId?: string; kind: 'side' | 'fork' };
  missionAlternative?: string;
  projectContextReceipt?: {
    requestId: string;
    status: string;
    commandId?: string;
    appliedWith?: 'turn';
  };
  /** A next-task folder change awaiting its native receipt, or whose outcome is unknown. */
  projectContextPending?: { revision: number; requestId: string; status: string };
  projectContext?: {
    id: string;
    name: string;
    revision: number;
    folders: { id: string; name: string; path: string }[];
  };
  displayName?: string;
  nameRevision?: number;
  id: string;
  workspace: string;
  workspaceDiscarded?: boolean;
  managedWorkspace?: { source: string; path: string; branch: string; base: string };
  /** R15: one isolated worktree per folder in an isolated Project session. */
  managedWorkspaces?: {
    folderId: string;
    name: string;
    source: string;
    path: string;
    branch: string;
    base: string;
  }[];
  generation: number;
  lifecycle: string;
  durability?: string;
  continuedFrom?: string;
  recoveryError?: string;
  attempts?: number;
  interruptions: Json[];
  state: {
    current: boolean;
    activeTurnId?: string;
    items: Item[];
    totalItems: number;
    turns: Json[];
    approvals: Json[];
    userInputs: Json[];
    browserControl?: { kind: 'acquired' | 'lost'; epoch: number; bySessionId?: string };
    gaps?: Json[];
    [key: string]: Json;
  };
  handshake?: Json;
  browserComputerUseEnabled?: boolean;
  browserChecks?: BrowserCheck[];
  browserReproductionId?: string;
}
export type StatusReply = Status | { unchanged: true; version: string; pid: number };
export interface Status {
  /** R7: session updates waiting because the data folder refused a write (a full disk). */
  storage?: { unsaved: number; message: string; sinceMillis: number } | null;
  /** R7: a damaged data file was set aside at startup; the newest backup can be restored. */
  dataRecovery?: {
    keptAs: string;
    atMillis: number;
    latestBackup?: { id: string; createdAtMillis: number } | null;
  } | null;
  relayConnections?: { sessions: string[]; allowAgentMessages: boolean }[];
  relayUnread?: { sessionId: string; peerId: string; count: number }[];
  version?: string;
  /** The background service's release version (R3 handoff). */
  appVersion?: string;
  features?: string[];
  pid: number;
  sessions: SessionRow[];
  commands: Json[];
}
export interface BrowserCheck {
  turnId: string;
  linkedTabId?: string | null;
  sourceTurnId: string;
  criteria?: string;
  steps?: string[];
  folderId?: string;
  artifactId: string;
  url: string;
  observation?: {
    outcome: 'matched' | 'notMatched' | 'unavailable';
    button: string;
    expected: string;
  };
}
export interface Task {
  id: string;
  sessionId: string;
  turnId?: string | null;
  item?: Item;
  label: string;
  status: string;
  provenance: 'derived' | 'native';
  parentId?: string;
  childSessionId?: string;
  nativeChild?: Json;
  browserCheck?: BrowserCheck;
  error?: { kind: string; message: string; retryable?: boolean };
}
/** Groups default to on once notifications are enabled. */
export interface NotificationPrefs {
  enabled: boolean;
  needsInput?: boolean;
  problems?: boolean;
  finished?: boolean;
  mutedSessions?: string[];
}
export interface Prefs {
  bookmarks?: import('./CanvasPlaces').Bookmark[];
  defaultPermissionProfile?: string;
  canvasControlsCollapsed?: boolean;
  zoom?: number;
  canvasOffset?: { x: number; y: number };
  panels?: Record<string, { x: number; y: number; collapsed: boolean }>;
  selection?: string;
  selections?: Record<string, string>;
  sessionId?: string;
  sessionLabels?: Record<string, string>;
  view?: 'map' | 'list';
  theme?: 'dark' | 'light';
  search?: string;
  showRuntimeReminders?: boolean;
  /** Saved choice from the Log out dialog, applied when the window closes or the app quits. */
  closeBehavior?: 'keepRunning' | 'pause';
  /** Desktop notifications (D4). Off until the user turns them on. */
  notifications?: NotificationPrefs;
  /** R8: optional compact weekly-allowance figure in the toolbar. Off by default. */
  usageIndicator?: boolean;
  /** D2: editor for Open in editor: 'system', a preset id or 'custom'. */
  editor?: string;
  /** R3: update preferences. Automatic checks are on unless turned off. */
  /** T3/T4 token-efficiency preferences. */
  efficiency?: import('./model').EfficiencyPrefs;
  updates?: { automatic?: boolean; channel?: 'stable' | 'beta'; lastCheckedAtMs?: number };
  collapsed?: string[];
  /** Tasks whose native subtasks are folded into the task's card. */
  collapsedGroups?: string[];
  acknowledgedInterruptions?: string[];
  acknowledgedTaskFacts?: string[];
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  positions?: Record<string, { x: number; y: number }>;
  /** R15: card positions on each Project's map; a view preference only. */
  projectMaps?: Record<string, Record<string, { x: number; y: number }>>;
  viewport?: { x: number; y: number };
  edges?: {
    id: string;
    from: string;
    to: string;
    kind: string;
    provenance: 'userAsserted';
    revision: number;
  }[];
}
export interface Artifact {
  id: string;
  sessionId: string;
  taskId: string;
  fingerprint: string;
  base: string;
  head: string;
  patch: string;
  untracked: { path: string; text?: string; bytes: number; sha256: string }[];
  capturedAtMillis: number;
  provenance: string;
  /** The Project folder (repository) the snapshot was taken from, for Project sessions. */
  folder?: { id: string; name: string; path: string };
}
export interface Evidence {
  id: string;
  artifactId: string;
  fingerprint: string;
  params: Json;
  provenance: string;
  recordedAtMillis: number;
  source: Item;
}
