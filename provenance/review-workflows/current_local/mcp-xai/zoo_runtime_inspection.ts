/**
 * Read-only, closed-world introspection of approved Zoo Code and VS Code
 * Server runtime-state metadata under stable user state roots.
 *
 * Contract:
 * - Read-only and idempotent: nothing is created, changed, or repaired.
 * - Closed-world: only the approved concepts below are inspected, only under
 *   fixed subpaths of an injectable user-home root. Everything else is out
 *   of scope by construction.
 * - Metadata only: entries carry names, sizes, timestamps, counts, and
 *   parseability classifications. No file content is ever returned; the two
 *   parseable settings files are read only to classify parseability and
 *   count structural keys, never to extract values.
 * - Bounded: recent-candidate limits, entry/file limits, and a byte cap on
 *   every read; oversized files are classified ambiguous, never truncated
 *   into output.
 * - Redacted and labeled: every concept reports one reliability label
 *   (`current`, `stale`, `ambiguous`, or `unavailable`).
 *
 * Never read or returned, by policy and by construction: conversation
 * histories and UI message logs (`api_conversation_history.json`,
 * `ui_messages.json`, `history_item.json` content), transcripts, message
 * bodies, prompts, responses, tool arguments, terminal output, environment
 * values, credentials, tokens, endpoint values, secret storage, databases,
 * caches, VS Code History, and unrelated workspace storage.
 */

import { parse as parseYaml } from "yaml";

export const ZOO_RUNTIME_INSPECTION_TOOL_NAME = "inspect_zoo_runtime_state";

export type ZooStateReliability =
  | "current"
  | "stale"
  | "ambiguous"
  | "unavailable";

/** Task files whose content is never read and never returned. Metadata
 * (presence, name, size) is the approved per-task information. */
export const ZOO_STATE_EXCLUDED_FILENAMES = [
  "api_conversation_history.json",
  "ui_messages.json",
  "history_item.json",
] as const;

export function isZooStateExcludedFilename(name: string): boolean {
  return (ZOO_STATE_EXCLUDED_FILENAMES as readonly string[]).includes(name);
}

/** Concepts and state locations that are never inspected, stated in the
 * result so the closed-world boundary is visible to the caller. */
export const ZOO_STATE_NEVER_INSPECTED = [
  "content of api_conversation_history.json, ui_messages.json, and history_item.json",
  "task message bodies, prompts, responses, and tool arguments",
  "terminal output captures",
  "environment values, credentials, tokens, and endpoint values",
  "secret storage",
  "databases and caches",
  "VS Code History",
  "unrelated workspace storage (User/workspaceStorage)",
] as const;

export const ZOO_INSPECTION_LIMITS = {
  maxLogRoots: 5,
  maxLogRootScan: 50,
  maxTaskEntries: 10,
  maxFilesPerTask: 20,
  maxSettingsBytes: 262_144,
  maxEntryNameLength: 200,
  staleAfterMs: 24 * 60 * 60 * 1000,
} as const;

export const MAX_ZOO_SESSION_LOCATOR_LENGTH = 128;
export const MAX_ZOO_WORKSPACE_FINGERPRINT_LENGTH = 128;

export class ZooRuntimeInspectionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZooRuntimeInspectionInputError";
  }
}

const SAFE_INPUT_PATTERN = /^[A-Za-z0-9_-]+$/;

function validateNarrowInput(
  value: string | undefined,
  maxLength: number,
  label: string,
): string | undefined {
  if (value === undefined) return undefined;
  if (
    value.length === 0 || value.length > maxLength ||
    !SAFE_INPUT_PATTERN.test(value)
  ) {
    throw new ZooRuntimeInspectionInputError(
      `Invalid ${label}: must be 1-${maxLength} characters of A-Z a-z 0-9 _ -`,
    );
  }
  return value;
}

/** Narrow optional session locator: no separators, no traversal, bounded. */
export function validateZooSessionLocator(
  value: string | undefined,
): string | undefined {
  return validateNarrowInput(
    value,
    MAX_ZOO_SESSION_LOCATOR_LENGTH,
    "session locator",
  );
}

/** Narrow optional workspace fingerprint: no separators, no traversal,
 * bounded. No approved concept maps it to workspace storage, so it is
 * validated and echoed for correlation context only. */
export function validateZooWorkspaceFingerprint(
  value: string | undefined,
): string | undefined {
  return validateNarrowInput(
    value,
    MAX_ZOO_WORKSPACE_FINGERPRINT_LENGTH,
    "workspace fingerprint",
  );
}

/** Environment variable that overrides the user-home root. Intended for
 * tests and for deployments that mount the state roots elsewhere; the
 * closed-world allowlist applies relative to whatever root is set. */
export const ZOO_STATE_HOME_ROOT_ENV = "ZOO_STATE_HOME_ROOT";

const SAFE_OVERRIDE_PATTERN = /^\/[A-Za-z0-9._/-]*$/;

/** Derives the user-home root. The override wins when it is a safe absolute
 * path with no traversal segments; production falls back to HOME and then
 * USERPROFILE. Returns null when no safe root exists. */
export function deriveZooHomeRoot(
  env?: { home?: string; stateRootOverride?: string },
): string | null {
  const override = env?.stateRootOverride ??
    Deno.env.get(ZOO_STATE_HOME_ROOT_ENV);
  if (override !== undefined && override.length > 0) {
    const safe = SAFE_OVERRIDE_PATTERN.test(override) &&
      !override.split("/").includes("..");
    if (!safe) return null;
    return override.replace(/\/+$/, "") || "/";
  }
  const home = (env?.home ?? Deno.env.get("HOME") ??
    Deno.env.get("USERPROFILE") ?? "").trim();
  if (home.length === 0 || home === "/" || home === ".") return null;
  if (!home.startsWith("/")) return null;
  return home.replace(/\/+$/, "");
}

export interface ZooStateRoots {
  home: string;
  vscodeLogs: string;
  zooGlobalStorage: string;
  zooSettings: string;
  zooMcpSettings: string;
  zooTasks: string;
}

/** The stable, allowlisted state roots. Every inspected path is a fixed
 * subpath of one of these; task directory and file names are validated
 * before use, so traversal is structurally impossible. */
export function zooStateRoots(home: string): ZooStateRoots {
  const zooGlobalStorage =
    `${home}/.vscode-server/data/User/globalStorage/zoocodeorganization.zoo-code`;
  return {
    home,
    vscodeLogs: `${home}/.vscode-server/data/logs`,
    zooGlobalStorage,
    zooSettings: `${zooGlobalStorage}/settings/custom_modes.yaml`,
    zooMcpSettings: `${zooGlobalStorage}/mcp_settings.json`,
    zooTasks: `${zooGlobalStorage}/tasks`,
  };
}

export interface LstatResult {
  isFile: boolean;
  isDirectory: boolean;
  isSymlink: boolean;
  size: number;
  mtimeMs: number | null;
}

/** Injectable filesystem/clock surface. Production uses Deno; tests inject
 * fakes, which also lets privacy tests record every path the helper opens. */
export interface ZooInspectionDeps {
  now(): number;
  lstat(path: string): Promise<LstatResult | null>;
  readDirNames(path: string): Promise<string[] | null>;
  readTextCapped(
    path: string,
    maxBytes: number,
  ): Promise<{ text: string; truncated: boolean } | null>;
}

function toLstatResult(info: Deno.FileInfo): LstatResult {
  return {
    isFile: info.isFile,
    isDirectory: info.isDirectory,
    isSymlink: info.isSymlink,
    size: info.size,
    mtimeMs: info.mtime?.getTime() ?? null,
  };
}

export const denoInspectionDeps: ZooInspectionDeps = {
  now: () => Date.now(),
  async lstat(path) {
    try {
      return toLstatResult(await Deno.lstat(path));
    } catch {
      return null;
    }
  },
  async readDirNames(path) {
    try {
      const names: string[] = [];
      for await (const entry of Deno.readDir(path)) names.push(entry.name);
      return names;
    } catch {
      return null;
    }
  },
  async readTextCapped(path, maxBytes) {
    try {
      const file = await Deno.open(path, { read: true });
      try {
        const buffer = new Uint8Array(maxBytes + 1);
        const read = await file.read(buffer);
        const byteCount = read === null ? 0 : read;
        return {
          text: new TextDecoder("utf-8", { fatal: false }).decode(
            buffer.subarray(0, Math.min(byteCount, maxBytes)),
          ),
          truncated: byteCount > maxBytes,
        };
      } finally {
        file.close();
      }
    } catch {
      return null;
    }
  },
};

function isSafeEntryName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= ZOO_INSPECTION_LIMITS.maxEntryNameLength &&
    !name.includes("/") && !name.includes("\\") && name !== "." &&
    name !== ".." && !name.includes("\0")
  );
}

function reliabilityForAge(
  mtimeMs: number | null,
  now: number,
): ZooStateReliability {
  if (mtimeMs === null) return "ambiguous";
  return now - mtimeMs <= ZOO_INSPECTION_LIMITS.staleAfterMs
    ? "current"
    : "stale";
}

export interface ZooRuntimeInspectionEntry {
  concept: string;
  reliability: ZooStateReliability;
  detail: string;
}

export interface ZooTaskFileMetadata {
  name: string;
  sizeBytes: number | null;
  /** True for the excluded task files: presence and size only, content
   * never read and never returned. */
  contentExcluded: boolean;
}

export interface ZooTaskIndexEntry {
  taskId: string;
  reliability: ZooStateReliability;
  modifiedAgeMs: number | null;
  files: ZooTaskFileMetadata[];
  fileCountTruncated: boolean;
}

export interface ZooSettingsMetadata {
  reliability: ZooStateReliability;
  exists: boolean;
  parses: boolean | null;
  rootKeyCount: number | null;
  customModeCount: number | null;
  sizeBytes: number | null;
  modifiedAgeMs: number | null;
  detail: string;
}

export interface ZooSessionCorrelation {
  requested: boolean;
  matchedTaskId: string | null;
  reliability: ZooStateReliability;
  note: string;
}

export interface ZooRuntimeInspectionInput {
  sessionLocator?: string;
  workspaceFingerprint?: string;
}

export interface ZooRuntimeInspectionResult {
  homeRoot: string;
  concepts: ZooRuntimeInspectionEntry[];
  vscodeLogRoots: Array<{
    name: string;
    reliability: ZooStateReliability;
    modifiedAgeMs: number | null;
  }>;
  logRootsTruncated: boolean;
  zooSettings: ZooSettingsMetadata;
  zooMcpSettings: ZooSettingsMetadata;
  taskIndex: ZooTaskIndexEntry[];
  taskIndexTruncated: boolean;
  sessionCorrelation: ZooSessionCorrelation;
  workspaceFingerprintEcho: string | null;
  neverInspected: readonly string[];
  notes: string[];
}

function unavailableSettings(detail: string): ZooSettingsMetadata {
  return {
    reliability: "unavailable",
    exists: false,
    parses: null,
    rootKeyCount: null,
    customModeCount: null,
    sizeBytes: null,
    modifiedAgeMs: null,
    detail,
  };
}

/** Existence and parseability of a settings file, without values: the parse
 * extracts counts of structural keys only. */
async function inspectSettingsFile(
  path: string,
  kind: "yaml" | "json",
  deps: ZooInspectionDeps,
  now: number,
): Promise<ZooSettingsMetadata> {
  const info = await deps.lstat(path);
  if (info === null) {
    return unavailableSettings("not found under the approved root");
  }
  if (info.isSymlink) {
    return {
      ...unavailableSettings("symlink; not followed by policy"),
      reliability: "ambiguous",
      exists: true,
      sizeBytes: null,
    };
  }
  if (!info.isFile) {
    return {
      ...unavailableSettings("not a regular file"),
      reliability: "ambiguous",
      exists: true,
    };
  }
  if (info.size > ZOO_INSPECTION_LIMITS.maxSettingsBytes) {
    return {
      ...unavailableSettings(
        `oversized (${info.size} bytes over the ${ZOO_INSPECTION_LIMITS.maxSettingsBytes}-byte cap); not parsed`,
      ),
      reliability: "ambiguous",
      exists: true,
      sizeBytes: info.size,
    };
  }
  const read = await deps.readTextCapped(
    path,
    ZOO_INSPECTION_LIMITS.maxSettingsBytes,
  );
  if (read === null) {
    return {
      ...unavailableSettings("unreadable"),
      reliability: "ambiguous",
      exists: true,
      sizeBytes: info.size,
    };
  }
  const age = info.mtimeMs === null ? null : Math.max(0, now - info.mtimeMs);
  const base = {
    exists: true,
    sizeBytes: info.size,
    modifiedAgeMs: age,
  };
  let parses = false;
  let rootKeyCount: number | null = null;
  let customModeCount: number | null = null;
  if (kind === "yaml") {
    try {
      const doc: unknown = parseYaml(read.text);
      if (typeof doc === "object" && doc !== null && !Array.isArray(doc)) {
        parses = true;
        rootKeyCount = Object.keys(doc as Record<string, unknown>).length;
        const modes = (doc as Record<string, unknown>).customModes;
        customModeCount = Array.isArray(modes) ? modes.length : null;
      }
    } catch {
      parses = false;
    }
  } else {
    try {
      const doc: unknown = JSON.parse(read.text);
      if (typeof doc === "object" && doc !== null && !Array.isArray(doc)) {
        parses = true;
        rootKeyCount = Object.keys(doc as Record<string, unknown>).length;
      }
    } catch {
      parses = false;
    }
  }
  if (!parses) {
    return {
      reliability: "ambiguous",
      ...base,
      parses: false,
      rootKeyCount: null,
      customModeCount: null,
      detail: "present but not parseable",
    };
  }
  const reliability = reliabilityForAge(info.mtimeMs, now);
  return {
    reliability,
    ...base,
    parses: true,
    rootKeyCount,
    customModeCount,
    detail: reliability === "current"
      ? "present, parseable, modified within the freshness window"
      : "present, parseable, modified outside the freshness window",
  };
}

async function inspectLogRoots(
  roots: ZooStateRoots,
  deps: ZooInspectionDeps,
  now: number,
  notes: string[],
): Promise<{
  entry: ZooRuntimeInspectionEntry;
  rows: ZooRuntimeInspectionResult["vscodeLogRoots"];
  truncated: boolean;
}> {
  const names = await deps.readDirNames(roots.vscodeLogs);
  if (names === null) {
    return {
      entry: {
        concept: "vscode-log-root-recency",
        reliability: "unavailable",
        detail: "VS Code Server log root not found or unreadable",
      },
      rows: [],
      truncated: false,
    };
  }
  const safeNames = names.filter(isSafeEntryName);
  if (safeNames.length !== names.length) {
    notes.push(
      `${
        names.length - safeNames.length
      } log-root name(s) failed the safe-name check and were skipped`,
    );
  }
  const scanned = safeNames.slice(0, ZOO_INSPECTION_LIMITS.maxLogRootScan);
  const truncated = safeNames.length > scanned.length;
  const candidates: Array<{ name: string; mtimeMs: number | null }> = [];
  for (const name of scanned) {
    const info = await deps.lstat(`${roots.vscodeLogs}/${name}`);
    if (info === null || info.isSymlink || !info.isDirectory) continue;
    candidates.push({ name, mtimeMs: info.mtimeMs });
  }
  candidates.sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0));
  const rows = candidates.slice(0, ZOO_INSPECTION_LIMITS.maxLogRoots).map(
    (candidate) => ({
      name: candidate.name,
      reliability: reliabilityForAge(candidate.mtimeMs, now),
      modifiedAgeMs: candidate.mtimeMs === null
        ? null
        : Math.max(0, now - candidate.mtimeMs),
    }),
  );
  const reliability = rows.length === 0 ? "ambiguous" : rows[0].reliability;
  return {
    entry: {
      concept: "vscode-log-root-recency",
      reliability,
      detail: rows.length === 0
        ? "log root exists but no readable recent session directories"
        : `${rows.length} recent log root(s); newest is ${rows[0].name}`,
    },
    rows,
    truncated,
  };
}

async function inspectTaskIndex(
  roots: ZooStateRoots,
  deps: ZooInspectionDeps,
  now: number,
  notes: string[],
): Promise<{
  entry: ZooRuntimeInspectionEntry;
  tasks: ZooTaskIndexEntry[];
  truncated: boolean;
  allIds: string[];
}> {
  const names = await deps.readDirNames(roots.zooTasks);
  if (names === null) {
    return {
      entry: {
        concept: "zoo-task-index",
        reliability: "unavailable",
        detail: "Zoo task index not found or unreadable",
      },
      tasks: [],
      truncated: false,
      allIds: [],
    };
  }
  const safeNames = names.filter(isSafeEntryName);
  if (safeNames.length !== names.length) {
    notes.push(
      `${
        names.length - safeNames.length
      } task name(s) failed the safe-name check and were skipped`,
    );
  }
  const sorted = [...safeNames].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const recent = sorted.slice(0, ZOO_INSPECTION_LIMITS.maxTaskEntries);
  const tasks: ZooTaskIndexEntry[] = [];
  for (const taskId of recent) {
    const dirPath = `${roots.zooTasks}/${taskId}`;
    const info = await deps.lstat(dirPath);
    if (info === null || info.isSymlink || !info.isDirectory) {
      tasks.push({
        taskId,
        reliability: "ambiguous",
        modifiedAgeMs: null,
        files: [],
        fileCountTruncated: false,
      });
      continue;
    }
    const fileNames = await deps.readDirNames(dirPath);
    const safeFiles = (fileNames ?? []).filter(isSafeEntryName).slice(
      0,
      ZOO_INSPECTION_LIMITS.maxFilesPerTask,
    );
    const files: ZooTaskFileMetadata[] = [];
    for (const fileName of safeFiles) {
      const fileInfo = await deps.lstat(`${dirPath}/${fileName}`);
      files.push({
        name: fileName,
        sizeBytes: fileInfo === null || fileInfo.isSymlink
          ? null
          : fileInfo.size,
        contentExcluded: isZooStateExcludedFilename(fileName),
      });
    }
    tasks.push({
      taskId,
      reliability: reliabilityForAge(info.mtimeMs, now),
      modifiedAgeMs: info.mtimeMs === null
        ? null
        : Math.max(0, now - info.mtimeMs),
      files,
      fileCountTruncated: (fileNames?.length ?? 0) > safeFiles.length,
    });
  }
  const newest = tasks.find((task) => task.modifiedAgeMs !== null);
  const reliability = tasks.length === 0
    ? "ambiguous"
    : newest?.reliability ?? "ambiguous";
  return {
    entry: {
      concept: "zoo-task-index",
      reliability,
      detail: tasks.length === 0
        ? "task index exists but no readable task directories"
        : `${tasks.length} recent task(s); metadata only`,
    },
    tasks,
    truncated: sorted.length > recent.length,
    allIds: sorted,
  };
}

function unavailableResult(
  homeRoot: string | null,
  note: string,
): ZooRuntimeInspectionResult {
  const unavailableEntry: ZooRuntimeInspectionEntry = {
    concept: "runtime-state-roots",
    reliability: "unavailable",
    detail: note,
  };
  return {
    homeRoot: homeRoot ?? "",
    concepts: [unavailableEntry],
    vscodeLogRoots: [],
    logRootsTruncated: false,
    zooSettings: unavailableSettings(note),
    zooMcpSettings: unavailableSettings(note),
    taskIndex: [],
    taskIndexTruncated: false,
    sessionCorrelation: {
      requested: false,
      matchedTaskId: null,
      reliability: "unavailable",
      note,
    },
    workspaceFingerprintEcho: null,
    neverInspected: ZOO_STATE_NEVER_INSPECTED,
    notes: [note],
  };
}

/** Runs the closed-world inspection. Read-only, idempotent, bounded. The
 * user-home root is injectable; production derives it safely via
 * `deriveZooHomeRoot`. */
export async function inspectZooRuntimeState(
  input: ZooRuntimeInspectionInput = {},
  deps: ZooInspectionDeps = denoInspectionDeps,
  homeRootOverride?: string,
): Promise<ZooRuntimeInspectionResult> {
  const sessionLocator = validateZooSessionLocator(input.sessionLocator);
  const workspaceFingerprint = validateZooWorkspaceFingerprint(
    input.workspaceFingerprint,
  );
  // An explicit override must itself be a safe absolute path; anything else
  // disables the helper rather than falling back to an unexpected root.
  const home = homeRootOverride !== undefined
    ? (SAFE_OVERRIDE_PATTERN.test(homeRootOverride) &&
        !homeRootOverride.split("/").includes("..")
      ? homeRootOverride.replace(/\/+$/, "") || "/"
      : null)
    : deriveZooHomeRoot();
  if (home === null) {
    return unavailableResult(
      null,
      "no safe user-home root is available; runtime state is unavailable",
    );
  }
  const roots = zooStateRoots(home);
  const now = deps.now();
  const notes: string[] = [];

  const logRoots = await inspectLogRoots(roots, deps, now, notes);
  const zooSettings = await inspectSettingsFile(
    roots.zooSettings,
    "yaml",
    deps,
    now,
  );
  const zooMcpSettings = await inspectSettingsFile(
    roots.zooMcpSettings,
    "json",
    deps,
    now,
  );
  const taskIndex = await inspectTaskIndex(roots, deps, now, notes);
  if (taskIndex.truncated) {
    notes.push(
      `task index truncated to the ${ZOO_INSPECTION_LIMITS.maxTaskEntries} most recent tasks`,
    );
  }
  if (logRoots.truncated) {
    notes.push(
      `log roots truncated to the ${ZOO_INSPECTION_LIMITS.maxLogRoots} most recent of ${ZOO_INSPECTION_LIMITS.maxLogRootScan} scanned`,
    );
  }

  let sessionCorrelation: ZooSessionCorrelation;
  if (sessionLocator === undefined) {
    sessionCorrelation = {
      requested: false,
      matchedTaskId: null,
      reliability: "unavailable",
      note: "no session locator provided",
    };
  } else if (!taskIndex.allIds.includes(sessionLocator)) {
    sessionCorrelation = {
      requested: true,
      matchedTaskId: null,
      reliability: "unavailable",
      note: "no task in the index matches the session locator",
    };
  } else {
    const matched = taskIndex.tasks.find((task) =>
      task.taskId === sessionLocator
    );
    sessionCorrelation = {
      requested: true,
      matchedTaskId: sessionLocator,
      reliability: matched?.reliability ?? "stale",
      note: matched
        ? "matched a recently indexed task"
        : "matched a task outside the recent-candidate window",
    };
  }

  const concepts: ZooRuntimeInspectionEntry[] = [
    logRoots.entry,
    {
      concept: "zoo-settings",
      reliability: zooSettings.reliability,
      detail: zooSettings.detail,
    },
    {
      concept: "zoo-mcp-settings",
      reliability: zooMcpSettings.reliability,
      detail: zooMcpSettings.detail,
    },
    taskIndex.entry,
    {
      concept: "zoo-session-correlation",
      reliability: sessionCorrelation.reliability,
      detail: sessionCorrelation.note,
    },
  ];

  return {
    homeRoot: home,
    concepts,
    vscodeLogRoots: logRoots.rows,
    logRootsTruncated: logRoots.truncated,
    zooSettings,
    zooMcpSettings,
    taskIndex: taskIndex.tasks,
    taskIndexTruncated: taskIndex.truncated,
    sessionCorrelation,
    workspaceFingerprintEcho: workspaceFingerprint ?? null,
    neverInspected: ZOO_STATE_NEVER_INSPECTED,
    notes,
  };
}
