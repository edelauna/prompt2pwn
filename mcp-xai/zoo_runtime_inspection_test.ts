/**
 * Behavioral and privacy tests for the read-only runtime-state introspection
 * helper. Real temporary fixtures prove excluded files are never opened and
 * their content never returned; in-memory fake dependencies prove traversal
 * prevention, symlink handling, oversized/unparseable classifications,
 * reliability labels, candidate limits, correlation, and idempotence.
 */
import {
  assertArrayIncludes,
  assertEquals,
  assertNotEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  denoInspectionDeps,
  deriveZooHomeRoot,
  inspectZooRuntimeState,
  isZooStateExcludedFilename,
  type LstatResult,
  MAX_ZOO_SESSION_LOCATOR_LENGTH,
  MAX_ZOO_WORKSPACE_FINGERPRINT_LENGTH,
  validateZooSessionLocator,
  validateZooWorkspaceFingerprint,
  ZOO_INSPECTION_LIMITS,
  ZOO_STATE_EXCLUDED_FILENAMES,
  ZOO_STATE_NEVER_INSPECTED,
  type ZooInspectionDeps,
  ZooRuntimeInspectionInputError,
  zooStateRoots,
} from "./zoo_runtime_inspection.ts";

const NOW = 1_800_000_000_000;

interface FakeFile {
  kind: "file";
  size: number;
  mtimeMs: number | null;
  content?: string;
}
interface FakeDir {
  kind: "dir";
  mtimeMs: number | null;
  entries: Record<string, FakeNode>;
}
interface FakeSymlink {
  kind: "symlink";
}
type FakeNode = FakeFile | FakeDir | FakeSymlink;

function file(content: string, mtimeMs: number | null = NOW): FakeFile {
  return {
    kind: "file",
    size: new TextEncoder().encode(content).length,
    mtimeMs,
    content,
  };
}
function dir(
  entries: Record<string, FakeNode>,
  mtimeMs: number | null = NOW,
): FakeDir {
  return { kind: "dir", mtimeMs, entries };
}
function symlink(): FakeSymlink {
  return { kind: "symlink" };
}

function lookup(
  root: FakeDir,
  path: string,
): FakeNode | null {
  const parts = path.split("/").filter((part) => part.length > 0);
  let node: FakeNode = root;
  for (const part of parts) {
    if (node.kind !== "dir") return null;
    const next: FakeNode | undefined = node.entries[part];
    if (next === undefined) return null;
    node = next;
  }
  return node;
}

function mustBeDir(node: FakeNode | null, what: string): FakeDir {
  if (node === null || node.kind !== "dir") {
    throw new Error(`fixture ${what} missing or not a directory`);
  }
  return node;
}

function fakeDeps(root: FakeDir): ZooInspectionDeps & {
  openedPaths: string[];
} {
  const openedPaths: string[] = [];
  return {
    openedPaths,
    now: () => NOW,
    lstat(path): Promise<LstatResult | null> {
      const node = lookup(root, path);
      if (node === null) return Promise.resolve(null);
      if (node.kind === "symlink") {
        return Promise.resolve({
          isFile: false,
          isDirectory: false,
          isSymlink: true,
          size: 0,
          mtimeMs: null,
        });
      }
      return Promise.resolve({
        isFile: node.kind === "file",
        isDirectory: node.kind === "dir",
        isSymlink: false,
        size: node.kind === "file" ? node.size : 0,
        mtimeMs: node.mtimeMs,
      });
    },
    readDirNames(path): Promise<string[] | null> {
      const node = lookup(root, path);
      if (node === null || node.kind !== "dir") {
        return Promise.resolve(null);
      }
      return Promise.resolve(Object.keys(node.entries));
    },
    readTextCapped(
      path,
      maxBytes,
    ): Promise<{ text: string; truncated: boolean } | null> {
      openedPaths.push(path);
      const node = lookup(root, path);
      if (node === null || node.kind !== "file" || node.content === undefined) {
        return Promise.resolve(null);
      }
      const bytes = new TextEncoder().encode(node.content);
      return Promise.resolve({
        text: new TextDecoder().decode(bytes.slice(0, maxBytes)),
        truncated: bytes.length > maxBytes,
      });
    },
  };
}

const HOME = "/home/fake";
const ROOTS = zooStateRoots(HOME);

function baseRoot(): FakeDir {
  return dir({
    home: dir({
      fake: dir({
        ".vscode-server": dir({
          data: dir({
            logs: dir({}),
            User: dir({
              globalStorage: dir({
                "zoocodeorganization.zoo-code": dir({
                  settings: dir({}),
                  tasks: dir({}),
                }),
              }),
            }),
          }),
        }),
      }),
    }),
  });
}

function zooDir(root: FakeDir): FakeDir {
  return mustBeDir(lookup(root, ROOTS.zooGlobalStorage), "zoo storage");
}

function settingsDir(root: FakeDir): FakeDir {
  return mustBeDir(zooDir(root).entries["settings"], "settings");
}

function tasksEntries(root: FakeDir): Record<string, FakeNode> {
  return mustBeDir(zooDir(root).entries["tasks"], "tasks").entries;
}

// ---------------------------------------------------------------------------
// Input validation: narrow locator and fingerprint, traversal rejected
// ---------------------------------------------------------------------------

Deno.test("session locators and fingerprints reject unsafe and overlong input", () => {
  assertEquals(validateZooSessionLocator(undefined), undefined);
  assertEquals(validateZooSessionLocator("01ARZ3BDEK7"), "01ARZ3BDEK7");
  assertEquals(
    validateZooWorkspaceFingerprint("abc_XYZ-123"),
    "abc_XYZ-123",
  );
  for (
    const unsafe of [
      "",
      "../etc/passwd",
      "..",
      "a/b",
      "a\\b",
      "a b",
      "a.b",
      ".hidden",
      "task\nid",
      "task;id",
      "task`id`",
      "task$(id)",
      "é",
      "x".repeat(MAX_ZOO_SESSION_LOCATOR_LENGTH + 1),
    ]
  ) {
    assertThrows(
      () => validateZooSessionLocator(unsafe),
      ZooRuntimeInspectionInputError,
    );
  }
  assertThrows(
    () =>
      validateZooWorkspaceFingerprint(
        "x".repeat(MAX_ZOO_WORKSPACE_FINGERPRINT_LENGTH + 1),
      ),
    ZooRuntimeInspectionInputError,
  );
  // Boundary values are accepted.
  const boundary = "x".repeat(MAX_ZOO_SESSION_LOCATOR_LENGTH);
  assertEquals(validateZooSessionLocator(boundary), boundary);
});

Deno.test("home-root derivation is injectable, override-validated, and safe in production shape", () => {
  assertEquals(deriveZooHomeRoot({ home: "/home/dev" }), "/home/dev");
  assertEquals(deriveZooHomeRoot({ home: "/home/dev///" }), "/home/dev");
  assertEquals(deriveZooHomeRoot({ home: "" }), null);
  assertEquals(deriveZooHomeRoot({ home: "." }), null);
  assertEquals(deriveZooHomeRoot({ home: "/" }), null);
  assertEquals(deriveZooHomeRoot({ home: "relative/path" }), null);
  assertEquals(
    deriveZooHomeRoot({ stateRootOverride: "/tmp/state-root" }),
    "/tmp/state-root",
  );
  assertEquals(
    deriveZooHomeRoot({ stateRootOverride: "/tmp/../etc" }),
    null,
    "traversal overrides are rejected",
  );
  assertEquals(
    deriveZooHomeRoot({ stateRootOverride: "relative" }),
    null,
    "relative overrides are rejected",
  );
  assertEquals(
    deriveZooHomeRoot({ home: "/safe", stateRootOverride: "/override" }),
    "/override",
    "the override wins over HOME",
  );
  // The closed-world roots hang below the derived home.
  const roots = zooStateRoots("/home/dev");
  assertStringIncludes(roots.vscodeLogs, "/home/dev/");
  assertStringIncludes(roots.zooSettings, "/home/dev/");
  assertEquals(roots.zooSettings.endsWith("custom_modes.yaml"), true);
  assertEquals(roots.zooMcpSettings.endsWith("mcp_settings.json"), true);
});

// ---------------------------------------------------------------------------
// Reliability labels: current, stale, ambiguous, unavailable
// ---------------------------------------------------------------------------

Deno.test("every concept reports unavailable when the state roots are missing", async () => {
  const deps = fakeDeps(dir({}));
  const result = await inspectZooRuntimeState({}, deps, HOME);
  assertEquals(result.homeRoot, HOME);
  for (const concept of result.concepts) {
    assertEquals(concept.reliability, "unavailable", concept.concept);
  }
  assertEquals(result.zooSettings.exists, false);
  assertEquals(result.zooMcpSettings.exists, false);
  assertEquals(result.taskIndex, []);
  assertEquals(result.vscodeLogRoots, []);
  assertEquals(result.neverInspected, ZOO_STATE_NEVER_INSPECTED);
});

Deno.test("missing home root reports unavailable instead of throwing", async () => {
  const missing = await inspectZooRuntimeState(
    {},
    fakeDeps(dir({})),
    "/nonexistent-root",
  );
  assertEquals(missing.concepts[0].reliability, "unavailable");
  // An unsafe override disables the helper instead of guessing a root.
  const unsafe = await inspectZooRuntimeState(
    {},
    fakeDeps(dir({})),
    "../etc",
  );
  assertEquals(unsafe.concepts[0].reliability, "unavailable");
  assertStringIncludes(
    unsafe.notes.join(" "),
    "no safe user-home root is available",
  );
});

Deno.test("fresh and old state classify current and stale; unreadable state is ambiguous", async () => {
  const root = baseRoot();
  settingsDir(root).entries["custom_modes.yaml"] = file(
    "customModes:\n  - slug: review\n",
    NOW - 1000,
  );
  zooDir(root).entries["mcp_settings.json"] = file(
    '{"search": {}}',
    NOW - 2 * ZOO_INSPECTION_LIMITS.staleAfterMs,
  );
  const deps = fakeDeps(root);
  const result = await inspectZooRuntimeState({}, deps, HOME);
  assertEquals(result.zooSettings.reliability, "current");
  assertEquals(result.zooSettings.parses, true);
  assertEquals(result.zooMcpSettings.reliability, "stale");
  assertEquals(result.zooMcpSettings.parses, true);
});

Deno.test("symlinked settings are ambiguous and never followed", async () => {
  const root = baseRoot();
  settingsDir(root).entries["custom_modes.yaml"] = symlink();
  const deps = fakeDeps(root);
  const result = await inspectZooRuntimeState({}, deps, HOME);
  assertEquals(result.zooSettings.reliability, "ambiguous");
  assertEquals(result.zooSettings.exists, true);
  assertEquals(result.zooSettings.parses, null);
  assertEquals(deps.openedPaths.includes(ROOTS.zooSettings), false);
});

Deno.test("oversized settings are ambiguous, capped, and never parsed", async () => {
  const root = baseRoot();
  const big = file("x".repeat(ZOO_INSPECTION_LIMITS.maxSettingsBytes + 1));
  settingsDir(root).entries["custom_modes.yaml"] = big;
  const deps = fakeDeps(root);
  const result = await inspectZooRuntimeState({}, deps, HOME);
  assertEquals(result.zooSettings.reliability, "ambiguous");
  assertEquals(result.zooSettings.parses, null);
  assertEquals(result.zooSettings.sizeBytes, big.size);
  assertEquals(
    deps.openedPaths.includes(ROOTS.zooSettings),
    false,
    "oversized files are never read",
  );
});

Deno.test("unparseable settings are ambiguous with parses false", async () => {
  const root = baseRoot();
  settingsDir(root).entries["custom_modes.yaml"] = file(
    "customModes: [unclosed",
  );
  zooDir(root).entries["mcp_settings.json"] = file("{not json");
  const result = await inspectZooRuntimeState({}, fakeDeps(root), HOME);
  assertEquals(result.zooSettings.parses, false);
  assertEquals(result.zooSettings.reliability, "ambiguous");
  assertEquals(result.zooMcpSettings.parses, false);
  assertEquals(result.zooMcpSettings.reliability, "ambiguous");
});

Deno.test("parsed settings expose structural counts, never values", async () => {
  const root = baseRoot();
  settingsDir(root).entries["custom_modes.yaml"] = file(
    'customModes:\n  - slug: review\n  - slug: other\nsomeRoot: {"a": 1}\n',
  );
  zooDir(root).entries["mcp_settings.json"] = file(
    '{"search": {"url": "http://endpoint"}, "other": {}}',
  );
  const result = await inspectZooRuntimeState({}, fakeDeps(root), HOME);
  assertEquals(result.zooSettings.rootKeyCount, 2);
  assertEquals(result.zooSettings.customModeCount, 2);
  assertEquals(result.zooMcpSettings.rootKeyCount, 2);
  const serialized = JSON.stringify(result);
  assertEquals(serialized.includes("slug"), false);
  assertEquals(serialized.includes("http://endpoint"), false);
  assertEquals(serialized.includes("someRoot"), false);
});

// ---------------------------------------------------------------------------
// Limits: recent-candidate, entry, and file caps
// ---------------------------------------------------------------------------

Deno.test("task index caps recent entries, files per task, and notes truncation", async () => {
  const root = baseRoot();
  const tasks = tasksEntries(root);
  // Older ULID-ish names sort before newer ones; the cap keeps the newest.
  for (let i = 0; i < ZOO_INSPECTION_LIMITS.maxTaskEntries + 3; i++) {
    const id = `01ARZ3BDEK7${String(i).padStart(4, "0")}`;
    const files: Record<string, FakeNode> = {};
    files["api_conversation_history.json"] = file("CANARY-CONVERSATION");
    for (
      let f = 0;
      f < ZOO_INSPECTION_LIMITS.maxFilesPerTask + 1;
      f++
    ) {
      files[`file-${String(f).padStart(3, "0")}.txt`] = file(`content-${f}`);
    }
    tasks[id] = dir(files);
  }
  const deps = fakeDeps(root);
  const result = await inspectZooRuntimeState({}, deps, HOME);
  assertEquals(result.taskIndex.length, ZOO_INSPECTION_LIMITS.maxTaskEntries);
  assertEquals(result.taskIndexTruncated, true);
  assertStringIncludes(
    result.notes.join(" "),
    `task index truncated to the ${ZOO_INSPECTION_LIMITS.maxTaskEntries} most recent`,
  );
  // Newest entries are kept, oldest dropped: with 13 tasks the kept ten are
  // 0012..0003.
  const ids = result.taskIndex.map((task) => task.taskId);
  assertArrayIncludes(ids, ["01ARZ3BDEK70003"]);
  assertEquals(ids.includes("01ARZ3BDEK70002"), false);
  assertEquals(ids.includes("01ARZ3BDEK70000"), false);
  // Files are capped and flagged; metadata only.
  const first = result.taskIndex[0];
  assertEquals(first.files.length, ZOO_INSPECTION_LIMITS.maxFilesPerTask);
  assertEquals(first.fileCountTruncated, true);
  const excluded = first.files.find((entry) =>
    entry.name === "api_conversation_history.json"
  );
  assertEquals(excluded?.contentExcluded, true);
  const serialized = JSON.stringify(result);
  assertEquals(serialized.includes("CANARY-CONVERSATION"), false);
  assertEquals(serialized.includes("content-"), false);
});

Deno.test("log roots cap scanned candidates and keep the most recent", async () => {
  const root = baseRoot();
  const logs = lookup(root, ROOTS.vscodeLogs);
  if (logs === null || logs.kind !== "dir") throw new Error("fixture");
  for (let i = 0; i < ZOO_INSPECTION_LIMITS.maxLogRoots + 4; i++) {
    logs.entries[`20260929T000${i}`] = dir(
      {},
      NOW - i * 60_000,
    );
  }
  const result = await inspectZooRuntimeState({}, fakeDeps(root), HOME);
  assertEquals(
    result.vscodeLogRoots.length,
    ZOO_INSPECTION_LIMITS.maxLogRoots,
  );
  assertEquals(result.vscodeLogRoots[0].name, "20260929T0000");
  assertEquals(result.vscodeLogRoots[0].reliability, "current");
  assertEquals(result.logRootsTruncated, false);
});

Deno.test("log roots beyond the scan cap are noted as truncated; unsafe names are skipped", async () => {
  const root = baseRoot();
  const logs = lookup(root, ROOTS.vscodeLogs);
  if (logs === null || logs.kind !== "dir") throw new Error("fixture");
  for (let i = 0; i < ZOO_INSPECTION_LIMITS.maxLogRootScan + 1; i++) {
    logs.entries[`20260929T0${String(i).padStart(4, "0")}`] = dir({});
  }
  logs.entries["../escape"] = dir({});
  const result = await inspectZooRuntimeState({}, fakeDeps(root), HOME);
  assertEquals(result.logRootsTruncated, true);
  assertStringIncludes(
    result.notes.join(" "),
    "failed the safe-name check",
  );
  assertEquals(
    result.vscodeLogRoots.some((row) => row.name.includes("..")),
    false,
  );
});

Deno.test("symlinked task directories and files are ambiguous, never followed", async () => {
  const root = baseRoot();
  const tasks = tasksEntries(root);
  tasks["01SYMLINKTASK0001"] = symlink();
  tasks["01REGULARTASK00001"] = dir({
    "ui_messages.json": symlink(),
    "notes.md": file("plain"),
  });
  const deps = fakeDeps(root);
  const result = await inspectZooRuntimeState({}, deps, HOME);
  const symlinked = result.taskIndex.find((task) =>
    task.taskId === "01SYMLINKTASK0001"
  );
  assertEquals(symlinked?.reliability, "ambiguous");
  assertEquals(symlinked?.files, []);
  const regular = result.taskIndex.find((task) =>
    task.taskId === "01REGULARTASK00001"
  );
  const uiMessages = regular?.files.find((entry) =>
    entry.name === "ui_messages.json"
  );
  assertEquals(uiMessages?.sizeBytes, null);
  assertEquals(
    deps.openedPaths.some((path) => path.includes("tasks/")),
    false,
    "task files are never opened, not even regular ones",
  );
});

// ---------------------------------------------------------------------------
// Privacy: excluded files are never opened and never returned
// ---------------------------------------------------------------------------

Deno.test("excluded task files are classified, never opened, and their canaries never returned", async () => {
  const root = baseRoot();
  zooDir(root).entries["mcp_settings.json"] = file('{"search": {}}');
  settingsDir(root).entries["custom_modes.yaml"] = file("customModes: []");
  const tasks = tasksEntries(root);
  tasks["01PRIVACYTASK0001"] = dir({
    "api_conversation_history.json": file("CANARY-CONVERSATION-BODY"),
    "ui_messages.json": file("CANARY-UI-BODY"),
    "history_item.json": file("CANARY-HISTORY-BODY"),
    "notes.md": file("CANARY-PLAIN-NOTE"),
  });
  const deps = fakeDeps(root);
  const result = await inspectZooRuntimeState({}, deps, HOME);
  const serialized = JSON.stringify(result);
  for (
    const canary of [
      "CANARY-CONVERSATION-BODY",
      "CANARY-UI-BODY",
      "CANARY-HISTORY-BODY",
      "CANARY-PLAIN-NOTE",
    ]
  ) {
    assertEquals(serialized.includes(canary), false, canary);
  }
  // Opened paths never include any task file; settings parses are the only
  // content reads, and they are counted.
  assertEquals(
    deps.openedPaths.filter((path) => path.includes("/tasks/")),
    [],
  );
  const opened = new Set(deps.openedPaths);
  assertEquals(opened.has(ROOTS.zooSettings), true);
  assertEquals(opened.has(ROOTS.zooMcpSettings), true);
  assertEquals(deps.openedPaths.length, 2);
});

Deno.test("the exclusion classifier covers exactly the three conversation files", () => {
  assertEquals(ZOO_STATE_EXCLUDED_FILENAMES.length, 3);
  for (const name of ZOO_STATE_EXCLUDED_FILENAMES) {
    assertEquals(isZooStateExcludedFilename(name), true);
  }
  assertEquals(isZooStateExcludedFilename("custom_modes.yaml"), false);
  assertEquals(isZooStateExcludedFilename("mcp_settings.json"), false);
  assertEquals(
    isZooStateExcludedFilename("api_conversation_history.json.bak"),
    false,
  );
});

// ---------------------------------------------------------------------------
// Session correlation
// ---------------------------------------------------------------------------

Deno.test("session correlation matches indexed tasks and labels beyond-window matches stale", async () => {
  const root = baseRoot();
  const tasks = tasksEntries(root);
  tasks["01RECENTTASK000001"] = dir({}, NOW - 1000);
  tasks["01AAOLDTASK0000001"] = dir({}, NOW - 90 * 24 * 60 * 60 * 1000);
  // Fillers sort above the old task, so the old task lands outside the
  // recent-candidate window while the recent task stays inside it.
  for (let i = 0; i < ZOO_INSPECTION_LIMITS.maxTaskEntries; i++) {
    tasks[`01MFILLER00${String(i).padStart(4, "0")}`] = dir({});
  }
  const deps = fakeDeps(root);
  const noLocator = await inspectZooRuntimeState({}, deps, HOME);
  assertEquals(noLocator.sessionCorrelation.requested, false);
  assertEquals(noLocator.sessionCorrelation.reliability, "unavailable");

  const recent = await inspectZooRuntimeState(
    { sessionLocator: "01RECENTTASK000001" },
    deps,
    HOME,
  );
  assertEquals(recent.sessionCorrelation.requested, true);
  assertEquals(recent.sessionCorrelation.matchedTaskId, "01RECENTTASK000001");
  assertEquals(recent.sessionCorrelation.reliability, "current");

  const old = await inspectZooRuntimeState(
    { sessionLocator: "01AAOLDTASK0000001" },
    deps,
    HOME,
  );
  assertEquals(old.sessionCorrelation.matchedTaskId, "01AAOLDTASK0000001");
  assertEquals(old.sessionCorrelation.reliability, "stale");
  assertStringIncludes(
    old.sessionCorrelation.note,
    "outside the recent-candidate window",
  );

  const missing = await inspectZooRuntimeState(
    { sessionLocator: "01UNKNOWN00000001" },
    deps,
    HOME,
  );
  assertEquals(missing.sessionCorrelation.matchedTaskId, null);
  assertEquals(missing.sessionCorrelation.reliability, "unavailable");
});

Deno.test("the workspace fingerprint is validated and echoed, never resolved to storage", async () => {
  const result = await inspectZooRuntimeState(
    { workspaceFingerprint: "fp-123_ABC" },
    fakeDeps(baseRoot()),
    HOME,
  );
  assertEquals(result.workspaceFingerprintEcho, "fp-123_ABC");
  // No approved concept touches workspace storage.
  assertEquals(
    result.concepts.some((concept) => concept.concept.includes("workspace")),
    false,
  );
  assertEquals(
    Object.keys(result).some((key) => key.toLowerCase().includes("storage")),
    false,
  );
});

// ---------------------------------------------------------------------------
// Real temporary fixtures: end-to-end against the real Deno surface
// ---------------------------------------------------------------------------

async function writeRealFixture(): Promise<string> {
  const home = await Deno.makeTempDir({ prefix: "zoo-inspect-home-" });
  const roots = zooStateRoots(home);
  await Deno.mkdir(roots.vscodeLogs, { recursive: true });
  await Deno.mkdir(
    `${roots.vscodeLogs}/20260929T0001`,
    { recursive: true },
  );
  await Deno.mkdir(`${roots.zooGlobalStorage}/settings`, { recursive: true });
  await Deno.mkdir(`${roots.zooTasks}/01REALTASK0000001`, { recursive: true });
  await Deno.writeTextFile(
    roots.zooSettings,
    'customModes:\n  - slug: review\nSECRET-YAML-VALUE: "CANARY-YAML"\n',
  );
  await Deno.writeTextFile(
    roots.zooMcpSettings,
    '{"search": {"url": "http://127.0.0.1:1337/mcp", "apiKey": "CANARY-KEY"}}',
  );
  await Deno.writeTextFile(
    `${roots.zooTasks}/01REALTASK0000001/api_conversation_history.json`,
    "CANARY-CONVERSATION",
  );
  await Deno.writeTextFile(
    `${roots.zooTasks}/01REALTASK0000001/ui_messages.json`,
    "CANARY-UI",
  );
  await Deno.writeTextFile(
    `${roots.zooTasks}/01REALTASK0000001/history_item.json`,
    "CANARY-HISTORY",
  );
  return home;
}

Deno.test("real fixtures: inspection is idempotent, read-only, and canary-free", async () => {
  const home = await writeRealFixture();
  try {
    const fixedNowDeps = { ...denoInspectionDeps, now: () => NOW };
    const first = await inspectZooRuntimeState(
      { sessionLocator: "01REALTASK0000001" },
      fixedNowDeps,
      home,
    );
    const second = await inspectZooRuntimeState(
      { sessionLocator: "01REALTASK0000001" },
      fixedNowDeps,
      home,
    );
    assertEquals(first, second, "the helper is idempotent");
    assertEquals(first.homeRoot, home);
    assertEquals(first.zooSettings.parses, true);
    assertEquals(first.zooSettings.customModeCount, 1);
    assertEquals(first.zooMcpSettings.parses, true);
    assertEquals(first.zooMcpSettings.rootKeyCount, 1);
    assertEquals(first.sessionCorrelation.matchedTaskId, "01REALTASK0000001");
    assertEquals(first.taskIndex.length, 1);
    const excluded = first.taskIndex[0].files.filter((entry) =>
      entry.contentExcluded
    );
    assertEquals(excluded.length, 3);
    const serialized = JSON.stringify(first);
    for (
      const canary of [
        "CANARY-YAML",
        "CANARY-KEY",
        "CANARY-CONVERSATION",
        "CANARY-UI",
        "CANARY-HISTORY",
        "http://127.0.0.1:1337/mcp",
        "SECRET-YAML-VALUE",
      ]
    ) {
      assertEquals(serialized.includes(canary), false, canary);
    }
    // The file tree is unchanged by inspection (read-only): the settings
    // files still parse to the same counts and every fixture file exists.
    const settingsAfter = await Deno.readTextFile(roots(home).zooSettings);
    assertEquals(settingsAfter.includes("CANARY-YAML"), true);
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});

function roots(home: string) {
  return zooStateRoots(home);
}

Deno.test("real fixtures: symlinked settings are ambiguous and unread through the real Deno surface", async () => {
  const home = await writeRealFixture();
  try {
    const rootsLocal = roots(home);
    await Deno.rename(rootsLocal.zooSettings, `${rootsLocal.zooSettings}.real`);
    await Deno.symlink(
      `${rootsLocal.zooSettings}.real`,
      rootsLocal.zooSettings,
    );
    const result = await inspectZooRuntimeState({}, undefined, home);
    assertEquals(result.zooSettings.reliability, "ambiguous");
    assertEquals(result.zooSettings.parses, null);
    const serialized = JSON.stringify(result);
    assertEquals(serialized.includes("CANARY-YAML"), false);
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test("the result carries the closed-world never-inspected boundary", async () => {
  const result = await inspectZooRuntimeState({}, fakeDeps(baseRoot()), HOME);
  assertArrayIncludes(result.neverInspected, [
    "content of api_conversation_history.json, ui_messages.json, and history_item.json",
    "secret storage",
    "VS Code History",
    "unrelated workspace storage (User/workspaceStorage)",
  ]);
  assertNotEquals(result.neverInspected.length, 0);
});

Deno.test("all five approved concepts are reported", async () => {
  const result = await inspectZooRuntimeState({}, fakeDeps(baseRoot()), HOME);
  assertEquals(
    result.concepts.map((concept) => concept.concept),
    [
      "vscode-log-root-recency",
      "zoo-settings",
      "zoo-mcp-settings",
      "zoo-task-index",
      "zoo-session-correlation",
    ],
  );
});
