export type AppMode = 'local' | 'host' | 'join';

export interface ModeStatus {
  mode: AppMode;
  port: number;
  bindAddr: string;
  hostInitialized: boolean;
  mdnsEnabled: boolean;
  joinUrl?: string | null;
  lanAddresses: string[];
}

export interface AssistantDto {
  id: string;
  code: string;
  name: string;
  assistantType: string;
  category: string;
  avatar: string;
  agentAvatarId?: string | null;
  description: string;
  systemPrompt: string;
  defaultPrompts: string[];
  defaultSkills?: string[];
  defaultDisabledSkills?: string[];
  defaultMcpIds?: string[];
  defaultModelId?: string | null;
  toolPolicy?: AssistantToolPolicy | null;
  isActive?: boolean;
  isOfficial: boolean;
  sortOrder: number;
}

export interface AssistantToolScopePolicy {
  mode?: 'auto' | 'ask' | 'deny';
  active?: string[];
  searchable?: string[];
  forbidden?: string[];
}

export interface AssistantToolPolicy {
  local?: AssistantToolScopePolicy;
  remote?: AssistantToolScopePolicy;
}

export interface ToolCatalogItem {
  name: string;
  category: string;
  tier: 'core' | 'situated' | 'rare' | string;
  readOnly: boolean;
  description: string;
}

export interface ThreadDto {
  id: string;
  threadType: string;
  title: string;
  workspaceType: string;
  workspaceKey?: string | null;
  settingsJson: Record<string, unknown>;
  lastMessageAt?: string | null;
  lastMessageSender?: string | null;
  lastMessagePreview?: string | null;
  createdAt: string;
  peerUserId?: string | null;
  peerUsername?: string | null;
  peerDisplayName?: string | null;
  peerAvatarUrl?: string | null;
  peerPresenceStatus?: string | null;
  peerPresenceMessage?: string | null;
  running?: boolean;
}

export interface ForwardedFrom {
  senderName?: string | null;
  senderType?: string | null;
  excerpt?: string | null;
  fromThreadId?: string | null;
  fromThreadTitle?: string | null;
  originalId?: string | null;
  originalAt?: string | null;
  forwardCount?: number | null;
}

export interface MessageDto {
  id: string;
  threadId: string;
  senderType: 'user' | 'assistant' | 'system';
  senderId?: string | null;
  senderName: string;
  content: string;
  contentType?: string;
  status: string;
  replyToId?: string | null;
  forwardedFrom?: ForwardedFrom | null;
  editedAt?: string | null;
  deletedAt?: string | null;
  metadataJson?: {
    thinking?: string;
    model?: string;
    provider?: string;
    stepStartedAt?: number;
    stepCompletedAt?: number;
    toolDurationMs?: number;
    ttftMs?: number;
    [key: string]: unknown;
  } | null;
  toolCallsJson?: Array<{
    id: string;
    name: string;
    arguments?: unknown;
    args?: unknown;
    status?: string;
    result?: unknown;
    detailRef?: ToolDetail;
    resultPreview?: string;
    resultChars?: number;
    durationMs?: number;
    startedAt?: number;
    completedAt?: number;
    [key: string]: unknown;
  }> | null;
  usageJson?: {
    inputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
    cachedReadTokens?: number;
    cachedWriteTokens?: number;
    totalTokens?: number;
    [key: string]: unknown;
  } | null;
  createdAt: string;
}

export interface OrchestratorConfig {
  coordinatorBackendId: string;
  researchBackendId?: string | null;
  coderBackendId?: string | null;
  browserBackendId?: string | null;
  verifierBackendId?: string | null;
  maxParallelSubagents?: number;
  maxDepth?: number;
  autoPlan?: boolean;
  allowSwarm?: boolean;
  orchestratorPrompt?: string | null;
}

export interface AgentCheckout { id: string; description: string; base: string; path: string }
export interface MergeResult { applied: boolean; files: string[]; digest?: string; patch?: string }
export interface BenchmarkResult {
  id: string; name: string; model: string; durationMs: number; answer?: string; error?: string;
  matched?: boolean | null; usd?: number | null; usage?: { inputTokens: number; outputTokens: number } | null;
}

export interface ProviderDto {
  cliDefaultMode?: string | null;
  id: string;
  code?: string | null;
  name: string;
  providerType: string;
  apiType: string;
  baseUrl?: string | null;
  useFullUrl: boolean;
  modelId: string;
  /** Catalog display name for `modelId` (e.g. "Hy4.1 flash"), when known. */
  modelDisplayName?: string | null;
  hasApiKey: boolean;
  authMode?: 'api_key' | 'oauth' | string;
  hasOAuth?: boolean;
  oauthAccount?: string | null;
  oauthExpiresAt?: string | null;
  credentialId?: string | null;
  isActive: boolean;
  isDefault: boolean;
  isVision: boolean;
  supportsPdf: boolean;
  supportsAudio: boolean;
  supportsVideo: boolean;
  supportsImageGen: boolean;
  visionProxyBackendId?: string | null;
  pdfProxyBackendId?: string | null;
  audioProxyBackendId?: string | null;
  videoProxyBackendId?: string | null;
  imageGenProxyBackendId?: string | null;
  videoGenProxyBackendId?: string | null;
  maxTokens?: number | null;
  contextWindow?: number | null;
  temperature?: number | null;
  topP?: number | null;
  seed?: number | null;
  thinking: boolean;
  thinkingLevel?: string | null;
  thinkingProfile?: string | null;
  debugReasoning: boolean;
  fallbackBackendIds: string[];
  retryCount: number;
  timeoutMs: number;
  defaultInstruction?: string | null;
  comments?: string | null;
  customHeaders?: Record<string, string> | null;
  orchestratorConfig?: OrchestratorConfig | null;
  groupId?: string | null;
  groupName?: string | null;
  effectiveContextWindow?: number | null;
  ownerUserId?: string | null;
  ownerName?: string | null;
  isSharedWithMe?: boolean;
  canEdit?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderGroupDto {
  cliDefaultMode?: string | null;
  id: string;
  name: string;
  providerType: string;
  apiType: string;
  baseUrl?: string | null;
  useFullUrl: boolean;
  hasApiKey: boolean;
  authMode?: 'api_key' | 'oauth' | string;
  hasOAuth?: boolean;
  oauthAccount?: string | null;
  oauthExpiresAt?: string | null;
  customHeaders?: Record<string, string> | null;
  isActive: boolean;
  modelCount: number;
  ownerUserId?: string | null;
  ownerName?: string | null;
  isSharedWithMe?: boolean;
  canEdit?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DiscoveredModelDto {
  id: string;
  displayName?: string | null;
  contextWindow?: number | null;
  maxTokens?: number | null;
  isVision: boolean;
  supportsPdf: boolean;
  supportsAudio?: boolean;
  supportsVideo?: boolean;
  supportsImageGen?: boolean;
  contextSource: 'api' | 'catalog' | 'unknown' | string;
}

export interface SyncModelInput {
  id: string;
  displayName?: string | null;
  contextWindow?: number | null;
  maxTokens?: number | null;
  isVision?: boolean;
  supportsPdf?: boolean;
  supportsAudio?: boolean;
  supportsVideo?: boolean;
  supportsImageGen?: boolean;
  temperature?: number | null;
}

/** Auto-fill defaults for a provider + model pair (`/api/ai-cowork/model-defaults`). */
export interface ModelDefaultsDto {
  providerType: string;
  modelId: string;
  source: 'catalog' | 'profile' | 'unknown' | string;
  displayName?: string | null;
  contextWindow?: number | null;
  maxTokens?: number | null;
  isVision: boolean;
  supportsPdf: boolean;
  supportsAudio: boolean;
  supportsVideo: boolean;
  supportsImageGen: boolean;
  reasoning: boolean;
  temperatureSupported: boolean;
  defaultTemperature?: number | null;
  thinkingProfile?: string | null;
  thinkingProfileName?: string | null;
  thinkingLevel?: string | null;
  thinking: boolean;
}

export interface ProviderGroupUpsertPayload {
  cliDefaultMode?: string | null;
  name?: string;
  providerType?: string;
  apiType?: string;
  baseUrl?: string | null;
  useFullUrl?: boolean;
  apiKey?: string | null;
  clearApiKey?: boolean;
  authMode?: 'api_key' | 'oauth';
  oauthAttemptId?: string;
  clearOAuth?: boolean;
  customHeaders?: Record<string, string> | null;
  isActive?: boolean;
  models?: SyncModelInput[];
}

export interface ProviderUpsertPayload {
  code?: string;
  name?: string;
  providerType?: string;
  apiType?: string;
  baseUrl?: string;
  useFullUrl?: boolean;
  modelId?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  authMode?: 'api_key' | 'oauth';
  oauthAttemptId?: string;
  clearOAuth?: boolean;
  copySecretsFrom?: string;
  isActive?: boolean;
  isDefault?: boolean;
  isVision?: boolean;
  supportsPdf?: boolean;
  supportsAudio?: boolean;
  supportsVideo?: boolean;
  supportsImageGen?: boolean;
  visionProxyBackendId?: string;
  pdfProxyBackendId?: string;
  audioProxyBackendId?: string;
  videoProxyBackendId?: string;
  imageGenProxyBackendId?: string;
  videoGenProxyBackendId?: string;
  maxTokens?: number;
  contextWindow?: number;
  temperature?: number | null;
  topP?: number | null;
  seed?: number | null;
  thinking?: boolean;
  thinkingLevel?: string;
  thinkingProfile?: string;
  debugReasoning?: boolean;
  fallbackBackendIds?: string[];
  retryCount?: number;
  timeoutMs?: number;
  defaultInstruction?: string;
  comments?: string;
  customHeaders?: Record<string, string> | null;
  orchestratorConfig?: OrchestratorConfig | null;
}

export interface ThinkingProfileDto {
  patterns: string[];
  code: string;
  name: string;
  apiStyle: string;
  levels: string[];
  defaultLevel?: string | null;
}

export interface ProviderTestResult {
  ok: boolean;
  modelId: string;
  latencyMs: number;
  reply?: string;
  error?: string;
}

export interface AntigravityInstallState {
  installing: boolean;
  stage?: string | null;
  downloadedBytes: number;
  totalBytes?: number | null;
  error?: string | null;
}

export interface CliAgentStatusDto {
  providerType: string;
  displayName: string;
  binaryName: string;
  installed: boolean;
  path?: string | null;
  version?: string | null;
  installHint?: string | null;
  supportsAcp: boolean;
  supportsNative: boolean;
  supportsMcp: boolean;
  supportsHybrid: boolean;
}

export interface OAuthStartResult {
  attemptId: string;
  providerType: string;
  /** auto = poll status while browser redirects; code = user pastes a code; poll = device code flow */
  mode: 'auto' | 'code' | 'poll' | string;
  url: string;
  instructions: string;
  userCode?: string | null;
  intervalMs?: number;
  paste?: boolean;
}

export interface OAuthStatusResult {
  attemptId: string;
  providerType?: string;
  status: 'pending' | 'complete' | 'failed' | string;
  message?: string | null;
  oauthAccount?: string | null;
  oauthExpiresAt?: string | null;
  method?: string | null;
}

export interface UserDto {
  sceneAvatarId?: string | null;
  id: string;
  username: string;
  displayName: string;
  nickname?: string | null;
  email?: string | null;
  phone?: string | null;
  avatarUrl?: string | null;
  isAdmin: boolean;
  isActive: boolean;
  /** EFFECTIVE presence: online | idle | dnd | offline (invisible shows offline). */
  presenceStatus: string;
  /** Manual choice: online | idle | dnd | invisible. */
  presenceManualStatus?: string | null;
  presenceMessage?: string | null;
  presenceMessageExpiresAt?: string | null;
  bio?: string | null;
}

export type PresenceStatus = 'online' | 'idle' | 'dnd' | 'offline';
export type ManualPresenceStatus = 'online' | 'idle' | 'dnd' | 'invisible';
export interface PresenceSnapshot {
  userId: string;
  status: PresenceStatus;
  manualStatus: ManualPresenceStatus;
  message?: string | null;
  messageExpiresAt?: string | null;
}

export interface NoteDto {
  id: string;
  body: string;
  createdAt: string;
}

export interface TodoDto {
  id: string;
  text: string;
  completed: boolean;
  note?: string | null;
  noteBy?: string | null;
}

export interface PlanDto {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
}

export interface ShellProfile {
  id: string;
  name: string;
  path: string;
  args: string[];
}

export interface TerminalSessionInfo {
  threadId?: string | null;
  endedAt?: string | null;
  background: boolean;
  commandRun: boolean;
  /** `panel` | `chat` | `chat_background` - drives the panel/chat split. */
  origin?: string;
  command?: string | null;
  id: string;
  pid?: number | null;
  shell: string;
  cwd: string;
  title: string;
  taskLabel?: string | null;
  createdAt: string;
  focusedByAgent: boolean;
  exited: boolean;
  exitCode?: number | null;
}

export interface WorkspaceTask {
  label: string;
  taskType: string;
  command: string;
  args: string[];
  cwd?: string | null;
  group?: string | null;
  isBackground: boolean;
  source: string;
}

export interface TaskInputSpec {
  id: string;
  inputType: string;
  description: string;
  default?: string | null;
  options: string[];
}

export interface TaskDiscoveryResult {
  tasks: WorkspaceTask[];
  inputs: TaskInputSpec[];
}

export interface FsEntryDto {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

export interface FsSearchHit {
  path: string;
  line: number;
  column: number;
  preview: string;
}

export interface GitFileEntry {
  path: string;
  status: string;
}

export interface GitStatus {
  initialized: boolean;
  branch?: string | null;
  upstream?: string | null;
  remoteUrl?: string | null;
  remotes?: string[];
  ahead: number;
  behind: number;
  staged: GitFileEntry[];
  unstaged: GitFileEntry[];
  untracked: GitFileEntry[];
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
  isRemote: boolean;
}

export interface GitDiff {
  path: string;
  staged: boolean;
  unified: string;
  original: string;
  modified: string;
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  parents: string[];
  author: string;
  date: string;
  subject: string;
  refs: string[];
}

export interface GitCommitFile {
  status: string;
  path: string;
}

export interface GitRemoteInfo {
  kind?: string;
  host?: string;
  path?: string;
  user?: string | null;
}

export type GitBindingTransport = 'system' | 'https-token' | 'ssh-key';

export interface GitBindingState {
  remoteWorkspace?: boolean;
  initialized?: boolean;
  remoteUrl?: string | null;
  remote?: GitRemoteInfo | null;
  transport?: GitBindingTransport;
  sshKeyPath?: string | null;
  credentialLoaded?: boolean;
  credentialExpiresAt?: string | null;
  helperAvailable?: boolean;
  helperError?: string | null;
  account?: {
    connected?: boolean;
    provider?: string | null;
    host?: string | null;
    username?: string | null;
  };
}

export interface GitMachineLoginState {
  remoteWorkspace?: boolean;
  host?: string;
  loggedIn?: boolean;
  username?: string | null;
  storeHelper?: boolean;
  helperAdded?: boolean;
}

export interface GitCredentialInfo {
  provider: string;
  host: string | null;
  username: string | null;
  defaultOwner?: string | null;
  defaultRepo?: string | null;
  hasToken: boolean;
  updatedAt?: string | null;
}

export interface GitOAuthStatus {
  configured: boolean;
  connected: boolean;
  login: string | null;
  error?: string | null;
}

export interface GitOAuthStartResult {
  configured: boolean;
  deviceCode?: string;
  userCode?: string;
  verificationUri?: string;
  expiresIn?: number;
  interval?: number;
  error?: string;
}

export interface GitOAuthPollResult {
  status: 'pending' | 'slow_down' | 'done' | 'expired' | 'denied' | 'error' | string;
  login?: string | null;
  error?: string;
}

export interface RemoteWorkspaceDto {
  id: string;
  ownerId: string;
  name: string;
  transport: string;
  baseUrl?: string | null;
  hasToken: boolean;
  sshHost?: string | null;
  sshPort?: number | null;
  sshUsername?: string | null;
  sshAuthMode?: 'key' | 'password';
  hasSshAuth: boolean;
  sshHostKey?: string | null;
  agentCapabilities: Record<string, unknown>;
  lastSeenAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RemoteProbeResult {
  ok: boolean;
  transport: string;
  latencyMs: number;
  banner?: string | null;
  capabilities: Record<string, unknown>;
  error?: string | null;
  tlsFingerprint?: string | null;
}

export interface LocalAgentStatus {
  running: boolean;
  port: number;
  url: string;
  token?: string | null;
}

export interface ThreadBrowserState {
  open: boolean;
  lane: string;
  url: string;
  remoteWorkspaceId?: string | null;
}

export interface RoomDto {
  id: string;
  name: string;
  ownerId: string;
  kind: string;
  visibility: string;
  isArchived: boolean;
  audioEnabled: boolean;
  layoutMode: string;
  maxParticipants: number;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RoomMemberDto {
  id: string;
  roomId: string;
  userId: string;
  username: string;
  displayName: string;
  role: string;
  joinedAt: string;
}

export interface ResidentPositionDto {
  sceneKey: string;
  userId: string;
  x: number;
  y: number;
  facing: string;
  updatedAt: string;
}

export interface RoomAudioStateDto {
  threadId: string;
  mode: string;
  trackId?: string | null;
  playing: boolean;
  shuffle: boolean;
  positionSec: number;
  queueJson: Array<{ id: string; title: string; artist: string }>;
}

export interface AvatarDto {
  id: string;
  ownerId?: string | null;
  name: string;
  paletteJson: Record<string, unknown>;
  artVersion: number;
  isBuiltin: boolean;
  createdAt: string;
}

export interface ShareGrantDto {
  id: string;
  resourceType: string;
  resourceId: string;
  subjectType: string;
  subjectId?: string | null;
  createdAt: string;
}

export interface MaintenanceStatus {
  dbSizeBytes: number;
  walMode: string;
  roomsCount: number;
  threadsCount: number;
  avatarsCount: number;
}

export interface SkillCommandInfo {
  name: string;
  description: string;
  argumentHint?: string | null;
  aliases: string[];
  body?: string | null;
}

export interface SkillDto {
  id: string;
  name: string;
  description: string;
  content: string;
  source: string;
  isAutoInject: boolean;
  autoInjectScope?: 'both' | 'local' | 'remote';
  createdAt: string;
  updatedAt: string;
  commands?: SkillCommandInfo[];
}

export interface McpServerDto {
  id: string;
  name: string;
  transport: string;
  role: string;
  url?: string | null;
  command?: string | null;
  args: string[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface McpTemplateDto {
  id: string;
  slug: string;
  name: string;
  description: string;
  notes?: string | null;
  transport: string;
  icon?: string | null;
  category: string;
  homepage?: string | null;
  baseUrl?: string | null;
  authType: string;
  apiKeyRequired: boolean;
  isFeatured: boolean;
  toolsJson: string[];
  isOfficial: boolean;
}

export interface CredentialDto {
  id: string;
  code: string;
  fields: string[];
  allowedHosts: string[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowNode {
  id: string;
  kind: string;
  label: string;
  config: Record<string, unknown>;
  x: number;
  y: number;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  condition?: string | null;
}

export interface WorkflowDto {
  id: string;
  name: string;
  description?: string | null;
  definitionJson: { nodes: WorkflowNode[]; edges: WorkflowEdge[] };
  currentVersion: number;
  cronExpression?: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRunResponse {
  run: { id: string; status: string; summary?: string | null };
  logs: Array<{ id: string; nodeId: string; level: string; message: string; detail?: string | null }>;
  output: Record<string, unknown>;
}

export interface ScheduledTaskDto {
  id: string;
  threadId: string;
  name: string;
  cronExpression: string;
  timezone: string;
  prompt: string;
  isActive: boolean;
  runCount: number;
  createdAt: string;
  updatedAt: string;
}

export type AutomationTrigger =
  | { type: 'at'; at: string }
  | { type: 'every'; every: string }
  | { type: 'cron'; cron: string; tz?: string }
  | { type: 'event'; event: string };

export type AutomationAction =
  | { type: 'prompt'; prompt: string; threadId: string; assistantCode?: string; senderName?: string }
  | { type: 'shell'; command: string; cwd?: string; timeoutSecs?: number }
  | { type: 'workflow'; workflowId: string; input?: Record<string, unknown> }
  | { type: 'code'; code: string; timeoutSecs?: number };

export interface AutomationDto {
  id: string;
  name: string;
  trigger: AutomationTrigger;
  tz: string;
  action: AutomationAction;
  status: 'active' | 'paused' | 'done' | string;
  nextDueAt?: string | null;
  expiresAt?: string | null;
  timeoutSecs?: number | null;
  state?: Record<string, unknown> | null;
  runCount: number;
  lastRunAt?: string | null;
  lastOutcome?: string | null;
  lastOutput?: string | null;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationRunDto {
  id: string;
  automationId: string;
  triggerKind: string;
  status: string;
  startedAt: string;
  finishedAt?: string | null;
  output?: string | null;
  error?: string | null;
}

export interface CreateAutomationPayload {
  name: string;
  trigger: AutomationTrigger;
  tz?: string;
  action: AutomationAction;
  expiresAt?: string | null;
  timeoutSecs?: number | null;
  state?: Record<string, unknown> | null;
}

export interface ArtifactDto {
  id: string;
  slug: string;
  alias?: string | null;
  title: string;
  description?: string | null;
  kind: string;
  entry: string;
  publicEnabled: boolean;
  releasedAt?: string | null;
  createdAt: string;
}

export interface ChannelDto {
  id: string;
  name: string;
  platform: string;
  webhookToken: string;
  pairingEnabled: boolean;
  allowTools: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface TeamDto {
  id: string;
  name: string;
  description?: string | null;
  ownerId: string;
  createdAt: string;
}

export interface ProjectDto {
  id: string;
  name: string;
  color?: string | null;
  iconUrl?: string | null;
  iconUrlOverride?: string | null;
  defaultPermissionMode?: 'auto' | 'ask' | 'allow' | 'deny-readonly' | null;
  defaultAssistantCode?: string | null;
  defaultWorkspaceKey?: string | null;
  workspaceFolders?: string[];
  sortOrder: number;
  createdAt: string;
}

export interface UpsertProjectPayload {
  name: string;
  color?: string | null;
  iconUrl?: string | null;
  iconUrlOverride?: string | null;
  defaultPermissionMode?: 'auto' | 'ask' | 'allow' | 'deny-readonly' | null;
  defaultAssistantCode?: string | null;
  defaultWorkspaceKey?: string | null;
  workspaceFolders?: string[];
}

export interface WorkspaceBrowseEntry {
  name: string;
  path: string;
}

export interface WorkspaceBrowseResult {
  path: string;
  parent: string | null;
  roots: Array<{ label: string; path: string }>;
  entries: WorkspaceBrowseEntry[];
}

export interface ThreadWorkspaceInfo {
  threadId: string;
  workspaceKey: string | null;
  path: string | null;
  error: string | null;
  projectId: string | null;
  projectName: string | null;
  locked: boolean;
  /** True for live/remote workspaces whose files live on another machine. */
  isRemote?: boolean;
}

export interface TeamTaskDto {
  id: string;
  threadId: string;
  teamId?: string | null;
  subject: string;
  description: string;
  status: string;
  createdAt: string;
}

export interface ThreadContextInfo {
  threadId: string;
  messageCount: number;
  usage: {
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    cachedReadTokens: number;
    cachedWriteTokens: number;
  };
  settings: Record<string, unknown>;
}

const DEFAULT_BASE = 'http://127.0.0.1:8788';

export interface VoiceBackendOptionDto {
  id: string;
  name: string;
  providerType: string;
  modelId: string;
  isDefault: boolean;
  mode: string;
}

export interface VoiceLocalWhisperModelDto {
  id: string;
  fileName: string;
  label: string;
  description: string;
  sizeMb: number;
  recommended: boolean;
  installed: boolean;
  active: boolean;
}

export interface VoiceLocalWhisperStatusDto {
  installed: boolean;
  binaryPresent: boolean;
  modelPresent: boolean;
  modelName: string;
  activeModelId?: string;
  dir: string;
  running: boolean;
  downloading: boolean;
  downloadingModelId?: string | null;
  downloadProgress?: number | null;
  lastError?: string | null;
  models?: VoiceLocalWhisperModelDto[];
}

export interface KokoroVoiceDto {
  id: string;
  sid: number;
  label: string;
  language: string;
  gender: string;
  sampleText: string;
}

export interface KokoroTtsStatusDto {
  installed: boolean;
  runtimeInstalled: boolean;
  modelInstalled: boolean;
  downloading: boolean;
  downloadProgress?: number | null;
  downloadStage?: string | null;
  lastError?: string | null;
  sizeMb: number;
  dir: string;
  voices: KokoroVoiceDto[];
}

export interface EdgeVoiceDto {
  shortName: string;
  friendlyName: string;
  locale: string;
  gender: string;
}

export interface LocalVoicePackDto {
  id: string;
  label: string;
  language: string;
  langLabel: string;
  sampleText: string;
  sizeMb: number;
  installed: boolean;
  downloading: boolean;
  downloadProgress?: number | null;
  lastError?: string | null;
}

export interface LocalTtsStatusDto {
  runtimeInstalled: boolean;
  installedCount: number;
  dir: string;
  voices: LocalVoicePackDto[];
}

export interface VoiceCapabilitiesDto {
  sttAvailable: boolean;
  ttsAvailable: boolean;
  liveAvailable: boolean;
  sttBackends: VoiceBackendOptionDto[];
  ttsBackends: VoiceBackendOptionDto[];
  liveBackends: VoiceBackendOptionDto[];
  localWhisper?: VoiceLocalWhisperStatusDto;
  localTts?: LocalTtsStatusDto;
  kokoroTts?: KokoroTtsStatusDto;
}

export interface TranscribeAudioResp {
  text: string;
  providerId: string;
  providerName: string;
  modelId: string;
  mode: string;
  durationMs: number;
}

export function getApiBase(): string {
  const override = localStorage.getItem('vcore.apiBase');
  if (override) return override;
  // When opened via the Pairing Gateway (LAN IP, Cloudflare Tunnel, or custom domain)
  // in a browser or mobile WebView, talk to the same origin rather than 127.0.0.1:8788.
  if (typeof window !== 'undefined' && window.location) {
    const { protocol, hostname, port, origin } = window.location;
    const isTauri = Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
    const isViteDev = port === '5173' || port === '5174';
    const isHttp = protocol === 'http:' || protocol === 'https:';
    if (isHttp && !isTauri && !isViteDev && hostname !== 'tauri.localhost') {
      return origin;
    }
  }
  return DEFAULT_BASE;
}

export function getWsBase(): string {
  return getApiBase().replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
}

export async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const token = localStorage.getItem('vcore.accessToken');
  const pairToken = localStorage.getItem('vcore.pairToken');
  const authHeader: Record<string, string> = {};
  if (token) {
    authHeader.Authorization = `Bearer ${token}`;
  } else if (pairToken) {
    authHeader.Authorization = `Bearer ${pairToken}`;
  }
  if (pairToken) {
    authHeader['X-Vcore-Pair-Token'] = pairToken;
  }
  const res = await fetch(`${getApiBase()}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...authHeader, ...init?.headers },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

import {TranscriptCache} from './transcript-cache';
const transcriptCache=new TranscriptCache();
const transcriptIdentity=()=>JSON.stringify([getApiBase(),localStorage.getItem('vcore.accessToken'),localStorage.getItem('vcore.pairToken')]);
export type HistoryAnchor = { index:number; question:string; answer:string; messageId:string; createdAt:string };
export type HistorySlice = { rows: MessageDto[]; next:string|null; previous:string|null };
export type ToolDetail = { thread:string; message:string; ordinal:number; id:string };
function historyRequest<T>(thread:string, body:object) {
  return req<T>('/api/ai-cowork/threads/'+encodeURIComponent(thread)+'/history', {method:'POST', body:JSON.stringify(body)});
}
export const vcoreApi = {
  anchors: (thread:string,query='') => historyRequest<HistoryAnchor[]>(thread,{query}),
  historySlice: (thread:string,target:string) => historyRequest<HistorySlice>(thread,{target}),
  toolDetail: ({thread,message,ordinal,id}:ToolDetail) =>
    historyRequest<{result:unknown}>(thread,{target:message,ordinal,id}),
  health: () => req<{ ok: boolean; service: string; version: string; mode: AppMode }>('/health'),
  getMode: () => req<ModeStatus>('/api/mode'),
  setMode: (payload: { mode: AppMode; port?: number; joinUrl?: string; mdnsEnabled?: boolean }) =>
    req<ModeStatus>('/api/mode', { method: 'POST', body: JSON.stringify(payload) }),
  hostSetup: (payload: { username: string; displayName: string; password: string; port?: number }) =>
    req<UserDto & { accessToken?: string; refreshToken?: string }>('/api/auth/host-setup', { method: 'POST', body: JSON.stringify(payload) }),
  login: (payload: { username: string; password: string }) =>
    req<UserDto & { accessToken?: string; refreshToken?: string }>('/api/auth/login', { method: 'POST', body: JSON.stringify(payload) }),
  refreshAuth: (refreshToken: string) =>
    req<{ accessToken: string; refreshToken: string; user: UserDto }>('/api/auth/refresh', { method: 'POST', body: JSON.stringify({ refreshToken }) }),
  listAssistants: () => req<AssistantDto[]>('/api/ai-cowork/assistants'),
  createAssistant: (payload: {
    code: string;
    name: string;
    category?: string;
    description?: string;
    systemPrompt?: string;
    avatar?: string;
    agentAvatarId?: string | null;
    defaultPrompts?: string[];
    defaultSkills?: string[];
    defaultDisabledSkills?: string[];
    defaultMcpIds?: string[];
    defaultModelId?: string | null;
    toolPolicy?: AssistantToolPolicy | null;
    isActive?: boolean;
  }) => req<AssistantDto>('/api/ai-cowork/assistants', { method: 'POST', body: JSON.stringify(payload) }),
  updateAssistant: (
    id: string,
    payload: {
      code: string;
      name: string;
      category?: string;
      description?: string;
      systemPrompt?: string;
      avatar?: string;
      agentAvatarId?: string | null;
      defaultPrompts?: string[];
      defaultSkills?: string[];
      defaultDisabledSkills?: string[];
      defaultMcpIds?: string[];
      defaultModelId?: string | null;
      toolPolicy?: AssistantToolPolicy | null;
      isActive?: boolean;
    }
  ) => req<{ ok: boolean }>(`/api/ai-cowork/assistants/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  listToolsCatalog: () =>
    req<ToolCatalogItem[]>('/api/ai-cowork/tools/catalog').then((items) => {
      const seen = new Set<string>();
      return items.filter((t) => {
        if (seen.has(t.name)) return false;
        seen.add(t.name);
        return true;
      });
    }),
  resetAssistant: (id: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/assistants/${id}/reset`, { method: 'POST' }),
  deleteAssistant: (id: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/assistants/${id}`, { method: 'DELETE' }),
  listThreads: () => req<ThreadDto[]>('/api/ai-cowork/threads'),
  createThread: (payload: { title: string; threadType?: string; assistantCode?: string; workspaceKey?: string; projectId?: string; userIds?: string[]; settings?: Record<string, string | null> }) =>
    req<ThreadDto>('/api/ai-cowork/threads', { method: 'POST', body: JSON.stringify(payload) }),
  closeDirectThread: (id: string) =>
    req<{ ok: boolean; threadId: string }>(`/api/ai-cowork/threads/${id}/close`, { method: 'POST' }),
  postMessage: (
    threadId: string,
    payload: {
      content: string;
      senderName?: string;
      replyToId?: string;
      senderType?: 'user' | 'assistant';
      metadataJson?: Record<string, unknown>;
    },
  ) =>
    req<MessageDto>(`/api/ai-cowork/threads/${threadId}/messages`, { method: 'POST', body: JSON.stringify(payload) }),
  editMessage: (threadId: string, messageId: string, content: string) =>
    req<MessageDto>(`/api/ai-cowork/threads/${threadId}/messages/${messageId}`, {
      method: 'PATCH',
      body: JSON.stringify({ content }),
    }),
  deleteMessage: (threadId: string, messageId: string, scope: 'me' | 'everyone' = 'everyone') =>
    req<{
      ok: boolean;
      scope: 'me' | 'everyone';
      removedIds?: string[];
      softDeletedIds?: string[];
      deletedAt?: string;
    }>(`/api/ai-cowork/threads/${threadId}/messages/${messageId}?scope=${scope}`, {
      method: 'DELETE',
    }),
  deleteMessages: (threadId: string, messageIds: string[], scope: 'me' | 'everyone' = 'me') =>
    req<{
      ok: boolean;
      scope: 'me' | 'everyone';
      removedIds: string[];
      softDeletedIds: string[];
      deletedAt?: string;
    }>(`/api/ai-cowork/threads/${threadId}/messages/delete`, {
      method: 'POST',
      body: JSON.stringify({ messageIds, scope }),
    }),
  updateThread: (id: string, payload: { title?: string; workspaceKey?: string; archived?: boolean; assistantCode?: string; pinned?: boolean; projectId?: string; settings?: Record<string, unknown> }) =>
    req<ThreadDto>(`/api/ai-cowork/threads/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteThread: (id: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/threads/${id}`, { method: 'DELETE' }),
  listMessages: async (threadId:string, preview?:(rows:MessageDto[])=>void, window?:number, onOlder?:(older:boolean)=>void) => {
    const root='/api/ai-cowork/threads/'+encodeURIComponent(threadId);

    const account=transcriptIdentity();
    try{
      return await transcriptCache.load(account,window ? "preview:"+threadId : threadId,async (known,limit)=>{
        if(transcriptIdentity()!==account)throw new Error('Account changed');
        const page=await req<{order:[string,number][];rows:MessageDto[];more:boolean;older?:boolean}>(root+'/message-sync',{method:'POST',body:JSON.stringify({known,limit,window,min_turns:window ? 10 : 0,lazy_tools:!!window})});
        if (!page.more) onOlder?.(!!page.older);
        return page;
      },window ? undefined : preview);
    }catch(e){
      if(transcriptIdentity()!==account)throw e;
      const rows=await req<MessageDto[]>(root+'/messages');
      onOlder?.(false);
      return rows;
    }
  },
  searchMessages: (query:string)=>req<string[]>('/api/ai-cowork/message-search',{method:'POST',body:JSON.stringify({query})}),
  storageReport: ()=>req<Record<string,number>>('/api/ai-cowork/storage-report'),
  runAgent: (
    threadId: string,
    payload: {
      prompt?: string;
      teamAssistants?: string[];
      assistantCode?: string;
      providerId?: string;
      mode?: string;
      permissionMode?: string;
      thinkingLevel?: string;
      workspacePath?: string;
      replyToId?: string;
    }
  ) => req<{ started: boolean }>(`/api/ai-cowork/threads/${threadId}/agent/run`, { method: 'POST', body: JSON.stringify(payload) }),
  askSideQuestion: (threadId: string, question: string, providerId?: string) =>
    req<{ answer: string; model?: string }>(`/api/ai-cowork/threads/${threadId || '_global'}/btw`, {
      method: 'POST',
      body: JSON.stringify({ question, providerId: providerId || undefined }),
    }),
  stopAgent: (threadId: string) => req<{ stopped: boolean }>(`/api/ai-cowork/threads/${threadId}/stop`, { method: 'POST' }),
  listPendingQuestions: (threadId: string) =>
    req<{ questions: Array<{ questionId: string; threadId: string; questions: any[]; askedAt: number }> }>(
      `/api/ai-cowork/threads/${threadId}/questions/pending`,
    ),
  replyQuestion: (threadId: string, questionId: string, answers: string[][]) =>
    req<{ ok: boolean }>(`/api/ai-cowork/threads/${threadId}/questions/${questionId}/reply`, {
      method: 'POST',
      body: JSON.stringify({ answers }),
    }),
  dismissQuestion: (threadId: string, questionId: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/threads/${threadId}/questions/${questionId}/dismiss`, {
      method: 'POST',
    }),
  forwardMessages: (
    threadId: string,
    payload: { threadIds: string[]; messageIds: string[]; comment?: string }
  ) =>
    req<{ ok: boolean; count: number; messageCount: number }>(
      `/api/ai-cowork/threads/${threadId}/messages/forward`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  forkThread: (threadId: string, messageId: string) =>
    req<ThreadDto>(`/api/ai-cowork/threads/${threadId}/fork`, {
      method: 'POST',
      body: JSON.stringify({ messageId }),
    }),
  previewUndo: (threadId: string, messageId: string) =>
    req<{ hasCheckpoint: boolean; changedFiles: string[] }>(
      `/api/ai-cowork/threads/${threadId}/messages/${messageId}/undo/preview`,
    ),
  undoMessage: (threadId: string, messageId: string, revertFiles = true) =>
    req<{
      ok: boolean;
      deletedCount: number;
      canRedo?: boolean;
      filesReverted?: boolean;
      revertedMessage?: {
        id: string;
        senderType: string;
        senderName: string;
        content: string;
        createdAt: string;
      };
    }>(`/api/ai-cowork/threads/${threadId}/messages/${messageId}/undo`, {
      method: 'POST',
      body: JSON.stringify({ revertFiles }),
    }),
  redoStatus: (threadId: string) =>
    req<{ canRedo: boolean; messageId?: string; content?: string; filesReverted?: boolean }>(
      `/api/ai-cowork/threads/${threadId}/redo/status`,
    ),
  redoMessage: (threadId: string) =>
    req<{ ok: boolean; restoredCount: number; filesRestored?: boolean }>(
      `/api/ai-cowork/threads/${threadId}/redo`,
      { method: 'POST' },
    ),
  dismissRedo: (threadId: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/threads/${threadId}/redo/dismiss`, { method: 'POST' }),
  approvePlan: (threadId: string) => req<{ ok: boolean; mode: string }>(`/api/ai-cowork/threads/${threadId}/approve-plan`, { method: 'POST' }),
  listNotes: (threadId: string) => req<NoteDto[]>(`/api/ai-cowork/threads/${threadId}/knowledge/notes`),
  createNote: (threadId: string, body: string) => req<NoteDto>(`/api/ai-cowork/threads/${threadId}/knowledge/notes`, { method: 'POST', body: JSON.stringify({ body }) }),
  listTodos: (threadId: string) => req<TodoDto[]>(`/api/ai-cowork/threads/${threadId}/knowledge/todos`),
  createTodo: (threadId: string, text: string) => req<TodoDto>(`/api/ai-cowork/threads/${threadId}/knowledge/todos`, { method: 'POST', body: JSON.stringify({ text }) }),
  patchTodo: (threadId: string, todoId: string, completed: boolean, note?: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/threads/${threadId}/knowledge/todos/${todoId}`, { method: 'PATCH', body: JSON.stringify({ completed, note: note?.trim() ? note.trim() : undefined }) }),
  listPlans: (threadId: string) => req<PlanDto[]>(`/api/ai-cowork/threads/${threadId}/knowledge/plans`),
  createPlan: (threadId: string, title: string, body: string) =>
    req<PlanDto>(`/api/ai-cowork/threads/${threadId}/knowledge/plans`, { method: 'POST', body: JSON.stringify({ title, body }) }),
  listProviders: () => req<ProviderDto[]>('/api/ai-cowork/providers'),
  createProvider: (payload: ProviderUpsertPayload) =>
    req<ProviderDto>('/api/ai-cowork/providers', { method: 'POST', body: JSON.stringify(payload) }),
  updateProvider: (id: string, payload: ProviderUpsertPayload) =>
    req<ProviderDto>(`/api/ai-cowork/providers/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteProvider: (id: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/providers/${id}`, { method: 'DELETE' }),
  testProvider: (id: string) =>
    req<ProviderTestResult>(`/api/ai-cowork/providers/${id}/test`, { method: 'POST' }),
  testLiveProvider: (payload: ProviderUpsertPayload) =>
    req<ProviderTestResult>('/api/ai-cowork/providers/test-live', { method: 'POST', body: JSON.stringify(payload) }),
  discoverModels: (payload: { providerType?: string; baseUrl?: string; apiKey?: string; backendId?: string; groupId?: string; oauthAttemptId?: string; customHeaders?: Record<string, string> }) =>
    req<{ models: string[]; detailedModels?: DiscoveredModelDto[] }>('/api/ai-cowork/providers/discover-models', { method: 'POST', body: JSON.stringify(payload) }),
  getAntigravityStatus: () =>
    req<{ installed: boolean; path?: string | null; version?: string | null; installHint?: string | null }>(
      '/api/ai-cowork/providers/antigravity/status',
    ),
  getCliAgentStatus: (providerType: string) =>
    req<CliAgentStatusDto>(`/api/ai-cowork/providers/cli-agent/${encodeURIComponent(providerType)}/status`),
  startAntigravityInstall: () =>
    req<AntigravityInstallState>('/api/ai-cowork/providers/antigravity/install', { method: 'POST' }),
  getAntigravityInstallStatus: () =>
    req<AntigravityInstallState>('/api/ai-cowork/providers/antigravity/install-status'),
  getAntigravityUsage: () =>
    req<{
      installed: boolean;
      available: boolean;
      groups: Array<{
        name: string;
        items: Array<{
          label: string;
          remainingPercent: number;
          resetAt?: string | null;
          resetText?: string | null;
        }>;
      }>;
      raw?: string | null;
      error?: string | null;
    }>('/api/ai-cowork/providers/antigravity/usage'),
  getCodexQuota: (backendId: string) =>
    req<{
      quota: {
        observedAt: number;
        primary: { used: number; minutes: number | null; resetAt: number | null } | null;
        secondary: { used: number; minutes: number | null; resetAt: number | null } | null;
      } | null;
    }>(`/api/ai-cowork/ai-backends/${encodeURIComponent(backendId)}/codex-quota`),
  modelDefaults: (providerType: string, modelId: string) =>
    req<ModelDefaultsDto>(
      `/api/ai-cowork/model-defaults?providerType=${encodeURIComponent(providerType)}&modelId=${encodeURIComponent(modelId)}`,
    ),
  oauthStart: (providerType: string) =>
    req<OAuthStartResult>('/api/ai-cowork/oauth/start', { method: 'POST', body: JSON.stringify({ providerType }) }),
  oauthStatus: (attemptId: string) =>
    req<OAuthStatusResult>(`/api/ai-cowork/oauth/status/${encodeURIComponent(attemptId)}`),
  oauthSubmitCode: (attemptId: string, code: string) =>
    req<OAuthStatusResult>('/api/ai-cowork/oauth/code', { method: 'POST', body: JSON.stringify({ attemptId, code }) }),
  oauthCancel: (attemptId: string) =>
    req<{ ok: boolean }>('/api/ai-cowork/oauth/cancel', { method: 'POST', body: JSON.stringify({ attemptId }) }),
  listProviderGroups: () => req<ProviderGroupDto[]>('/api/ai-cowork/provider-groups'),
  createProviderGroup: (payload: ProviderGroupUpsertPayload) =>
    req<ProviderGroupDto>('/api/ai-cowork/provider-groups', { method: 'POST', body: JSON.stringify(payload) }),
  updateProviderGroup: (id: string, payload: ProviderGroupUpsertPayload) =>
    req<ProviderGroupDto>(`/api/ai-cowork/provider-groups/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteProviderGroup: (id: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/provider-groups/${id}`, { method: 'DELETE' }),
  syncProviderGroup: (id: string, payload: { models: SyncModelInput[]; removeMissing?: boolean }) =>
    req<ProviderGroupDto>(`/api/ai-cowork/provider-groups/${id}/sync`, { method: 'POST', body: JSON.stringify(payload) }),
  refreshOpenCodeFreeGroup: (id: string) =>
    req<{
      ok: boolean;
      groupId: string;
      added: number;
      updated: number;
      removed: number;
      total: number;
      group: ProviderGroupDto;
    }>(`/api/ai-cowork/provider-groups/${id}/refresh-free`, { method: 'POST' }),
  listThinkingProfiles: () => req<ThinkingProfileDto[]>('/api/ai-cowork/thinking-profiles'),
  listUsers: () => req<UserDto[]>('/api/ai-cowork/users'),
  createUser: (payload: { username: string; displayName: string; password: string; isAdmin?: boolean }) =>
    req<UserDto>('/api/ai-cowork/users', { method: 'POST', body: JSON.stringify(payload) }),
  updateUser: (id: string, payload: { sceneAvatarId?: string; displayName?: string; username?: string; nickname?: string; email?: string; phone?: string; bio?: string; presenceMessage?: string; avatarUrl?: string; isActive?: boolean; isAdmin?: boolean; password?: string }) =>
    req<UserDto>(`/api/ai-cowork/users/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteUser: (id: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/users/${id}`, { method: 'DELETE' }),
  /** Discord-style presence of one user (web cowork `/ai-cowork/presence` parity). */
  getPresence: (userId: string) =>
    req<PresenceSnapshot>(`/api/ai-cowork/presence/${encodeURIComponent(userId)}`),
  /** Set the manual status and/or the custom status message. `message` and
   *  `expiresInMinutes` are tri-state: absent leaves the stored value alone,
   *  `message: null` clears it, `expiresInMinutes: 0` means "never expires". */
  setPresence: (userId: string, payload: { status?: ManualPresenceStatus; message?: string | null; expiresInMinutes?: number }) =>
    req<PresenceSnapshot>(`/api/ai-cowork/presence/${encodeURIComponent(userId)}`, { method: 'PUT', body: JSON.stringify(payload) }),

  // Terminal & Run Task
  listShells: () => req<ShellProfile[]>('/api/ai-cowork/terminal/shells'),
  listTerminalSessions: (threadId?: string) => req<TerminalSessionInfo[]>('/api/ai-cowork/terminal/sessions' + (threadId ? '?threadId='+encodeURIComponent(threadId) : '')),
  backgroundTerminal: (id:string) => req<TerminalSessionInfo>('/api/ai-cowork/terminal/sessions/'+encodeURIComponent(id)+'/background',{method:'POST'}),
  continueTerminal: (id:string) => req<{ ok: boolean; sessionId: string }>('/api/ai-cowork/terminal/sessions/'+encodeURIComponent(id)+'/continue',{method:'POST'}),
  terminalSessionOutput: (id:string, maxChars = 4000) =>
    req<{ sessionId: string; output: string; offset: number; truncated: boolean; running: boolean; exitCode?: number | null; background: boolean; interactive: boolean; title?: string; command?: string | null; cwd?: string; shell?: string; exited?: boolean }>(
      `/api/ai-cowork/terminal/sessions/${encodeURIComponent(id)}/output?maxChars=${maxChars}`,
    ),
  createTerminalSession: (payload: { threadId?:string; background?:boolean; cwd?: string; shell?: string; cols?: number; rows?: number; command?: string; taskLabel?: string }) =>
    req<TerminalSessionInfo>('/api/ai-cowork/terminal/sessions', { method: 'POST', body: JSON.stringify(payload) }),
  killTerminalSession: (sessionId: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/terminal/sessions/${sessionId}`, { method: 'DELETE' }),
  listTasks: (threadId: string) => req<TaskDiscoveryResult>(`/api/ai-cowork/threads/${threadId}/tasks`),
  runTask: (threadId: string, payload: { source?:string; label: string; inputs?: Record<string, string>; shell?: string }) =>
    req<TerminalSessionInfo>(`/api/ai-cowork/threads/${threadId}/tasks/run`, { method: 'POST', body: JSON.stringify(payload) }),

  // Workspace Explorer & Search
  workspaceBrowse: (path?: string) =>
    req<WorkspaceBrowseResult>(`/api/ai-cowork/workspace/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`),
  getThreadWorkspace: (threadId: string) =>
    req<ThreadWorkspaceInfo>(`/api/ai-cowork/threads/${threadId}/workspace`),
  fsTree: (threadId: string, path = '') =>
    req<{ root: string; path: string; entries: FsEntryDto[] }>(`/api/ai-cowork/threads/${threadId}/fs/tree?path=${encodeURIComponent(path)}`),
  fsRead: (threadId: string, path: string) =>
    req<{ path: string; size: number; revision:string; isBinary: boolean; content: string }>(`/api/ai-cowork/threads/${threadId}/fs/read?path=${encodeURIComponent(path)}`),
  fsWrite: (threadId: string, path: string, content: string, revision:string) =>
    req<{ ok: boolean; path: string; bytes: number }>(`/api/ai-cowork/threads/${threadId}/fs/write`, { method: 'POST', body: JSON.stringify({ path, content,revision }) }),
  fsMkdir: (threadId: string, path: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/threads/${threadId}/fs/mkdir`, { method: 'POST', body: JSON.stringify({ path }) }),
  fsRename: (threadId: string, from: string, to: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/threads/${threadId}/fs/rename`, { method: 'POST', body: JSON.stringify({ from, to }) }),
  fsDelete: (threadId: string, path: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/threads/${threadId}/fs/delete?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),
  fsSearch: (threadId: string, q: string, glob?: string) =>
    req<FsSearchHit[]>(`/api/ai-cowork/threads/${threadId}/fs/search?q=${encodeURIComponent(q)}${glob ? `&glob=${encodeURIComponent(glob)}` : ''}`),
  /** Resolve a bare/partial chat filename to the real workspace path. */
  fsResolve: (threadId: string, path: string) =>
    req<{ path: string; resolved: boolean; matches: number }>(`/api/ai-cowork/threads/${threadId}/fs/resolve?path=${encodeURIComponent(path)}`),
  fmFind: (
    threadId: string,
    params: {
      q: string;
      regex?: boolean;
      caseSensitive?: boolean;
      wholeWord?: boolean;
      include?: string;
      exclude?: string;
      respectIgnore?: boolean;
      limit?: number;
    },
  ) => {
    const sp = new URLSearchParams({ q: params.q, limit: String(params.limit ?? 500) });
    if (params.caseSensitive) sp.set('caseSensitive', 'true');
    if (params.wholeWord) sp.set('wholeWord', 'true');
    if (params.regex) sp.set('regex', 'true');
    if (params.include?.trim()) sp.set('include', params.include.trim());
    if (params.exclude?.trim()) sp.set('exclude', params.exclude.trim());
    if (params.respectIgnore === false) sp.set('respectIgnore', 'false');
    return req<{
      query: string;
      total: number;
      truncated: boolean;
      groups: Array<{
        path: string;
        name: string;
        matches: Array<{ lineNumber: number; line: string }>;
      }>;
    }>(`/api/ai-cowork/threads/${threadId}/fm/find?${sp.toString()}`);
  },
  fmReplace: (
    threadId: string,
    body: {
      query: string;
      replace: string;
      regex?: boolean;
      caseSensitive?: boolean;
      wholeWord?: boolean;
      preserveCase?: boolean;
      include?: string;
      exclude?: string;
      respectIgnore?: boolean;
      paths?: string[];
      path?: string;
      line?: number;
    },
  ) =>
    req<{
      filesChanged: number;
      replacements: number;
      errors: Array<{ path: string; error: string }>;
    }>(`/api/ai-cowork/threads/${threadId}/fm/replace`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Git Source Control
  scStatus: (threadId: string) => req<GitStatus>(`/api/ai-cowork/threads/${threadId}/sc/status`),
  agentCheckouts: (threadId: string) =>
    req<AgentCheckout[]>('/api/ai-cowork/threads/' + threadId + '/subagent-checkouts'),
  mergeCheckouts: (threadId: string, ids: string[], digest?: string) =>
    req<MergeResult>('/api/ai-cowork/threads/' + threadId + '/subagent-checkouts', {
      method: 'POST', body: JSON.stringify({ ids, digest }),
    }),
  benchmark: (threadId: string, ids: string[], prompt: string, expected: string) =>
    req<BenchmarkResult[]>('/api/ai-cowork/threads/' + threadId + '/benchmark', {
      method: 'POST', body: JSON.stringify({ ids, prompt, expected }),
    }),
  scWorktree: (threadId: string) =>
    req<ThreadDto>('/api/ai-cowork/threads/' + threadId + '/sc/worktree', { method: 'POST' }),
  scInit: (threadId: string) => req<GitStatus>(`/api/ai-cowork/threads/${threadId}/sc/init`, { method: 'POST' }),
  scDiff: (threadId: string, path: string, staged = false) =>
    req<GitDiff>(`/api/ai-cowork/threads/${threadId}/sc/diff?path=${encodeURIComponent(path)}&staged=${staged}`),
  scStage: (threadId: string, paths: string[]) =>
    req<GitStatus>(`/api/ai-cowork/threads/${threadId}/sc/stage`, { method: 'POST', body: JSON.stringify({ paths }) }),
  scUnstage: (threadId: string, paths: string[]) =>
    req<GitStatus>(`/api/ai-cowork/threads/${threadId}/sc/unstage`, { method: 'POST', body: JSON.stringify({ paths }) }),
  scDiscard: (threadId: string, paths: string[]) =>
    req<GitStatus>(`/api/ai-cowork/threads/${threadId}/sc/discard`, { method: 'POST', body: JSON.stringify({ paths }) }),
  scCommit: (threadId: string, message: string) =>
    req<{ ok: boolean; output: string }>(`/api/ai-cowork/threads/${threadId}/sc/commit`, { method: 'POST', body: JSON.stringify({ message }) }),
  scCommitAmend: (threadId: string, message?: string) =>
    req<{ ok: boolean; output: string }>(`/api/ai-cowork/threads/${threadId}/sc/commit-amend`, { method: 'POST', body: JSON.stringify({ message: message || null }) }),
  scLog: (threadId: string, limit = 80, branches?: string[]) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (branches && branches.length > 0) q.set('branches', branches.join(','));
    return req<GitCommit[]>(`/api/ai-cowork/threads/${threadId}/sc/log?${q.toString()}`);
  },
  scCommitFiles: (threadId: string, hash: string) =>
    req<GitCommitFile[]>(`/api/ai-cowork/threads/${threadId}/sc/commit-files?hash=${encodeURIComponent(hash)}`),
  scCommitDiff: (threadId: string, hash: string, path: string) =>
    req<GitDiff>(`/api/ai-cowork/threads/${threadId}/sc/commit-diff?hash=${encodeURIComponent(hash)}&path=${encodeURIComponent(path)}`),
  scBranches: (threadId: string) =>
    req<GitBranchInfo[]>(`/api/ai-cowork/threads/${threadId}/sc/branches`),
  scCreateBranch: (threadId: string, name: string, checkout = true) =>
    req<GitStatus>(`/api/ai-cowork/threads/${threadId}/sc/branch/create`, { method: 'POST', body: JSON.stringify({ name, checkout }) }),
  scSwitchBranch: (threadId: string, name: string) =>
    req<GitStatus>(`/api/ai-cowork/threads/${threadId}/sc/branch/switch`, { method: 'POST', body: JSON.stringify({ name }) }),
  scDeleteBranch: (threadId: string, name: string, force = false) =>
    req<GitStatus>(`/api/ai-cowork/threads/${threadId}/sc/branch/delete`, { method: 'POST', body: JSON.stringify({ name, force }) }),
  scMerge: (threadId: string, target: string) =>
    req<{ ok: boolean; output: string }>(`/api/ai-cowork/threads/${threadId}/sc/merge`, { method: 'POST', body: JSON.stringify({ target }) }),
  scRemoteSet: (threadId: string, url: string, name = 'origin') =>
    req<GitStatus>(`/api/ai-cowork/threads/${threadId}/sc/remote/set`, { method: 'POST', body: JSON.stringify({ name, url }) }),
  scRemoteRemove: (threadId: string, name = 'origin') =>
    req<GitStatus>(`/api/ai-cowork/threads/${threadId}/sc/remote/remove`, { method: 'POST', body: JSON.stringify({ name }) }),
  scRemoveRepo: (threadId: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/threads/${threadId}/sc/remove-repo`, { method: 'POST' }),
  scFetch: (threadId: string) => req<{ ok: boolean; output: string }>(`/api/ai-cowork/threads/${threadId}/sc/fetch`, { method: 'POST' }),
  scPull: (threadId: string) => req<{ ok: boolean; output: string }>(`/api/ai-cowork/threads/${threadId}/sc/pull`, { method: 'POST' }),
  scPush: (threadId: string) => req<{ ok: boolean; output: string }>(`/api/ai-cowork/threads/${threadId}/sc/push`, { method: 'POST' }),
  scSync: (threadId: string) => req<{ ok: boolean; output: string }>(`/api/ai-cowork/threads/${threadId}/sc/sync`, { method: 'POST' }),
  getGitCredential: () => req<GitCredentialInfo | null>('/api/ai-cowork/git-credential'),
  saveGitCredential: (payload: {
    provider?: string;
    host?: string;
    token: string;
    defaultOwner?: string | null;
    defaultRepo?: string | null;
  }) =>
    req<GitCredentialInfo>('/api/ai-cowork/git-credential', { method: 'PUT', body: JSON.stringify(payload) }),
  deleteGitCredential: () => req<{ ok: boolean }>('/api/ai-cowork/git-credential', { method: 'DELETE' }),
  gitOauthStatus: () => req<GitOAuthStatus>('/api/ai-cowork/git-oauth/status'),
  gitOauthStart: () =>
    req<GitOAuthStartResult>('/api/ai-cowork/git-oauth/start', { method: 'POST', body: '{}' }),
  gitOauthPoll: (deviceCode: string) =>
    req<GitOAuthPollResult>('/api/ai-cowork/git-oauth/poll', {
      method: 'POST',
      body: JSON.stringify({ deviceCode }),
    }),
  scClone: (threadId: string, url: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/threads/${threadId}/sc/clone`, {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  scGitBinding: (threadId: string) =>
    req<GitBindingState>(`/api/ai-cowork/threads/${threadId}/sc/git-binding`),
  scApplyGitBinding: (threadId: string, payload: { transport: GitBindingTransport; sshKeyPath?: string }) =>
    req<GitBindingState>(`/api/ai-cowork/threads/${threadId}/sc/git-binding`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  scRemoveGitBinding: (threadId: string) =>
    req<GitBindingState>(`/api/ai-cowork/threads/${threadId}/sc/git-binding`, { method: 'DELETE' }),
  scGitLoginState: (threadId: string, host?: string) =>
    req<GitMachineLoginState>(
      `/api/ai-cowork/threads/${threadId}/sc/git-login${host ? `?host=${encodeURIComponent(host)}` : ''}`,
    ),
  scGitLogin: (threadId: string, payload: { from?: 'account' | 'token'; token?: string; host?: string; username?: string }) =>
    req<GitMachineLoginState>(`/api/ai-cowork/threads/${threadId}/sc/git-login`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  scGitLogout: (threadId: string, host?: string) =>
    req<GitMachineLoginState>(
      `/api/ai-cowork/threads/${threadId}/sc/git-login${host ? `?host=${encodeURIComponent(host)}` : ''}`,
      { method: 'DELETE' },
    ),

  // Remote Workspaces & Dual Browser
  listRemoteWorkspaces: () => req<RemoteWorkspaceDto[]>('/api/ai-cowork/remote-workspaces'),
  createRemoteWorkspace: (payload: {
    name: string;
    transport: 'exe' | 'ssh';
    baseUrl?: string;
    token?: string;
    sshHost?: string;
    sshPort?: number;
    sshUsername?: string;
    sshAuthMode?: 'key' | 'password';
    sshAuth?: string;
  }) => req<{ workspace: RemoteWorkspaceDto; plainToken: string }>('/api/ai-cowork/remote-workspaces', { method: 'POST', body: JSON.stringify(payload) }),
  updateRemoteWorkspace: (
    id: string,
    payload: {
      name?: string;
      transport?: 'exe' | 'ssh';
      baseUrl?: string;
      token?: string;
      sshHost?: string;
      sshPort?: number;
      sshUsername?: string;
      sshAuthMode?: 'key' | 'password';
      sshAuth?: string;
    },
  ) =>
    req<RemoteWorkspaceDto>(`/api/ai-cowork/remote-workspaces/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteRemoteWorkspace: (id: string) => req<{ ok: boolean }>(`/api/ai-cowork/remote-workspaces/${id}`, { method: 'DELETE' }),
  testRemoteWorkspace: (id: string) => req<RemoteProbeResult>(`/api/ai-cowork/remote-workspaces/${id}/test`, { method: 'POST' }),
  regenerateRemoteToken: (id: string) => req<{ ok: boolean; plainToken: string }>(`/api/ai-cowork/remote-workspaces/${id}/regenerate-token`, { method: 'POST' }),
  trustRemoteHostKey: (id: string, hostKey: string) =>
    req<RemoteWorkspaceDto>(`/api/ai-cowork/remote-workspaces/${id}/host-key/trust`, { method: 'POST', body: JSON.stringify({ hostKey }) }),
  getLocalAgent: () => req<LocalAgentStatus>('/api/ai-cowork/local-agent'),
  setLocalAgent: (enabled: boolean, port?: number) =>
    req<LocalAgentStatus>('/api/ai-cowork/local-agent', { method: 'POST', body: JSON.stringify({ enabled, port }) }),
  getBrowserState: (threadId: string) => req<ThreadBrowserState>(`/api/ai-cowork/threads/${threadId}/browser/state`),
  openBrowser: (threadId: string, payload: { url?: string; lane?: string; remoteWorkspaceId?: string }) =>
    req<ThreadBrowserState>(`/api/ai-cowork/threads/${threadId}/browser/open`, { method: 'POST', body: JSON.stringify(payload) }),
  gotoBrowser: (threadId: string, url: string) =>
    req<ThreadBrowserState>(`/api/ai-cowork/threads/${threadId}/browser/goto`, { method: 'POST', body: JSON.stringify({ url }) }),
  closeBrowser: (threadId: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/threads/${threadId}/browser/close`, { method: 'POST' }),

  // Virtual Office (Auto 24-seat), Pixel Avatar V3, Sharing & Maintenance
  listRooms: () => req<RoomDto[]>('/api/ai-cowork/rooms'),
  createRoom: (payload: { name: string; kind?: 'NORMAL' | 'TEAM'; visibility?: string }) =>
    req<RoomDto>('/api/ai-cowork/rooms', { method: 'POST', body: JSON.stringify(payload) }),
  joinRoom: (roomId: string, userId?: string) =>
    req<RoomMemberDto[]>(`/api/ai-cowork/rooms/${roomId}/join`, { method: 'POST', body: JSON.stringify({ userId }) }),
  leaveRoom: (roomId: string, userId?: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/rooms/${roomId}/leave`, { method: 'POST', body: JSON.stringify({ userId }) }),
  listRoomMembers: (roomId: string) => req<RoomMemberDto[]>(`/api/ai-cowork/rooms/${roomId}/members`),
  listRoomPositions: (roomId: string) => req<ResidentPositionDto[]>(`/api/ai-cowork/rooms/${roomId}/positions`),
  upsertRoomPosition: (roomId: string, payload: { userId?: string; x: number; y: number; facing?: string }) =>
    req<ResidentPositionDto>(`/api/ai-cowork/rooms/${roomId}/positions`, { method: 'POST', body: JSON.stringify(payload) }),
  getRoomAudio: (roomId: string) => req<RoomAudioStateDto>(`/api/ai-cowork/rooms/${roomId}/audio`),
  updateRoomAudio: (roomId: string, payload: { playing?: boolean; trackId?: string; mode?: string }) =>
    req<RoomAudioStateDto>(`/api/ai-cowork/rooms/${roomId}/audio`, { method: 'POST', body: JSON.stringify(payload) }),
  listAvatars: () => req<AvatarDto[]>('/api/ai-cowork/avatars'),
  createAvatar: (payload: { name: string; paletteJson: Record<string, unknown> }) =>
    req<AvatarDto>('/api/ai-cowork/avatars', { method: 'POST', body: JSON.stringify(payload) }),
  updateAvatar: (id: string, payload: { name?: string; paletteJson?: Record<string, unknown> }) =>
    req<AvatarDto>(`/api/ai-cowork/avatars/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteAvatar: (id: string) => req<{ ok: boolean }>(`/api/ai-cowork/avatars/${id}`, { method: 'DELETE' }),
  /** Fill an avatar palette from a text prompt (+ optional reference image) -
   *  Cowork web `/agent-visual/avatars/generate-palette` parity. */
  generateAvatarPalette: (payload: { backendId: string; prompt: string; referenceImage?: string }, signal?: AbortSignal) =>
    req<Record<string, string>>('/api/agent-visual/avatars/generate-palette', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),
  listShares: () => req<ShareGrantDto[]>('/api/ai-cowork/shares'),
  createShare: (payload: { resourceType: string; resourceId: string; subjectType: string; subjectId?: string }) =>
    req<ShareGrantDto>('/api/ai-cowork/shares', { method: 'POST', body: JSON.stringify(payload) }),
  deleteShare: (id: string) => req<{ ok: boolean }>(`/api/ai-cowork/shares/${id}`, { method: 'DELETE' }),
  getMaintenanceStatus: () => req<MaintenanceStatus>('/api/ai-cowork/maintenance/status'),
  runMaintenanceSweep: () => req<MaintenanceStatus>('/api/ai-cowork/maintenance/sweep', { method: 'POST' }),

  // Phase 3: Skills, MCP, ACP, Vault, Workflows, Scheduler, Artifacts & Channels
  listSkills: (withCommands = true) =>
    req<SkillDto[]>(`/api/ai-cowork/skills${withCommands ? '?withCommands=1' : ''}`),
  createSkill: (payload: {
    name: string;
    description: string;
    content: string;
    isAutoInject?: boolean;
    autoInjectScope?: 'both' | 'local' | 'remote';
  }) =>
    req<SkillDto>('/api/ai-cowork/skills', { method: 'POST', body: JSON.stringify(payload) }),
  updateSkill: (
    id: string,
    payload: {
      name?: string;
      description?: string;
      content?: string;
      isAutoInject?: boolean;
      autoInjectScope?: 'both' | 'local' | 'remote';
    },
  ) =>
    req<SkillDto>(`/api/ai-cowork/skills/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteSkill: (id: string) => req<{ ok: boolean }>(`/api/ai-cowork/skills/${id}`, { method: 'DELETE' }),
  duplicateSkill: (id: string) => req<SkillDto>(`/api/ai-cowork/skills/${id}/duplicate`, { method: 'POST' }),
  materializeSkill: (id: string) => req<{ ok: boolean; path: string }>(`/api/ai-cowork/skills/${id}/materialize`, { method: 'POST' }),
  listSkillCommands: (id: string, withBody = true) =>
    req<SkillCommandInfo[]>(`/api/ai-cowork/skills/${id}/commands?withBody=${withBody ? '1' : '0'}`),
  writeSkillCommand: (
    id: string,
    payload: { name: string; description?: string; argumentHint?: string | null; aliases?: string[]; body: string },
  ) =>
    req<SkillCommandInfo>(`/api/ai-cowork/skills/${id}/commands`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteSkillCommand: (id: string, name: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/skills/${id}/commands/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }),
  uploadSkillFiles: (id: string, dir: string, files: Array<{ name: string; data: string }>) =>
    req<{ ok: boolean; uploaded: number }>(`/api/ai-cowork/skills/${id}/files/upload`, {
      method: 'POST',
      body: JSON.stringify({ dir, files }),
    }),
  moveSkillFile: (id: string, from: string, to: string) =>
    req<{ ok: boolean; path: string }>(`/api/ai-cowork/skills/${id}/files/move`, {
      method: 'POST',
      body: JSON.stringify({ from, to }),
    }),
  importSkillGithub: (payload: { url: string; name?: string; token?: string }) =>
    req<SkillDto>('/api/ai-cowork/skills/import-github', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  importSkillFolder: (payload: { path: string; name?: string }) =>
    req<SkillDto>('/api/ai-cowork/skills/import-folder', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listMcpTemplates: () => req<McpTemplateDto[]>('/api/ai-cowork/mcp/templates'),
  listMcpServers: () => req<McpServerDto[]>('/api/ai-cowork/mcp'),
  createMcpServer: (payload: {
    name: string;
    transport: string;
    role?: string;
    url?: string;
    command?: string;
    args?: string[];
    headers?: Record<string, string>;
  }) => req<McpServerDto>('/api/ai-cowork/mcp', { method: 'POST', body: JSON.stringify(payload) }),
  updateMcpServer: (
    id: string,
    payload: {
      name?: string;
      transport?: string;
      role?: string;
      url?: string;
      command?: string;
      args?: string[];
      headers?: Record<string, string>;
      isActive?: boolean;
    }
  ) => req<McpServerDto>(`/api/ai-cowork/mcp/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteMcpServer: (id: string) => req<{ ok: boolean }>(`/api/ai-cowork/mcp/${id}`, { method: 'DELETE' }),
  probeMcpServer: (id: string) => req<{ ok: boolean; error?: string; rpc?: unknown }>(`/api/ai-cowork/mcp/${id}/probe`, { method: 'POST' }),
  getAcpInfo: () => req<{ protocolVersion: string; serverName: string; methods: string[] }>('/api/ai-cowork/acp/info'),
  listCredentials: () => req<CredentialDto[]>('/api/ai-cowork/credentials'),
  upsertCredential: (payload: { code: string; data: Record<string, string>; allowedHosts: string[] }) =>
    req<CredentialDto>('/api/ai-cowork/credentials', { method: 'POST', body: JSON.stringify(payload) }),
  deleteCredential: (id: string) => req<{ ok: boolean }>(`/api/ai-cowork/credentials/${id}`, { method: 'DELETE' }),
  listWorkflows: () => req<WorkflowDto[]>('/api/ai-cowork/workflows'),
  createWorkflow: (payload: {
    name: string;
    description?: string;
    cronExpression?: string;
    definitionJson: { nodes: WorkflowNode[]; edges: WorkflowEdge[] };
  }) => req<WorkflowDto>('/api/ai-cowork/workflows', { method: 'POST', body: JSON.stringify(payload) }),
  updateWorkflow: (
    id: string,
    payload: {
      name?: string;
      description?: string;
      cronExpression?: string;
      isActive?: boolean;
      definitionJson?: { nodes: WorkflowNode[]; edges: WorkflowEdge[] };
    }
  ) => req<WorkflowDto>(`/api/ai-cowork/workflows/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  runWorkflow: (id: string, dryRun: boolean) =>
    req<WorkflowRunResponse>(`/api/ai-cowork/workflows/${id}/run`, { method: 'POST', body: JSON.stringify({ input: {}, dryRun }) }),
  deleteWorkflow: (id: string) => req<{ ok: boolean }>(`/api/ai-cowork/workflows/${id}`, { method: 'DELETE' }),
  listAutomations: () => req<AutomationDto[]>('/api/ai-cowork/automations'),
  createAutomation: (payload: CreateAutomationPayload) =>
    req<AutomationDto>('/api/ai-cowork/automations', { method: 'POST', body: JSON.stringify(payload) }),
  updateAutomation: (id: string, payload: Partial<CreateAutomationPayload> & { status?: string }) =>
    req<AutomationDto>(`/api/ai-cowork/automations/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteAutomation: (id: string) => req<{ ok: boolean }>(`/api/ai-cowork/automations/${id}`, { method: 'DELETE' }),
  pauseAutomation: (id: string) => req<AutomationDto>(`/api/ai-cowork/automations/${id}/pause`, { method: 'POST' }),
  resumeAutomation: (id: string) => req<AutomationDto>(`/api/ai-cowork/automations/${id}/resume`, { method: 'POST' }),
  runAutomation: (id: string, input: Record<string, unknown> = {}) =>
    req<{ ok: boolean; runId: string }>(`/api/ai-cowork/automations/${id}/run`, { method: 'POST', body: JSON.stringify({ input }) }),
  listAutomationRuns: (id: string) => req<AutomationRunDto[]>(`/api/ai-cowork/automations/${id}/runs`),
  emitAutomationEvent: (event: string, payload: Record<string, unknown> = {}) =>
    req<{ matched: number; triggered: string[] }>('/api/ai-cowork/automations/events', { method: 'POST', body: JSON.stringify({ event, payload }) }),
  listScheduledTasks: () => req<ScheduledTaskDto[]>('/api/ai-cowork/scheduled-tasks'),
  createScheduledTask: (payload: { threadId: string; name: string; cronExpression: string; prompt: string }) =>
    req<ScheduledTaskDto>('/api/ai-cowork/scheduled-tasks', { method: 'POST', body: JSON.stringify(payload) }),
  toggleScheduledTask: (id: string, isActive: boolean) =>
    req<{ ok: boolean }>(`/api/ai-cowork/scheduled-tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ isActive }) }),
  deleteScheduledTask: (id: string) => req<{ ok: boolean }>(`/api/ai-cowork/scheduled-tasks/${id}`, { method: 'DELETE' }),
  listArtifacts: () => req<ArtifactDto[]>('/api/ai-cowork/artifacts'),
  createArtifact: (payload: { title: string; alias?: string; kind?: string; htmlContent?: string }) =>
    req<ArtifactDto>('/api/ai-cowork/artifacts', { method: 'POST', body: JSON.stringify(payload) }),
  releaseArtifact: (id: string) => req<ArtifactDto>(`/api/ai-cowork/artifacts/${id}/release`, { method: 'POST' }),
  deleteArtifact: (id: string) => req<{ ok: boolean }>(`/api/ai-cowork/artifacts/${id}`, { method: 'DELETE' }),
  listChannels: () => req<ChannelDto[]>('/api/ai-cowork/channels'),
  createChannel: (payload: { name: string; platform: string }) =>
    req<ChannelDto>('/api/ai-cowork/channels', { method: 'POST', body: JSON.stringify(payload) }),
  deleteChannel: (id: string) => req<{ ok: boolean }>(`/api/ai-cowork/channels/${id}`, { method: 'DELETE' }),

  // VCORE Dec 17 Parity: Preview Token, Teams Board, Context, Compact, Search, Updates
  getPreviewToken: (threadId: string) =>
    req<{ token: string; expiresAt: number }>(`/api/ai-cowork/threads/${threadId}/fm/preview-token`),
  getThreadContext: (threadId: string) => req<ThreadContextInfo>(`/api/ai-cowork/threads/${threadId}/context`),
  compactThread: (threadId: string) => req<{ ok: boolean; compactedCount: number }>(`/api/ai-cowork/threads/${threadId}/compact`, { method: 'POST' }),
  clearThreadMessages: (threadId: string) => req<{ ok: boolean; deletedCount: number }>(`/api/ai-cowork/threads/${threadId}/clear`, { method: 'POST' }),
  searchThreadMessages: (threadId: string, q: string) =>
    req<Array<{ id: string; senderName: string; content: string; createdAt: string }>>(`/api/ai-cowork/threads/${threadId}/messages/search?q=${encodeURIComponent(q)}`),
  listTeams: () => req<TeamDto[]>('/api/ai-cowork/teams'),
  createTeam: (payload: { workspace?: string; name: string; description?: string }) =>
    req<TeamDto>('/api/ai-cowork/teams', { method: 'POST', body: JSON.stringify(payload) }),
  listProjects: () => req<ProjectDto[]>('/api/ai-cowork/projects'),
  createProject: (payload: UpsertProjectPayload) =>
    req<ProjectDto>('/api/ai-cowork/projects', { method: 'POST', body: JSON.stringify(payload) }),
  updateProject: (id: string, payload: UpsertProjectPayload) =>
    req<ProjectDto>(`/api/ai-cowork/projects/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  detectProjectIcon: (id: string) =>
    req<ProjectDto>(`/api/ai-cowork/projects/${id}/detect-icon`, { method: 'POST' }),
  reorderProjects: (ids: string[]) =>
    req<{ ok: boolean }>('/api/ai-cowork/projects/reorder', { method: 'PUT', body: JSON.stringify({ ids }) }),
  deleteProject: (id: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/projects/${id}`, { method: 'DELETE' }),
  listTeamTasks: (teamId: string) => req<TeamTaskDto[]>(`/api/ai-cowork/teams/${teamId}/tasks`),
  createTeamTask: (teamId: string, payload: { subject: string; description?: string; status?: string }) =>
    req<TeamTaskDto>(`/api/ai-cowork/teams/${teamId}/tasks`, { method: 'POST', body: JSON.stringify(payload) }),
  patchTeamTask: (teamId: string, taskId: string, status: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/teams/${teamId}/tasks/${taskId}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  deleteTeamTask: (teamId: string, taskId: string) =>
    req<{ ok: boolean }>(`/api/ai-cowork/teams/${teamId}/tasks/${taskId}`, { method: 'DELETE' }),
  checkUpdateManifest: () =>
    req<{ version: string; notes: string; pubDate: string }>('/api/updates/latest.json'),

  // Voice Input (Record Audio) & Voice Mode
  getVoiceCapabilities: () => req<VoiceCapabilitiesDto>('/api/ai-cowork/voice/capabilities'),
  transcribeAudio: (payload: {
    audioBase64: string;
    mime?: string;
    language?: string;
    providerId?: string;
    prompt?: string;
    engine?: string;
  }) =>
    req<TranscribeAudioResp>('/api/ai-cowork/voice/transcribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getLocalTtsVoices: () => req<LocalTtsStatusDto>('/api/ai-cowork/voice/local-tts/voices'),
  getEdgeTtsVoices: () => req<EdgeVoiceDto[]>('/api/ai-cowork/voice/edge-tts/voices'),
  getKokoroStatus: () => req<KokoroTtsStatusDto>('/api/ai-cowork/voice/kokoro/status'),
  installKokoro: () =>
    req<KokoroTtsStatusDto>('/api/ai-cowork/voice/kokoro/install', { method: 'POST' }),
  removeKokoro: () =>
    req<KokoroTtsStatusDto>('/api/ai-cowork/voice/kokoro', { method: 'DELETE' }),
  installLocalTtsVoice: (voiceId: string) =>
    req<LocalTtsStatusDto>('/api/ai-cowork/voice/local-tts/install', {
      method: 'POST',
      body: JSON.stringify({ voiceId }),
    }),
  deleteLocalTtsVoice: (voiceId: string) =>
    req<LocalTtsStatusDto>(`/api/ai-cowork/voice/local-tts/${encodeURIComponent(voiceId)}`, {
      method: 'DELETE',
    }),
  speakAudioResponse: async (
    payload: {
      text: string;
      voice?: string;
      speed?: number;
      providerId?: string;
      model?: string;
      engine?: string;
      language?: string;
    },
    signal?: AbortSignal,
  ): Promise<Response> => {
    const token = localStorage.getItem('vcore.accessToken');
    const pairToken = localStorage.getItem('vcore.pairToken');
    const authHeader: Record<string, string> = {};
    if (token) authHeader.Authorization = `Bearer ${token}`;
    else if (pairToken) authHeader.Authorization = `Bearer ${pairToken}`;
    if (pairToken) authHeader['X-Vcore-Pair-Token'] = pairToken;
    const res = await fetch(`${getApiBase()}/api/ai-cowork/voice/speak`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', ...authHeader },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `HTTP ${res.status}`);
    }
    return res;
  },
  speakAudio: async (
    payload: {
      text: string;
      voice?: string;
      speed?: number;
      providerId?: string;
      model?: string;
      engine?: string;
      language?: string;
    },
    signal?: AbortSignal,
  ): Promise<Blob> => {
    const res = await vcoreApi.speakAudioResponse(payload, signal);
    return res.blob();
  },
};
