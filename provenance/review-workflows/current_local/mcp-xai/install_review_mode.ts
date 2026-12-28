/**
 * Installs the canonical least-privilege `review` custom mode, the canonical
 * review commands (`/zoo-code-review` and `/post-review-comments`), and the
 * self-contained pending-review mutation helper into the user-global Zoo Code
 * locations, transactionally and non-destructively.
 *
 * Verified against Zoo Code 3.80.1: global custom modes live in
 * `<globalStorage>/zoocodeorganization.zoo-code/settings/custom_modes.yaml`
 * (root key `customModes`), global slash commands live in `~/.roo/commands/`.
 *
 * Transaction contract:
 * - Plan every artifact first (merged mode YAML, canonical command bytes,
 *   verbatim helper bytes) and read each destination's current content and
 *   file mode before anything is written. Planning and dry-run perform no
 *   filesystem mutation: no directory is created and no byte is written.
 * - Commit changed destinations one by one: missing parent directories are
 *   created here (each created directory is recorded), then a timestamped
 *   `.bak.<ts>` backup of the original bytes, then temp-file-plus-rename
 *   (atomic replace), mode 0600 for `custom_modes.yaml`, 0644 for commands
 *   and the helper.
 * - Fault injection after every commit point: setting
 *   `MCP_XAI_INSTALL_FAULT_AT=<n>` aborts after the n-th committed write.
 *   Fault injection during verification: setting
 *   `MCP_XAI_INSTALL_VERIFY_FAULT_AT=<n>` aborts after the n-th verified
 *   destination.
 * - Verify every destination byte-for-byte and mode-for-mode after the
 *   commit phase. On any verification failure or injected fault, all
 *   already-changed destinations are restored to their planned previous
 *   content and original file mode (created files are removed) and every
 *   directory this run created is removed while it stays empty. The
 *   installer then exits nonzero with nothing half-installed.
 * - The helper destination is fixed at `$HOME/.local/bin/pending_review_mutation.ts`.
 *   It is deliberately not configurable: the workflow text embeds this exact
 *   path, so relocating it would disconnect the generated instructions.
 *
 * Usage:
 *   deno run --allow-read --allow-write --allow-env mcp-xai/install_review_mode.ts \
 *     [--settings-dir <dir>] [--commands-dir <dir>] [--dry-run]
 *
 * After installing, reload the Zoo Code UI (reload window / restart the
 * extension host) so mode and command discovery pick up the files.
 */

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  findModeBySlug,
  REVIEW_MODE_SLUG,
  validateZooCustomModesDoc,
  ZooCustomMode,
  ZooCustomModesDoc,
} from "./review_mode_schema.ts";

const repoRoot = new URL(".", import.meta.url);
const canonicalModeUrl = new URL("modes/review.yaml", repoRoot);

/** Canonical review commands installed into the global commands directory. */
const canonicalCommands = [
  {
    slug: "zoo-code-review",
    url: new URL("commands/zoo-code-review.md", repoRoot),
  },
  {
    slug: "post-review-comments",
    url: new URL("commands/post-review-comments.md", repoRoot),
  },
] as const;

/** Repo-relative source of the self-contained helper, copied verbatim. */
const helperSourceUrl = new URL("post_pending_review_mutation.ts", repoRoot);

/** Fixed helper subpath below the user home; referenced by the workflow text. */
export const HELPER_INSTALL_SUBPATH = ".local/bin/pending_review_mutation.ts";

export function helperInstallPath(home: string): string {
  return `${home}/${HELPER_INSTALL_SUBPATH}`;
}

/** 1-based index of the commit write after which to abort (fault injection). */
const FAULT_ENV_VAR = "MCP_XAI_INSTALL_FAULT_AT";

/** 1-based index of the verified destination after which to abort. */
const VERIFY_FAULT_ENV_VAR = "MCP_XAI_INSTALL_VERIFY_FAULT_AT";

interface PlannedWrite {
  destination: string;
  nextContent: string;
  fileMode: number;
  /** Content before the run; null when the file did not exist. */
  previousContent: string | null;
  /** Permission bits before the run; null when the file did not exist. */
  previousMode: number | null;
  /** Set when the previous content exists and differs from nextContent. */
  backupPath: string | null;
}

class InstallFailure extends Error {}

function parseArgs(argv: string[]): {
  settingsDir: string;
  commandsDir: string;
  home: string;
  dryRun: boolean;
} {
  const home = Deno.env.get("HOME") ?? ".";
  const options = {
    settingsDir:
      `${home}/.vscode-server/data/User/globalStorage/zoocodeorganization.zoo-code/settings`,
    commandsDir: `${home}/.roo/commands`,
    home,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--settings-dir") options.settingsDir = argv[++i] ?? "";
    else if (arg === "--commands-dir") options.commandsDir = argv[++i] ?? "";
    else {
      console.error(`Unknown argument: ${arg}`);
      Deno.exit(2);
    }
  }
  if (!options.settingsDir || !options.commandsDir) {
    console.error("--settings-dir and --commands-dir must be non-empty");
    Deno.exit(2);
  }
  return options;
}

async function readTextOrNull(path: string): Promise<string | null> {
  try {
    return await Deno.readTextFile(path);
  } catch {
    return null;
  }
}

/** Permission bits of a regular file; null when it does not exist. */
async function fileModeOrNull(path: string): Promise<number | null> {
  try {
    const stat = await Deno.stat(path);
    return stat.isFile ? (stat.mode ?? 0) & 0o777 : null;
  } catch {
    return null;
  }
}

async function dirExists(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isDirectory;
  } catch {
    return false;
  }
}

function parentDirOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}

/**
 * Creates every missing ancestor of `dir`, shallowest first, and records
 * each directory this call created so rollback can remove it again.
 */
async function ensureDirTracked(
  dir: string,
  createdDirs: string[],
): Promise<void> {
  const missing: string[] = [];
  let prefix = dir;
  while (!(await dirExists(prefix))) {
    missing.unshift(prefix);
    const parent = parentDirOf(prefix);
    if (parent === "" || parent === prefix) break;
    prefix = parent;
  }
  for (const path of missing) {
    await Deno.mkdir(path);
    createdDirs.push(path);
  }
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Atomic replace: temp file in the destination directory, then rename. */
async function atomicWrite(
  destination: string,
  content: string,
  mode: number,
): Promise<void> {
  const temp = `${destination}.tmp.${Deno.pid}.${Date.now()}`;
  await Deno.writeTextFile(temp, content, { mode });
  await Deno.rename(temp, destination);
}

function backupPathFor(destination: string): string {
  return `${destination}.bak.${new Date().toISOString().replace(/[:.]/g, "-")}`;
}

async function loadCanonicalReviewMode(): Promise<ZooCustomMode> {
  const text = await Deno.readTextFile(canonicalModeUrl);
  const doc = parseYaml(text);
  const result = validateZooCustomModesDoc(doc);
  if (!result.valid) {
    throw new InstallFailure(
      `Canonical mode document is invalid: ${result.errors.join("; ")}`,
    );
  }
  const parsed = doc as ZooCustomModesDoc;
  const mode = findModeBySlug(parsed, REVIEW_MODE_SLUG);
  if (!mode) {
    throw new InstallFailure(
      `Canonical document has no ${REVIEW_MODE_SLUG} mode`,
    );
  }
  return mode;
}

async function planMode(
  settingsDir: string,
  canonicalMode: ZooCustomMode,
): Promise<PlannedWrite> {
  const destination = `${settingsDir}/custom_modes.yaml`;
  const currentText = await readTextOrNull(destination);
  const previousMode = await fileModeOrNull(destination);
  let doc: Record<string, unknown> = {};
  if (currentText !== null) {
    const parsed: unknown = parseYaml(currentText);
    const validation = validateZooCustomModesDoc(parsed);
    if (!validation.valid) {
      throw new InstallFailure(
        `Existing ${destination} fails the 3.80.1 schema validation; refusing to merge: ${
          validation.errors.join("; ")
        }`,
      );
    }
    doc = parsed as Record<string, unknown>;
  } else {
    console.log(`${destination} not found; creating from an empty document`);
  }
  const existingModes = Array.isArray(doc.customModes)
    ? structuredClone(doc.customModes) as unknown[]
    : [];
  const index = existingModes.findIndex((mode) =>
    typeof mode === "object" && mode !== null &&
    (mode as Record<string, unknown>).slug === REVIEW_MODE_SLUG
  );
  let merged: unknown[];
  if (index >= 0) {
    const identical = JSON.stringify(existingModes[index]) ===
      JSON.stringify(canonicalMode);
    if (identical) {
      console.log(
        `Mode ${REVIEW_MODE_SLUG} already installed and identical; mode file unchanged`,
      );
      merged = existingModes;
    } else {
      console.log(
        `Replacing existing ${REVIEW_MODE_SLUG} mode entry (backup written if content changes)`,
      );
      merged = existingModes.with(index, canonicalMode);
    }
  } else {
    console.log(
      `Appending ${REVIEW_MODE_SLUG} mode to ${existingModes.length} existing mode(s)`,
    );
    merged = [...existingModes, canonicalMode];
  }
  const nextDoc: Record<string, unknown> = { customModes: merged };
  for (const [key, value] of Object.entries(doc)) {
    if (key !== "customModes") nextDoc[key] = structuredClone(value);
  }
  const mergedValidation = validateZooCustomModesDoc(nextDoc);
  if (!mergedValidation.valid) {
    throw new InstallFailure(
      `Merged document would be invalid; aborting: ${
        mergedValidation.errors.join("; ")
      }`,
    );
  }
  // When the merged document is exactly the canonical document, install the
  // canonical bytes verbatim (readable YAML, identical provenance header).
  // Otherwise serialize with readable default line width; the extension
  // accepts both (its own writer uses lineWidth 0, which only matters for
  // empty documents).
  const canonicalRawText = await Deno.readTextFile(canonicalModeUrl);
  let nextText: string;
  if (JSON.stringify(nextDoc) === JSON.stringify(parseYaml(canonicalRawText))) {
    nextText = canonicalRawText;
  } else {
    nextText =
      `# Managed with mcp-xai/install_review_mode.ts; canonical source: mcp-xai/modes/review.yaml\n` +
      stringifyYaml(nextDoc);
  }
  return {
    destination,
    nextContent: nextText,
    fileMode: 0o600,
    previousContent: currentText,
    previousMode,
    backupPath: currentText !== null && currentText !== nextText
      ? backupPathFor(destination)
      : null,
  };
}

async function planCommand(
  commandsDir: string,
  slug: string,
  canonicalUrl: URL,
): Promise<PlannedWrite> {
  const destination = `${commandsDir}/${slug}.md`;
  const canonicalText = await Deno.readTextFile(canonicalUrl);
  const frontmatter = canonicalText.match(/^---\n([\s\S]*?)\n---\n/);
  if (!frontmatter || !/^mode: review$/m.test(frontmatter[1])) {
    throw new InstallFailure(
      `Canonical command does not declare recognized "mode: review" frontmatter`,
    );
  }
  const currentText = await readTextOrNull(destination);
  const previousMode = await fileModeOrNull(destination);
  return {
    destination,
    nextContent: canonicalText,
    fileMode: 0o644,
    previousContent: currentText,
    previousMode,
    backupPath: currentText !== null && currentText !== canonicalText
      ? backupPathFor(destination)
      : null,
  };
}

async function planHelper(home: string): Promise<PlannedWrite> {
  const destination = helperInstallPath(home);
  const canonicalText = await Deno.readTextFile(helperSourceUrl);
  const currentText = await readTextOrNull(destination);
  const previousMode = await fileModeOrNull(destination);
  return {
    destination,
    nextContent: canonicalText,
    fileMode: 0o644,
    previousContent: currentText,
    previousMode,
    backupPath: currentText !== null && currentText !== canonicalText
      ? backupPathFor(destination)
      : null,
  };
}

async function commitWrite(
  plan: PlannedWrite,
  dryRun: boolean,
  createdDirs: string[],
): Promise<void> {
  if (unchanged(plan)) {
    console.log(`Already current: ${plan.destination}`);
    return;
  }
  if (plan.backupPath !== null && !dryRun) {
    await Deno.copyFile(plan.destination, plan.backupPath);
    console.log(`Backed up original to ${plan.backupPath}`);
  } else if (plan.backupPath !== null) {
    console.log(`[dry-run] would back up original to ${plan.backupPath}`);
  }
  if (dryRun) {
    console.log(
      `[dry-run] would write ${plan.destination} (${plan.nextContent.length} bytes, mode ${
        plan.fileMode.toString(8)
      })`,
    );
    return;
  }
  await ensureDirTracked(parentDirOf(plan.destination), createdDirs);
  await atomicWrite(plan.destination, plan.nextContent, plan.fileMode);
  console.log(`Wrote ${plan.destination}`);
}

/**
 * Restores every destination this run already changed and removes every
 * directory this run created while it stays empty. Best effort per artifact.
 */
async function rollback(
  written: PlannedWrite[],
  createdDirs: string[],
): Promise<void> {
  for (const plan of written) {
    try {
      if (plan.previousContent === null) {
        await Deno.remove(plan.destination);
        console.log(`Rolled back (removed): ${plan.destination}`);
      } else {
        await atomicWrite(
          plan.destination,
          plan.previousContent,
          plan.previousMode ?? plan.fileMode,
        );
        console.log(`Rolled back (restored): ${plan.destination}`);
      }
    } catch (error) {
      console.error(
        `RESTORE FAILED for ${plan.destination}: ${
          (error as Error).message
        }; restore it manually from ${plan.backupPath ?? "your own backup"}`,
      );
    }
  }
  for (const dir of [...createdDirs].reverse()) {
    try {
      await Deno.remove(dir);
      console.log(`Rolled back (removed created directory): ${dir}`);
    } catch {
      console.error(
        `Directory ${dir} was created by this run but is no longer empty; leaving it in place`,
      );
    }
  }
}

async function commitAll(
  plans: PlannedWrite[],
  dryRun: boolean,
): Promise<void> {
  const faultAt = Number(Deno.env.get(FAULT_ENV_VAR) ?? "0");
  const verifyFaultAt = Number(Deno.env.get(VERIFY_FAULT_ENV_VAR) ?? "0");
  const written: PlannedWrite[] = [];
  const createdDirs: string[] = [];
  let writeIndex = 0;
  for (const plan of plans) {
    if (unchanged(plan)) continue;
    await commitWrite(plan, dryRun, createdDirs);
    if (dryRun) continue;
    written.push(plan);
    writeIndex++;
    if (faultAt > 0 && writeIndex === faultAt) {
      console.error(
        `Fault injection ${FAULT_ENV_VAR}=${faultAt}: aborting after write ${writeIndex}`,
      );
      await rollback(written, createdDirs);
      Deno.exit(3);
    }
  }
  if (dryRun) return;
  let verifiedCount = 0;
  for (const plan of plans) {
    const installed = await readTextOrNull(plan.destination);
    const installedMode = await fileModeOrNull(plan.destination);
    const expectedMode = unchanged(plan) ? installedMode : plan.fileMode;
    if (installed !== plan.nextContent || installedMode !== expectedMode) {
      console.error(
        `Post-install verification failed for ${plan.destination}; restoring every changed destination`,
      );
      await rollback(written, createdDirs);
      throw new InstallFailure(
        `${plan.destination} does not match the planned content and mode after install`,
      );
    }
    if (!unchanged(plan)) {
      console.log(
        `Verified ${plan.destination} (sha256 ${await sha256(
          plan.nextContent,
        )})`,
      );
    }
    verifiedCount++;
    if (verifyFaultAt > 0 && verifiedCount === verifyFaultAt) {
      console.error(
        `Fault injection ${VERIFY_FAULT_ENV_VAR}=${verifyFaultAt}: aborting during verification`,
      );
      await rollback(written, createdDirs);
      Deno.exit(3);
    }
  }
}

function unchanged(plan: PlannedWrite): boolean {
  return plan.previousContent !== null &&
    plan.previousContent === plan.nextContent;
}

async function run(options: {
  settingsDir: string;
  commandsDir: string;
  home: string;
  dryRun: boolean;
}): Promise<void> {
  const canonicalMode = await loadCanonicalReviewMode();
  const plans: PlannedWrite[] = [
    await planMode(options.settingsDir, canonicalMode),
  ];
  for (const command of canonicalCommands) {
    plans.push(
      await planCommand(options.commandsDir, command.slug, command.url),
    );
  }
  plans.push(await planHelper(options.home));

  // Plan phase done: every destination's next content and previous content
  // is known before the first write. The commit phase is all-or-restored.
  await commitAll(plans, options.dryRun);
  if (options.dryRun) {
    console.log("[dry-run] no changes were written");
    return;
  }
  console.log(
    `Done. Reload the Zoo Code UI (reload window / restart the extension host) so the ${REVIEW_MODE_SLUG} mode and the /zoo-code-review and /post-review-comments commands are (re)discovered. The pending-review helper is installed at ${
      helperInstallPath(options.home)
    }.`,
  );
}

if (import.meta.main) {
  const options = parseArgs(Deno.args);
  try {
    await run(options);
  } catch (error) {
    console.error(
      error instanceof InstallFailure
        ? error.message
        : `install failed: ${(error as Error).message}`,
    );
    Deno.exit(1);
  }
}
